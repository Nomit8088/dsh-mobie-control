/**
 * Device management and authorization pages (docs/bridge/development.md).
 * Escape device-controlled data in markup and in the script bootstrap.
 */
/** One row of `GET /admin/bindings` (bridge.ts adminBindings()). */
export interface BindingItem {
  bindingId: string;
  deviceId: string;
  deviceName: string | null;
  platform: string | null;
  role: string;
  authEpoch: number;
  createdAt: number;
  certificateExpiresAt: number;
  revokedAt: number | null;
}

export interface BindingsPageData {
  hostId: string;
  items: BindingItem[];
  adminToken?: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** JSON for an inline <script>; "<" is escaped so data cannot close the tag. */
function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028|\u2029/g, (c) => (c === "\u2028" ? "\\u2028" : "\\u2029"));
}

/** Shared Neumorphism tokens + primitives used by every admin page. */
const ADMIN_CSS = `
    :root {
      --bg: #e0e5ec;
      --card-bg: #e0e5ec;
      --text: #2d3748;
      --text-muted: #718096;
      --accent: #3182ce;
      --accent-hover: #2b6cb0;
      --danger: #e53e3e;
      --danger-hover: #c53030;
      --shadow-raised: 8px 8px 16px #bebebe, -8px -8px 16px #ffffff;
      --shadow-inset: inset 3px 3px 6px #bebebe, inset -3px -3px 6px #ffffff;
      --shadow-sm: 4px 4px 8px #bebebe, -4px -4px 8px #ffffff;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      background: var(--bg); color: var(--text);
      min-height: 100vh; display: flex; flex-direction: column;
      align-items: center; justify-content: center; padding: 24px 16px;
    }
    .container { width: 100%; max-width: 480px; display: flex; flex-direction: column; gap: 20px; }
    .card {
      background: var(--card-bg); box-shadow: var(--shadow-raised); border-radius: 20px;
      padding: 28px 24px; display: flex; flex-direction: column; align-items: center;
      text-align: center; gap: 18px;
    }
    h1 { font-size: 22px; font-weight: 700; color: var(--text); display: flex; align-items: center; gap: 8px; }
    .subtitle { font-size: 14px; color: var(--text-muted); line-height: 1.5; }
    .btn {
      background: var(--card-bg); box-shadow: var(--shadow-sm); border: none; outline: none;
      border-radius: 10px; padding: 8px 16px; font-size: 14px; font-weight: 600; color: var(--text);
      cursor: pointer; display: inline-flex; align-items: center; gap: 6px; user-select: none;
      text-decoration: none;
    }
    .btn:hover { color: var(--accent); }
    .btn:active { box-shadow: var(--shadow-inset); }
    .btn:disabled { opacity: 0.45; cursor: not-allowed; color: var(--text-muted); }
    .btn-danger { color: var(--danger); }
    .btn-danger:hover { color: var(--danger-hover); }
    .badge {
      display: inline-flex; align-items: center; gap: 4px; font-size: 11px; font-weight: 700;
      padding: 3px 10px; border-radius: 999px; letter-spacing: 0.5px; box-shadow: var(--shadow-inset);
      color: var(--text-muted);
    }
    .badge-active { color: var(--accent); }
    .badge-revoked { color: var(--danger); }
    .toast { position: fixed; bottom: 24px; background: #2d3748; color: #ffffff; padding: 8px 18px; border-radius: 20px; font-size: 13px; opacity: 0; transition: opacity 0.2s ease; pointer-events: none; z-index: 100; }
    .toast.show { opacity: 1; }
    .toast.error { background: var(--danger); }
    .modal-mask {
      position: fixed; inset: 0; background: rgba(45, 55, 72, 0.42); display: flex;
      align-items: center; justify-content: center; padding: 24px 16px; z-index: 200;
    }
    .modal-mask[hidden] { display: none; }
    .modal { width: 100%; max-width: 440px; text-align: left; align-items: stretch; gap: 14px; }
    .modal h2 { font-size: 18px; font-weight: 700; }
    .modal-actions { display: flex; gap: 10px; justify-content: flex-end; margin-top: 4px; }
`;

