/** Goal service preview: durable nested projection and live activation are simulated separately. */
export const GOAL_CSS = `
.goal-bar{display:flex;align-items:center;flex-shrink:0;min-height:44px;min-width:0;margin:6px 12px 0;border:1px solid var(--border);border-radius:12px;background:var(--bgSection);overflow:hidden}
.goal-open{display:flex;align-items:center;gap:8px;flex:1;min-width:0;min-height:44px;padding:5px 10px;border:0;background:transparent;text-align:left}.goal-open:active,.goal-toggle:active{background:var(--bgRow)}
.goal-copy{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}.goal-status{font-size:11px;color:var(--textTertiary);line-height:15px}.goal-objective-short{font-size:13px;line-height:18px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}.goal-glyph{display:flex;align-items:center;justify-content:center;color:var(--textSecondary);flex-shrink:0}
.goal-toggle{display:flex;align-items:center;justify-content:center;width:44px;min-height:44px;flex:none;padding:0;border:0;border-left:1px solid var(--hairline);background:transparent;color:var(--textSecondary)!important}
.goal-sheet{display:flex;flex-direction:column;max-height:86%;overflow:hidden!important;padding-bottom:24px!important}.goal-sheet>.grabber,.goal-sheet>.sheet-head{flex-shrink:0}.goal-sheet .sheet-head{align-items:center;gap:8px}.goal-sheet .sheet-head h2{flex:1;min-width:0}
.goal-content{min-height:0;overflow:auto;overscroll-behavior:contain;padding:0 20px 4px;display:flex;flex-direction:column;gap:16px;scrollbar-width:thin}
.goal-detail-objective{font-size:15px;line-height:24px;white-space:pre-wrap;overflow-wrap:anywhere;margin:0;user-select:text}.goal-facts{margin:0;display:flex;flex-direction:column;gap:8px;color:var(--textSecondary);font-size:13px;line-height:21px}.goal-facts>div{display:flex;gap:16px;justify-content:space-between;min-width:0}.goal-facts dt{flex-shrink:0;color:var(--textTertiary)}.goal-facts dd{margin:0;text-align:right;overflow-wrap:anywhere;min-width:0}
.goal-note,.goal-error{margin:0;font-size:13px;line-height:21px;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--textSecondary)}.goal-error{color:var(--danger)}
.goal-form{display:flex;flex-direction:column;gap:8px}.goal-form label{font-size:12px;line-height:19px;color:var(--textSecondary)}.goal-form textarea,.goal-form input{width:100%;min-width:0;border:1px solid var(--borderStrong);border-radius:12px;background:var(--bg);color:var(--text);font:inherit;font-size:15px;line-height:23px;padding:10px 12px}.goal-form textarea{min-height:110px;max-height:220px;resize:vertical}.goal-form input{min-height:44px}
.goal-actions{display:flex;flex-wrap:wrap;gap:8px}.goal-button{min-height:44px;flex:1 1 120px;border:0;border-radius:14px;padding:10px 12px;background:var(--bgPill);color:var(--text)!important;font-size:13px;font-weight:600}.goal-button.primary{background:var(--text);color:var(--invert)!important}.goal-button.danger{background:var(--dangerSoft);color:var(--danger)!important}
.goal-clear{border-top:1px solid var(--hairline);padding-top:16px;display:flex;flex-direction:column;gap:12px}.goal-clear>button{width:100%}.goal-empty{font-size:13px;line-height:22px;color:var(--textSecondary);padding:12px 0}
`;

