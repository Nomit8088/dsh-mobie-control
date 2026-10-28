/**
 * Session activity for the standalone UI preview.
 * All state and output are simulated. The factory is serialized with toString(),
 * so everything it needs lives inside it or arrives through the helper argument.
 */
export const ACTIVITY_CSS = `
.activity-strip{display:flex;align-items:center;gap:8px;min-height:44px;flex-shrink:0;margin:6px 12px 0;padding:0 12px;border:1px solid var(--border);border-radius:12px;background:var(--bgSection);text-align:left;color:var(--textSecondary)!important;cursor:pointer}
.activity-strip:active{background:var(--bgRow);border-color:var(--borderStrong)}.activity-strip-title{font-size:12px;font-weight:500;white-space:nowrap}.activity-strip-summary{font-size:11px;color:var(--textTertiary);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.activity-strip-running{font-size:10px;white-space:nowrap}.activity-mark{display:inline-flex;align-items:center;gap:2px;flex-shrink:0;width:14px;height:16px;color:var(--textTertiary)}.activity-mark i{display:block;width:2px;border-radius:1px;background:currentColor}.activity-mark i:nth-child(1){height:6px}.activity-mark i:nth-child(2){height:13px}.activity-mark i:nth-child(3){height:9px}.activity-mark.is-active{color:var(--online)}
.activity-overlay{display:flex;align-items:flex-end}.activity-sheet{width:100%;max-height:86%;display:flex;flex-direction:column;overflow:hidden!important;padding-bottom:22px!important}.activity-sheet .grabber{flex-shrink:0}.activity-sheet .sheet-head{flex-shrink:0;align-items:center;gap:8px;padding-bottom:12px}.activity-heading{flex:1;min-width:0}.activity-heading h2{overflow-wrap:anywhere;line-height:1.35;margin:0}.activity-subtitle{font-size:11px;line-height:18px;color:var(--textTertiary);margin:5px 0 0}.activity-icon{display:flex;align-items:center;justify-content:center;flex-shrink:0;min-width:44px;min-height:44px;border:0;background:transparent;border-radius:22px;color:var(--textSecondary)!important;padding:0}.activity-icon:hover,.activity-icon:active{background:var(--bgRow)}.activity-icon:disabled{opacity:.4}.activity-content{overflow:auto;overscroll-behavior:contain;min-height:0;padding:0 20px 4px;scrollbar-width:thin}.activity-toolbar{display:flex;align-items:center;gap:8px;min-height:44px;margin-bottom:12px}.activity-tabs{display:flex;align-items:center;flex:1;gap:3px;padding:3px;background:var(--bgRow);border-radius:22px;min-width:0}.activity-tab{flex:1;min-width:0;min-height:40px;padding:7px 5px;border:0;border-radius:20px;background:transparent;color:var(--textSecondary)!important;font-size:12px;white-space:nowrap}.activity-tab[aria-selected="true"]{background:var(--bgSheet);color:var(--text)!important;font-weight:600}.activity-back{display:flex;align-items:center;gap:6px;min-height:44px;flex:1;padding:0;border:0;background:transparent;text-align:left;font-size:12px;color:var(--textSecondary)!important}.activity-refresh{font-size:20px;line-height:1}
.activity-row{display:flex;flex-direction:column;gap:7px;width:100%;padding:16px 2px;border:0;border-bottom:1px solid var(--hairline);background:transparent;color:var(--text)!important;text-align:left}.activity-row:active,.activity-row:hover{background:var(--bgRow)}.activity-row-head{display:flex;align-items:center;gap:8px;width:100%;min-width:0}.activity-dot{width:7px;height:7px;border-radius:50%;flex-shrink:0;background:var(--textTertiary)}.activity-dot.is-running{background:var(--online)}.activity-dot.is-failed{background:var(--danger)}.activity-row-title{flex:1;min-width:0;overflow-wrap:anywhere;font-size:14px;font-weight:500;line-height:20px}.activity-status{font-size:10px;color:var(--textSecondary);white-space:nowrap}.activity-row-desc{display:block;padding-left:15px;font-size:12px;line-height:19px;color:var(--textSecondary);overflow-wrap:anywhere}.activity-meta{font-size:10px;line-height:17px;color:var(--textTertiary);overflow-wrap:anywhere}.activity-row .activity-meta{padding-left:15px}.activity-footnote{font-size:10px;line-height:18px;color:var(--textTertiary);margin:13px 0 4px}.activity-empty{display:flex;flex-direction:column;align-items:center;gap:9px;padding:28px 12px;text-align:center}.activity-empty b{font-size:14px;font-weight:500;color:var(--text)}.activity-empty p{max-width:270px;font-size:12px;line-height:20px;margin:0;color:var(--textTertiary)}.activity-notice{font-size:12px;line-height:20px;color:var(--textSecondary);margin:0 0 12px}.activity-detail-status{display:flex;align-items:center;gap:7px;margin:6px 0 12px;font-size:12px;color:var(--textSecondary)}.activity-detail-description{font-size:12px;line-height:20px;margin:0 0 10px;color:var(--textSecondary);overflow-wrap:anywhere}.activity-detail-meta{margin-bottom:14px}.activity-history{display:flex;flex-direction:column;gap:12px;margin-top:14px}.activity-history .small-btn{width:100%;min-height:44px;margin:0 0 2px}.activity-message{max-width:94%;font-size:13px;line-height:21px;padding:12px 14px;border-radius:18px;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text}.activity-message.is-user{align-self:flex-end;background:var(--accentSoft);color:var(--text);border-bottom-right-radius:5px}.activity-message.is-assistant{align-self:flex-start;background:var(--bg);border:1px solid var(--border);color:var(--text);border-bottom-left-radius:5px}.activity-message-time{display:block;text-align:right;font-size:10px;color:var(--textTertiary);margin-top:4px}.activity-tool{border-radius:10px;background:var(--bgRow);overflow:hidden}.activity-tool-toggle{display:flex;align-items:center;gap:8px;width:100%;min-height:44px;padding:12px;border:0;background:transparent;color:var(--textSecondary)!important;font-size:11px;text-align:left}.activity-tool-toggle span{flex:1;font-family:monospace;overflow-wrap:anywhere}.activity-tool-body{padding:0 12px 12px}.activity-tool-body b{display:block;font-size:10px;color:var(--textTertiary);font-weight:500;margin:9px 0 4px}.activity-tool-body pre{margin:0;max-height:180px;overflow:auto;font-size:11px;line-height:18px;white-space:pre-wrap;overflow-wrap:anywhere;font-family:monospace;color:var(--text);user-select:text}.activity-output{font-family:monospace;font-size:12px;line-height:21px;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;margin:14px 0;padding:14px;min-height:120px;background:var(--bgRow);border-radius:12px;color:var(--text)}.activity-stop{margin-top:14px}.activity-stop>.small-btn{width:100%;min-height:44px}.activity-confirm{padding:14px;border:1px solid var(--border);border-radius:12px;margin-top:14px}.activity-confirm p{font-size:12px;line-height:20px;color:var(--text);margin:0 0 10px}.activity-confirm-actions{display:flex;gap:8px;flex-wrap:wrap}.activity-confirm .small-btn{min-height:44px;margin:0}.activity-confirm .small-btn.danger{background:var(--dangerSoft);border-color:var(--dangerSoft);color:var(--danger)!important}.activity-scroll-hint{font-size:10px;line-height:17px;color:var(--textTertiary);margin:4px 0 0}@media(max-width:420px){.activity-strip{gap:7px}.activity-strip-summary{font-size:10px}.activity-strip-running{font-size:10px}}
`;