/** Shared layout modifiers for the management page (top-aligned, wider). */
const BINDINGS_CSS = `
    body.layout-top { justify-content: flex-start; }
    .container.wide { max-width: 760px; }
    .list-actions { display: flex; justify-content: flex-end; }
    .list-card { align-items: stretch; text-align: left; gap: 14px; }
    .list-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
    .list-head h1 { font-size: 20px; }
    .count { font-size: 12px; color: var(--text-muted); }
    .binding {
      width: 100%; background: var(--card-bg); box-shadow: var(--shadow-sm); border-radius: 14px;
      padding: 16px 18px; display: flex; flex-direction: column; gap: 10px;
    }
    .binding.revoked { opacity: 0.72; }
    .binding-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .device-name { font-size: 16px; font-weight: 700; display: flex; align-items: center; gap: 8px; min-width: 0; }
    .device-name span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 6px 14px; font-size: 12px; color: var(--text-muted); }
    .meta div { display: flex; gap: 6px; min-width: 0; }
    .meta b { color: var(--text); font-weight: 600; white-space: nowrap; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; word-break: break-all; }
    .binding-actions { display: flex; gap: 10px; flex-wrap: wrap; justify-content: flex-end; }
    .empty { display: flex; flex-direction: column; align-items: center; gap: 16px; padding: 12px 0 4px; }
    .empty-icon { font-size: 40px; }
    .footnote { font-size: 12px; color: var(--text-muted); line-height: 1.6; text-align: left; }
    .modal-check { display: flex; align-items: flex-start; gap: 8px; font-size: 13px; color: var(--text); line-height: 1.5; }
    .modal-check input { margin-top: 3px; }
    .modal-input {
      width: 100%; padding: 10px 12px; font-size: 14px; color: var(--text);
      background: var(--card-bg); border: none; box-shadow: var(--shadow-inset); border-radius: 10px; outline: none;
    }
    .modal-hint { font-size: 12px; color: var(--text-muted); }
    .modal-hint.warn { color: var(--danger); font-weight: 600; }
`;

/** Minimal 401 page: no data, no token echo, same visual language. */
export function renderUnauthorizedHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>DSH Mobile · 需要管理凭据</title>
  <style>${ADMIN_CSS}  </style>
</head>
<body>
  <div class="container">
    <div class="card">
      <h1>🔒 需要管理凭据</h1>
      <p class="subtitle">管理接口现在要求 <strong>admin token</strong>。请从终端日志里复制带 token 的地址，<br>或读取本机文件 <span class="mono">$DSH_HOME/mobile-bridge/admin.token</span>。</p>
      <p class="subtitle">命令行示例：<br><span class="mono">curl -H "Authorization: Bearer &lt;token&gt;" http://127.0.0.1:&lt;adminPort&gt;/admin/bindings</span></p>
      <p class="footnote">该接口只监听 loopback；未携带有效 token 的请求一律返回 401。</p>
    </div>
  </div>
