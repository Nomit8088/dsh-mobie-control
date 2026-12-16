import test from 'node:test';
import assert from 'node:assert/strict';
import * as p from '../lib/index.js';

const hex = c => c.repeat(32);
function config(platform, overrides = {}) {
  const hostId = 'h_' + hex('a'), templateId = 'et_' + hex('b'), instanceId = 'ei_' + hex('c');
  const v4 = overrides.v4;
  const template = { templateId, revision: 1, projectId: v4 ? 'kingeye-v4' : 'kingeye-v5', versionFamily: v4 ? '4.5.x' : '5.3.x', platforms: ['darwin', 'win32'],
    requirements: { inspect: ['git', 'repoIdentity', 'versionMatch'], test: ['python', v4 ? 'poetry' : 'uv', 'task', 'privateDependencies', 'testDb'], deliver: ['glab', 'gitlabAuth', 'suiteEvidence'] } };
  const host = { hostId, revision: 1, platform, arch: platform === 'darwin' ? 'arm64' : 'x64', roots: [{ ref: 'ext' }], worktreeRootRef: 'ext', maxParallel: 2, maxWriters: 1 };
  const instance = { instanceId, revision: 1, hostId, projectId: template.projectId, workspaceId: 'ws1', repoKey: 'd'.repeat(64), rootRef: 'ext', templateId,
    runtime: v4 && platform === 'darwin' ? 'native-rosetta' : 'native', preferred: true, branch: v4 ? 'release/4.5.x' : 'develop/5.3.0' };
  return { template, host, instance, environmentRevision: 3 };
}
const request = (recipeId, scope = 'test') => ({ recipeId, scope, target: { relativePath: 'projects/kingeye' } });

test('named Mac and Windows recipes derive deterministic plans with sources, resources, manual steps and rollback boundary', () => {
  for (const [platform, recipeId, v4] of [['darwin', 'uv-python311-darwin'], ['win32', 'uv-python311-win32'], ['darwin', 'poetry-python36-darwin-rosetta', true], ['win32', 'poetry-python36-win32', true]]) {
    const c = config(platform, { v4 });
    const plan = p.buildSetupRecipe(c, request(recipeId));
    assert.ok(plan, recipeId);
    assert.deepEqual(plan, p.buildSetupRecipe(structuredClone(c), request(recipeId)));
    assert.deepEqual(plan.steps.map(s => s.stepId), p.SETUP_STEP_IDS);
    assert.deepEqual(plan.notApplicable, []);
    assert.ok(plan.manual.includes('local-mapping') && plan.manual.includes('private-index') && plan.manual.includes('test-services'));
    assert.ok(plan.rollbackBoundary.includes('existing-untouched'));
    assert.equal(plan.steps.find(s => s.stepId === 'repository').resources[0].access, 'create');
    assert.equal(plan.risks.includes('rosetta-runtime'), recipeId.includes('rosetta'));
    const text = JSON.stringify(plan);
    assert.doesNotMatch(text, /\/Users|[A-Z]:\\|https?:|ssh:|token|password/i);
  }
});

test('recipes refuse mismatched platform, arch, runtime, manager and unsafe targets', () => {
  assert.equal(p.buildSetupRecipe(config('darwin'), request('uv-python311-win32')), null);
  assert.equal(p.buildSetupRecipe(config('darwin', { v4: true }), request('uv-python311-darwin')), null, 'poetry template');
  const intel = config('darwin', { v4: true }); intel.host.arch = 'x64';
  assert.equal(p.buildSetupRecipe(intel, request('poetry-python36-darwin-rosetta')), null);
  const container = config('darwin'); container.instance.runtime = 'container';
  assert.equal(p.buildSetupRecipe(container, request('uv-python311-darwin')), null);
  for (const relativePath of ['../x', '/abs', 'C:/x', 'a\\b', '.git', 'a/.git', '.cetus-setup', 'a/./b', 'con', 'a/b/c/d/e', '', 'x.', 'a//b', '$HOME'])
    assert.equal(p.buildSetupRecipe(config('darwin'), { ...request('uv-python311-darwin'), target: { relativePath } }), null, relativePath);
});

test('source-only instance yields an inspect plan with explicit not-applicable steps', () => {
  const c = config('win32'); c.instance.runtime = 'none';
  assert.equal(p.buildSetupRecipe(c, request('uv-python311-win32')), null);
  const plan = p.buildSetupRecipe(c, request('uv-python311-win32', 'inspect'));
  assert.deepEqual(plan.notApplicable, ['runtime', 'dependencies']);
  assert.deepEqual(plan.tools, ['git']);
  assert.ok(plan.steps.filter(s => !s.applicable).every(s => s.notApplicable === 'source-only'));
});

