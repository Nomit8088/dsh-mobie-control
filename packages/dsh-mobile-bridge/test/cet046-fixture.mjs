import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { knowledgeHostLeaseMethod, platformCanonicalJson } from '@dsh-mobile/protocol';
import { Bridge } from '../src/bridge.ts';
import { sha256Hex } from '../src/platform-http.ts';

export function repository(t, { accountId = `acc_${'A'.repeat(22)}`, nodeId = `bn_${'b'.repeat(32)}`,
  hostId = `h_${'1'.repeat(32)}`, grantEpoch = 8 } = {}) {
  const dataDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cet046-host-')));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const bare = join(dataDir, 'origin.git'), root = join(dataDir, 'checkout');
  const remoteUrl = pathToFileURL(bare).href;
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.hooksPath=/dev/null', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8',
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_ALLOW_PROTOCOL: 'file' } });
  git(dataDir, 'init', '-q', '--bare', '-b', 'main', bare);
  git(dataDir, 'init', '-q', '-b', 'main', root);
  git(root, 'remote', 'add', 'origin', remoteUrl);
  mkdirSync(join(root, 'Notes'));
  const ref = 'Notes/日记 1.md';
  writeFileSync(join(root, ref), 'first\n');
  git(root, 'add', '--', ref);
  git(root, 'commit', '-qm', 'first');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'baseline');
  git(root, 'push', '-q', 'origin', 'main');
  const baseVersion = git(root, 'rev-parse', 'HEAD').trim();
  const owner = { accountId, nodeId, hostId, grantEpoch };
  const library = { botId: 'bot', spaceId: 'space', libraryId: 'vault', branch: 'main', notesSubdir: 'Notes' };
  const repo = { ...owner, ...library, root, remoteUrl, allowPull: true, allowWrite: true };
  const target = { ...library, accountId, remoteHash: sha256Hex(remoteUrl) };
  const note = { ...target, operationId: 'preview1', ref, text: '第二行\r\n', baseVersion };
  const bridge = (repositories = [repo]) => new Bridge({ sessionController: {} }, { dataDir, knowledgeRepositories: repositories });
  const instance = bridge();
  const call = async (args, override = {}, current = instance) => {
    const result = await current.handleBotDshRequest({ ...owner, configScope: 'paired', authorize() {}, trustedNow: Date.now,
      knowledgeScope: sha256Hex(platformCanonicalJson(args)),
      configLease: { payload: { botId: 'bot', route: 'ordinary', allowedMethods: [knowledgeHostLeaseMethod(args.action)] } },
      ...override }, { id: 'request', method: 'knowledge/host', args });
    return result.value;
  };
  return { dataDir, bare, root, git, ref, repo, target, note, baseVersion, bridge, call };
}