</body>
</html>`;
}

export function renderBindingsHtml(data: BindingsPageData, revokePath: string): string {
  const cards = data.items
    .slice()
    .sort((left, right) => Number(left.revokedAt !== null) - Number(right.revokedAt !== null) || right.createdAt - left.createdAt)
    .map((item, index) => renderBindingCard(item, index))
    .join("\n");
  const body =
    data.items.length === 0
      ? `      <div class="empty">
        <div class="empty-icon">📭</div>
        <p class="subtitle">暂无本机设备绑定</p>
      </div>`
      : `${cards}`;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>DSH Mobile · 本机设备绑定</title>
  <style>${ADMIN_CSS}${BINDINGS_CSS}  </style>
</head>
<body class="layout-top">
  <main class="container wide">
    <div class="list-actions">
      <button type="button" class="btn" id="btn-reload">刷新列表</button>
    </div>
    <div class="card list-card">
      <div class="list-head">
        <h1>🖥️ 本机设备绑定</h1>
        <span class="count" id="count">共 ${data.items.length} 条绑定 · 主机 ${escapeHtml(data.hostId.slice(0, 10))}…</span>
      </div>
${body}
      <p class="footnote">说明：当前 bridge 不采集设备的「最后活跃时间 / IP 区域」，因此列表不展示该字段（不虚构数据）。<br>
      解绑只吊销单条 binding；「吊销此设备」会同时吊销该 deviceId 下的全部 binding，并关闭在线连接，不可撤销。</p>
    </div>
  </main>

  <div class="modal-mask" id="confirm-mask" hidden>
    <div class="card modal" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
      <h2 id="confirm-title">确认操作</h2>
      <p class="subtitle" id="confirm-desc"></p>
      <label class="modal-check"><input type="checkbox" id="confirm-check"> 我已知晓该操作不可撤销</label>
      <input class="modal-input" id="confirm-input" autocomplete="off" spellcheck="false" placeholder="">
      <p class="modal-hint" id="confirm-hint"></p>
      <div class="modal-actions">
        <button class="btn" id="confirm-cancel" onclick="closeConfirm()">取消</button>
        <button class="btn btn-danger" id="confirm-submit" disabled onclick="submitConfirm()">确认执行</button>
      </div>
    </div>
  </div>

  <div class="toast" id="toast"></div>
  <script>
    var state = ${safeJson({ adminToken: data.adminToken ?? null, revokePath })};
    var pendingAction = null;

    function authHeaders(contentType) {
      var headers = {};
      if (contentType) headers["content-type"] = contentType;
      // A cookie-authenticated surface renders no token; the DSH browser cookie
      // rides along with same-origin fetches automatically.
      if (state.adminToken) headers["authorization"] = "Bearer " + state.adminToken;
      return headers;
    }
    function showToast(msg, isError) {      var el = document.getElementById("toast");
      el.textContent = msg; el.classList.add("show");
      el.classList.toggle("error", !!isError);
      setTimeout(function () { el.classList.remove("show"); }, 2600);
    }
    function fmtTime(text) {
      var ts = Number(text);
      if (!ts) return "-";
      try { return new Date(ts).toLocaleString(); } catch (e) { return new Date(ts).toISOString(); }
    }
    function formatTimes() {
      var nodes = document.querySelectorAll("time[data-ts]");
      for (var i = 0; i < nodes.length; i += 1) {
        var ts = Number(nodes[i].getAttribute("data-ts"));
        nodes[i].textContent = ts ? fmtTime(ts) : "未记录";
      }
    }
    function openConfirm(button) {
      var kind = button.getAttribute("data-action");
      var display = button.getAttribute("data-display");
      var expect = button.getAttribute("data-expect");
      pendingAction = {
        kind: kind,
        bindingId: button.getAttribute("data-binding-id"),
        deviceId: button.getAttribute("data-device-id"),
        expect: expect,
        label: display,
      };
      var title = kind === "device" ? "吊销此设备" : "解绑此绑定";
      var desc = kind === "device"
        ? "将吊销设备 " + display + " 名下的全部 binding，并立即关闭其在线连接；该设备需要新的授权才能再次连接。"
        : "将吊销设备 " + display + " 的单条绑定；该设备需要新的授权才能再次连接，其他绑定不受影响。";
      document.getElementById("confirm-title").textContent = title;
      document.getElementById("confirm-desc").textContent = desc;
      var input = document.getElementById("confirm-input");
      input.value = ""; input.placeholder = "请输入：" + display;
      document.getElementById("confirm-check").checked = false;
      document.getElementById("confirm-submit").disabled = true;
      document.getElementById("confirm-hint").textContent = "需要同时勾选确认框并输入上方的名称。";
      document.getElementById("confirm-hint").className = "modal-hint";
      document.getElementById("confirm-mask").hidden = false;
      input.focus();
    }
    function closeConfirm() {
      pendingAction = null;
      document.getElementById("confirm-mask").hidden = true;
    }
    function confirmReady() {
      if (!pendingAction) return false;
      var checked = document.getElementById("confirm-check").checked;
      var typed = document.getElementById("confirm-input").value.trim();
      return checked && typed.toLowerCase() === String(pendingAction.expect).toLowerCase();
    }
    function syncSubmit() {
      var ready = confirmReady();
      document.getElementById("confirm-submit").disabled = !ready;
      var hint = document.getElementById("confirm-hint");
      var checked = document.getElementById("confirm-check").checked;
      var typed = document.getElementById("confirm-input").value.trim();
      if (!checked) { hint.textContent = "请先勾选「我已知晓该操作不可撤销」。"; hint.className = "modal-hint"; }
      else if (typed.toLowerCase() !== String(pendingAction ? pendingAction.expect : "").toLowerCase()) { hint.textContent = "输入的名称不匹配，请重新输入。"; hint.className = "modal-hint warn"; }
      else { hint.textContent = "确认无误，可以执行。"; hint.className = "modal-hint"; }
    }
    function submitConfirm() {
      if (!confirmReady() || !pendingAction) return;
      var payload = pendingAction.kind === "binding"
        ? { bindingId: pendingAction.bindingId, confirm: pendingAction.expect }
        : { deviceId: pendingAction.deviceId, confirm: pendingAction.expect };
      var submit = document.getElementById("confirm-submit");
      submit.disabled = true;
      fetch(state.revokePath, {
        method: "POST",
        headers: authHeaders("application/json"),
        body: JSON.stringify(payload),
      }).then(function (response) {
        return response.text().then(function (text) {
          var json;
          try { json = JSON.parse(text); } catch (e) { json = undefined; }
          if (!response.ok) throw new Error((json && json.error) ? String(json.error) : ("HTTP " + response.status));
          return json || {};
        });
      }).then(function (result) {
        closeConfirm();
        showToast("操作成功，列表即将刷新…");
        setTimeout(function () { location.reload(); }, 700);
      }).catch(function (error) {
        showToast("操作失败: " + error.message, true);
        submit.disabled = false;
      });
    }
    window.addEventListener("DOMContentLoaded", function () {
      formatTimes();
      document.getElementById("btn-reload").addEventListener("click", function () { location.reload(); });
      var check = document.getElementById("confirm-check");
      var input = document.getElementById("confirm-input");
      check.addEventListener("change", syncSubmit);
      input.addEventListener("input", syncSubmit);
      var actions = document.querySelectorAll("[data-action]");
      for (var i = 0; i < actions.length; i += 1) actions[i].addEventListener("click", function () { openConfirm(this); });
      input.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !document.getElementById("confirm-submit").disabled) submitConfirm();
        if (event.key === "Escape") closeConfirm();
      });
      document.getElementById("confirm-mask").addEventListener("click", function (event) {
        if (event.target === document.getElementById("confirm-mask")) closeConfirm();
      });
    });
  </script>
</body>
</html>`;
}