test('request validation rejects scripts, commands and free-form fields', () => {
  const prepare = { operationId: 'op_' + hex('e'), instanceId: 'ei_' + hex('c'), expectedRevision: 3, ...request('uv-python311-darwin') };
  assert.ok(p.parseEnvironmentSetupRequest('prepare', prepare));
  for (const extra of [{ script: 'rm -rf /' }, { command: 'curl' }, { recipeId: 'custom' }, { scope: 'deliver' }, { target: { relativePath: 'x', path: '/tmp' } }])
    assert.equal(p.parseEnvironmentSetupRequest('prepare', { ...prepare, ...extra }), null);
  const apply = { operationId: 'op_' + hex('e'), runId: 'es_' + hex('f'), recipeDigest: 'a'.repeat(64), previewDigest: 'b'.repeat(64), acknowledgements: ['network-access'], ttlMs: 600000 };
  assert.ok(p.parseEnvironmentSetupRequest('apply', apply));
  for (const ttlMs of [0, 59999, p.SETUP_APPROVAL_MAX_TTL + 1]) assert.equal(p.parseEnvironmentSetupRequest('apply', { ...apply, ttlMs }), null);
  assert.equal(p.parseEnvironmentSetupRequest('apply', { ...apply, acknowledgements: ['network-access', 'network-access'] }), null);
});

test('preview digest ignores observation time but not facts', () => {
  const preview = { runId: 'es_' + hex('f'), recipeDigest: 'a'.repeat(64), observedAt: 1, risks: [], disk: 'sufficient', executor: 'enabled', factsDigest: 'c'.repeat(64),
    steps: p.SETUP_STEP_IDS.map(stepId => ({ stepId, status: 'absent' })) };
  assert.ok(p.isSetupPreview(preview));
  assert.equal(p.setupPreviewDigest(preview), p.setupPreviewDigest({ ...preview, observedAt: 99 }));
  assert.notEqual(p.setupPreviewDigest(preview), p.setupPreviewDigest({ ...preview, factsDigest: 'd'.repeat(64) }));
  assert.equal(p.setupPreviewBlocked(preview), false);
  assert.notEqual(p.setupPreviewDigest(preview), p.setupPreviewDigest({ ...preview, executor: 'disabled' }));
  assert.equal(p.setupPreviewBlocked({ ...preview, risks: ['target-not-empty'] }), true);
  assert.equal(p.isSetupPreview({ ...preview, steps: preview.steps.slice().reverse() }), false);
  assert.equal(p.isSetupPreview({ ...preview, path: '/Users/x' }), false);
});

test('setup purpose is a separate DSH signing purpose', () => {
  assert.equal(p.trustDomainOf('host-environment-setup'), 'dsh');
  assert.notEqual(p.ENVIRONMENT_SETUP_PURPOSE, 'host-environment-config');
});

test('only an exact signed evidence shape and a separate explicit owner confirmation are accepted', () => {
  const binding = { operationId: 'op_' + hex('1'), runId: 'es_' + hex('2'), hostId: 'h_' + hex('3'), instanceId: 'ei_' + hex('4'),
    evidenceId: 'a'.repeat(64), revision: 'b'.repeat(64) };
  const evidence = { ...binding, recipeDigest: 'c'.repeat(64), approvalId: 'ea_' + hex('5'), journalSeq: 1, lockGeneration: 0,
    sealedAt: 1, conclusion: 'stopped-verified' };
  const attest = { ...binding, confirmed: true };
  for (const [method, input] of Object.entries({ evidence, attest })) {
    const parse = value => p.parseEnvironmentSetupRequest(method, value);
    assert.ok(parse(input));
    for (const key of Object.keys(input)) {
      const copy = { ...input }; delete copy[key]; assert.equal(parse(copy), null, key);
    }
    for (const extra of [{ owner: true }, { path: '/tmp' }, { token: 'redacted' }, { revision: '0' }, { evidenceId: 'F'.repeat(64) },
      { confirmed: false }, { journalSeq: 0 }, { lockGeneration: -1 }, { conclusion: 'unknown' }]) assert.equal(parse({ ...input, ...extra }), null);
  }
});
