/** Current task card and queue UI, redrawn with explicit simulated host snapshots. */
export const SESSION_CSS = `
.task-card{flex-shrink:0;margin:6px 12px 0;border:1px solid var(--border);border-radius:16px;background:var(--bgSection);overflow:hidden}
.task-head{display:flex;align-items:center;gap:8px;width:100%;min-height:44px;padding:8px 16px;border:0;background:transparent;text-align:left}.task-head:active{background:var(--bgRow)}.task-title{font-size:13px;font-weight:500}.task-summary{flex:1;min-width:0;font-size:13px;line-height:19px;color:var(--textTertiary);overflow-wrap:anywhere}.task-icon{color:var(--textTertiary);flex:none}.task-chevron{color:var(--textTertiary);transform:rotate(-90deg)}.task-head[aria-expanded=true] .task-chevron{transform:none}.task-items{max-height:160px;overflow:auto;overscroll-behavior:contain;padding:0 16px 12px;display:flex;flex-direction:column;gap:8px;scrollbar-width:thin}.task-item{display:flex;align-items:flex-start;gap:12px;font-size:13px;line-height:21px;color:var(--textSecondary)}.task-item p{margin:0;min-width:0;flex:1;overflow-wrap:anywhere;white-space:pre-wrap}.task-dot{width:6px;height:6px;margin:7px 5px 0;border:1px solid var(--textTertiary);border-radius:50%;flex:none}.task-dot.completed{background:var(--online);border:0}.task-dot.in_progress{background:var(--warn);border:0}
.queue-strip{display:flex;align-items:center;gap:9px;flex-shrink:0;min-height:44px;margin:6px 12px 0;padding:0 12px;border:1px solid var(--border);border-radius:12px;background:var(--bgSection);text-align:left}.queue-strip:active{background:var(--bgRow)}.queue-strip-title{font-size:13px;color:var(--textSecondary);white-space:nowrap}.queue-strip-summary{font-size:12px;color:var(--textTertiary);min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.queue-strip-count,.queue-strip-running{font-size:11px;color:var(--textSecondary)}.queue-sheet{max-height:86%;display:flex;flex-direction:column;overflow:hidden!important}.queue-sheet .sheet-head{flex:none}.queue-content{min-height:0;overflow:auto;overscroll-behavior:contain;padding:0 20px 12px;display:flex;flex-direction:column;gap:12px}.queue-toolbar{display:flex;align-items:center;gap:8px;color:var(--textSecondary);font-size:13px}.queue-toolbar>span{flex:1}.queue-refresh{border:0;background:transparent;width:44px;height:44px;border-radius:22px}.queue-card{border:1px solid var(--border);background:var(--bgRow);border-radius:16px;padding:16px;display:flex;flex-direction:column;gap:12px;min-width:0}.queue-card-head{display:flex;align-items:center;gap:8px}.queue-index{flex:1;font-size:11px;color:var(--textTertiary)}.queue-status{font-size:12px;color:var(--textSecondary)}.queue-status.is-pending{color:var(--warn)}.queue-text{margin:0;color:var(--text);font-size:15px;line-height:23px;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text}.queue-actions{display:flex;flex-wrap:wrap;gap:8px}.queue-actions button{flex:1 1 120px;min-height:44px;border:0;border-radius:14px;background:var(--bgPill);font-size:13px;font-weight:600;padding:9px 12px}.queue-actions .primary{background:var(--text);color:var(--invert)}.queue-notice{margin:0;color:var(--textSecondary);font-size:13px;line-height:20px}.queue-notice.error{color:var(--danger)}.queue-empty{display:flex;flex-direction:column;align-items:center;text-align:center;gap:8px;padding:26px 0;color:var(--textTertiary);font-size:13px;line-height:21px}.queue-empty b{font-size:15px;font-weight:500;color:var(--text)}.queue-empty p{margin:0;max-width:300px}.session-cases{display:flex;gap:4px;flex-wrap:wrap;margin:0 0 16px}.session-cases button{min-height:36px;padding:6px 10px;border:1px solid #ceced2;border-radius:8px;background:#f4f4f5;color:#62626b;font-size:12px}.session-cases button[aria-pressed=true]{background:#27272a;color:#fff}.session-case-label{font-size:12px;color:#606069;align-self:center;margin-right:4px}
.session-rail{display:flex;align-items:center;flex-shrink:0;margin:6px 12px 0;min-height:44px;background:var(--bgSection);border:1px solid var(--border);border-radius:12px;gap:4px;min-width:0}.session-rail .activity-strip,.session-rail .queue-strip{flex:1;min-width:0;min-height:44px;margin:0;padding:0 8px;border:0;border-radius:8px;background:transparent}.session-rail .activity-strip{border-right:1px solid var(--hairline);border-radius:0}.session-rail .activity-strip-title{font-size:12px}.session-rail .activity-strip-summary,.session-rail .activity-strip-running,.session-rail .queue-strip-summary,.session-rail .queue-strip-running,.session-rail .queue-strip-count{display:none}.queue-edit{border:0;background:transparent;width:44px;height:44px;flex:none;border-radius:22px;padding:0}.queue-draft{width:100%;min-height:92px;max-height:220px;resize:vertical;padding:10px;border:1px solid var(--borderStrong);border-radius:12px;background:var(--bg);color:var(--text);font:inherit;font-size:15px;line-height:23px}
`;

