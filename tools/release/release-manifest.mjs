import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import {
  BRIDGE_RELEASE_DSH, RELEASE_MANIFEST_VERSION, isReleaseReferenceAllowed, platformCanonicalJson, signReleaseManifest, verifyReleaseManifest,
} from '../../packages/mobile-protocol/src/index.ts';

function readBounded(path, limit) {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > limit) throw new Error('Invalid file or size');
  return readFileSync(path);
}

const json = bytes => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));

// Only plain npm tar entries. Never extract files or follow links, PAX overrides or aliases.
function bridgeMetadata(bytes) {
  const tar = gunzipSync(bytes, { maxOutputLength: 256 * 1024 * 1024 });
  let pkg;
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(x => x === 0)) {
      if (pkg && tar.length >= offset + 1024 && tar.subarray(offset).every(x => x === 0)) return pkg;
      break;
    }
    const field = (start, end) => header.toString('latin1', start, end).replace(/\0+$/, '');
    const octal = (start, end) => {
      const value = field(start, end).trim().replace(/\0+$/, '');
      if (!/^[0-7]+$/.test(value)) throw new Error('Invalid tar number');
      return Number.parseInt(value, 8);
    };
    const checksum = header.reduce((sum, x, i) => sum + (i >= 148 && i < 156 ? 32 : x), 0);
    const prefix = field(345, 500);
    const name = (prefix ? prefix + '/' : '') + field(0, 100);
    const size = octal(124, 136);
    offset += 512;
    if (checksum !== octal(148, 156) || ![0, 48, 53].includes(header[156]) || offset + size > tar.length
      || !name.startsWith('package/') || /[\\:\0]/.test(name) || name.replace(/\/$/, '').split('/').some(s => !s || /[. ]$/.test(s))) {
      throw new Error('Unsupported tar entry');
    }
    if (name.toLowerCase().replace(/\/$/, '') === 'package/package.json') {
      if (pkg || name !== 'package/package.json' || header[156] === 53 || size > 1024 * 1024) throw new Error('Ambiguous package');
      pkg = json(tar.subarray(offset, offset + size));
      if (pkg?.name !== '@dsh-mobile/bridge') throw new Error('Unexpected package');
    }
    offset += Math.ceil(size / 512) * 512;
  }
  throw new Error('Invalid Bridge tarball');
}

function verifyEd25519(raw, message, signature) {
  const key = createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(raw).toString('base64url') } });
  return verify(null, message, key, signature);
}

export async function runReleaseManifest(argv) {
  const [mode, ...args] = argv;
  const sign = mode === 'sign';
  if (!sign && mode !== 'verify') throw new Error('Expected sign or verify');
  const option = { type: 'string' };
  const { values } = parseArgs({ args, options: {
    input: option, 'public-key-file': option, 'bridge-package': option, 'bot-repository': option,
    ...(sign ? { 'private-key-file': option, out: option } : {}),
  } });
  const body = json(readBounded(values.input, 65536));
  const publicKey = readBounded(values['public-key-file'], 4096).toString('utf8').trim();
  const trust = { publicKey, verify: verifyEd25519, now: Date.now() };
  if (body.product === 'bridge' && !values['bot-repository']) {
    const bytes = readBounded(values['bridge-package'], 64 * 1024 * 1024);
    const pkg = bridgeMetadata(bytes);
    if (pkg.version !== body.version || pkg.engines?.dsh !== BRIDGE_RELEASE_DSH || pkg.engines.dsh !== body.compatibility?.dsh
      || bytes.length !== body.sizeBytes || createHash('sha256').update(bytes).digest('hex') !== body.sha256) {
      throw new Error('Bridge artifact mismatch');
    }
    trust.dsh = BRIDGE_RELEASE_DSH;
  } else if (body.product === 'bot-runtime' && !values['bridge-package']) {
    trust.botRepositories = [values['bot-repository']];
  } else throw new Error('Invalid product or policy');
  if (body.v !== RELEASE_MANIFEST_VERSION || !isReleaseReferenceAllowed(body.product, body.version, body.reference, body.sha256, trust.botRepositories)
    || body.issuedAt > trust.now || body.expiresAt <= trust.now) throw new Error('Invalid release reference or time');
  let signed = body;
  if (sign) {
    const encoded = readBounded(values['private-key-file'], 4096).toString('utf8').trim();
    const privateKey = Buffer.from(encoded, 'base64url');
    if (privateKey.toString('base64url') !== encoded) throw new Error('Invalid private key encoding');
    signed = await signReleaseManifest({ publicKey: Buffer.from(publicKey, 'base64url'), privateKey }, body);
  }
  const checked = verifyReleaseManifest(signed, { ...trust, now: Date.now() });
  if (!checked) throw new Error('Invalid release manifest or key');
  if (sign) writeFileSync(values.out, platformCanonicalJson(checked) + '\n', { flag: 'wx' });
  return checked;
}

if (import.meta.main) {
  try {
    const { product, version, target } = await runReleaseManifest(process.argv.slice(2));
    console.log(JSON.stringify({ product, version, target, verified: true }));
  } catch {
    // Input errors can contain fragments of secrets, paths or command arguments.
    console.error('Release verification failed. Check command options, keys, artifact, trust policy and manifest.');
    process.exitCode = 1;
  }
}
