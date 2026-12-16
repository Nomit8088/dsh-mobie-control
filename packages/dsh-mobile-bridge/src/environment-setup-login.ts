import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';

export interface SetupLoginScope {
  accountId: string; hostId: string; hostEpoch: number; grantEpoch: number;
  runId: string; approvalId: string; recipeDigest: string; previewDigest: string; resume: number;
  stepId: 'repository' | 'dependencies'; purpose: 'git' | 'uv' | 'poetry'; source: string;
  toolDigest: string; commandDigest: string;
}
/** In-process host service only. Authenticate a fresh local owner gesture, never a wire identity.
 * Only attest immutable pinned helpers which consume stdin before spawning children and never forward it.
 * use performs the exact scoped access locally. Neither operation returns credentials. */
export interface SetupLoginProvider {
  supports(purpose: SetupLoginScope['purpose'], toolDigest: string): boolean;
  /** The host must guarantee substitution is impossible through launch and no descendants
   * can outlive the helper, including on cancellation or SIGKILL. Otherwise return false. */
  immutableHelper(path: string, digest: string): boolean;
  login(scope: Readonly<SetupLoginScope>, signal: AbortSignal): Promise<{ role: 'owner'; accountId: string; hostId: string } | null>;
  use(scope: Readonly<SetupLoginScope>, signal: AbortSignal): Promise<boolean>;
}
export interface SetupLoginOptions { provider: SetupLoginProvider; indexUrl?: string; ttlMs?: number }
export interface SetupLoginGuard { live(): Promise<boolean>; signal?: AbortSignal }
export function setupCommandDigest(file: string, args: string[], cwd: string, toolDigest: string) {
  return createHash('sha256').update(JSON.stringify([file, args, cwd, toolDigest])).digest('hex');
}
function secureSource(source: string) {
  try {
    const u = new URL(source);
    return u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash && u.href === source;
  } catch { return false; }
}

