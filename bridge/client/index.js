/**
 * Browser half of `@dsh-mobile/bridge`.
 *
 * Hand-authored in the exact shape `@deepseek-ai/dsh-client-modules` expects:
 * executing the file only registers a factory; the module body runs when the
 * Plugins page first materialises it. There is no bundler in this repository,
 * so this file is the built artifact as well as the source — keep it plain
 * ES2020 with no syntax the served browser would need transpiling.
 *
   * Contract notes (verified against DSH 0.3.0-rc.4 sources):
 *   - `require` resolves only the shell's frozen platform table (react,
 *     react/jsx-runtime, @deepseek-ai/cordis, dsh-client-ui-slots, ...). The
 *     settings/config-services are reached as *services* (`ctx.configForms`),
 *     never as modules.
 *   - `dsh-settings` derives a namespace per Loader entry from
 *     `entry.options.id`, so this page reads `configForms.get("mobile-bridge")`
 *     — the id `cordis.patch.yml` declares.
 *   - `plugins.bundle.config` is keyed by package name. The page owner does not
 *     pass a `form`, so the registration reads the form itself and registers
 *     only while the Host actually serves the namespace (`whileServed`).
 */
window.__ModuleLoader__.load({
  id: "@dsh-mobile/bridge",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    var React = require("react");
    var h = React.createElement;

    /** Loader entry id and settings namespace — one string, two roles. */
    var NS = "mobile-bridge";
    /** Bundle package name, the key `plugins.bundle.config` is registered under. */
    var BUNDLE = "@dsh-mobile/bridge";

    var inject = ["slots", "locale", "configForms"];

    var zh = {
      queue: "本人待发队列", choose: "选择 DSH 会话", pause: "暂停", resume: "继续", clear: "清空待发", edit: "编辑", remove: "移除",
      applying: "等待节点确认", stale: "当前无可用队列，或节点已离线", changed: "操作未确认，请核对最新队列", confirm: "清空所有尚未发送的消息？",
      waiting: "等待中", sending: "发送中", accepted: "已接收", unknown: "结果未知", running: "运行中", stopped: "已停止", completed: "已完成", failed: "失败", conflict: "写入冲突", idle: "空闲",
      summary: "Tailscale 虚拟内网桥：手机 App 连本机 DSH 的端口与默认 Workspace。",
      title: "DSH Mobile Tailscale 桥",
      intro: "手机 App 通过这里配置的端口直连本机 DSH。所有改动写入当前 profile，重启 DSH 后生效。",
      loading: "正在读取 Host 配置…",
      unavailable: "当前部署没有向浏览器开放该配置项。",
      readonly: "这份部署的配置是只读的，改动不会被保存。",
      save: "保存",
      saving: "保存中…",
      saved: "已保存",
      saveFailed: "Host 拒绝了这次修改，已保留你的草稿。",
      reset: "重置为默认",
      overridden: "已覆盖",
      restartHint: "改动只写入当前 profile；bridge 在启动时读取这些值，因此需要重启 DSH 才生效。",
      restarted: "需重启",
      invalid: "有字段格式不正确，先修正再保存。",
      "f:hostName": "电脑显示名称",
      "h:hostName": "手机上看到的电脑名；留空则使用「DSH Host」。",
      "f:port": "手机连接端口",
      "h:port": "TLS/WSS 监听端口，默认 3780。",
      "f:adminPort": "本机管理端口",
      "h:adminPort": "仅监听 127.0.0.1，默认 3781。",
      "f:maxMessages": "历史消息条数",
      "h:maxMessages": "一次订阅/翻页拉取的消息条数。",
      "f:outboundMaxBytes": "单帧字节上限",
      "h:outboundMaxBytes": "超过上限会断开连接让手机重新同步。",
      "f:defaultWorkspacePath": "默认 Workspace 目录",
      "h:defaultWorkspacePath": "手机新建会话默认加入的目录；留空则不分组。",
      "f:ensureDefaultWorkspace": "目录不存在时自动创建",
      "h:ensureDefaultWorkspace": "关闭时目录不存在会报错，而不是静默降级。",
      "f:dispatchConfigEnabled": "派发前核对模型与思考强度",
      "h:dispatchConfigEnabled": "默认开启。仅供已授权的 Bot 使用，保存后重启 DSH 生效。",
      "f:dispatchConfigMandatory": "强制使用新版派发",
      "h:dispatchConfigMandatory": "默认关闭。开启后拒绝旧版派发，若同时关闭模型核对，Bot 将无法连接。关闭此项仍须遵守平台策略。",
      "sl:title": "个人技能库健康状态",
      "sl:refresh": "刷新",
      "sl:refreshing": "刷新中…",
      "sl:loading": "正在读取健康状态…",
      "sl:unavailable": "当前宿主未提供个人技能库健康接口（仅支持只读状态查看）。",
      "sl:scopeCallout": "工具范围提示：cetus_skill_sync 仅在 DSH 会话内可用，且仅当本机开启个人技能库模式时注册；不会暴露给 Bot 或手机 App。根目录路径请在 profile 配置中维护，此处仅只读展示。",
      "sl:badge:healthy": "运行正常",
      "sl:badge:attention": "需要处理",
      "sl:badge:disabled": "未开启",
      "sl:badge:error": "配置异常",
      "sl:c:config": "配置状态",
      "sl:c:control": "平台控制开关",
      "sl:c:takenOver": "接管状态",
      "sl:c:gateway": "Gateway",
      "sl:c:tool": "同步工具",
      "sl:c:hook": "审批钩子",
      "sl:v:valid": "有效",
      "sl:v:invalid": "无效",
      "sl:v:disabled": "未开启",
      "sl:v:enabled": "已开启",
      "sl:v:off": "已关闭",
      "sl:v:yes": "已接管",
      "sl:v:no": "未接管",
      "sl:v:registered": "已注册",
      "sl:v:unregistered": "未注册",
      "sl:v:supported": "支持",
      "sl:v:unsupported": "不支持",
      "sl:v:offline": "离线",
      "sl:v:unknown": "未知",
      "sl:v:revoked": "已撤销",
      "sl:counts": "已纳管 {m} · 冲突 {c} · 未纳管 {u} · 已排除 {e}",
      "sl:paused": "已暂停",
      "sl:lastSync": "最近同步",
      "sl:p:root-unavailable": "技能根目录不可访问",
      "sl:p:state-unavailable": "私有状态目录不可访问",
      "sl:p:state-missing": "缺少 state.json",
      "sl:p:state-unreadable": "state.json 无法读取",
      "sl:p:root-overlap": "目录重叠",
      "sl:p:root-changed": "根目录已变更",
      "sl:p:mass-missing": "大量技能缺失",
      "sl:o:synced": "已同步",
      "sl:o:partial": "部分完成",
      "sl:o:paused": "已暂停",
      "sl:o:revoked": "授权已撤销",
      "sl:o:offline": "离线",
      "sl:o:unsupported": "Gateway 不支持",
      "sl:o:pending-takeover": "等待接管",
      "sl:next": "下一步建议",
      "sl:na:none": "当前无需处理。",
      "sl:na:enable-library": "请在 profile 中开启 platformSkillLibrary 后重启 DSH。",
      "sl:na:set-private-root": "请在 profile 中配置绝对路径 platformSkillRoot。",
      "sl:na:set-user-root": "请在 profile 中配置绝对路径 platformSkillLibrary.userRoot。",
      "sl:na:separate-roots": "platformSkillRoot 与 userRoot 不能相互包含，请分开配置。",
      "sl:na:enable-platform-control": "请开启 platformControlEnabled。",
      "sl:na:configure-platform": "请配置 platformOrigin 与 platformId 以启用平台控制面。",
      "sl:na:fix-config": "请检查 profile 中的个人技能库配置。",
      "sl:na:restore-user-root": "请确认个人技能根目录已挂载且可访问。",
      "sl:na:restore-private-root": "请确认私有状态目录 platformSkillRoot 可访问。",
      "sl:na:recover-state": "检测到备份但缺少 state.json，请先人工核查私有状态目录。",
      "sl:na:repair-state": "私有状态文件损坏，请先人工核查并恢复。",
      "sl:na:verify-user-root": "技能根目录实体已变更，请核实后处理。",
      "sl:na:review-missing-skills": "大量技能目录同时缺失，同步已暂停；请确认磁盘/同步盘状态。",
      "sl:na:resolve-pause": "同步已暂停，请先排查暂停原因。",
      "sl:na:restore-authorization": "本机授权已撤销，请在平台侧恢复授权。",
      "sl:na:upgrade-gateway": "当前 Gateway 未开启个人技能库模式，请升级或开启。",
      "sl:na:check-gateway": "Gateway 暂不可达，恢复后会自动重试。",
      "sl:na:check-host-tools": "宿主 tools 服务不可用或注册失败，请检查 DSH 环境。",
      "sl:na:enable-approval-hook": "未注册 tools/pre-execute 审批钩子，写操作将无法弹窗确认。",
      "sl:na:takeover-required": "请在 DSH 会话中运行 /cetus-skill-sync 并执行 takeover 完成首次接管。",
      "sl:na:resolve-conflicts": "存在技能冲突，请在 DSH 会话中使用 diff 查看并 resolve。",
      "sl:na:review-deletions": "有本地删除待确认，请在 DSH 会话中 confirm-delete 或 restore-local。",
      "sl:na:review-failures": "存在失败或无效技能，请在 DSH 会话中排查后执行 retry。",
      "sl:na:run-sync": "请在 DSH 会话中运行一次 sync 以确认 Gateway 状态。",
    };

    var en = {
      queue: "Personal outbox", choose: "Choose a DSH session", pause: "Pause", resume: "Resume", clear: "Clear pending", edit: "Edit", remove: "Remove",
      applying: "Waiting for node confirmation", stale: "No live queue available", changed: "Change unconfirmed. Check the current queue.", confirm: "Clear all unsent messages?",
      waiting: "Waiting", sending: "Sending", accepted: "Accepted", unknown: "Unknown", running: "Running", stopped: "Stopped", completed: "Completed", failed: "Failed", conflict: "Write conflict", idle: "Idle",
      summary: "Tailscale bridge: the port the phone app uses to reach this DSH, plus its default workspace.",
      title: "DSH Mobile Tailscale bridge",
      intro: "The phone app connects directly to this DSH over the port configured here. Changes are written to the active profile and apply after a DSH restart.",
      loading: "Reading the Host configuration…",
      unavailable: "This deployment does not expose that configuration to the browser.",
      readonly: "This deployment stores configuration read-only; changes will not be saved.",
      save: "Save",
      saving: "Saving…",
      saved: "Saved",
      saveFailed: "The Host rejected this change; your draft was kept.",
      reset: "Reset to default",
      overridden: "Overridden",
      restartHint: "Changes are written to the active profile only; the bridge reads them at start-up, so a DSH restart is required.",
      restarted: "needs restart",
      invalid: "Some fields are invalid; fix them before saving.",
      "f:hostName": "Computer display name",
      "h:hostName": "Shown on the phone. Empty falls back to “DSH Host”.",
      "f:port": "Phone-facing port",
      "h:port": "TLS/WSS listener port; default 3780.",
      "f:adminPort": "Admin port",
      "h:adminPort": "Loopback-only admin surface; default 3781.",
      "f:maxMessages": "History message window",
      "h:maxMessages": "Messages fetched per subscribe or page.",
      "f:outboundMaxBytes": "Outbound frame budget",
      "h:outboundMaxBytes": "Exceeding it closes the connection so the phone resyncs.",
      "f:defaultWorkspacePath": "Default workspace path",
      "h:defaultWorkspacePath": "New phone sessions join this workspace; empty leaves them ungrouped.",
      "f:ensureDefaultWorkspace": "Create that workspace when missing",
      "h:ensureDefaultWorkspace": "Off reports an error instead of silently degrading.",
      "f:dispatchConfigEnabled": "Review model and reasoning effort before dispatch",
      "h:dispatchConfigEnabled": "On by default for authorized bots. Restart DSH after saving.",
      "f:dispatchConfigMandatory": "Require the new dispatch flow",
      "h:dispatchConfigMandatory": "Off by default. Blocks legacy dispatch. If model review is also off, bots cannot connect. Platform restrictions still apply when unchecked.",
      "sl:title": "Personal skill library health",
      "sl:refresh": "Refresh",
      "sl:refreshing": "Refreshing…",
      "sl:loading": "Reading health status…",
      "sl:unavailable": "Skill library health endpoint is unavailable on this host (read-only view).",
      "sl:scopeCallout": "Tool scope: cetus_skill_sync is DSH-session-only and registered only when personal skill library mode is enabled on this host. It is not exposed to Bots or mobile apps. Root paths are configured only in the profile (read-only here).",
      "sl:badge:healthy": "Healthy",
      "sl:badge:attention": "Needs attention",
      "sl:badge:disabled": "Disabled",
      "sl:badge:error": "Invalid config",
      "sl:c:config": "Config state",
      "sl:c:control": "Platform control",
      "sl:c:takenOver": "Takeover",
      "sl:c:gateway": "Gateway",
      "sl:c:tool": "Sync tool",
      "sl:c:hook": "Approval hook",
      "sl:v:valid": "Valid",
      "sl:v:invalid": "Invalid",
      "sl:v:disabled": "Disabled",
      "sl:v:enabled": "Enabled",
      "sl:v:off": "Off",
      "sl:v:yes": "Taken over",
      "sl:v:no": "Not yet",
      "sl:v:registered": "Registered",
      "sl:v:unregistered": "Missing",
      "sl:v:supported": "Supported",
      "sl:v:unsupported": "Unsupported",
      "sl:v:offline": "Offline",
      "sl:v:unknown": "Unknown",
      "sl:v:revoked": "Revoked",
      "sl:counts": "Managed {m} · Conflict {c} · Unmanaged {u} · Excluded {e}",
      "sl:paused": "Paused",
      "sl:lastSync": "Last sync",
      "sl:p:root-unavailable": "Skill root unavailable",
      "sl:p:state-unavailable": "Private state directory unavailable",
      "sl:p:state-missing": "state.json missing",
      "sl:p:state-unreadable": "state.json unreadable",
      "sl:p:root-overlap": "Roots overlap",
      "sl:p:root-changed": "Skill root changed",
      "sl:p:mass-missing": "Many skills missing",
      "sl:o:synced": "Synced",
      "sl:o:partial": "Partial",
      "sl:o:paused": "Paused",
      "sl:o:revoked": "Revoked",
      "sl:o:offline": "Offline",
      "sl:o:unsupported": "Unsupported",
      "sl:o:pending-takeover": "Pending takeover",
      "sl:next": "Next step",
      "sl:na:none": "No action needed.",
      "sl:na:enable-library": "Enable platformSkillLibrary in the profile and restart DSH.",
      "sl:na:set-private-root": "Set an absolute platformSkillRoot in the profile.",
      "sl:na:set-user-root": "Set an absolute platformSkillLibrary.userRoot in the profile.",
      "sl:na:separate-roots": "platformSkillRoot and userRoot must not overlap.",
      "sl:na:enable-platform-control": "Enable platformControlEnabled in the profile.",
      "sl:na:configure-platform": "Configure platformOrigin and platformId to enable the platform plane.",
      "sl:na:fix-config": "Check the personal skill library settings in the profile.",
      "sl:na:restore-user-root": "Ensure the personal skill root is mounted and accessible.",
      "sl:na:restore-private-root": "Ensure the private platformSkillRoot directory is accessible.",
      "sl:na:recover-state": "Backups exist without state.json; inspect the private state directory before taking over again.",
      "sl:na:repair-state": "Private state.json is unreadable; inspect and restore it.",
      "sl:na:verify-user-root": "The skill root directory identity changed; verify it before resuming.",
      "sl:na:review-missing-skills": "Many skill folders disappeared at once and sync is paused; check disk or sync-drive state.",
      "sl:na:resolve-pause": "Sync is paused; resolve the reported pause reason.",
      "sl:na:restore-authorization": "Host authorization was revoked; restore it on the platform side.",
      "sl:na:upgrade-gateway": "Gateway does not have personal skill library mode enabled.",
      "sl:na:check-gateway": "Gateway is offline; sync will retry when reachable.",
      "sl:na:check-host-tools": "Host tools service is unavailable or registration failed.",
      "sl:na:enable-approval-hook": "The tools/pre-execute approval hook is not registered.",
      "sl:na:takeover-required": "Run /cetus-skill-sync in a DSH session and confirm takeover.",
      "sl:na:resolve-conflicts": "Resolve conflicts via diff and preview/confirm in a DSH session.",
      "sl:na:review-deletions": "Confirm pending deletions or run restore-local in a DSH session.",
      "sl:na:review-failures": "Inspect failed or invalid skills and run retry after fixing.",
      "sl:na:run-sync": "Run sync in a DSH session to check Gateway support.",
    };

    /** Editable fields, in display order. `restarted` marks values read at start-up. */
    var FIELDS = [
      { key: "hostName", kind: "string", restarted: false },
      { key: "port", kind: "number", restarted: true },
      { key: "adminPort", kind: "number", restarted: true },
      { key: "maxMessages", kind: "number", restarted: false },
      { key: "outboundMaxBytes", kind: "number", restarted: false },
      { key: "defaultWorkspacePath", kind: "string", restarted: false },
      { key: "ensureDefaultWorkspace", kind: "boolean", restarted: false },
      { key: "dispatchConfigEnabled", kind: "boolean", restarted: true, defaultValue: true },
      { key: "dispatchConfigMandatory", kind: "boolean", restarted: true, defaultValue: false },
    ];

    var S = {
      card: { display: "flex", flexDirection: "column", gap: "14px", maxWidth: "760px" },
      heading: { margin: 0, fontSize: "16px", fontWeight: 600, color: "var(--dsw-alias-label-primary, inherit)" },
      intro: { margin: 0, fontSize: "13px", lineHeight: 1.6, color: "var(--dsw-alias-label-tertiary, #6b7280)" },
      row: { display: "flex", flexDirection: "column", gap: "6px" },
      labelLine: { display: "flex", alignItems: "baseline", gap: "8px", fontSize: "13px", fontWeight: 600, color: "var(--dsw-alias-label-primary, inherit)" },
      tag: { fontSize: "11px", fontWeight: 600, padding: "1px 6px", borderRadius: "6px", background: "var(--dsw-alias-bg-layer-3, #eef2f7)", color: "var(--dsw-alias-label-tertiary, #6b7280)" },
      hint: { margin: 0, fontSize: "12px", lineHeight: 1.5, color: "var(--dsw-alias-label-tertiary, #6b7280)" },
      // Every colour below is a real theme token: the shell redefines these per
      // light/dark theme, while a wrong name silently falls back and can leave
      // near-white text on a white field.
      input: { width: "100%", boxSizing: "border-box", padding: "7px 10px", fontSize: "13px", borderRadius: "8px", border: "0.5px solid var(--dsw-alias-border-l2, #cbd5e1)", background: "var(--dsw-alias-bg-layer-2, #fff)", color: "var(--dsw-alias-label-primary, inherit)", font: "inherit" },
      check: { display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", color: "var(--dsw-alias-label-primary, inherit)" },
      actions: { display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" },
      button: { padding: "7px 16px", fontSize: "13px", fontWeight: 600, borderRadius: "8px", cursor: "pointer", border: "0.5px solid var(--dsw-alias-border-l2, #cbd5e1)", background: "var(--dsw-alias-bg-layer-2, #f1f5f9)", color: "var(--dsw-alias-label-primary, inherit)" },
      primary: { background: "var(--dsw-alias-button-primary-fill, #2563eb)", borderColor: "transparent", color: "var(--dsw-alias-label-primary-inverted, #fff)" },
      status: { fontSize: "12px", color: "var(--dsw-alias-label-tertiary, #6b7280)" },
      error: { fontSize: "12px", color: "var(--dsw-alias-state-error-primary, #dc2626)" },
      divider: { height: "0.5px", background: "var(--dsw-alias-border-l2, #e2e8f0)", margin: "2px 0" },
      bindingsBox: { display: "flex", flexDirection: "column", gap: "8px", padding: "14px 16px", borderRadius: "12px", background: "var(--dsw-alias-bg-layer-3, #eef2f7)" },
      link: { display: "inline-flex", alignItems: "center", gap: "6px", alignSelf: "flex-start", padding: "8px 16px", fontSize: "13px", fontWeight: 600, borderRadius: "8px", textDecoration: "none", background: "var(--dsw-alias-button-primary-fill, #2563eb)", color: "var(--dsw-alias-label-primary-inverted, #fff)" },
      slCard: { display: "flex", flexDirection: "column", gap: "10px", padding: "14px 16px", borderRadius: "12px", border: "0.5px solid var(--dsw-alias-border-l2, #cbd5e1)", background: "var(--dsw-alias-bg-layer-2, #fff)" },
      slHead: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" },
      slTitleWrap: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
      slTitle: { margin: 0, fontSize: "14px", fontWeight: 600, color: "var(--dsw-alias-label-primary, inherit)" },
      slBadge: { fontSize: "11px", fontWeight: 600, padding: "2px 8px", borderRadius: "999px", background: "var(--dsw-alias-bg-layer-3, #eef2f7)", color: "var(--dsw-alias-label-secondary, #374151)" },
      slBadgeError: { fontSize: "11px", fontWeight: 600, padding: "2px 8px", borderRadius: "999px", background: "color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 12%, transparent)", color: "var(--dsw-alias-state-error-primary, #dc2626)" },
      slCallout: { margin: 0, padding: "8px 10px", fontSize: "12px", lineHeight: 1.5, borderRadius: "8px", background: "var(--dsw-alias-bg-layer-3, #eef2f7)", color: "var(--dsw-alias-label-secondary, #374151)" },
      slGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "8px" },
      slCell: { display: "flex", flexDirection: "column", gap: "2px", padding: "8px 10px", borderRadius: "8px", border: "0.5px solid var(--dsw-alias-border-l2, #e2e8f0)", background: "var(--dsw-alias-bg-layer-3, #f8fafc)" },
      slCellLabel: { fontSize: "11px", color: "var(--dsw-alias-label-tertiary, #6b7280)" },
      slCellValue: { fontSize: "12px", fontWeight: 600, color: "var(--dsw-alias-label-primary, inherit)" },
      slCellValueErr: { fontSize: "12px", fontWeight: 600, color: "var(--dsw-alias-state-error-primary, #dc2626)" },
      slRefresh: { padding: "4px 10px", fontSize: "12px", fontWeight: 600, borderRadius: "8px", cursor: "pointer", border: "0.5px solid var(--dsw-alias-border-l2, #cbd5e1)", background: "var(--dsw-alias-bg-layer-3, #f1f5f9)", color: "var(--dsw-alias-label-primary, inherit)" },
    };

    /** Numbers arrive from `<input>` as strings; an absent draft means "cleared". */
    function toDraft(value) {
      if (value === undefined || value === null) return "";
      return String(value);
    }

    /** A blank draft (undefined, null, or "") clears the field. */
    function isBlank(value) {
      return value === undefined || value === null || value === "";
    }

    function parseField(field, draft) {
      if (field.kind === "boolean") {
        // A missing draft means "never touched", not "false": writing false for
        // an untouched switch would override the composition default.
        return { ok: true, value: isBlank(draft) ? undefined : Boolean(draft) };
      }
      if (field.kind === "number") {
        if (isBlank(draft)) return { ok: true, value: undefined };
        var n = Number(draft);
        return Number.isInteger(n) ? { ok: true, value: n } : { ok: false };
      }
      return { ok: true, value: isBlank(draft) ? undefined : draft };
    }

    /**
     * Build the ordered mutation list. A field whose draft equals the current
     * Host value is left alone; a cleared field becomes `unset` so it re-inherits
     * the composition default instead of writing an empty string.
     */
    function diff(fields, value, draft) {
      var ops = [];
      var invalid = false;
      for (var i = 0; i < fields.length; i++) {
        var field = fields[i];
        var current = value === undefined ? undefined : value[field.key];
        var next = parseField(field, draft[field.key]);
        if (!next.ok) {
          invalid = true;
          continue;
        }
        var a = toDraft(current);
        var b = toDraft(next.value);
        if (a === b) continue;
        ops.push(next.value === undefined ? { op: "unset", path: [field.key] } : { op: "set", path: [field.key], value: next.value });
      }
      return { ops: ops, invalid: invalid };
    }

    exports.NS = NS;
    exports.inject = inject;
    /**
     * Test seam: the pure draft→mutation helpers. They are the one piece of this
     * file whose correctness a mount-less test can prove, and a wrong `undefined`
     * check here silently turns every save into "invalid fields".
     */
    exports.__test = { FIELDS: FIELDS, parseField: parseField, diff: diff, toDraft: toDraft };

    exports.apply = function apply(ctx) {
      var t = ctx.locale.bind(NS);
      ctx.effect(function () {
        return ctx.locale.register(NS, { zh: zh, en: en });
      }, "dsh-mobile-bridge: dictionaries");

      async function panelRequest(body, signal) {
        var response = await fetch(new URL('api/cetus/queue', document.baseURI), {
          method: 'POST', mode: 'same-origin', redirect: 'error', cache: 'no-store', signal: signal,
          headers: { 'Content-Type': 'application/json', 'X-Cetus-Panel': '1' }, body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error('panel unavailable');
        return response.json();
      }

      async function skillLibraryRequest(signal) {
        var response = await fetch(new URL("api/cetus/skill-library", document.baseURI), {
          method: "POST", mode: "same-origin", redirect: "error", cache: "no-store", signal: signal,
          headers: { "Content-Type": "application/json", "X-Cetus-Panel": "1" }, body: "{}",
        });
        if (!response.ok) throw new Error("skill library panel unavailable");
        return response.json();
      }

      function formatCounts(template, counts) {
        return template
          .replace("{m}", String(counts.managed || 0))
          .replace("{c}", String(counts.conflict || 0))
          .replace("{u}", String(counts.unmanaged || 0))
          .replace("{e}", String(counts.excluded || 0));
      }

      function SkillLibraryHealthPanel() {
        var [panel, setPanel] = React.useState({ status: "loading", data: null });
        var [refreshing, setRefreshing] = React.useState(false);
        var activeControllerRef = React.useRef(null);

        function labelCode(prefix, code) {
          if (!code) return "";
          var key = prefix + code;
          var text = t(key);
          return text === key ? code : text;
        }

        function load() {
          if (activeControllerRef.current) {
            activeControllerRef.current.abort();
          }
          var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
          activeControllerRef.current = controller;
          var reqSignal = controller && typeof AbortSignal !== "undefined" && AbortSignal.any && AbortSignal.timeout
            ? AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
            : (controller ? controller.signal : (typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined));
          setRefreshing(true);
          return skillLibraryRequest(reqSignal).then(function (payload) {
            if (controller && controller.signal.aborted) return;
            var data = payload && payload.managedSkillLibrary;
            if (!data || typeof data !== "object") {
              setPanel({ status: "unavailable", data: null });
            } else {
              setPanel({ status: "ready", data: data });
            }
          }, function () {
            if (controller && controller.signal.aborted) return;
            setPanel({ status: "unavailable", data: null });
          }).finally(function () {
            if (!controller || !controller.signal.aborted) {
              setRefreshing(false);
              if (activeControllerRef.current === controller) activeControllerRef.current = null;
            }
          });
        }

        React.useEffect(function () {
          load();
          return function () {
            if (activeControllerRef.current) {
              activeControllerRef.current.abort();
              activeControllerRef.current = null;
            }
          };
        }, []);

        var data = panel.data;
        var refreshBtn = h("button", {
          type: "button", style: S.slRefresh, disabled: refreshing,
          onClick: function () { load(); },
        }, refreshing ? t("sl:refreshing") : t("sl:refresh"));

        if (panel.status === "loading") {
          return h("div", { style: S.slCard },
            h("div", { style: S.slHead },
              h("h4", { style: S.slTitle }, t("sl:title")),
              refreshBtn,
            ),
            h("p", { style: S.hint }, t("sl:loading")),
          );
        }
        if (panel.status === "unavailable" || !data) {
          return h("div", { style: S.slCard },
            h("div", { style: S.slHead },
              h("h4", { style: S.slTitle }, t("sl:title")),
              refreshBtn,
            ),
            h("p", { style: S.hint }, t("sl:unavailable")),
          );
        }

        var badgeKey = data.configState === "invalid" ? "sl:badge:error"
          : data.configState === "disabled" ? "sl:badge:disabled"
          : (data.paused || data.revoked || data.gateway === "unsupported" || data.gateway === "offline"
            || !data.toolRegistered || !data.approvalHookRegistered || !data.takenOver
            || (data.skillsCount && data.skillsCount.conflict > 0) || (data.nextAction && data.nextAction !== "none"))
            ? "sl:badge:attention" : "sl:badge:healthy";
        var badgeStyle = badgeKey === "sl:badge:error" || badgeKey === "sl:badge:attention" ? S.slBadgeError : S.slBadge;
        var counts = data.skillsCount || { managed: 0, conflict: 0, unmanaged: 0, excluded: 0 };
        var nextText = labelCode("sl:na:", data.nextAction || "none");

        var checks = [
          { label: t("sl:c:config"), value: t("sl:v:" + (data.configState || "disabled")) + (data.configIssue ? " · " + data.configIssue : ""), bad: data.configState === "invalid" },
          { label: t("sl:c:control"), value: t(data.platformControlEnabled === false ? "sl:v:off" : "sl:v:enabled"), bad: data.platformControlEnabled === false },
          { label: t("sl:c:takenOver"), value: t(data.takenOver ? "sl:v:yes" : "sl:v:no"), bad: data.configState === "valid" && !data.takenOver },
          { label: t("sl:c:gateway"), value: t("sl:v:" + (data.gateway || "unknown")) + (data.revoked ? " · " + t("sl:v:revoked") : ""), bad: Boolean(data.revoked || data.gateway === "unsupported" || data.gateway === "offline") },
          { label: t("sl:c:tool"), value: t(data.toolRegistered ? "sl:v:registered" : "sl:v:unregistered") + (data.toolIssue ? " · " + data.toolIssue : ""), bad: data.configState === "valid" && !data.toolRegistered },
          { label: t("sl:c:hook"), value: t(data.approvalHookRegistered ? "sl:v:registered" : "sl:v:unregistered"), bad: data.configState === "valid" && !data.approvalHookRegistered },
        ];

        return h("div", { style: S.slCard },
          h("div", { style: S.slHead },
            h("div", { style: S.slTitleWrap },
              h("h4", { style: S.slTitle }, t("sl:title")),
              h("span", { style: badgeStyle }, t(badgeKey)),
            ),
            refreshBtn,
          ),
          h("p", { style: S.slCallout }, t("sl:scopeCallout")),
          h("div", { style: S.slGrid }, checks.map(function (item) {
            return h("div", { key: item.label, style: S.slCell },
              h("span", { style: S.slCellLabel }, item.label),
              h("span", { style: item.bad ? S.slCellValueErr : S.slCellValue }, item.value),
            );
          })),
          h("p", { style: S.hint }, formatCounts(t("sl:counts"), counts)
            + (data.paused ? " · " + t("sl:paused") + ": " + labelCode("sl:p:", data.paused) : "")
            + (data.lastSync && data.lastSync.outcome ? " · " + t("sl:lastSync") + ": " + labelCode("sl:o:", data.lastSync.outcome) : "")),
          h("p", { style: S.hint }, t("sl:next") + ": " + nextText),
        );
      }

      function PersonalQueue() {
        var [session, select] = React.useState('');
        var [sessions, update] = React.useState([]);
        var [snapshot, show] = React.useState(null);
        var [busy, lock] = React.useState(false);
        var [error, warn] = React.useState(false);
        var [open, toggle] = React.useState(false);
        React.useEffect(function () {
          if (!open || busy) return;
          var controller = new AbortController();
          var timer;
          async function refresh() {
            var signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
            try {
              var result = await panelRequest({ action: 'sessions' }, signal);
              var current = result.sessions.find(function (s) { return s.sessionId === session; });
              var data = current && await panelRequest({ action: 'list', hostId: current.hostId, sessionId: session }, signal);
              if (!signal.aborted) { update(result.sessions); show(data || null); }
            } catch (_) {
              if (!controller.signal.aborted) { show(null); update([]); }
            } finally {
              if (!controller.signal.aborted) timer = setTimeout(refresh, 2500);
            }
          }
          refresh();
          return function () { controller.abort(); clearTimeout(timer); };
        }, [session, busy, open]);
        var view = snapshot && snapshot.view;
        function button(action, item) {
          return h('button', { type: 'button', style: S.button, disabled: busy || snapshot.pending, onClick: async function () {
            var args = { action: action, hostId: view.hostId, sessionId: session, revision: view.revision };
            if (item) args.id = item.id;
            if (action === 'edit') {
              args.text = window.prompt(t('edit'), item.text);
              if (!args.text || !args.text.trim() || args.text === item.text) return;
            }
            if (action === 'clear' && !window.confirm(t('confirm'))) return;
            lock(true); warn(false);
            try { show(await panelRequest(args, AbortSignal.timeout(8000))); }
            catch (_) { show(null); warn(true); }
            finally { lock(false); }
          } }, t(action));
        }
        return h('details', { onToggle: function (e) { toggle(e.currentTarget.open); if (!e.currentTarget.open) show(null); } },
          h('summary', { style: S.heading }, t('queue')),
          !sessions.length ? h('p', null, t('stale')) : h('select', { value: session, disabled: busy, style: S.input,
            onChange: function (e) { show(null); warn(false); select(e.target.value); } },
            h('option', { value: '' }, t('choose')), sessions.map(function (s) {
              return h('option', { key: s.sessionId, value: s.sessionId }, s.sessionId + ' · ' + s.count);
            })),
          error && h('p', { role: 'alert' }, t('changed')),
          view && view.sessionId === session && h('div', null,
            h('p', { role: 'status' }, t(view.state || 'unknown'), ' · ', snapshot.pending ? t('applying') : view.reason),
            button(view.paused ? 'resume' : 'pause'), button('clear'),
            h('ol', null, view.items.map(function (item) { return h('li', { key: item.id }, t(item.state),
              h('div', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, item.text),
              item.state === 'waiting' && button('edit', item), item.state === 'waiting' && button('remove', item)); }))));
      }

      /** One page for the whole bundle; the form comes from the Host namespace. */
      function BridgeConfigPage(props) {
        var view = props.view;
        var form = ctx.configForms.get(NS);
        var snapshot = React.useSyncExternalStore(
          React.useCallback(function (notify) { return form.subscribe(notify); }, []),
          React.useCallback(function () { return form.getSnapshot(); }, []),
        );
        var state = React.useState({ draft: {}, touched: false, busy: false, message: "", failed: false });
        var ui = state[0];
        var setUi = state[1];

        // Seed the draft from the first accepted Host section, then leave the
        // user's edits alone across later refreshes.
        React.useEffect(function () {
          if (ui.touched || snapshot.status !== "ready" || snapshot.value === undefined) return;
          var next = {};
          for (var i = 0; i < FIELDS.length; i++) next[FIELDS[i].key] = snapshot.value[FIELDS[i].key];
          setUi(function (previous) { return previous.touched ? previous : { draft: next, touched: false, busy: previous.busy, message: previous.message, failed: previous.failed }; });
        }, [snapshot.status, snapshot.revision, ui.touched]);

        if (view === "summary") return t("summary");

        function setField(key, raw) {
          setUi(function (previous) {
            var draft = Object.assign({}, previous.draft);
            draft[key] = raw;
            return { draft: draft, touched: true, busy: previous.busy, message: previous.message, failed: previous.failed };
          });
        }

        function save() {
          var result = diff(FIELDS, snapshot.value, ui.draft);
          if (result.invalid) {
            setUi(function (p) { return Object.assign({}, p, { message: t("invalid"), failed: true }); });
            return;
          }
          if (result.ops.length === 0) {
            setUi(function (p) { return Object.assign({}, p, { message: t("saved"), failed: false, touched: false }); });
            return;
          }
          setUi(function (p) { return Object.assign({}, p, { busy: true, message: t("saving"), failed: false }); });
          form.mutate(result.ops, snapshot.revision).then(function (accepted) {
            setUi(function (p) {
              return { draft: p.draft, touched: accepted ? false : p.touched, busy: false, message: t(accepted ? "saved" : "saveFailed"), failed: !accepted };
            });
          }, function (error) {
            setUi(function (p) { return Object.assign({}, p, { busy: false, message: String(error && error.message ? error.message : error), failed: true }); });
          });
        }

        function reset(field) {
          form.unset(field.key).then(function () {
            setUi(function (p) {
              var draft = Object.assign({}, p.draft);
              draft[field.key] = "";
              return { draft: draft, touched: true, busy: p.busy, message: p.message, failed: p.failed };
            });
          });
        }

        if (snapshot.status === "loading") {
          return h("div", { style: S.card }, h("p", { style: S.intro }, t("loading")));
        }
        if (snapshot.status === "unavailable") {
          return h("div", { style: S.card }, h("p", { style: S.intro }, t("unavailable")));
        }

        var value = snapshot.value || {};
        var editable = snapshot.writable !== false;
        var rows = FIELDS.map(function (field) {
          var overridden = snapshot.user !== undefined && snapshot.user !== null && Object.prototype.hasOwnProperty.call(snapshot.user, field.key);
          var field_hint = t("h:" + field.key);
          var line = h("div", { style: S.labelLine },
            h("span", null, t("f:" + field.key)),
            overridden ? h("span", { style: S.tag }, t("overridden")) : null,
          );
          var control;
          if (field.kind === "boolean") {
            control = h("label", { style: S.check },
              h("input", { type: "checkbox", "aria-label": t("f:" + field.key), checked: Boolean(ui.draft[field.key] ?? value[field.key] ?? field.defaultValue), disabled: !editable || ui.busy, onChange: function (event) { setField(field.key, event.target.checked); } }),
              h("span", null, field_hint),
            );
            return h("div", { style: S.row, key: field.key }, line, control);
          }
          control = h("input", {
            style: S.input,
            type: field.kind === "number" ? "number" : "text",
            value: toDraft(ui.draft[field.key]),
            disabled: !editable,
            placeholder: toDraft(value[field.key]),
            onChange: function (event) { setField(field.key, event.target.value); },
          });
          return h("div", { style: S.row, key: field.key },
            line,
            control,
            h("p", { style: S.hint }, field_hint),
            overridden && editable ? h("button", { type: "button", style: Object.assign({}, S.button, { alignSelf: "flex-start", padding: "3px 10px", fontSize: "12px" }), onClick: function () { reset(field); } }, t("reset")) : null,
          );
        });

        return h("div", { style: S.card },
          h("h3", { style: S.heading }, t("title")),
          h(SkillLibraryHealthPanel),
          h(PersonalQueue),
          h("p", { style: S.intro }, t("intro")),
          rows,
          h("div", { style: S.divider }),
          h("p", { style: S.hint }, t("restartHint")),
          editable ? null : h("p", { style: S.hint }, t("readonly")),
          h("div", { style: S.actions },
            h("button", { type: "button", style: Object.assign({}, S.button, S.primary), disabled: !editable || ui.busy, onClick: save }, ui.busy ? t("saving") : t("save")),
            h("span", { style: ui.failed ? S.error : S.status }, ui.message),
          ),
        );
      }

      ctx.effect(function () {
        return ctx.configForms.whileServed([NS], function () {
          return ctx.slots.inject("plugins.bundle.config", function () {
            return ctx.slots.register({ name: "plugins.bundle.config", key: BUNDLE, locale: NS }, BridgeConfigPage);
          });
        });
      }, "dsh-mobile-bridge: web configuration page");
    };

    return module.exports;
  },
});
