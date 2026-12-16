#!/usr/bin/env node
// P8 只读初始化预览演示：在系统临时目录合成 Mac 与 Windows 两份样本，生成具名配方并预览。
// 不执行任何进程、不访问网络、不读取个人目录；结束时删除临时目录。
// 演示使用未签名的投递对象。生产路径由 Gateway 签名，Bridge 先用 verifyEnvironmentSetupDelivery 校验再预览。
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import {
  SETUP_RISKS, buildSetupRecipe, environmentDigest, setupPreviewBlocked, setupRecipeDigest,
} from '../../packages/mobile-protocol/lib/index.js';
import { environmentRepoKey, environmentRootIdentity } from '../../packages/dsh-mobile-bridge/src/environment-probe.ts';
import { parseSetupMapping, previewSetup } from '../../packages/dsh-mobile-bridge/src/environment-setup-preview.ts';

const remote = 'https://example.invalid/team/demo.git';
const sha = data => createHash('sha256').update(data).digest('hex');
const hex = c => c.repeat(32);
const NOW = 1_765_000_000_000;

const STEP = { precheck: '预检', tools: '工具', repository: '仓库', runtime: '独立运行环境', dependencies: '依赖', workspace: '工作区注册', selfcheck: '自检' };
const STATUS = { present: '已就绪', absent: '待创建', blocked: '阻断', manual: '人工', unknown: '未知', 'not-applicable': '不适用' };
const SOURCE = { host: '本机', staged: '暂存', existing: '已有', new: '新建' };
const ACCESS = { read: '只读', create: '创建', modify: '修改' };
const ROLLBACK = { none: '无', 'remove-created': '仅删本次创建', manual: '人工' };
const DISK = { sufficient: '充足', insufficient: '不足', unknown: '未知' };
const mib = b => `${Math.round(b / 1048576)} MiB`;

async function sample(home, name, kind) {
  const base = join(home, name), volume = join(base, 'external disk'), tools = join(base, 'host tools'), py = join(base, 'host python'), stage = join(base, 'staged');
  for (const dir of [volume, tools, py, stage]) await mkdir(dir, { recursive: true });
  const exe = n => kind.platform === 'win32' ? `${n}.exe` : n;
  async function pin(dir, file, version) {
    const content = `synthetic ${file} ${version}`, path = join(dir, file);
    await writeFile(path, content, { mode: 0o755 });
    return { path, sha256: sha(content), version };
  }
  const repoKey = environmentRepoKey(remote);
  const mapping = parseSetupMapping({
    roots: { ext: { path: volume, identity: await environmentRootIdentity(volume) } },
    setup: {
      repositories: { [repoKey]: { remote, sizeHintBytes: 768 * 1048576 } },
      interpreters: [{ ...await pin(py, `python-${kind.python}`, kind.python), arch: kind.pythonArch }],
      tools: { git: await pin(tools, exe('git'), '2.47.1'), uv: kind.stagedUv ? { stage: await pin(stage, exe('uv'), '0.5.11') } : await pin(tools, exe('uv'), '0.5.11'), task: await pin(tools, exe('task'), '3.40.1') },
    },
  });
  if (!mapping) throw new Error('synthetic mapping rejected');
  const config = {
    environmentRevision: 1,
    template: { templateId: 'et_' + hex('b'), revision: 1, projectId: 'demo', versionFamily: '5.3.x', platforms: ['darwin', 'win32'],
      requirements: { inspect: ['git'], test: ['python', 'uv', 'task', 'privateDependencies'], deliver: [] } },
    host: { hostId: 'h_' + hex('a'), revision: 1, platform: kind.platform, arch: kind.arch, roots: [{ ref: 'ext' }], worktreeRootRef: 'ext', maxParallel: 2, maxWriters: 1 },
    instance: { instanceId: 'ei_' + hex('c'), revision: 1, hostId: 'h_' + hex('a'), projectId: 'demo', workspaceId: 'ws-demo', repoKey, rootRef: 'ext',
      templateId: 'et_' + hex('b'), runtime: 'native', preferred: true, branch: 'develop/5.3.0' },
  };
  const request = { recipeId: kind.recipeId, scope: 'test', target: { relativePath: 'projects/demo' } };
  const recipe = buildSetupRecipe(config, request);
  if (!recipe) throw new Error('recipe does not fit the synthetic configuration');
  const configDigest = environmentDigest(config);
  const delivery = { phase: 'preview', runId: 'es_' + hex('d'), deliverySeq: 1, accountId: 'acc_' + 'A'.repeat(22), hostEpoch: 1, grantEpoch: 1, policyRevision: 1,
    issuedAt: NOW, expiresAt: NOW + 60_000, config, configDigest, request, recipe,
    recipeDigest: setupRecipeDigest({ request, recipe, configDigest, environmentRevision: config.environmentRevision }) };
  const ctx = {
    mapping, platform: kind.platform, arch: kind.arch, now: () => NOW, executor: 'enabled',
    workspaces: { pathFor: () => undefined, ...(kind.register ? { register: async () => { throw new Error('preview never registers'); } } : {}) },
    occupancy: { acquire: async () => ({ state: 'unknown' }), peek: async () => 'free' },
    freeBytes: async () => 64n * 1024n ** 3n,
  };
  return { volume, recipe, delivery, ctx, target: join(volume, 'projects', 'demo') };
}

