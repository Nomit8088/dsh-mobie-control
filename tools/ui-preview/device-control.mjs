/** Simulated redraw of DeviceControlScreen; no native APIs, files or network calls. */
export const DEVICE_CONTROL_CSS = `
.phone-control-overlay{display:flex;align-items:stretch;background:var(--bg);z-index:30}
.phone-control-sheet{position:absolute;inset:0;display:flex;flex-direction:column;width:100%;max-height:100%;height:100%;border:0!important;border-radius:0!important;background:var(--bg);color:var(--text);padding:0!important;overflow:hidden!important}
.phone-control-head{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--hairline);flex-shrink:0;min-height:64px}
.phone-control-head h2{font-size:18px;font-weight:600;line-height:25px;flex:1;min-width:0;margin:0;overflow-wrap:anywhere}
.phone-control-icon{display:flex;align-items:center;justify-content:center;width:44px;min-height:44px;padding:0;border:0;border-radius:22px;background:transparent;color:var(--text)!important;flex-shrink:0}
.phone-control-content{overflow:auto;overscroll-behavior:contain;flex:1;min-height:0;padding:16px;display:flex;flex-direction:column;gap:20px;scrollbar-width:thin}
.phone-control-section h3{font-size:12px;line-height:18px;font-weight:600;color:var(--textSecondary);margin:0 0 8px}
.phone-control-group{background:var(--bgElevated);border:1px solid var(--border);border-radius:16px;overflow:hidden}
.phone-control-row{display:flex;align-items:center;gap:12px;padding:12px 16px;min-height:56px;width:100%;text-align:left;border:0;border-bottom:1px solid var(--hairline);background:transparent;color:var(--text)!important}
button.phone-control-row:hover,button.phone-control-row:active,.phone-control-icon:active{background:var(--bgRow)}
.phone-control-row:last-child{border-bottom:0}.phone-control-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.phone-control-title{font-size:15px;line-height:23px;overflow-wrap:anywhere}.phone-control-sub,.phone-control-note{font-size:13px;line-height:22px;color:var(--textSecondary);white-space:pre-line;overflow-wrap:anywhere}
.phone-control-value{max-width:40%;font-size:12px;line-height:20px;text-align:right;color:var(--textSecondary);overflow-wrap:anywhere;flex-shrink:0}
.phone-control-note{margin:0;padding:16px}.phone-control-muted{padding:0;margin:0;font-size:13px;line-height:22px;color:var(--textSecondary);overflow-wrap:anywhere}
.phone-control-actions{display:flex;flex-direction:column;gap:8px;padding:0 16px 16px}.phone-control-button{min-height:44px;padding:10px 14px;border:0;border-radius:14px;background:var(--bgPill);color:var(--text)!important;font-size:13px;font-weight:600;overflow-wrap:anywhere}
.phone-control-button.primary{background:var(--text);color:var(--invert)!important}.phone-control-button.danger{background:var(--dangerSoft);color:var(--danger)!important}
.phone-control-switch{height:24px;width:42px;border-radius:12px;border:1px solid var(--borderStrong);background:var(--bgPill);padding:3px;display:flex;align-items:center;flex-shrink:0}
.phone-control-switch i{display:block;width:16px;height:16px;background:var(--textTertiary);border-radius:50%}.phone-control-switch.on{background:var(--text)}.phone-control-switch.on i{margin-left:auto;background:var(--invert)}
.phone-control-search{width:100%;min-height:44px;padding:11px 14px;border-radius:12px;border:1px solid var(--border);background:var(--bgPill);color:var(--text);font-size:15px;margin:0}
.phone-control-footer{flex-shrink:0;display:flex;flex-direction:column;gap:8px;padding:12px 16px 24px;border-top:1px solid var(--hairline);background:var(--bg)}
.phone-control-banner{padding:8px 16px;font-size:12px;line-height:20px;color:var(--textSecondary);border-bottom:1px solid var(--hairline);flex-shrink:0;background:var(--bgRow)}
.phone-control-empty{padding:20px 16px;color:var(--textSecondary);font-size:13px;line-height:22px}.phone-control-tag{font-size:11px;color:var(--online)}
.phone-pending-card .phone-control-group{border-color:var(--warn)}.phone-pending-card .phone-control-value{color:var(--warn)}.phone-pending-dot{display:block;width:6px;height:6px;border-radius:50%;background:var(--warn);flex:none}
`;

