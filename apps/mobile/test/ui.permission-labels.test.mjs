/**
 * Permission-preset localization contract.
 *
 * Mirrors the desktop rule from `@deepseek-ai/dsh-client-ui-permission-presets`
 * (PRESET_LABEL_KEYS + displayPermissionPreset + displayPresetName): localized
 * labels win only while the Host name is the machine value or DSH's stock
 * English name; anything the Host genuinely renamed is displayed as sent.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILT_IN_PERMISSION_PRESET_IDS,
  displayPresetName,
  permissionPresetBadge,
  permissionPresetConfirmation,
  permissionPresetDescription,
  permissionPresetGlyph,
  permissionPresetLabel,
  permissionPresetRows,
} from '../src/ui/codex/permission-labels.ts';

test('built-in ids show the desktop zh labels when the host name carries no own content', () => {
  // Host name empty/missing, name equal to the machine value, or name equal to
  // DSH's stock English label: all three are "not customised".
  assert.equal(permissionPresetLabel('read-only'), '仅可查看');
  assert.equal(permissionPresetLabel('read-only', '   '), '仅可查看');
  assert.equal(permissionPresetLabel('read-only', 'read-only'), '仅可查看');
  assert.equal(permissionPresetLabel('read-only', 'Read Only'), '仅可查看');

  assert.equal(permissionPresetLabel('workspace-write'), '工作区内修改');
  assert.equal(permissionPresetLabel('workspace-write', 'workspace-write'), '工作区内修改');
  assert.equal(permissionPresetLabel('workspace-write', 'Workspace Write'), '工作区内修改');

  assert.equal(permissionPresetLabel('danger-full-access'), '完全权限');
  assert.equal(permissionPresetLabel('danger-full-access', 'danger-full-access'), '完全权限');
  assert.equal(permissionPresetLabel('danger-full-access', 'Full access'), '完全权限');

  assert.equal(permissionPresetLabel('auto'), '自动审查');
});

test('host-customized names always win over the local mapping', () => {
  assert.equal(permissionPresetLabel('workspace-write', '安全编辑'), '安全编辑');
  assert.equal(permissionPresetLabel('danger-full-access', 'no-sandbox'), 'No Sandbox');
  assert.equal(permissionPresetLabel('read-only', 'ReadOnly v2'), 'ReadOnly v2');
});

test('unknown ids fall back to Title Case, never to blank', () => {
  assert.equal(permissionPresetLabel('custom-strict'), 'Custom Strict');
  assert.equal(permissionPresetLabel('audited-approval'), 'Audited Approval');
  // Non-kebab names are returned unchanged, exactly like the desktop helper.
  assert.equal(permissionPresetLabel('MixedCase'), 'MixedCase');
  assert.equal(permissionPresetLabel(''), '未提供');
});

test('displayPresetName matches the desktop converter', () => {
  assert.equal(displayPresetName('workspace-write'), 'Workspace Write');
  assert.equal(displayPresetName('a-b-c1'), 'A B C1');
  assert.equal(displayPresetName('Full access'), 'Full access');
  assert.equal(displayPresetName('工作区'), '工作区');
  assert.equal(displayPresetName(''), '');
});

test('only the experimental auto preset carries a badge', () => {
  assert.equal(permissionPresetBadge('auto'), 'EXP');
  assert.equal(permissionPresetBadge('read-only'), undefined);
  assert.equal(permissionPresetBadge('workspace-write'), undefined);
  assert.equal(permissionPresetBadge('danger-full-access'), undefined);
  assert.equal(permissionPresetBadge('something-else'), undefined);
});

test('glyphs map one per built-in preset and are absent for unknown ids', () => {
  assert.equal(permissionPresetGlyph('read-only'), 'shield-check');
  assert.equal(permissionPresetGlyph('workspace-write'), 'shield-edit');
  assert.equal(permissionPresetGlyph('danger-full-access'), 'shield-alert');
  assert.equal(permissionPresetGlyph('auto'), 'auto');
  assert.equal(permissionPresetGlyph('custom'), undefined);
});

test('built-in descriptions are localized and drop DSH stock English copy', () => {
  assert.equal(
    permissionPresetDescription('workspace-write',
      'Write inside the workspace and permitted temporary directories; wider retries require approval.'),
    permissionPresetDescription('workspace-write'));
  const full = permissionPresetDescription('danger-full-access', 'Full file access without approval prompts.');
  assert.equal(full, permissionPresetDescription('danger-full-access'));
  // The risk wording stays accurate: never-ask means approvals are refused,
  // not silently granted.
  assert.match(full ?? '', /直接拒绝/);
  assert.doesNotMatch(full ?? '', /自动允许/);
});

test('a genuinely custom host description is appended, unknown ids keep host copy only', () => {
  assert.equal(permissionPresetDescription('read-only', '只允许查看仓库内容'),
    `${permissionPresetDescription('read-only')}（电脑端说明：只允许查看仓库内容）`);
  assert.equal(permissionPresetDescription('company-audit', '主机侧自定义说明'), '主机侧自定义说明');
  assert.equal(permissionPresetDescription('company-audit'), undefined);
});

test('rows follow the fixed three-preset order, then extra host options in host order', () => {
  assert.deepEqual([...BUILT_IN_PERMISSION_PRESET_IDS], ['read-only', 'workspace-write', 'danger-full-access']);
  const catalog = [
    { id: 'workspace-write', label: 'workspace-write', description: 'Write inside the workspace and permitted temporary directories; wider retries require approval.' },
    { id: 'danger-full-access', label: 'danger-full-access' },
    { id: 'read-only', label: 'Read Only' },
    { id: 'auto', label: 'auto' },
    { id: 'company-audit', label: 'company audit' },
  ];
  const rows = permissionPresetRows(catalog);
  assert.deepEqual(rows.map((row) => row.id), ['read-only', 'workspace-write', 'danger-full-access', 'auto', 'company-audit']);
  assert.deepEqual(rows.map((row) => row.label), ['仅可查看', '工作区内修改', '完全权限', '自动审查', 'company audit']);
  // 'company audit' is not kebab-case, so the desktop converter leaves it as sent.
  assert.equal(rows[4]?.label, 'company audit');
  assert.equal(rows[3]?.badge, 'EXP');
  assert.equal(rows[3]?.description, permissionPresetDescription('auto'));
  assert.equal(rows[4]?.glyph, undefined);
});

test('rows fall back to the three shipped presets when the host catalog is missing', () => {
  for (const missing of [undefined, null, []]) {
    const rows = permissionPresetRows(missing);
    assert.deepEqual(rows.map((row) => row.id), ['read-only', 'workspace-write', 'danger-full-access']);
    assert.deepEqual(rows.map((row) => row.label), ['仅可查看', '工作区内修改', '完全权限']);
  }
});

test('a host catalog stays authoritative: built-ins it dropped are never invented', () => {
  const rows = permissionPresetRows([
    { id: 'danger-full-access', label: 'danger-full-access' },
    { id: 'custom', label: 'custom' },
  ]);
  assert.deepEqual(rows.map((row) => row.id), ['danger-full-access', 'custom']);
  assert.deepEqual(rows.map((row) => row.label), ['完全权限', 'Custom']);
});

test('risk presets keep an explicit gate and the safe presets confirm in plain zh', () => {
  const danger = permissionPresetConfirmation('danger-full-access');
  assert.equal(danger.title, '确认启用完全权限？');
  assert.match(danger.message, /直接拒绝/);
  // never-ask must never be phrased as "everything is auto-approved".
  assert.doesNotMatch(danger.message, /无需审批|自动通过所有/);
  assert.equal(danger.confirmLabel, '启用完全权限');
  assert.equal(danger.cancelLabel, '取消');
  assert.equal(danger.danger, true);

  const auto = permissionPresetConfirmation('auto');
  assert.match(auto.title, /自动审查/);
  assert.match(auto.title, /实验/);
  assert.equal(auto.danger, true);

  const safe = permissionPresetConfirmation('read-only', '仅可查看');
  assert.equal(safe.title, '切换到「仅可查看」？');
  assert.equal(safe.message, permissionPresetDescription('read-only'));
  assert.equal(safe.confirmLabel, '确认切换');
  assert.equal(safe.danger, false);
});
