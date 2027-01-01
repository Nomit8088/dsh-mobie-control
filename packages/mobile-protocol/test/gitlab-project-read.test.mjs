import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBotGitLabConnectionRequest as request, parseBotGitLabConnectionResponse as response } from '../lib/index.js';

test('GitLab 只读项目需独立绑定数字标识、完整路径和原修订，撤销用显式空值', () => {
  const instanceId = 'e'.repeat(32);
  const scope = { projectId: 51, path: 'team/repo', bugLabel: '缺陷' };
  const set = { action: 'set_project_scope', instanceId, revision: 4, scope };
  const get = { action: 'get_project_scope', instanceId };
  assert.deepEqual(request(get), get);
  for (const value of [set, { ...set, scope: null }]) {
    assert.deepEqual(request(value), value);
    assert.deepEqual(response(value), value);
    assert.deepEqual(response({ ...value, action: get.action })?.scope, value.scope);
  }
  for (const extra of [{ path: '..' }, { path: 'a/../c' }, { path: 'team/repo?x=1' }, { projectId: 0 },
    { bugLabel: 'Any' }, { bugLabel: 'None' }, { bugLabel: 'bug,feature' }, { token: 'untrusted' }]) {
    const bad = { ...set, scope: { ...scope, ...extra } };
    assert.equal(request(bad), null);
    assert.equal(response(bad), null);
  }
  assert.equal(request({ ...get, scope }), null);
  assert.equal(request({ ...set, revision: undefined }), null);
  assert.equal(request({ action: 'connect', baseUrl: 'https://example.org', accessToken: 'fake', scope }), null);
});