/** Serialized into HTML; owns no real connection or device side effects. */
export function createSessionPreview({ escapeHtml, icon, render, notify }) {
  const fixtureTodos = [
    { content: "运行 App 类型检查、队列回归及完整测试", status: "completed" },
    { content: "完成 Android JS 导出、文档检查和差异审阅", status: "completed" },
  ];
  function fresh(scenario = {}) {
    return { scope: null, case: scenario.sessionCase ?? "running", manualExpanded: null, view: null, pending: [], todos: [], busy: false, canMutate: true, supported: true, busyId: null, action: null, error: null, flight: null, sequence: 0, editingId: null, draft: "" };
  }
  function stateFor(s) {
    const p = s.session;
    const scope = `${s.currentHost}:${s.route}`;
    if (p.scope === scope) return p;
    const scenario = p.case;
    Object.assign(p, fresh({ sessionCase: scenario }), { scope });
    if (!s.route || s.route === "new") { p.view = { status: "ready", items: [] }; return p; }
    p.todos = fixtureTodos.map(item => ({ ...item }));
    p.busy = scenario !== "idle";
    p.canMutate = scenario !== "read-only";
    p.supported = scenario !== "unsupported";
    const items = [{ id: "queued-12", text: "12", target: "next-turn", textOnly: scenario !== "mixed" }, { id: "queued-check", text: "完成后检查队列状态，并汇报结果。", target: "next-turn", textOnly: true }];
    p.view = scenario === "unknown" ? { status: "unknown" } : scenario === "unsupported" ? { status: "unsupported" } : { status: "ready", items: scenario === "empty" ? [] : items };
    if (scenario === "pending") { p.view = { status: "ready", items: [] }; p.pending = [{ id: "local:preview", text: "刚发送的消息，等待电脑确认", target: "next-turn", pending: true }]; }
    if (scenario === "failure") p.error = "队列操作失败：模拟连接超时";
    return p;
  }
  const online = s => s.state === "connected" && s.session.case !== "offline";
  function rows(p) { return [...(p.view.status === "ready" ? p.view.items : []), ...p.pending]; }
  const count = p => p.view.status === "ready" ? rows(p).length : p.pending.length || undefined;
  function summary(s, p) {
    if (!online(s)) return "连接后查看";
    if (!p.supported) return "电脑端不支持";
    if (p.error) return "刷新失败 · 重试";
    if (p.view.status !== "ready") return "无法获取队列";
    return rows(p).length ? `${p.view.items.length} 条排队${p.pending.length ? ` +${p.pending.length} 待确认` : ""}` : "队列为空";
  }
  function progress(s) {
    const p = stateFor(s);
    if (!p.todos.length) return "";
    const groups = [["completed", "已完成"], ["in_progress", "进行中"], ["pending", "待处理"]];
    const summary = groups.map(([status, label]) => { const n = p.todos.filter(item => item.status === status).length; return n ? `${n} ${label}` : ""; }).filter(Boolean).join(" · ");
    const labels = Object.fromEntries(groups);
    const open = p.manualExpanded ?? p.todos.some(item => item.status !== "completed");
    return `<section class="task-card"><button type="button" class="task-head" data-action="session-progress" aria-expanded="${open}" aria-label="任务，${escapeHtml(summary)}，${open ? "收起" : "展开"}"><span class="task-icon">${icon("tasks", 16)}</span><span class="task-title">任务</span><span class="task-summary">${escapeHtml(summary)}</span><span class="task-chevron">${icon("down", 10)}</span></button>${open ? `<div class="task-items">${p.todos.map(item => `<div class="task-item" aria-label="${labels[item.status] ?? "状态未知"}：${escapeHtml(item.content)}"><i class="task-dot ${item.status}" aria-hidden="true"></i><p>${escapeHtml(item.content)}</p></div>`).join("")}</div>` : ""}</section>`;
  }
  function mark(active) { return `<span class="activity-mark${active ? " is-active" : ""}" aria-hidden="true"><i></i><i></i><i></i></span>`; }
  function strip(s) {
    if (!s.route) return "";
    const p = stateFor(s), n = count(p);
    return `<button type="button" class="queue-strip" data-action="session-queue" aria-label="待发送队列，${escapeHtml(summary(s, p))}，点击查看">${mark(online(s) && n > 0)}<span class="queue-strip-title">待发送 · ${n === undefined ? escapeHtml(summary(s, p)) : n}</span><span class="queue-strip-summary">${escapeHtml(summary(s, p))}</span>${p.busy && n > 0 && online(s) ? '<span class="queue-strip-running">运行中</span>' : ""}${n > 0 ? `<span class="queue-strip-count">${n}</span>` : ""}${icon("chevron", 12)}</button>`;
  }
  function empty(s, p) {
    const title = !online(s) ? "未连接" : !p.supported ? "电脑端不支持" : p.view.status === "unknown" ? "队列状态未知" : "队列为空";
    const hint = !online(s) ? "连接电脑后查看队列" : !p.supported ? "电脑端未提供队列状态" : p.view.status === "unknown" ? "暂时无法读取队列" : "";
    return `<div class="queue-empty">${mark(false)}<b>${title}</b>${hint ? `<p>${hint}</p>` : ""}</div>`;
  }
  function overlay(s) {
    if (s.overlay !== "session-queue" || !s.route) return "";
    const p = stateFor(s), n = count(p), list = rows(p);
    const canMutate = p.canMutate && online(s) && !p.busyId;
    const cards = list.map((row, index) => {
      const working = p.busyId === row.id, editing = p.editingId === row.id;
      const status = working ? p.action === "remove" ? "正在取消…" : p.action === "edit" ? "正在保存…" : "正在发送…" : row.pending ? "等待确认" : p.busyId ? "队列操作中" : row.target === "next-step" ? "已提交插话" : !p.busy ? "等待自动执行" : "等待发送";
      const remove = canMutate && !row.pending;
      const steer = remove && p.busy && row.target === "next-turn";
      const edit = remove && row.textOnly === true;
      const content = editing ? `<textarea class="queue-draft" data-queue-draft="${escapeHtml(row.id)}" aria-label="编辑排队消息"${p.busyId ? " disabled" : ""}>${escapeHtml(p.draft)}</textarea><div class="queue-actions"><button type="button" data-action="session-edit-cancel"${p.busyId ? " disabled" : ""}>取消编辑</button><button type="button" class="primary" data-action="session-edit-save:${row.id}"${!canMutate || !p.draft.trim() || p.draft.length > 32000 ? " disabled" : ""}>${working && p.action === "edit" ? "正在保存…" : "保存"}</button></div>` : `<p class="queue-text">${escapeHtml(row.text)}</p><div class="queue-actions"><button type="button" data-action="session-remove:${row.id}"${remove ? "" : " disabled"} aria-label="取消排队：${escapeHtml(row.text)}">${working && p.action === "remove" ? "正在取消…" : "取消排队"}</button><button type="button" class="primary" data-action="session-steer:${row.id}"${steer ? "" : " disabled"} aria-label="立即发送：${escapeHtml(row.text)}">${working && p.action === "steer" ? "正在发送…" : "立即发送"}</button></div>`;
      return `<article class="queue-card" data-queue-id="${escapeHtml(row.id)}"><div class="queue-card-head"><span class="queue-index">${String(index + 1).padStart(2, "0")}</span>${working ? '<i class="spinner"></i>' : ""}<span class="queue-status${row.pending ? " is-pending" : ""}" aria-live="polite">${status}</span><button type="button" class="queue-edit" data-action="session-edit:${row.id}"${edit && !editing ? "" : " disabled"} aria-label="编辑排队消息：${escapeHtml(row.text)}">${icon("edit", 16)}</button></div>${content}</article>`;
    }).join("");
    return `<div class="overlay"><button class="scrim" data-action="close" aria-label="关闭待发送队列"></button><section class="sheet queue-sheet" role="dialog" aria-modal="true" aria-label="待发送队列"><div class="grabber"></div><div class="sheet-head"><h2>待发送队列</h2><button type="button" class="icon-btn" data-action="close" aria-label="关闭待发送队列">${icon("close")}</button></div><div class="queue-content"><div class="queue-toolbar"><span>${n === undefined ? "队列状态未知" : `${n} 条消息`}</span><button type="button" class="queue-refresh" data-action="session-refresh" aria-label="刷新队列"${online(s) ? "" : " disabled"}>↻</button></div>${!online(s) ? '<p class="queue-notice">电脑已断开连接</p>' : p.supported && !p.canMutate ? '<p class="queue-notice">电脑端未开放队列操作，请更新 DSH / bridge 后重新连接。</p>' : ""}${p.error ? `<p class="queue-notice error" role="alert">${escapeHtml(p.error)}</p>` : ""}${list.length ? cards : empty(s, p)}</div></section></div>`;
  }
  function action(s, name, root) {
    if (!name.startsWith("session-")) return false;
    const p = stateFor(s);
    if (name === "session-progress") { p.manualExpanded = !(p.manualExpanded ?? p.todos.some(item => item.status !== "completed")); return true; }
    if (name === "session-tasks-active") { p.todos[0].status = "in_progress"; return true; }
    if (name === "session-tasks-complete") { p.todos.forEach(item => { item.status = "completed"; }); return true; }
    if (name === "session-edit-cancel") { if (p.busyId) return false; clearDraft(s); return true; }
    if (name === "session-queue") { s.overlay = "session-queue"; return true; }
    if (name === "session-refresh") {
      if (!online(s)) return false;
      p.error = null;
      return true;
    }
    const split = name.indexOf(":");
    const kind = name.slice(0, split), id = name.slice(split + 1);
    if (!["session-remove", "session-steer", "session-edit", "session-edit-save"].includes(kind)) return false;
    const row = rows(p).find(item => item.id === id);
    if (!row || row.pending || !online(s) || !p.canMutate || p.busyId || kind === "session-steer" && (!p.busy || row.target !== "next-turn")) return false;
    if (kind === "session-edit") { if (row.textOnly !== true) return false; p.editingId = id; p.draft = row.text; p.error = null; return true; }
    if (kind === "session-edit-save" && (p.editingId !== id || row.textOnly !== true || !p.draft.trim() || p.draft.length > 32000)) return false;
    const flight = {}, draft = p.draft;
    p.flight = flight; p.busyId = id; p.action = kind === "session-remove" ? "remove" : kind === "session-edit-save" ? "edit" : "steer"; p.error = null;
    const scope = p.scope;
    setTimeout(() => {
      if (s.session !== p || p.flight !== flight || p.scope !== scope || `${s.currentHost}:${s.route}` !== scope || !online(s) || !root.isConnected) return;
      if (p.case === "failure") {
        p.error = "队列操作失败：模拟连接超时";
      } else if (kind === "session-edit-save") {
        row.text = draft.trim(); if (p.editingId === id) clearDraft(s);
      } else if (kind === "session-remove") {
        p.view.items = p.view.items.filter(item => item.id !== id);
      } else {
        row.target = "next-step";
        p.view.items.sort((a, b) => (a.target === "next-step" ? 0 : 1) - (b.target === "next-step" ? 0 : 1));
      }
      p.busyId = null; p.action = null; p.flight = null;
      notify(root, p.error ? "队列操作失败" : kind === "session-edit-save" ? "已保存消息" : kind === "session-remove" ? "已取消排队" : "已提交立即发送");
    }, 450);
    return true;
  }
  function enqueue(s, text, root, mode = "queue") {
    const p = stateFor(s);
    if (!p.busy || !text) return false;
    const sequence = ++p.sequence, scope = p.scope;
    const row = { id: `local:preview-${sequence}`, text, target: mode === "steer" ? "next-step" : "next-turn", pending: true };
    p.pending.push(row);
    setTimeout(() => {
      if (s.session !== p || p.scope !== scope || `${s.currentHost}:${s.route}` !== scope || !online(s) || !root.isConnected) return;
      if (p.view.status !== "ready") return;
      p.pending = p.pending.filter(item => item !== row);
      p.view.items.push({ id: `queued-preview-${sequence}`, text, target: row.target, textOnly: true });
      render(root, true);
    }, 650);
    return true;
  }
  function clearDraft(s) { const p = stateFor(s); p.editingId = null; p.draft = ""; }
  function updateDraft(s, value) { stateFor(s).draft = String(value); }
  return { fresh, stateFor, progress, strip, overlay, action, enqueue, clearDraft, updateDraft };
}