/** One reservation per run. Nothing is serialized to disk, argv, environment or reports. */
export class SetupLoginBroker {
  readonly #options: SetupLoginOptions;
  readonly #sessions = new Map<string, ReturnType<typeof reservation>>();
  constructor(options: SetupLoginOptions) { this.#options = { ...options }; }
  get indexUrl() { return this.#options.indexUrl; }
  immutableHelper(path: string, digest: string) { return this.#options.provider.immutableHelper?.(path, digest) === true; }
  revoke(runId: string) { this.#sessions.get(runId)?.close(); }
  ready(scope: SetupLoginScope) { return this.#sessions.get(scope.runId)?.matches(scope) === true; }
  async begin(input: SetupLoginScope, guard: SetupLoginGuard): Promise<boolean> {
    const scope = Object.freeze({ ...input });
    const { runId } = scope;
    if (this.#sessions.has(runId) || !secureSource(scope.source) || guard.signal?.aborted
      || !Number.isSafeInteger(scope.resume) || scope.resume < 1) return false;
    const session = reservation(scope, this.#options, guard, () => this.#sessions.delete(runId));
    this.#sessions.set(runId, session);
    if (await session.open().catch(() => false)) return true;
    session.close();
    return false;
  }
  async run(scope: SetupLoginScope, guard: SetupLoginGuard, launch: (input: string, signal: AbortSignal) => Promise<boolean>) {
    const session = this.#sessions.get(scope.runId);
    if (!session || !session.claim(scope)) return false;
    try { return await session.execute(guard, launch); }
    catch { return false; }
    finally { session.close(); }
  }
}

function reservation(scope: Readonly<SetupLoginScope>, options: SetupLoginOptions, guard: SetupLoginGuard, release: () => void) {
  const controller = new AbortController(), { signal } = controller;
  const { provider } = options;
  const ttl = Math.min(120_000, Math.max(1, options.ttlMs ?? 60_000));
  const deadline = performance.now() + ttl;
  let phase: 'opening' | 'ready' | 'claimed' | 'launched' | 'used' = 'opening';
  let current = guard, accepted = false, ticket = '', port = 0;
  const server = createServer({ maxHeaderSize: 2048, requestTimeout: 3000 }, async (req, res) => {
    res.setHeader('Connection', 'close');
    const proof = Buffer.from(req.headers.authorization ?? '');
    const expected = Buffer.from('Bearer ' + ticket);
    if (phase !== 'launched' || req.socket.remoteAddress !== '127.0.0.1' || req.method !== 'POST'
      || req.headers.host !== `127.0.0.1:${port}` || req.headers.origin !== undefined || req.headers['transfer-encoding']
      || req.headers['content-length'] !== '0' || req.url !== '/' + scope.commandDigest || req.headers['x-setup-source'] !== scope.source
      || proof.length !== expected.length || !timingSafeEqual(proof, expected)) {
      res.writeHead(403).end(); return;
    }
    // Claim synchronously, before checking live authority or calling any asynchronous provider.
    phase = 'used'; ticket = '';
    server.close();
    try { accepted = await live() && await bounded(() => provider.use(scope, signal)) === true && await live(); }
    catch { accepted = false; }
    res.writeHead(accepted ? 204 : 403).end();
    if (!accepted) close();
  });
  server.on('error', close);
  const timeout = setTimeout(close, ttl);
  // Keep the timeout live even when a provider never settles.
  guard.signal?.addEventListener('abort', close, { once: true });
  function close() {
    if (signal.aborted) return;
    ticket = ''; clearTimeout(timeout); clearInterval(watch);
    guard.signal?.removeEventListener('abort', close);
    current.signal?.removeEventListener('abort', close);
    controller.abort(); server.close(); server.closeAllConnections(); release();
  }
  async function bounded<T>(action: () => Promise<T>) {
    if (signal.aborted) return null;
    let stop!: () => void;
    const aborted = new Promise<null>(resolve => { stop = () => resolve(null); });
    signal.addEventListener('abort', stop, { once: true });
    try { return await Promise.race([aborted, action()]); }
    finally { signal.removeEventListener('abort', stop); }
  }
  async function live() {
    return !current.signal?.aborted && await bounded(() => current.live()) === true && !signal.aborted && performance.now() < deadline;
  }
  let checking = false;
  const watch = setInterval(async () => {
    if (checking) return;
    checking = true;
    try { if (!await live()) close(); } catch { close(); } finally { checking = false; }
  }, 100);
  watch.unref();
  return {
    close,
    async open() {
      if (!await live() || provider.supports(scope.purpose, scope.toolDigest) !== true) return false;
      const owner = await bounded(() => provider.login(scope, signal));
      if (owner?.role !== 'owner' || owner.accountId !== scope.accountId || owner.hostId !== scope.hostId || !await live()) return false;
      server.listen({ host: '127.0.0.1', port: 0, signal });
      await once(server, 'listening', { signal });
      const addr = server.address();
      if (!addr || typeof addr === 'string' || addr.address !== '127.0.0.1' || signal.aborted) return false;
      port = addr.port; phase = 'ready'; server.unref(); return true;
    },
    matches(candidate: SetupLoginScope) {
      return phase === 'ready' && !signal.aborted && performance.now() < deadline
        && Object.entries(scope).every(([k, v]) => candidate[k as keyof SetupLoginScope] === v);
    },
    claim(candidate: SetupLoginScope) {
      if (!this.matches(candidate)) return false;
      phase = 'claimed'; return true;
    },
    async execute(next: SetupLoginGuard, launch: (input: string, signal: AbortSignal) => Promise<boolean>) {
      current = next;
      current.signal?.addEventListener('abort', close, { once: true });
      if (!await live() || provider.supports(scope.purpose, scope.toolDigest) !== true) return false;
      phase = 'launched'; ticket = randomBytes(32).toString('hex');
      const ok = await bounded(() => launch(JSON.stringify({ port, ticket, source: scope.source }), signal));
      return ok === true && accepted && await live();
    },
  };
}
