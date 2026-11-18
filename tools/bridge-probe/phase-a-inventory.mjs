// Version-locked Stage-A evidence tool. Read-only, temporary roots only.
// Physical observations never establish a globally atomic or complete inventory.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as nativeFs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertTemporaryDataRoot, loadJsonlRuntime } from './phase-a-jsonl-fixture.mjs';

export async function loadInventoryRuntime(runtimeRoot) {
  const runtime = await loadJsonlRuntime(runtimeRoot);
  const directory = path.join(runtime.root, 'node_modules', '@deepseek-ai', 'dsh-session-format-catalog');
  const metadata = JSON.parse(await nativeFs.readFile(path.join(directory, 'package.json'), 'utf8'));
  assert.equal(metadata.version, '0.2.2-rc.1');
  const file = path.join(directory, 'lib', 'index.js');
  const { sessionFormatCatalog: catalog } = await import(pathToFileURL(file).href);
  assert.equal(catalog.currentVersion, 4);
  assert.equal(typeof catalog.createRestore, 'function');
  return { ...runtime, catalog, catalogArtifact: {
    path: path.relative(runtime.root, file).replaceAll('\\', '/'),
    sha256: hash(await nativeFs.readFile(file)),
  } };
}

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const failure = (code, relativePath, detail) => ({ code, path: relativePath, detail });
const errorDetail = error => `${error.code ?? error.name}: ${error.message}`;

/** In-process admission/drain for explicit participants; not a filesystem lock.
 * Ordinary live routing, another instance/process, raw handles, and imports do
 * not participate automatically. The caller must route each whole mutation here.
 */