async function snapshot(root) {
  const out = [];
  async function visit(path) {
    const s = await lstat(path, { bigint: true });
    out.push([relative(root, path), s.mode, s.size, s.mtimeNs, s.ctimeNs, s.ino].map(String).join(' '));
    if (s.isDirectory()) for (const name of (await readdir(path)).sort()) await visit(join(path, name));
  }
  await visit(root);
  return out.join('\n');
}

function table(rows) {
  const width = s => [...String(s)].reduce((n, c) => n + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(c) ? 2 : 1), 0);
  const cols = rows[0].map((_, i) => Math.max(...rows.map(r => width(r[i]))));
  const line = r => '| ' + r.map((c, i) => String(c) + ' '.repeat(cols[i] - width(c))).join(' | ') + ' |';
  return [line(rows[0]), '|' + cols.map(n => '-'.repeat(n + 2)).join('|') + '|', ...rows.slice(1).map(line)].join('\n');
}

function print(title, recipe, preview) {
  const byId = Object.fromEntries(preview.steps.map(s => [s.stepId, s]));
  console.log(`\n## ${title}\n配方：${recipe.recipeId}（修订 ${recipe.recipeRevision}，${recipe.platform}/${recipe.arch}，${recipe.manager}，Python ${recipe.python.version} ${recipe.python.arch}，范围 ${recipe.scope}）`);
  const rows = [['步骤', '预览', '来源', '版本', '配方来源', '资源', '磁盘影响', '前提', '本机人工', '回退']];
  for (const s of recipe.steps) {
    const p = byId[s.stepId];
    rows.push([
      `${s.seq}.${STEP[s.stepId]}`, STATUS[p.status] + (p.reason ? `(${p.reason})` : ''), SOURCE[p.source] ?? '-', p.version ?? '-',
      s.sources.map(x => [x.kind, x.name, x.version, x.arch].filter(Boolean).join(':')).join(', ') || '-',
      s.resources.map(r => `${r.ref}:${r.path || '/'} ${ACCESS[r.access]}${r.shared ? '(共享)' : ''}`).join(', '),
      s.diskImpact.estimate === 'bounded' ? `≤${mib(s.diskImpact.bytes)}` : s.diskImpact.estimate === 'unknown' ? '未知' : '无',
      s.prerequisites.map(x => STEP[x]).join(',') || '-', (p.manual ?? []).join(',') || '-', ROLLBACK[s.rollback],
    ]);
  }
  console.log(table(rows));
  console.log(`配方人工项（视本机情况出现）：${recipe.manual.join('、')}`);
  console.log(`不适用项：${recipe.notApplicable.map(x => STEP[x]).join('、') || '无'}`);
  console.log(`回退边界：${recipe.rollbackBoundary.join('、')}`);
  console.log(`风险：${preview.risks.map(r => `${r}${SETUP_RISKS[r].blocks ? '［阻断］' : SETUP_RISKS[r].ack ? '［需确认］' : ''}`).join('、')}`);
  console.log(`磁盘：${DISK[preview.disk]}；执行器：${preview.executor === 'enabled' ? '启用' : '关闭'}；可批准：${setupPreviewBlocked(preview) ? '否' : '是'}`);
  console.log(`事实摘要：${preview.factsDigest}`);
}

const home = await realpath(await mkdtemp(join(tmpdir(), 'cetus-setup-preview-')));
try {
  const mac = await sample(home, 'mac', { platform: 'darwin', arch: 'arm64', recipeId: 'uv-python311-darwin', python: '3.11.9', pythonArch: 'arm64', register: true });
  const win = await sample(home, 'win', { platform: 'win32', arch: 'x64', recipeId: 'uv-python311-win32', python: '3.11.9', pythonArch: 'x64', register: false, stagedUv: true });
  const before = await snapshot(home);
  console.log('# P8 初始化预览演示（合成样本；Windows 样本以 posix 路径模拟，未验证 Windows 真实文件语义）');
  const results = [];
  for (const [title, s] of [['Mac 样本（darwin/arm64）', mac], ['Windows 样本（win32/x64，模拟）', win]]) {
    const { preview, local } = await previewSetup(s.delivery, s.ctx);
    print(title, s.recipe, preview);
    console.log(`预览摘要：${local.previewDigest}`);
    results.push(preview);
  }
  const same = before === await snapshot(home);
  const leaked = results.some(p => JSON.stringify(p).includes(home) || JSON.stringify(p).includes('example.invalid'));
  console.log(`\n预览前后文件树快照一致：${same ? '是' : '否'}`);
  console.log(`预览输出含本地路径或远端明文：${leaked ? '是' : '否'}`);

  // 演示：目标目录已有本人数据时，预览阻断且不触碰该目录。
  await mkdir(mac.target, { recursive: true });
  await writeFile(join(mac.target, 'notes.txt'), 'owner data');
  const blockedBefore = await snapshot(home);
  const { preview } = await previewSetup(mac.delivery, mac.ctx);
  const repo = preview.steps.find(s => s.stepId === 'repository');
  console.log(`\n## 非空目标目录（Mac 样本）\n仓库步骤：${STATUS[repo.status]}(${repo.reason})；可批准：${setupPreviewBlocked(preview) ? '否' : '是'}；阻断风险：${preview.risks.filter(r => SETUP_RISKS[r].blocks).join('、')}`);
  const finalSame = blockedBefore === await snapshot(home);
  console.log(`\n预览前后文件树快照一致：${finalSame ? '是' : '否'}`);
  if (!same || !finalSame || leaked) process.exitCode = 1;
} finally {
  await rm(home, { recursive: true, force: true });
}