export function createActivityPreview({ escapeHtml, icon, button }) {
  // Deliberately factory-local: the entire function is injected into a standalone HTML page.
  const agents = [
    { id: "agent-data", title: "检查会话数据链路", description: "核对事件归属、断线恢复与消息分页", activity: "running", depth: 1, mode: "单次任务", hasChildren: true },
    { id: "agent-ui", title: "审查移动端交互", description: "检查小屏布局与操作反馈", activity: "inactive", depth: 1, mode: "可继续对话", hasChildren: false },
    { id: "agent-boundary", title: "核对输出边界", description: "验证后台输出的字节偏移和保留范围", activity: "inactive", depth: 2, mode: "单次任务", hasChildren: false },
    { id: "agent-external", title: "外部审查代理", description: "模拟外部服务中的只读状态", activity: "unknown", depth: 1, mode: "外部代理", hasChildren: false, unavailable: "此子代理由外部服务运行，模拟电脑端未提供对话记录。" },
  ];
  const sampleJobs = [
    { id: "job-build", label: "构建 Android 应用", description: "正在编译应用资源", status: "running", kind: "shell", time: "09:40", output: "[模拟输出]\n> pnpm exec expo export --platform android\n\nStarting Metro Bundler\nAndroid Bundled 1427ms (916 modules)\n\n› Assets (18):\n  whale-maid.png\n  brand-mark.png\n\n正在生成应用产物…" },
    { id: "job-tests", label: "会话活动接口测试", description: "模拟测试已结束", status: "completed", kind: "shell", time: "09:38", output: "[模拟输出]\n> node --test activity.test.mjs\n\n✔ 会话归属校验\n✔ 子代理只读历史\n✔ UTF-8 输出续读\n✔ 停止请求状态\n\n示例：15 项通过，0 项失败。\n（展示数据，不代表本机实际测试结果）" },
    { id: "job-failed", label: "检查模拟连接", description: "演示任务失败后的状态", status: "failed", kind: "shell", time: "09:36", output: "[模拟输出]\n正在探测示例主机…\n连接超时。\n\n此失败用于预览错误状态，不会访问任何网络。" },
  ];
  const jobLabels = { running: "运行中", stopping: "停止中", completed: "已完成", killed: "已停止", failed: "失败" };
  function fresh() {
    return { scope: null, tab: "subagent", selected: null, olderLoaded: {}, toolsExpanded: {}, confirmStop: false, refreshed: 0, jobs: sampleJobs.map((job) => ({ ...job })) };
  }
  function stateFor(s) {
    if (!s.activity || s.activity.scope !== s.route) {
      s.activity = fresh();
      s.activity.scope = s.route;
    }
    return s.activity;
  }
  function populated(s) { return Boolean(s.route) && (s.route !== "new" || (Array.isArray(s.messages) && s.messages.length > 0)); }
  function online(s) { return s.state !== "offline" && s.state !== "empty"; }
  function agentRows(s) { return populated(s) ? agents : []; }
  function jobRows(s) { return populated(s) ? stateFor(s).jobs : []; }
  function agentLabel(agent) { return agent.activity === "running" ? "运行中" : agent.activity === "inactive" ? "当前空闲" : "状态未知"; }
  function meta(agent) { return `${agent.depth > 1 ? `${agent.depth} 级委派 · ` : ""}${agent.mode}${agent.hasChildren ? " · 有下级代理" : ""}`; }
  function mark(active) { return `<span class="activity-mark${active ? " is-active" : ""}" aria-hidden="true"><i></i><i></i><i></i></span>`; }
  function dot(running, failed = false) { return `<i class="activity-dot${running ? " is-running" : ""}${failed ? " is-failed" : ""}" aria-hidden="true"></i>`; }
  function iconButton(name, label, actionName) {
    return `<button type="button" class="activity-icon" aria-label="${escapeHtml(label)}" data-action="${escapeHtml(actionName)}">${icon(name, 16)}</button>`;
  }
  function strip(s) {
    if (!s.route) return "";
    const listedAgents = agentRows(s);
    const listedJobs = jobRows(s);
    const running = listedAgents.filter((agent) => agent.activity === "running").length + listedJobs.filter((job) => job.status === "running" || job.status === "stopping").length;
    const summary = online(s) ? `子代理 ${listedAgents.length} · 后台任务 ${listedJobs.length}` : "连接后查看";
    return `<button type="button" class="activity-strip" data-action="activity" aria-label="模拟会话活动，${escapeHtml(summary)}，点击查看">${mark(running > 0 && online(s))}<span class="activity-strip-title">活动 · ${running} 运行中</span><span class="activity-strip-summary">${escapeHtml(summary)} · 模拟</span>${running > 0 && online(s) ? `<span class="activity-strip-running">${running} 项运行中</span>` : ""}${icon("chevron", 12)}</button>`;
  }
  function empty(kind) {
    return `<div class="activity-empty">${mark(false)}<b>${kind === "subagent" ? "还没有子代理" : "还没有后台任务"}</b><p>${kind === "subagent" ? "新会话暂未委派任务；有活动后，子代理进展与对话会显示在这里。" : "新会话暂未启动后台任务；有活动后，可在此查看输出与运行状态。"}</p></div>`;
  }
  function list(s, a) {
    const listedAgents = agentRows(s);
    const listedJobs = jobRows(s);
    const tabs = `<div class="activity-tabs" role="tablist" aria-label="模拟活动类型">${[["subagent", "子代理", listedAgents.length], ["job", "后台任务", listedJobs.length]].map(([key, label, count]) => `<button type="button" class="activity-tab" role="tab" aria-selected="${a.tab === key}" data-action="activity-tab:${key}">${label} ${count}</button>`).join("")}</div>`;
    const rows = a.tab === "subagent" ? listedAgents.map((agent) => `<button type="button" class="activity-row" data-action="activity-agent:${agent.id}" aria-label="${escapeHtml(`${agent.title}，${agentLabel(agent)}，查看只读对话`)}"><span class="activity-row-head">${dot(agent.activity === "running")}<span class="activity-row-title">${escapeHtml(agent.title)}</span><span class="activity-status">${agentLabel(agent)}</span>${icon("chevron", 12)}</span><span class="activity-row-desc">${escapeHtml(agent.description)}</span><span class="activity-meta">${escapeHtml(meta(agent))}</span></button>`).join("") : listedJobs.map((job) => `<button type="button" class="activity-row" data-action="activity-job:${job.id}" aria-label="${escapeHtml(`${job.label}，${jobLabels[job.status]}，查看模拟输出`)}"><span class="activity-row-head">${dot(job.status === "running" || job.status === "stopping", job.status === "failed")}<span class="activity-row-title">${escapeHtml(job.label)}</span><span class="activity-status">${jobLabels[job.status]}</span>${icon("chevron", 12)}</span><span class="activity-row-desc">${escapeHtml(job.description)}</span><span class="activity-meta">${escapeHtml(`${job.kind} · ${job.time}`)}</span></button>`).join("");
    return `<div class="activity-toolbar">${tabs}${refreshButton()}</div>${!online(s) ? '<p class="activity-notice">模拟电脑已断开；可以查看示例内容，恢复连接后才能刷新或停止。</p>' : ""}${rows || empty(a.tab)}<p class="activity-footnote">模拟快照 · ${a.refreshed > 0 ? `已手动刷新 ${a.refreshed} 次` : "尚未手动刷新"}。预览不会连接电脑或自动执行任务。</p>`;
  }
  function refreshButton() {
    return `<button type="button" class="activity-icon activity-refresh" aria-label="刷新模拟活动" data-action="activity-refresh">↻</button>`;
  }
  function toolbar() {
    return `<div class="activity-toolbar"><button type="button" class="activity-back" data-action="activity-back">${icon("back", 13)}<span>全部活动</span></button>${refreshButton()}</div>`;
  }
  function toolId(agent) { return `${agent.id}-read`; }
  function tool(agent, a) {
    const id = toolId(agent);
    const expanded = a.toolsExpanded[id] === true;
    return `<div class="activity-tool"><button type="button" class="activity-tool-toggle" data-action="activity-tool:${id}" aria-expanded="${expanded}" aria-label="read，点击${expanded ? "收起" : "展开"}模拟工具详情">${icon("gear", 14)}<span>read · 调用完成</span>${icon(expanded ? "close" : "chevron", 12)}</button>${expanded ? `<div class="activity-tool-body"><b>调用参数 · 模拟</b><pre>${escapeHtml(JSON.stringify({ file_path: "src/store/session-activity.ts", offset: 90, limit: 60 }, null, 2))}</pre><b>执行输出 · 模拟</b><pre>${escapeHtml("已读取会话活动状态控制。\n检查到 host/session/generation 作用域校验；\n子代理历史按 seq 重放，避免压缩消息复活。\n\n这是界面演示内容，不会读取本机文件。")}</pre></div>` : ""}</div>`;
  }
  function message(isUser, content, time) {
    return `<div class="activity-message ${isUser ? "is-user" : "is-assistant"}">${escapeHtml(content)}<span class="activity-message-time">${time}</span></div>`;
  }
  function agentDetail(agent, a) {
    const older = a.olderLoaded[agent.id] === true;
    const history = agent.unavailable ? `<p class="activity-notice">${escapeHtml(agent.unavailable)}</p>` : `<div class="activity-history">${older ? '<p class="activity-notice">更早的模拟消息已加载。</p>' : button("加载更早的消息", "activity-history")}${older ? message(true, "先确认子代理只读查看不会切换主会话订阅。", "09:32") + message(false, "已确认。这里只展示观察到的消息，父会话会保持打开。", "09:33") : ""}${message(true, `请${agent.description}。`, "09:37")}${message(false, agent.activity === "running" ? "已核对主要逻辑，正在检查边界情况。以下是只读对话演示内容。" : "检查记录已整理。当前空闲只表示没有执行中的回合，不作为成功完成的判断。", "09:39")}${tool(agent, a)}</div>`;
    return `${toolbar()}<div class="activity-detail-status">${dot(agent.activity === "running")}<span>${agentLabel(agent)}</span></div><p class="activity-detail-description">${escapeHtml(agent.description)}</p><p class="activity-meta activity-detail-meta">${escapeHtml(meta(agent))}</p>${history}<p class="activity-footnote">模拟只读对话 · 不会改变主会话，返回后可继续聊天。</p>`;
  }
  function jobDetail(s, job, a) {
    const stopping = job.status === "stopping";
    const stop = !online(s) ? '<p class="activity-notice">模拟电脑已断开，恢复连接后才能停止任务。</p>' : job.status !== "running" ? "" : a.confirmStop ? `<div class="activity-confirm"><p>停止这个模拟后台任务？已产生的输出会保留。</p><div class="activity-confirm-actions">${button("确认停止", "activity-stop-confirm", "danger")}${button("继续运行", "activity-stop-cancel")}</div></div>` : `<div class="activity-stop">${button("停止此任务", "activity-stop-request")}</div>`;
    return `${toolbar()}<div class="activity-detail-status">${dot(job.status === "running" || stopping, job.status === "failed")}<span>${jobLabels[job.status]}</span></div><p class="activity-detail-description">${escapeHtml(job.description)}</p><p class="activity-meta">${escapeHtml(`${job.kind} · ${job.time}`)}</p><pre class="activity-output">${escapeHtml(job.output)}</pre>${stopping ? '<p class="activity-notice">模拟停止请求已发送，尚未确认结束。点击刷新演示电脑端返回「已停止」。</p>' : ""}${stop}<p class="activity-footnote">以上均为模拟输出，不执行命令、不读取真实后台任务。</p>`;
  }
  function overlay(s) {
    if (s.overlay !== "activity" || !s.route) return "";
    const a = stateFor(s);
    const selected = a.selected;
    const agent = selected?.kind === "subagent" ? agentRows(s).find((row) => row.id === selected.id) : null;
    const job = selected?.kind === "job" ? jobRows(s).find((row) => row.id === selected.id) : null;
    const title = agent?.title ?? job?.label ?? "会话活动";
    const subtitle = agent ? "模拟数据 · 子代理只读对话" : job ? "模拟数据 · 后台任务运行输出" : "模拟数据 · 当前对话中的委派与执行";
    const body = agent ? agentDetail(agent, a) : job ? jobDetail(s, job, a) : list(s, a);
    return `<div class="overlay activity-overlay"><button type="button" class="scrim" aria-label="关闭会话活动" data-action="close"></button><section class="sheet activity-sheet" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}"><div class="grabber"></div><div class="sheet-head"><div class="activity-heading"><h2>${escapeHtml(title)}</h2><p class="activity-subtitle">${escapeHtml(subtitle)}</p></div>${iconButton("close", "关闭会话活动", "activity-close")}</div><div class="activity-content">${body}</div></section></div>`;
  }
  function action(s, name) {
    if (typeof name !== "string" || !name.startsWith("activity")) return false;
    if (!s.route) return false;
    const a = stateFor(s);
    if (name === "activity") {
      a.selected = null; a.confirmStop = false; s.overlay = "activity"; return true;
    }
    if (name === "activity-close") {
      a.selected = null; a.confirmStop = false; s.overlay = null; return true;
    }
    if (name === "activity-back") { a.selected = null; a.confirmStop = false; return true; }
    if (name.startsWith("activity-tab:")) {
      const tab = name.slice("activity-tab:".length);
      if (tab !== "subagent" && tab !== "job") return false;
      a.tab = tab; a.selected = null; a.confirmStop = false; return true;
    }
    if (name.startsWith("activity-agent:")) {
      const id = name.slice("activity-agent:".length);
      if (!agentRows(s).some((agent) => agent.id === id)) return false;
      a.selected = { kind: "subagent", id }; a.tab = "subagent"; a.confirmStop = false; return true;
    }
    if (name.startsWith("activity-job:")) {
      const id = name.slice("activity-job:".length);
      if (!jobRows(s).some((job) => job.id === id)) return false;
      a.selected = { kind: "job", id }; a.tab = "job"; a.confirmStop = false; return true;
    }
    if (name === "activity-refresh") {
      if (!online(s)) return "模拟电脑未连接，恢复连接后可刷新。";
      a.refreshed += 1;
      let stopped = 0;
      for (const job of a.jobs) {
        if (job.status !== "stopping") continue;
        job.status = "killed"; job.description = "模拟电脑已确认任务停止";
        job.output += "\n[模拟反馈] 后台任务已停止。"; stopped += 1;
      }
      return stopped > 0 ? `模拟刷新：${stopped} 个后台任务已确认停止。` : "模拟活动已刷新；没有访问真实电脑。";
    }
    const selectedAgent = a.selected?.kind === "subagent" ? agentRows(s).find((agent) => agent.id === a.selected.id) : null;
    if (name === "activity-history") {
      if (!selectedAgent || selectedAgent.unavailable) return false;
      if (a.olderLoaded[selectedAgent.id]) return "更早的模拟消息已经加载。";
      a.olderLoaded[selectedAgent.id] = true; return "已加载更早的模拟消息。";
    }
    if (name.startsWith("activity-tool:")) {
      const id = name.slice("activity-tool:".length);
      if (!selectedAgent || selectedAgent.unavailable || id !== toolId(selectedAgent)) return false;
      a.toolsExpanded[id] = !a.toolsExpanded[id]; return true;
    }
    const job = a.selected?.kind === "job" ? jobRows(s).find((row) => row.id === a.selected.id) : null;
    if (name === "activity-stop-cancel") { a.confirmStop = false; return true; }
    if (name === "activity-stop-request" || name === "activity-stop-confirm") {
      if (!job || job.status !== "running") return false;
      if (!online(s)) return "模拟电脑未连接，无法请求停止。";
      if (name === "activity-stop-request") { a.confirmStop = true; return true; }
      if (!a.confirmStop) return false;
      a.confirmStop = false; job.status = "stopping"; job.description = "停止请求已发送，等待模拟电脑确认";
      job.output += "\n[模拟反馈] 停止请求已发送；尚未确认任务结束。";
      return "模拟：停止请求已发送，点击刷新查看确认状态。";
    }
    return false;
  }
  return { fresh, strip, overlay, action };
}