export function createDeviceControlPreview({ escapeHtml, icon, button }) {
  // Factory-local data is intentional: this function is embedded with toString().
  const categoryLabels = { apps: "应用权限", files: "文件与目录", media: "相册权限", calendar: "日历权限" };
  const actionLabels = { observe: "查看界面", act: "操作界面", read: "读取", create: "创建", modify: "修改", rename: "重命名", move: "移动", delete: "永久删除" };
  const capabilityLabels = { apps: "屏幕与应用", files: "文件与目录", media: "相册", calendar: "日历" };
  const actionOrder = Object.keys(actionLabels);
  function fresh() {
    return {
      pages: [{ kind: "overview" }], paused: false, confirmFinalSubmission: true, notice: "", revision: 0,
      sources: [
        { id: "local", name: "本机助手", kind: "local", enabled: true, online: true, destination: "选定的手机模型服务 · 本机助手" },
        { id: "desktop", name: "开发电脑", kind: "host", enabled: true, online: true, destination: "配对电脑「开发电脑」及其选定的模型服务" },
        { id: "offline", name: "家中电脑", kind: "host", enabled: true, online: false, destination: "配对电脑「家中电脑」及其选定的模型服务" },
      ],
      capabilities: {
        apps: { status: "granted", label: "已允许", detail: "无障碍服务已启用，屏幕内容仍按具体来源及应用授权。", canAskAgain: false },
        files: { status: "not_required", label: "无需额外系统权限", detail: "由系统文件选择器提供单个文件或目录的访问范围。", canAskAgain: false },
        media: { status: "partial", label: "已允许部分访问", detail: "当前只允许所选照片；来源授权不会扩大系统允许的范围。", canAskAgain: false },
        calendar: { status: "denied", label: "未允许", detail: "读取日历需要系统权限与具体来源授权同时满足。", canAskAgain: true },
      },
      resources: [
        { id: "notes", name: "示例记事本", category: "apps", kind: "app", identity: "com.example.notes · 用户资料 0", actions: ["observe", "act"] },
        { id: "browser", name: "示例浏览器", category: "apps", kind: "app", identity: "com.example.browser · 用户资料 0", actions: ["observe", "act"] },
        { id: "file-manager", name: "文件管理器", category: "apps", kind: "app", identity: "com.example.files · 用户资料 0", actions: ["observe", "act"] },
        { id: "work", name: "工作资料", category: "files", kind: "directory", identity: "系统选择的目录 · Documents/工作资料", actions: ["read", "create", "modify", "rename", "move", "delete"] },
        { id: "report", name: "周报.txt", category: "files", kind: "file", identity: "系统选择的单个文件 · Documents/周报.txt", actions: ["read", "modify", "rename", "delete"] },
        { id: "photos", name: "系统照片与视频", category: "media", kind: "media", identity: "MediaStore · 当前系统允许的照片与视频", actions: ["read"] },
        { id: "personal-calendar", name: "系统日历", category: "calendar", kind: "calendar", identity: "日历提供器 · 当前用户资料", actions: ["read"] },
      ],
      grants: [
        { source: "local", resource: "notes", actions: ["observe", "act"], lifetime: "persistent" },
        { source: "local", resource: "work", actions: ["read", "create", "modify"], lifetime: "persistent" },
        { source: "desktop", resource: "notes", actions: ["observe"], lifetime: "persistent" },
        { source: "desktop", resource: "photos", actions: ["read"], lifetime: "task", task: "task-screen" },
        { source: "offline", resource: "report", actions: ["read"], lifetime: "persistent" },
      ],
      requests: [
        { id: "request-notes", source: "desktop", task: "task-screen", target: "备忘录", category: "apps", actions: ["observe", "act"], resource: null, state: "pending", changed: false, confirmed: false },
        { id: "request-file", source: "local", task: "task-file", target: "工作目录", category: "files", actions: ["read"], resource: null, state: "pending", changed: false, confirmed: false },
      ],
      tasks: [
        { id: "task-screen", source: "desktop", summary: "核对备忘录中的待办内容", state: "等待手机授权", controlsUi: true },
        { id: "task-file", source: "local", summary: "整理选定目录的文件清单", state: "等待手机授权", controlsUi: false },
      ],
      audit: ["本机助手 · 工作资料 · 读取 · 已允许 · 模拟记录"],
    };
  }
  function stateFor(s) { if (!s.deviceControl) s.deviceControl = fresh(); return s.deviceControl; }
  function current(d) { return d.pages[d.pages.length - 1]; }
  function sourceFor(d, id) { return d.sources.find((source) => source.id === id); }
  function resourceFor(d, id) { return d.resources.find((resource) => resource.id === id); }
  function requestFor(d, id) { return d.requests.find((request) => request.id === id); }
  function pending(d) { return d.requests.filter((r) => r.state === "pending" && d.tasks.some((t) => t.id === r.task)); }
  function push(d, page) { d.pages.push(page); d.notice = ""; }
  function back(d) { if (d.pages.length > 1) d.pages.pop(); }
  function persistent(d, source, resource) { return d.grants.find((grant) => grant.source === source && grant.resource === resource && grant.lifetime === "persistent"); }
  function summary(actions) { return actions.map((key) => actionLabels[key] || key).join("、") || "无授权"; }
  function authorization(d, source, resource) {
    const grant = persistent(d, source, resource);
    if (grant) return summary(grant.actions);
    const temporary = d.grants.find((g) => g.source === source && g.resource === resource && g.lifetime === "task");
    return temporary ? "仅当前任务：" + summary(temporary.actions) : "未授权";
  }
  function categoryCount(d, source, category) { return d.resources.filter((r) => r.category === category && persistent(d, source, r.id)).length; }
  function openResource(d, source, resource) {
    const grant = persistent(d, source, resource.id);
    const actions = grant ? grant.actions.filter((key) => resource.actions.includes(key)) : resource.actions.filter((key) => key === (resource.kind === "app" ? "observe" : "read"));
    push(d, { kind: "resource", source, resource: resource.id, actions: [...actions] });
  }
  function btn(label, name, variant = "", disabled = false) {
    return `<button type="button" class="phone-control-button ${variant}" data-action="${escapeHtml(name)}"${disabled ? " disabled" : ""}>${escapeHtml(label)}</button>`;
  }
  function row(title, subtitle = "", value = "", name = "") {
    const body = `<span class="phone-control-main"><span class="phone-control-title">${escapeHtml(title)}</span>${subtitle ? `<span class="phone-control-sub">${escapeHtml(subtitle)}</span>` : ""}</span>${value ? `<span class="phone-control-value">${escapeHtml(value)}</span>` : ""}${name ? icon("chevron", 14) : ""}`;
    return name ? `<button type="button" class="phone-control-row" data-action="${escapeHtml(name)}">${body}</button>` : `<div class="phone-control-row">${body}</div>`;
  }
  function toggle(label, detail, value, name, disabled = false) {
    return `<button type="button" class="phone-control-row" role="switch" aria-label="${escapeHtml(label)}" aria-checked="${!!value}" data-action="${escapeHtml(name)}"${disabled ? " disabled" : ""}><span class="phone-control-main"><span class="phone-control-title">${escapeHtml(label)}</span>${detail ? `<span class="phone-control-sub">${escapeHtml(detail)}</span>` : ""}</span><span class="phone-control-switch${value ? " on" : ""}" aria-hidden="true"><i></i></span></button>`;
  }
  function note(value) { return `<p class="phone-control-note">${escapeHtml(value)}</p>`; }
  function section(title, body) { return `<section class="phone-control-section">${title ? `<h3>${escapeHtml(title)}</h3>` : ""}<div class="phone-control-group">${body}</div></section>`; }
  function muted(value) { return `<p class="phone-control-muted">${escapeHtml(value)}</p>`; }
  function permission(d, category, source) {
    const cap = d.capabilities[category];
    const label = cap.status === "not_required" ? "" : cap.status === "denied" && cap.canAskAgain ? "申请系统权限" : "前往系统权限设置";
    return section("系统权限", row(capabilityLabels[category], "", cap.label) + note(cap.detail) + (label ? `<div class="phone-control-actions">${btn(label, "phone-system:" + category)}</div>` : "") + note("系统权限不会自动授予" + (source ? "此来源" : "来源") + "访问权。"));
  }
  function listPage(d, page) {
    const source = sourceFor(d, page.source);
    const category = page.category;
    const query = (page.query || "").trim().toLocaleLowerCase();
    const resources = d.resources.filter((r) => r.category === category && (!query || [r.name, r.identity].some((v) => v.toLocaleLowerCase().includes(query))));
    const placeholder = category === "apps" ? "搜索应用名称或包名" : "搜索资源名称";
    const searchInput = `<input class="phone-control-search" type="search" data-phone-search value="${escapeHtml(page.query || "")}" aria-label="${placeholder}" placeholder="${placeholder}" autocomplete="off">`;
    const actions = page.kind === "requestResources" ? "" : category === "apps" ? btn("刷新应用列表", "phone-apps-refresh") : category === "files" ? `<div class="phone-control-actions">${btn("选择目录", "phone-pick:directory", "", !source.enabled)}${btn("选择单个文件", "phone-pick:file", "", !source.enabled)}</div>${muted("选择后仍需保存授权。")}` : "";
    const resourceRows = resources.map((resource) => row(resource.name, authorization(d, source.id, resource.id), resource.kind === "directory" ? "目录" : "", (page.kind === "requestResources" ? "phone-request-resource:" : "phone-resource:") + resource.id)).join("");
    return muted(source.name + (page.kind === "requestResources" ? " · 仅当前任务" : "")) + searchInput + actions + section("", resourceRows || `<div class="phone-control-empty">${query ? "没有匹配的资源" : "没有可配置的资源"}</div>`);
  }
  function overlay(s) {
    if (s.overlay !== "device-control") return "";
    const d = stateFor(s), page = current(d);
    let title = "手机能力与授权", body = "", footer = "";
    if (page.kind === "overview") {
      const requests = pending(d);
      const pendingCard = requests.length ? `<section class="phone-control-section phone-pending-card"><div class="phone-control-group"><button type="button" class="phone-control-row" data-action="phone-requests" aria-label="待授权请求"><span class="phone-control-main"><b class="phone-control-title">待授权请求</b></span><span class="phone-control-value">${requests.length} 项</span>${icon("chevron",14)}</button>${requests.slice(0,2).map(request => `<button type="button" class="phone-control-row" data-action="phone-request:${request.id}" aria-label="处理 ${escapeHtml(sourceFor(d,request.source).name)} 的授权请求：${escapeHtml(request.target)}"><i class="phone-pending-dot"></i><span class="phone-control-main"><span class="phone-control-title">${escapeHtml(sourceFor(d,request.source).name)}</span><span class="phone-control-sub">${escapeHtml(request.target)}</span><span class="phone-control-sub">${escapeHtml(summary(request.actions))} · 仅此任务</span></span>${icon("chevron",14)}</button>`).join("")}</div></section>` : "";
      body = pendingCard + section("能力总览", Object.keys(categoryLabels).map((category) => row(capabilityLabels[category], "", d.capabilities[category].status === "not_required" ? "可用" : d.capabilities[category].label, "phone-capability:" + category)).join("")) + section("访问管理", row("控制来源", "按本机助手或配对电脑分别授权", d.sources.length + " 个", "phone-sources") + row("当前任务", d.tasks.find((task) => task.controlsUi)?.summary || "当前没有任务控制手机界面", d.tasks.length + " 项", "phone-tasks") + toggle("暂停全部模型访问", "保留已保存的授权，暂停后续访问", d.paused, "phone-paused")) + section("", row("执行策略", "", d.confirmFinalSubmission ? "提交前确认" : "授权范围内自动执行", "phone-policy") + row("数据与访问记录", "", d.audit.length + " 条", "phone-audit")) + muted("配对本身不授予手机能力。系统权限、来源授权与当前可用条件分别检查。");
    } else if (page.kind === "sources") {
      title = "控制来源";
      body = section("", d.sources.map((source) => row(source.name, source.kind === "local" ? "本机助手" : source.online ? "电脑在线" : "电脑离线，仍可管理授权", source.enabled ? "已启用" : "已停用", "phone-source:" + source.id)).join(""));
    } else if (page.kind === "source") {
      const source = sourceFor(d, page.source); title = source.name;
      body = section("", toggle("允许此来源访问", "仍需逐项授予资源权限", source.enabled, "phone-source-enabled")) + section("资源权限", Object.keys(categoryLabels).map((category) => row(categoryLabels[category], "", categoryCount(d, source.id, category) + " 项长期授权", "phone-category:" + category)).join("")) + section("数据去向", note(source.destination)) + muted("授权仅限此来源；离线仍保留。");
    } else if (page.kind === "resources" || page.kind === "requestResources") {
      title = page.kind === "requestResources" ? "为请求选择资源" : categoryLabels[page.category]; body = listPage(d, page);
    } else if (page.kind === "resource") {
      const resource = resourceFor(d, page.resource), source = sourceFor(d, page.source); title = resource.name;
      body = section("授权对象", row(source.name, source.kind === "local" ? "本机助手" : "配对电脑", source.enabled ? "已启用" : "已停用") + note(resource.name + "\n" + resource.identity)) + section("此来源的长期权限", resource.actions.map((key) => toggle(actionLabels[key], key === "delete" ? "独立授权，默认关闭" : key === "act" ? "操作界面同时需要查看权限" : "", page.actions.includes(key), "phone-grant:" + key, !source.enabled)).join("")) + (!source.enabled ? muted("此来源已停用。返回来源页面启用后才能保存新授权。") : "") + permission(d, resource.category, source.id) + section("数据去向", note(source.destination)) + muted(resource.kind === "app" ? "应用界面与文件工具分别授权。允许文件管理器操作界面时，它仍可能修改文件。" : resource.category === "files" ? "仅限文件工具，保存后生效。" : "仅此来源可读取，其他来源不继承。");
      footer = btn("保存授权", "phone-grant-save", "primary", !source.enabled || !page.actions.length) + (persistent(d, source.id, resource.id) ? btn("撤销授权", "phone-grant-revoke", "danger") : "");
    } else if (page.kind === "capability") {
      title = capabilityLabels[page.category];
      body = permission(d, page.category) + section("来源授权", note("系统权限只决定手机能否提供此能力。需要在具体来源下另行配置允许的资源。") + d.sources.map((source) => row(source.name, "", categoryCount(d, source.id, page.category) + " 项长期授权", "phone-cap-source:" + source.id)).join(""));
    } else if (page.kind === "requests") {
      title = "待授权请求";
      body = muted("批准仅对当前任务有效。") + section("", pending(d).map((request) => row(request.target, sourceFor(d, request.source).name + " · " + (d.tasks.find((task) => task.id === request.task)?.summary || "原任务"), request.changed ? "需核对差异" : "待授权", "phone-request:" + request.id)).join("") || note("没有待处理请求"));
    } else if (page.kind === "request") {
      title = "核对任务授权";
      const request = requestFor(d, page.request), source = sourceFor(d, request.source), resource = resourceFor(d, request.resource);
      const active = pending(d).includes(request);
      body = section("来源与目标", row(source.name, d.tasks.find((task) => task.id === request.task)?.summary || "原任务已结束", request.state === "pending" ? "待授权" : request.state === "approved" ? "已批准" : "已结束") + note("申请目标：" + request.target + "\n操作：" + summary(request.actions) + "\n到期：当前模拟任务结束时")) + section("实际资源", note(resource ? resource.name + "\n" + resource.identity : "尚未选择真实资源。") + (request.changed ? note("选择存在差异：原申请「" + request.target + "」，实际选择「" + resource.name + "」。请明确核对后再批准。") + toggle("我确认按上述实际资源继续", "", request.confirmed, "phone-request-confirm", !active) : "") + `<div class="phone-control-actions">${btn(resource ? "重新选择真实资源" : "选择真实资源", "phone-request-select", "", !active)}</div>`) + section("数据去向", note(source.destination)) + muted("仅当前任务有效。批准后由原任务重新核验资源再继续；任务结束即清理临时授权。");
      footer = btn(request.changed ? "批准实际资源，仅此任务" : "批准，仅此任务", "phone-request-approve", "primary", !active || !resource || request.changed && !request.confirmed || !source.enabled || d.paused) + btn("拒绝", "phone-request-deny", "danger", !active);
    } else if (page.kind === "tasks") {
      title = "当前任务";
      body = section("", d.tasks.length ? d.tasks.map((task) => row(sourceFor(d, task.source).name, task.summary, task.state) + `<div class="phone-control-actions">${btn(task.controlsUi ? "停止当前控制任务" : "停止此任务", "phone-task-stop:" + task.id, "danger")}</div>`).join("") : note("当前没有活动任务"));
    } else if (page.kind === "policy") {
      title = "执行策略"; body = section("", toggle("最终提交前确认", "", d.confirmFinalSubmission, "phone-policy-confirm") + note("关闭时，在授权范围内自动执行，包括应用内最终提交。开启后，本机助手和电脑任务均受约束。") + note("已验证流程：示例记事本。其他无法验证的相关步骤需要人工接管。"));
    } else if (page.kind === "audit") {
      title = "数据与访问记录"; body = muted("屏幕、文件等数据可能发送到来源指定的模型或电脑；停止、撤销无法追回已发送内容。") + section("", [...d.audit].reverse().map((value) => row(value)).join(""));
    }
    return `<div class="overlay phone-control-overlay"><section class="phone-control-sheet" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}" data-phone-page="${escapeHtml(page.kind)}"><header class="phone-control-head"><button type="button" class="phone-control-icon" data-action="phone-back" aria-label="${d.pages.length > 1 ? "返回上一级" : "返回设置"}">${icon("back", 20)}</button><h2>${escapeHtml(title)}</h2>${btn("刷新", "phone-refresh")}</header>${d.notice ? `<div class="phone-control-banner" role="status">${escapeHtml(d.notice)}</div>` : ""}<div class="phone-control-content" data-phone-content>${body}</div>${footer ? `<footer class="phone-control-footer">${footer}</footer>` : ""}</section></div>`;
  }
  function search(s, value) {
    const d = stateFor(s), page = current(d);
    if (page.kind !== "resources" && page.kind !== "requestResources") return false;
    page.query = String(value); return true;
  }
  function action(s, name) {
    if (typeof name !== "string" || !name.startsWith("phone-")) return false;
    const d = stateFor(s), page = current(d);
    if (name === "phone-control") { d.pages = [{ kind: "overview" }]; d.notice = ""; s.overlay = "device-control"; return true; }
    if (s.overlay !== "device-control") return false;
    if (name === "phone-back") { if (d.pages.length > 1) back(d); else s.overlay = "settings"; d.notice = ""; return true; }
    if (name === "phone-close") { s.overlay = "settings"; return true; }
    if (name === "phone-refresh" || name === "phone-apps-refresh") { d.revision += 1; d.notice = "已刷新模拟状态；未访问真实设备资源。"; return true; }
    if (name === "phone-sources") { push(d, { kind: "sources" }); return true; }
    if (name === "phone-requests") { push(d, { kind: "requests" }); return true; }
    if (name === "phone-tasks") { push(d, { kind: "tasks" }); return true; }
    if (name === "phone-policy") { push(d, { kind: "policy" }); return true; }
    if (name === "phone-audit") { push(d, { kind: "audit" }); return true; }
    if (name === "phone-paused") { d.paused = !d.paused; return true; }
    if (name === "phone-policy-confirm") { d.confirmFinalSubmission = !d.confirmFinalSubmission; return true; }
    if (name.startsWith("phone-source:")) { const id = name.slice(13); if (!sourceFor(d, id)) return false; push(d, { kind: "source", source: id }); return true; }
    if (name === "phone-source-enabled" && page.kind === "source") { const source = sourceFor(d, page.source); source.enabled = !source.enabled; return true; }
    if (name.startsWith("phone-category:") && page.kind === "source") { const category = name.slice(15); if (!categoryLabels[category]) return false; push(d, { kind: "resources", source: page.source, category, query: "" }); return true; }
    if (name.startsWith("phone-capability:")) { const category = name.slice(17); if (!categoryLabels[category]) return false; push(d, { kind: "capability", category }); return true; }
    if (name.startsWith("phone-cap-source:") && page.kind === "capability") { const id = name.slice(17); if (!sourceFor(d, id)) return false; push(d, { kind: "resources", source: id, category: page.category, query: "" }); return true; }
    if (name.startsWith("phone-resource:") && page.kind === "resources") { const resource = resourceFor(d, name.slice(15)); if (!resource || resource.category !== page.category) return false; openResource(d, page.source, resource); return true; }
    if (name.startsWith("phone-system:")) {
      const category = name.slice(13), cap = d.capabilities[category];
      if (!cap || cap.status === "not_required") return false;
      cap.status = cap.status === "granted" ? "denied" : "granted"; cap.label = cap.status === "granted" ? "已允许" : "未允许"; cap.canAskAgain = false;
      d.notice = "已模拟从系统设置返回并核对权限；来源授权未改变。"; return true;
    }
    if (name.startsWith("phone-grant:") && page.kind === "resource") {
      if (!sourceFor(d, page.source).enabled) return false;
      const key = name.slice(12), resource = resourceFor(d, page.resource); if (!resource.actions.includes(key)) return false;
      const next = new Set(page.actions); if (next.has(key)) { next.delete(key); if (key === "observe") next.delete("act"); } else { next.add(key); if (key === "act") next.add("observe"); }
      page.actions = actionOrder.filter((value) => next.has(value)); return true;
    }
    if (name === "phone-grant-save" && page.kind === "resource") {
      const source = sourceFor(d, page.source), resource = resourceFor(d, page.resource);
      if (!source.enabled || !page.actions.length || page.actions.some((key) => !resource.actions.includes(key))) return false;
      d.grants = d.grants.filter((grant) => !(grant.source === source.id && grant.resource === resource.id && grant.lifetime === "persistent"));
      d.grants.push({ source: source.id, resource: resource.id, actions: [...page.actions], lifetime: "persistent" });
      d.audit.push(source.name + " · " + resource.name + " · " + summary(page.actions) + " · 已保存长期授权"); back(d); d.notice = "已保存 " + source.name + " 的资源授权（模拟）"; return true;
    }
    if (name === "phone-grant-revoke" && page.kind === "resource") {
      const source = sourceFor(d, page.source); d.grants = d.grants.filter((grant) => !(grant.source === page.source && grant.resource === page.resource && grant.lifetime === "persistent"));
      back(d); d.notice = "已撤销 " + source.name + " 的资源授权；其他来源不受影响（模拟）"; return true;
    }
    if (name.startsWith("phone-pick:") && page.kind === "resources" && page.category === "files") {
      if (!sourceFor(d, page.source).enabled) return false;
      const kind = name.slice(11); if (!["directory", "file"].includes(kind)) return false;
      const id = kind === "directory" ? "picked-directory" : "picked-file";
      let resource = resourceFor(d, id);
      if (!resource) { resource = { id, name: kind === "directory" ? "新选工作目录" : "新选说明.txt", category: "files", kind, identity: "模拟系统选择器 · 仅登记资源，尚未授予来源权限", actions: kind === "directory" ? ["read", "create", "modify", "rename", "move", "delete"] : ["read", "modify", "delete"] }; d.resources.push(resource); }
      openResource(d, page.source, resource); return true;
    }
    if (name.startsWith("phone-request:") && ["requests", "overview"].includes(page.kind)) { const request = requestFor(d, name.slice(14)); if (!pending(d).includes(request)) return false; push(d, { kind: "request", request: request.id }); return true; }
    if (name === "phone-request-select" && page.kind === "request") { const request = requestFor(d, page.request); if (!pending(d).includes(request)) return false; push(d, { kind: "requestResources", source: request.source, request: request.id, category: request.category, query: "" }); return true; }
    if (name.startsWith("phone-request-resource:") && page.kind === "requestResources") {
      const request = requestFor(d, page.request), resource = resourceFor(d, name.slice(23));
      if (!pending(d).includes(request) || !resource || resource.category !== request.category || request.actions.some((key) => !resource.actions.includes(key))) return false;
      request.resource = resource.id; request.changed = request.target !== resource.name; request.confirmed = false; back(d); return true;
    }
    if (name === "phone-request-confirm" && page.kind === "request") { const request = requestFor(d, page.request); if (!pending(d).includes(request)) return false; request.confirmed = !request.confirmed; return true; }
    if ((name === "phone-request-approve" || name === "phone-request-deny") && page.kind === "request") {
      const request = requestFor(d, page.request); if (!pending(d).includes(request)) return false;
      if (name === "phone-request-approve") {
        const resource = resourceFor(d, request.resource), source = sourceFor(d, request.source);
        if (!resource || !source.enabled || d.paused || request.changed && !request.confirmed || request.actions.some((key) => !resource.actions.includes(key))) return false;
        request.state = "approved"; d.grants.push({ source: request.source, resource: resource.id, actions: [...request.actions], lifetime: "task", task: request.task });
        const task = d.tasks.find((value) => value.id === request.task); task.state = "执行中"; d.notice = "已批准当前任务，将重新核验资源后继续（模拟）";
      } else { request.state = "denied"; d.notice = "已拒绝当前请求（模拟）"; }
      back(d); return true;
    }
    if (name.startsWith("phone-task-stop:") && page.kind === "tasks") {
      const id = name.slice(16), task = d.tasks.find((value) => value.id === id); if (!task) return false;
      d.tasks = d.tasks.filter((value) => value.id !== id); d.requests.forEach((request) => { if (request.task === id && request.state === "pending") request.state = "cancelled"; });
      d.grants = d.grants.filter((grant) => grant.lifetime !== "task" || grant.task !== id); d.notice = "已停止任务并清理临时授权；已发生的操作无法回滚（模拟）"; return true;
    }
    return false;
  }
  return { fresh, overlay, action, search };
}