export class CooperativeInventoryFence {
  #phase = 'open';
  #active = 0;
  #drained;
  #lease;
  state() { return { phase: this.#phase, active: this.#active }; }
  async runWriter(mutate) {
    if (this.#phase !== 'open') throw new Error('INVENTORY_WRITER_FENCED');
    this.#active++;
    try { return await mutate(); }
    finally {
      this.#active--;
      if (this.#active === 0) this.#drained?.();
    }
  }
  assertLease(lease) {
    if (this.#phase !== 'fenced' || !lease || lease !== this.#lease) throw new Error('INVENTORY_FENCE_LOST');
  }
  async withFence(inspect) {
    if (this.#phase !== 'open') throw new Error('INVENTORY_FENCE_BUSY');
    this.#phase = 'draining';
    try {
      if (this.#active !== 0) await new Promise(resolve => { this.#drained = resolve; });
      this.#phase = 'fenced';
      this.#lease = Object.freeze({});
      return await inspect(this.#lease);
    } finally {
      this.#lease = undefined;
      this.#drained = undefined;
      this.#phase = 'open';
    }
  }
}

function fingerprint(stat) {
  return ['dev', 'ino', 'mode', 'nlink', 'size', 'mtimeNs', 'ctimeNs', 'birthtimeNs']
    .map(key => `${key}:${stat[key]}`).join('|');
}

function validatePlainV4(bytes, relativePath, runtime, diagnostics) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch (error) { diagnostics.push(failure('INVALID_UTF8', relativePath, errorDetail(error))); return; }
  if (text.startsWith('\uFEFF')) {
    diagnostics.push(failure('UNSUPPORTED_BOM', relativePath, 'UTF-8 BOM is not admitted by this scanner'));
    return;
  }
  const lines = text.split('\n');
  if (lines.pop() !== '') {
    diagnostics.push(failure('TORN_OR_UNTERMINATED_RECORD', relativePath, 'strict inventory refuses the recoverable trailing fragment'));
    return;
  }
  let physicalHeader;
  try { physicalHeader = JSON.parse(lines.shift()); }
  catch (error) { diagnostics.push(failure('BAD_HEADER', relativePath, errorDetail(error))); return; }
  if (typeof physicalHeader !== 'object' || physicalHeader === null || Array.isArray(physicalHeader)) {
    diagnostics.push(failure('BAD_HEADER', relativePath, 'header must be a JSON object'));
    return;
  }
  // Retain identity even for an unsupported/broken artifact, so duplicates are
  // diagnosed rather than hidden by a provider's per-id generation selection.
  const identity = typeof physicalHeader.id === 'string' ? physicalHeader.id : undefined;
  const partial = { id: identity, version: physicalHeader.version, valid: false };
  if (!Number.isSafeInteger(physicalHeader.version) || physicalHeader.version < 0) {
    diagnostics.push(failure('BAD_HEADER', relativePath, 'physical header lacks a valid nonnegative integer format version'));
    return partial;
  }
  if (physicalHeader.version !== 4) {
    diagnostics.push(failure('UNSUPPORTED_FORMAT', relativePath, `physical header version ${physicalHeader.version}; only v4 is supported`));
    return partial;
  }
  let restore;
  try { restore = runtime.catalog.createRestore(physicalHeader, { recovery: 'strict', validation: 'current' }); }
  catch (error) { diagnostics.push(failure('BAD_HEADER', relativePath, errorDetail(error))); return partial; }
  try {
    for (const line of lines) restore.decodeRow(JSON.parse(line));
    const artifact = restore.finish();
    return { id: artifact.header.id, version: artifact.header.version, header: artifact.header,
      eventCount: artifact.events.length, inheritedEventCount: artifact.inheritedEventCount, valid: true };
  } catch (error) {
    diagnostics.push(failure('BAD_BODY', relativePath, errorDetail(error)));
    return partial;
  }
}

/** Scan every directory entry, without following links or silently filtering.
 * Supported acceptance: native IO, simple path-safe IDs, canonical three-level
 * project/session/session.v4.jsonl paths, uncompressed strict current artifacts.
 * backend.stat is a public identity/path cross-check, never the enumeration.
 * All other entries remain in the manifest with blocking diagnostics.
 *
 * complete is ALWAYS false: no global writer lease or filesystem snapshot exists.
 * cooperativeComplete is only a conditional observation under the supplied local
 * fence. It covers physical files only, never in-memory pending/live sessions or
 * the complete host. Two matching manifests detect some changes; they prove no
 * atomicity. Raw workspace/archive-domain reconciliation is unsupported.
 * onCheckpoint and io are explicit fault-injection seams; injected IO cannot
 * produce cooperativeComplete. This function does not flush or repair anything.
 */
export async function scanPhysicalInventory({ runtime, dataRoot, backend, fence, lease,
  limits = {}, onCheckpoint = async () => {}, io = nativeFs } = {}) {
  if (fence && !lease) return fence.withFence(held => scanPhysicalInventory({
    runtime, dataRoot, backend, fence, lease: held, limits, onCheckpoint, io,
  }));
  assert.equal(runtime?.version, '0.2.2-rc.1');
  assert.equal(runtime?.catalog?.currentVersion, 4);
  const root = await assertTemporaryDataRoot(dataRoot);
  const budget = { maxEntries: 10000, maxFileBytes: 16 * 1024 * 1024,
    maxTotalBytes: 64 * 1024 * 1024, maxDepth: 8, ...limits };
  for (const [key, value] of Object.entries(budget)) assert.ok(Number.isSafeInteger(value) && value > 0, `invalid ${key}`);
  const diagnostics = [];
  if (path.resolve(dataRoot) !== root) diagnostics.push(failure('ROOT_ALIAS', '.', 'requested root uses a link/alias or noncanonical spelling; only the canonical temporary target was scanned'));
  if (!fence) diagnostics.push(failure('FENCE_REQUIRED', '.', 'no cooperating-writer drain was supplied'));
  else fence.assertLease(lease);
  if (io !== nativeFs) diagnostics.push(failure('INJECTED_IO', '.', 'fault-injection IO cannot establish inventory completeness'));
  if (!backend) diagnostics.push(failure('BACKEND_REQUIRED', '.', 'public stat identity cross-check unavailable'));

  async function scan(pass) {
    const entries = [];
    const artifacts = [];
    let readBytes = 0;
    let exhausted = false;
    const add = (code, file, detail) => diagnostics.push({ ...failure(code, file, detail), pass });
    async function visit(absolute, relative, depth) {
      if (exhausted) return;
      if (entries.length >= budget.maxEntries) {
        exhausted = true;
        add('ENTRY_BUDGET_EXCEEDED', relative, `limit ${budget.maxEntries}; remainder is unobserved`);
        return;
      }
      let before;
      try { before = await io.lstat(absolute, { bigint: true }); }
      catch (error) { add('UNREADABLE_ENTRY', relative, errorDetail(error)); return; }
      const entry = { path: relative, identity: fingerprint(before) };
      entries.push(entry);
      if (before.isSymbolicLink()) {
        entry.type = 'link';
        add('LINK_NOT_FOLLOWED', relative, 'symbolic link/junction is not part of the supported namespace');
        return;
      }
      let resolved;
      try { resolved = await io.realpath(absolute); }
      catch (error) { add('UNREADABLE_ENTRY', relative, errorDetail(error)); return; }
      if (path.resolve(resolved) !== path.resolve(absolute)) {
        add('NAMESPACE_REDIRECT', relative, 'canonical path differs; entry was not read');
        return;
      }
      if (before.isDirectory()) {
        entry.type = 'directory';
        if (depth > budget.maxDepth) { add('DEPTH_BUDGET_EXCEEDED', relative, `limit ${budget.maxDepth}`); return; }
        let names;
        try { names = (await io.readdir(absolute)).sort(); }
        catch (error) { add('UNREADABLE_DIRECTORY', relative, errorDetail(error)); return; }
        entry.children = names;
        if (depth >= 2 && names.length === 0) add('EMPTY_OR_UNKNOWN_DIRECTORY', relative, 'no supported session artifact');
        for (const name of names) await visit(path.join(absolute, name), relative === '.' ? name : `${relative}/${name}`, depth + 1);
      } else if (before.isFile()) {
        entry.type = 'file';
        if (before.nlink !== 1n) add('HARDLINK_OR_MULTI_LINK', relative, `link count ${before.nlink}; aliases are unsupported`);
        const parts = relative.split('/');
        const filename = parts.at(-1);
        const generation = /^session\.v(\d+)\.jsonl$/.exec(filename);
        const compressed = filename.endsWith('.zst');
        if (compressed) add('UNSUPPORTED_COMPRESSION', relative, 'compressed artifacts are present; scanner only accepts compression none');
        else if (!generation) add('UNKNOWN_FILE', relative, 'no artifact is silently ignored, including temp and workspace-domain files');
        if (parts.length !== 3) add('UNSUPPORTED_LAYOUT', relative, 'expected project/session/generation file');
        if (generation && generation[1] !== '4') add('UNSUPPORTED_GENERATION', relative, `filename identifies v${generation[1]}`);
        if (before.size > BigInt(budget.maxFileBytes)) { add('FILE_BUDGET_EXCEEDED', relative, `limit ${budget.maxFileBytes}`); return; }
        if (readBytes >= budget.maxTotalBytes) { add('TOTAL_BYTE_BUDGET_EXCEEDED', relative, `limit ${budget.maxTotalBytes}`); return; }
        await onCheckpoint('before-file-read', { pass, path: relative });
        let handle;
        let bytes;
        try {
          // O_NOFOLLOW is available on POSIX. Windows needs the best-effort
          // namespace/identity checks above/below; concurrent namespace attacks
          // remain outside the claimed boundary on either platform.
          const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW);
          handle = await io.open(absolute, flags);
          if (fingerprint(await handle.stat({ bigint: true })) !== entry.identity) add('CHANGED_DURING_READ', relative, 'opened identity differs from lstat');
          const chunks = [];
          let size = 0;
          while (true) {
            const room = Math.min(budget.maxFileBytes - size, budget.maxTotalBytes - readBytes);
            const chunk = Buffer.alloc(Math.min(65536, room + 1));
            const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
            if (bytesRead === 0) break;
            readBytes += bytesRead;
            size += bytesRead;
            if (size > budget.maxFileBytes || readBytes > budget.maxTotalBytes) {
              add('READ_BUDGET_EXCEEDED', relative, 'growing file or total bytes exceeded configured bound');
              break;
            }
            chunks.push(chunk.subarray(0, bytesRead));
          }
          if (size <= budget.maxFileBytes && readBytes <= budget.maxTotalBytes) bytes = Buffer.concat(chunks);
          if (fingerprint(await handle.stat({ bigint: true })) !== entry.identity) add('CHANGED_DURING_READ', relative, 'open file identity changed');
        } catch (error) { add('UNREADABLE_FILE', relative, errorDetail(error)); }
        finally { if (handle) try { await handle.close(); } catch (error) { add('READ_CLOSE_FAILED', relative, errorDetail(error)); } }
        if (bytes) {
          entry.sha256 = hash(bytes);
          entry.bytes = bytes.length;
          if (generation && !compressed) {
            const artifact = validatePlainV4(bytes, relative, runtime, diagnostics);
            if (artifact) {
              const record = { path: relative, ...artifact };
              artifacts.push(record);
              if (generation[1] !== String(artifact.version)) add('FILENAME_HEADER_MISMATCH', relative, `header v${artifact.version}`);
              if (artifact.id !== undefined && (!/^[A-Za-z0-9_-]+$/.test(artifact.id) || parts.at(-2) !== artifact.id)) {
                add('UNSUPPORTED_ID_OR_PATH', relative, 'only simple path-safe IDs in their exact session directory are supported');
              }
              if (artifact.valid && backend) {
                try {
                  const physical = await backend.stat(artifact.id);
                  if (!physical?.location?.path || path.resolve(physical.location.path) !== absolute) add('BACKEND_PATH_MISMATCH', relative, 'public stat does not identify this exact physical file');
                } catch (error) { add('BACKEND_IDENTITY_REFUSED', relative, errorDetail(error)); }
              }
            }
          }
        }
      } else {
        entry.type = 'special';
        add('UNSUPPORTED_ENTRY_TYPE', relative, 'socket/device/FIFO/other file type is not read');
      }
      try {
        if (fingerprint(await io.lstat(absolute, { bigint: true })) !== entry.identity) add('CHANGED_DURING_SCAN', relative, 'entry changed after enumeration/read');
      } catch (error) { add('CHANGED_DURING_SCAN', relative, errorDetail(error)); }
    }
    await visit(root, '.', 0);
    const byId = new Map();
    for (const artifact of artifacts) if (artifact.id !== undefined) {
      const paths = byId.get(artifact.id) ?? [];
      paths.push(artifact.path);
      byId.set(artifact.id, paths);
    }
    for (const [id, paths] of byId) if (paths.length > 1) add('DUPLICATE_ID', paths.join(' | '), `identity ${JSON.stringify(id)} exists in multiple physical files`);
    return { entries, artifacts, readBytes, fingerprint: hash(JSON.stringify(entries)) };
  }
  const first = await scan(1);
  await onCheckpoint('after-scan', { pass: 1, scan: first });
  const second = await scan(2);
  await onCheckpoint('after-scan', { pass: 2, scan: second });
  const observedStable = first.fingerprint === second.fingerprint;
  if (!observedStable) diagnostics.push(failure('CHANGED_BETWEEN_SCANS', '.', 'directory identities, file identities, or content hashes differ'));
  let leaseHeld = false;
  if (fence) {
    try { fence.assertLease(lease); leaseHeld = true; }
    catch (error) { diagnostics.push(failure('FENCE_LOST', '.', errorDetail(error))); }
  }
  return {
    runtimeVersion: runtime.version, catalogArtifact: runtime.catalogArtifact, root,
    complete: false, atomic: false, cooperativeComplete: leaseHeld && diagnostics.length === 0,
    boundary: 'physical-file observations with in-process explicit cooperating writers only', externalWriters: 'unfenced',
    observedStable, diagnostics, scans: [first, second], artifacts: second.artifacts,
    limitations: [
      'No global filesystem snapshot, process-shared lease, or protection against external namespace races.',
      'Matching scans are observations, not proof of atomicity or future stability; raw/live/import writers can bypass this local fence.',
      'Pending create handles and live memory are not physical files and are not inventoried; this is not complete host enumeration.',
      'Only uncompressed strict v4, simple IDs, and public backend path verification are supported; auxiliary/workspace artifacts block and archive-domain reconciliation is unsupported.',
      'Memory/entry/depth limits fail closed; historical migrations and compressed decoding are not attempted.',
    ],
  };
}
