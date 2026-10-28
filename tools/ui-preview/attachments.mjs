/** Inline attachment preview mirrors the native composer; all selections are fixtures. */
export const ATTACHMENT_CSS = `
.composer-submit{display:flex;align-items:center;gap:2px;flex:none}.composer-wrap{background:var(--bg);padding-top:0;padding-bottom:20px}.composer{gap:2px}.config-row button{line-height:28px}.attachment-dock{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;padding:8px 0 4px}.attachment-choice{min-height:88px;border:1px solid var(--border);border-radius:16px;background:var(--bgRow);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;font-size:13px}.attachment-plus{background:var(--bgPill)!important;border-radius:22px!important;flex-shrink:0}.attachment-tray{padding:8px 0;min-width:0}.attachment-count{display:block;font-size:11px;color:var(--textSecondary);margin-bottom:6px}.attachment-tiles{display:flex;gap:8px;overflow:auto;padding:0 0 2px;scrollbar-width:thin}.attachment-tile{width:64px;height:64px;position:relative;flex-shrink:0}.attachment-image,.attachment-file{width:64px;height:64px;border-radius:12px;background:var(--bgRow);object-fit:cover}.attachment-file{border:1px solid var(--border);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:4px}.attachment-file span{font-size:10px;color:var(--textTertiary);max-width:56px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.attachment-remove{position:absolute;right:2px;top:2px;width:20px;height:20px;border-radius:10px;border:1px solid var(--borderStrong);background:var(--bgElevated);display:grid;place-items:center;padding:0}.attachment-remove::before{content:"";position:absolute;inset:-8px}.message-attachments{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:6px}.message-attachment{display:flex;align-items:center;gap:7px;padding:8px 10px;border:1px solid var(--border);border-radius:12px;min-width:0;background:var(--bg)}.message-attachment b{font-size:12px;overflow-wrap:anywhere}.message-attachment small{display:block;font-size:10px;color:var(--textTertiary);margin-top:3px}.attachment-note{font-size:10px;color:var(--textTertiary);padding:5px 0 0;text-align:center}.preview-links{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0}.preview-links a{font-size:12px;color:#52525b;border:1px solid #ceced2;border-radius:18px;padding:7px 12px;text-decoration:none;background:#f4f4f5}
`;