/** Serialized into each generated HTML document; no module-scoped captures. */
export function createGoalPreview({ escapeHtml, icon, render, notify }) {
  function fresh(scenario = {}) {
    return { scope: null, case: scenario.goalCase ?? "none", projection: undefined, activation: "unknown", server: undefined, serverActivation: "unknown", canRead: true, canWrite: true, legacy: false, draft: null, confirmClear: false, error: null, needsRefresh: false, writing: null, flight: null, writes: 0, conflictInjected: false, cleared: null };
  }
  function clone(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)); }
  function stateFor(s) {
    const g = s.goalPreview ?? (s.goalPreview = fresh());
    const scope = `${s.currentHost}:${s.route}`;
    if (g.scope === scope) return g;
    const scenario = g.case;
    Object.assign(g, fresh({ goalCase: scenario }), { scope });
    if (!s.route || s.route === "new" || scenario === "none") { g.projection = null; g.server = null; return g; }
    // This is the real durable goal projection shape. Activation comes from a separate live get.
    g.server = {
      goal: { id: `goal-${s.currentHost}-${s.route}`, revision: 2, objective: "完成移动端目标管理适配，并验证暂停、恢复、编辑与清除的完整流程。", phase: "active", maxGoalRounds: 8 },
      roundsStarted: 3, createdAt: 1793152800000, updatedAt: 1793156400000,
    };
    g.serverActivation = "armed";
    if (scenario === "disarmed") g.serverActivation = "disarmed";
    if (scenario === "paused" || scenario === "limit") { g.server.goal.phase = "paused"; g.serverActivation = "disarmed"; }
    if (scenario === "blocked") { g.server.goal.phase = "blocked"; g.server.goal.blockedReason = { code: "goal/needs-input", message: "缺少后续执行所需的信息，请补充目标后继续。" }; g.serverActivation = "disarmed"; }
    if (scenario === "complete") { g.server.goal.phase = "complete"; g.serverActivation = "disarmed"; }
    if (scenario === "limit") g.server.goal.maxGoalRounds = g.server.roundsStarted;
    if (scenario === "readonly") g.canWrite = false;
    if (scenario === "legacy") { g.canRead = false; g.canWrite = false; g.legacy = true; g.projection = { objective: "旧电脑投影中的目标摘要", phase: "active" }; return g; }
    if (scenario === "read-failure") { g.projection = undefined; g.error = "读取目标失败：模拟连接超时"; return g; }
    g.projection = clone(g.server);
    g.activation = scenario === "unknown" ? "unknown" : g.serverActivation;
    return g;
  }
  function online(s, g) { return s.state === "connected" && g.case !== "offline"; }
  function snapshot(g) { return g.projection?.goal ?? (g.legacy ? g.projection : null); }
  function hasRef(goal) { return typeof goal?.id === "string" && Number.isSafeInteger(goal.revision) && goal.revision > 0; }
  function canWrite(s, g) { return online(s, g) && g.canWrite && hasRef(snapshot(g)) && !g.writing && !g.needsRefresh; }
  function mode(g) {
    const goal = snapshot(g);
    if (!goal || !hasRef(goal)) return null;
    if (goal.phase === "active" && g.activation === "armed") return "pause";
    if (goal.phase === "active" && g.activation === "disarmed" || goal.phase === "paused" || goal.phase === "blocked") return "resume";
    return null;
  }
  function budget(g) { const goal = snapshot(g); return goal && Number.isSafeInteger(g.projection?.roundsStarted) && g.projection.roundsStarted < goal.maxGoalRounds; }
  function status(g) {
    const goal = snapshot(g);
    if (!goal) return g.projection === null ? "无目标" : "目标状态未知";
    if (goal.phase === "active") return g.activation === "armed" ? "进行中" : g.activation === "disarmed" ? "待恢复" : "进行中 · 执行状态未知";
    return ({ paused: "已暂停", blocked: "受阻", complete: "已完成" })[goal.phase] ?? "状态未知";
  }
  function glyph(name, size = 16) {
    const paths = { target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1"/>', pause: '<path d="M8 5v14M16 5v14"/>', resume: '<path d="m8 4 12 8-12 8Z"/>' };
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
  }
  function toggle(s, g, detail = false) {
    const action = mode(g);
    if (!action) return "";
    const label = g.writing === action ? action === "pause" ? "正在暂停…" : "正在恢复…" : action === "pause" ? "暂停目标" : "恢复目标";
    const disabled = !canWrite(s, g) || action === "resume" && !budget(g) || g.draft !== null;
    return `<button type="button" class="${detail ? "goal-button" : "goal-toggle"}" data-action="goal-${action}" aria-label="${label}"${disabled ? " disabled" : ""}>${g.writing === action ? '<i class="spinner" aria-hidden="true"></i>' : detail ? label : glyph(action)}</button>`;
  }
  function bar(s) {
    if (!s.route) return "";
    const g = stateFor(s), goal = snapshot(g);
    if (g.projection === null) return "";
    const objective = goal?.objective || "点击查看目标状态";
    return `<section class="goal-bar" aria-label="会话目标" data-goal-phase="${escapeHtml(goal?.phase ?? "unknown")}" data-goal-revision="${goal?.revision ?? ""}"><button type="button" class="goal-open" data-action="goal-open" aria-label="目标：${escapeHtml(objective)}，${status(g)}"><span class="goal-glyph">${glyph("target")}</span><span class="goal-copy"><span class="goal-status">${status(g)}</span><span class="goal-objective-short">${escapeHtml(objective)}</span></span>${icon("chevron", 12)}</button>${toggle(s, g)}</section>`;
  }
  function btn(label, name, variant = "", disabled = false) { return `<button type="button" class="goal-button ${variant}" data-action="${name}"${disabled ? " disabled" : ""}>${label}</button>`; }
  function stale(g) { const goal = snapshot(g); return g.draft && (!goal || g.draft.ref.id !== goal.id || g.draft.ref.revision !== goal.revision || g.needsRefresh); }
  function validDraft(g) {
    const d = g.draft;
    if (!d || !d.objective.trim() || d.objective.length > 32000 || !/^\d+$/.test(d.maxGoalRounds)) return false;
    const cap = Number(d.maxGoalRounds);
    return Number.isSafeInteger(cap) && cap >= 1;
  }
  function overlay(s) {
    if (s.overlay !== "goal" || !s.route) return "";
    const g = stateFor(s), goal = snapshot(g), editable = canWrite(s, g);
    const notice = !online(s, g) ? "电脑已断开连接" : !g.canWrite ? "电脑端未提供目标管理，当前仅可查看。" : g.activation === "unknown" && goal?.phase === "active" ? "执行状态未知，请刷新后操作。" : "";
    const facts = goal ? `<dl class="goal-facts"><div><dt>状态</dt><dd>${status(g)}</dd></div><div><dt>已开始轮数 / 上限</dt><dd>${Number.isSafeInteger(g.projection?.roundsStarted) ? g.projection.roundsStarted : "—"} / ${Number.isSafeInteger(goal.maxGoalRounds) ? goal.maxGoalRounds : "—"}</dd></div></dl>${goal.blockedReason?.message ? `<p class="goal-note">${escapeHtml(goal.blockedReason.message)}</p>` : ""}` : "";
    const fields = g.draft ? `<div class="goal-form"><label for="goal-objective-${escapeHtml(s.phoneId)}">目标内容</label><textarea id="goal-objective-${escapeHtml(s.phoneId)}" data-goal-objective aria-label="目标内容"${g.writing ? " disabled" : ""}>${escapeHtml(g.draft.objective)}</textarea><label for="goal-rounds-${escapeHtml(s.phoneId)}">自动继续轮数上限</label><input id="goal-rounds-${escapeHtml(s.phoneId)}" type="number" min="1" step="1" inputmode="numeric" data-goal-rounds aria-label="自动继续轮数上限" value="${escapeHtml(g.draft.maxGoalRounds)}"${g.writing ? " disabled" : ""}></div>${stale(g) ? '<p class="goal-error" role="alert">目标已在其他端更新。草稿已保留，请取消后重新编辑。</p>' : ""}<div class="goal-actions">${btn("取消编辑", "goal-edit-cancel", "", !!g.writing)}${btn(g.writing === "edit" ? "正在保存…" : "保存", "goal-edit-save", "primary", !editable || !validDraft(g) || !!stale(g))}</div>` : goal ? `<p class="goal-detail-objective">${escapeHtml(goal.objective)}</p><div class="goal-actions">${btn("编辑目标", "goal-edit", "", !editable)}${toggle(s, g, true)}</div>` : `<div class="goal-empty">${g.projection === null ? "当前没有目标" : "目标状态暂不可用"}</div>`;
    const clear = goal && !g.draft ? `<div class="goal-clear">${g.confirmClear ? `<p class="goal-note">清除目标后将停止自动继续，当前回合与会话记录保留。</p><div class="goal-actions">${btn("取消", "goal-clear-cancel", "", !!g.writing)}${btn(g.writing === "clear" ? "正在清除…" : "确认清除目标", "goal-clear-confirm", "danger", !editable)}</div>` : btn("清除目标", "goal-clear", "danger", !editable)}</div>` : "";
    const limit = goal && mode(g) === "resume" && !budget(g) ? '<p class="goal-note">已达到轮数上限，编辑上限后可恢复。</p>' : "";
    return `<div class="overlay"><button type="button" class="scrim" data-action="goal-close" aria-label="关闭目标详情"></button><section class="sheet goal-sheet" role="dialog" aria-modal="true" aria-label="目标详情" data-goal-writes="${g.writes}"><div class="grabber"></div><div class="sheet-head"><h2>目标详情</h2><button type="button" class="goal-toggle" data-action="goal-refresh" aria-label="刷新目标"${!online(s, g) || !g.canRead || g.writing ? " disabled" : ""}>${icon("refresh", 17)}</button><button type="button" class="icon-btn" data-action="goal-close" aria-label="关闭目标详情">${icon("close", 18)}</button></div><div class="goal-content">${notice ? `<p class="goal-note">${notice}</p>` : ""}${g.error ? `<p class="goal-error" role="alert">${escapeHtml(g.error)}</p>` : ""}${facts}${limit}${fields}${clear}</div></section></div>`;
  }
  function clearDraft(s) { const g = stateFor(s); g.draft = null; g.confirmClear = false; }
  function updateDraft(s, field, value) {
    const g = stateFor(s);
    if (!g.draft || g.writing) return false;
    if (field !== "objective" && field !== "maxGoalRounds") return false;
    g.draft[field] = String(value); return true;
  }
  function refresh(s, g) {
    if (!online(s, g) || !g.canRead || g.writing) return false;
    if (g.case === "read-failure") { g.error = "读取目标失败：模拟连接超时"; return true; }
    g.projection = clone(g.server); g.activation = g.serverActivation; g.needsRefresh = false; g.error = null;
    return true;
  }
  function mutate(s, g, kind, root) {
    const goal = snapshot(g);
    if (!canWrite(s, g) || kind === "resume" && (!budget(g) || mode(g) !== "resume") || kind === "pause" && mode(g) !== "pause") return false;
    if (kind === "edit" && (!g.draft || !validDraft(g) || stale(g))) return false;
    const ref = kind === "edit" ? { ...g.draft.ref } : { id: goal.id, revision: goal.revision };
    const draft = kind === "edit" ? { ...g.draft } : null;
    const scope = g.scope, token = {};
    g.flight = token; g.writing = kind; g.writes += 1; g.error = null;
    if (g.case === "conflict" && !g.conflictInjected) { g.server.goal.revision += 1; g.server.goal.objective = "电脑端已更新的目标：核对最新范围后继续。"; g.conflictInjected = true; }
    setTimeout(() => {
      if (s.goalPreview !== g || g.flight !== token || `${s.currentHost}:${s.route}` !== scope || !online(s, g) || !root.isConnected) return;
      if (g.case === "failure") {
        g.error = "目标操作失败：模拟连接超时";
      } else if (!g.server?.goal || g.server.goal.id !== ref.id || g.server.goal.revision !== ref.revision) {
        g.needsRefresh = true; g.error = "目标已更新，请刷新后重新编辑。";
      } else {
        g.server.goal.revision += 1; g.server.updatedAt += 1000;
        if (kind === "edit") { g.server.goal.objective = draft.objective.trim(); g.server.goal.maxGoalRounds = Number(draft.maxGoalRounds); g.draft = null; }
        if (kind === "pause") { g.server.goal.phase = "paused"; g.serverActivation = "disarmed"; }
        if (kind === "resume") { g.server.goal.phase = "active"; g.serverActivation = "armed"; delete g.server.goal.blockedReason; }
        if (kind === "clear") { g.cleared = { id: ref.id, revision: g.server.goal.revision }; g.server = null; g.serverActivation = "unknown"; g.confirmClear = false; s.overlay = null; }
        g.projection = clone(g.server); g.activation = g.serverActivation;
      }
      g.writing = null; g.flight = null;
      notify(root, g.error ? "目标操作未完成" : ({ edit: "已更新目标", pause: "已暂停目标", resume: "已恢复目标", clear: "已清除目标" })[kind]);
    }, 400);
    return true;
  }
  function action(s, name, root) {
    if (typeof name !== "string" || !name.startsWith("goal-")) return false;
    const g = stateFor(s);
    if (name === "goal-open") { g.confirmClear = false; s.overlay = "goal"; return true; }
    if (name === "goal-close") { clearDraft(s); s.overlay = null; return true; }
    if (name === "goal-refresh") return refresh(s, g);
    if (name === "goal-edit") {
      if (!canWrite(s, g)) return false;
      const goal = snapshot(g); g.draft = { ref: { id: goal.id, revision: goal.revision }, objective: goal.objective, maxGoalRounds: String(goal.maxGoalRounds) }; g.confirmClear = false; g.error = null; return true;
    }
    if (name === "goal-edit-cancel") { if (g.writing) return false; g.draft = null; return true; }
    if (name === "goal-edit-save") return mutate(s, g, "edit", root);
    if (name === "goal-pause" || name === "goal-resume") return mutate(s, g, name.slice(5), root);
    if (name === "goal-clear") { if (!canWrite(s, g) || g.draft) return false; g.confirmClear = true; return true; }
    if (name === "goal-clear-cancel") { if (g.writing) return false; g.confirmClear = false; return true; }
    if (name === "goal-clear-confirm") { if (!g.confirmClear || g.draft) return false; return mutate(s, g, "clear", root); }
    return false;
  }
  return { fresh, stateFor, bar, overlay, action, clearDraft, updateDraft };
}