function renderBindingCard(item: BindingItem, index: number): string {
  const revoked = item.revokedAt !== null;
  const name = item.deviceName && item.deviceName.length > 0 ? item.deviceName : item.deviceId.slice(0, 8) + "…";
  const platform = item.platform && item.platform.length > 0 ? item.platform : "未上报";
  const expectValue = item.deviceName && item.deviceName.length > 0 ? item.deviceName : item.deviceId;
  const expectedDisplay = item.deviceName && item.deviceName.length > 0 ? item.deviceName : item.deviceId.slice(0, 8);
  const shared = `data-binding-id="${escapeHtml(item.bindingId)}" data-device-id="${escapeHtml(item.deviceId)}" data-expect="${escapeHtml(expectValue)}" data-display="${escapeHtml(expectedDisplay)}"`;
  const revokedLabel = revoked && item.revokedAt !== null
    ? `已吊销 · ${escapeHtml(new Date(item.revokedAt).toLocaleString("zh-CN"))}`
    : "";
  const actions = revoked
    ? `        <div class="binding-actions"><span class="footnote" id="revoked-at-${index}">${revokedLabel}</span></div>`
    : `        <div class="binding-actions">
          <button class="btn" data-action="binding" ${shared}>解绑此绑定</button>
          <button class="btn btn-danger" data-action="device" ${shared}>吊销此设备</button>
        </div>`;
  return `      <div class="binding${revoked ? " revoked" : ""}" id="binding-${index}">
        <div class="binding-top">
          <div class="device-name"><span title="${escapeHtml(item.deviceId)}">${escapeHtml(name)}</span></div>
          <span class="badge ${revoked ? "badge-revoked" : "badge-active"}">${revoked ? "已吊销" : "有效"}</span>
        </div>
        <div class="meta">
          <div><b>设备 ID</b><span class="mono" title="${escapeHtml(item.deviceId)}">${escapeHtml(item.deviceId.slice(0, 8))}…</span></div>
          <div><b>平台</b><span>${escapeHtml(platform)}</span></div>
          <div><b>角色</b><span>${escapeHtml(item.role)}</span></div>
          <div><b>绑定时间</b><time data-ts="${item.createdAt}">${escapeHtml(new Date(item.createdAt).toISOString())}</time></div>
          <div><b>证书到期</b><time data-ts="${item.certificateExpiresAt}">${escapeHtml(new Date(item.certificateExpiresAt).toISOString())}</time></div>
          <div><b>授权轮次</b><span>authEpoch ${item.authEpoch}</span></div>
          <div><b>绑定 ID</b><span class="mono" title="${escapeHtml(item.bindingId)}">${escapeHtml(item.bindingId.slice(0, 8))}…</span></div>
        </div>
${actions}
      </div>`;
}