/** Serialised into the standalone preview. Do not reference module scope here. */
export function createAttachmentPreview({ escapeHtml, icon, isBusy }) {
  const picture = "data:image/svg+xml;charset=utf-8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><rect width="256" height="256" fill="#cbd5df"/><circle cx="185" cy="65" r="25" fill="#f8fafc"/><path d="M0 211 78 108l58 66 38-43 82 80v45H0Z" fill="#64778b"/><path d="m0 232 78-85 69 85Z" fill="#405466"/></svg>');
  const options = { camera: { kind: "image", name: "拍摄照片.jpg", meta: "图片 · 1024×1024", uri: picture }, library: { kind: "image", name: "参考图片.jpg", meta: "图片 · 2048×1536", uri: picture }, files: { kind: "file", name: "需求说明.pdf", meta: "文件 · 245 KB" } };
  function fresh(scenario = {}) {
    return { dockOpen: scenario.dockOpen === true, items: (scenario.attachments ?? []).map((source, index) => ({ ...options[source], id: `attachment-${index + 1}` })), sequence: (scenario.attachments?.length ?? 0) + 1 };
  }
  const canSend = (s) => s.draft.trim().length > 0 || s.attachments.items.length > 0;
  function sendButton(s) {
    const sendable = canSend(s), busy = isBusy(s), chat = Boolean(s.route);
    const name = chat && busy ? "stop" : chat ? "slash" : "sliders";
    const label = chat && busy ? "停止当前回合" : chat ? "命令" : "快捷控制";
    const action = chat && busy ? "stop" : chat ? "command-picker" : "commands";
    return `${!sendable ? `<button type="button" class="icon-btn" aria-label="${label}" data-action="${action}">${icon(name, 18)}</button>` : ""}${sendable && busy ? `<button type="button" class="icon-btn send-mode" aria-label="选择发送模式" data-action="send-mode">${icon("sliders", 17)}</button>` : ""}<button type="submit" class="icon-btn send-btn" aria-label="发送模拟指令"${!sendable || s.state !== "connected" ? ' disabled aria-disabled="true" style="opacity:.5"' : ""} data-send>${icon("arrow", 18)}</button>`;
  }
  function tray(s) {
    const items = s.attachments.items;
    if (!items.length) return "";
    return `<div class="attachment-tray"><span class="attachment-count" aria-live="polite">附件 ${items.length}/6${items.length === 6 ? " · 已达上限，请先移除一个附件" : ""}</span><div class="attachment-tiles">${items.map((item) => `<div class="attachment-tile">${item.kind === "image" ? `<img class="attachment-image" src="${item.uri}" alt="${escapeHtml(item.name)}">` : `<div class="attachment-file">${icon("file", 20)}<span>${escapeHtml(item.name)}</span></div>`}<button type="button" class="attachment-remove" aria-label="移除附件 ${escapeHtml(item.name)}" data-action="attachment-remove:${item.id}">${icon("close", 9)}</button></div>`).join("")}</div></div>`;
  }
  function composer(s, configHtml) {
    const opened = s.attachments.dockOpen;
    const capsule = `<form class="composer"><button type="button" class="icon-btn attachment-plus" aria-label="${opened ? "收起附件菜单" : "添加附件"}" aria-expanded="${opened}" data-action="attachments">${icon(opened ? "circle-close" : "plus", 18)}</button><input aria-label="模拟指令" placeholder="${s.route ? "发送消息…" : ""}" value="${escapeHtml(s.draft)}" data-draft autocomplete="off"><span class="composer-submit">${sendButton(s)}</span></form>`;
    const dock = `<div class="attachment-dock" aria-label="附件选择">${[["camera", "拍照", "拍照"], ["library", "相册", "从相册选择照片"], ["files", "文件", "选择文件"]].map(([source, label, aria]) => `<button type="button" class="attachment-choice" aria-label="${aria}" data-action="attachment-pick:${source}"${s.attachments.items.length >= 6 ? " disabled" : ""}>${icon(source === "files" ? "file" : source === "library" ? "gallery" : "camera", 22)}<span>${label}</span></button>`).join("")}</div>`;
    return `<div class="composer-wrap">${opened ? capsule + tray(s) + dock : configHtml + tray(s) + capsule}</div>`;
  }
  function action(s, name) {
    const [kind, value] = name.split(":");
    if (kind === "attachments") {
      if (s.state !== "connected") return "电脑未连接，连接后可添加附件。";
      s.attachments.dockOpen = !s.attachments.dockOpen;
      return true;
    }
    if (kind === "attachment-remove") { s.attachments.items = s.attachments.items.filter((item) => item.id !== value); return true; }
    if (kind !== "attachment-pick" || !options[value]) return false;
    if (s.state !== "connected") return "电脑未连接，连接后可添加附件。";
    if (s.attachments.items.length >= 6) return "最多可添加 6 个附件，请先移除一个。";
    s.attachments.items.push({ ...options[value], id: `attachment-${s.attachments.sequence++}` });
    return "已添加示例附件；预览未访问真实相机、相册或文件。";
  }
  function message(items = []) {
    if (!items.length) return "";
    return `<div class="message-attachments">${items.map((item) => `<div class="message-attachment">${icon(item.kind === "image" ? "gallery" : "file", 18)}<span><b>${escapeHtml(item.name)}</b><small>${escapeHtml(item.meta)}</small></span></div>`).join("")}</div>`;
  }
  function syncSend(root, s) {
    const target = root.querySelector(".composer-submit");
    if (target) target.innerHTML = sendButton(s);
  }
  function take(s) { const items = s.attachments.items.map((item) => ({ ...item })); s.attachments = fresh(); return items; }
  return { fresh, composer, action, message, syncSend, canSend, take };
}
