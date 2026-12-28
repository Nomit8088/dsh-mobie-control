/**
 * Browser half of `@dsh-mobile/bridge`.
 *
 * Hand-authored in the exact shape `@deepseek-ai/dsh-client-modules` expects:
 * executing the file only registers a factory; the module body runs when the
 * Plugins page first materialises it. There is no bundler in this repository,
 * so this file is the built artifact as well as the source — keep it plain
 * ES2020 with no syntax the served browser would need transpiling.
 *
 * Contract notes (verified against DSH 0.4.0-rc.1):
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
      summary: "连接 Cetus 手机，管理本机授权与托管工作台。",
      title: "Cetus 手机与工作台",
      intro: "以下是托管工作台与本机诊断设置，保存后重启 DSH 生效。",
      'pm:title': '连接 Cetus 手机',
      'pm:intro': '仅限这台电脑的所有者操作。让手机与电脑连接同一可信局域网。',
      'pm:blocked': '无法核实个人独占权限。请在电脑上检查当前 profile、历史目录和平台归属。仍可关闭直连或撤销设备。',
      'pm:offline': '没有可用的局域网地址。请检查电脑的 Wi-Fi 或有线连接。',
      'pm:local': '请在这台电脑上通过 DSH 的本机地址登录，再重新打开管理页。',
      'pm:unavailable': '此实例未提供个人管理。请确认使用的是本机未托管的 DSH 实例，并已启用兼容的 Bridge。',
      'pm:storage': '设备授权记录暂时不可用。请在电脑上检查存储，操作结果需重新核实。',
      'pm:expired': '邀请已失效，请核对当前状态后重新生成。',
      'pm:conflict': '设置已变化，请刷新并重新核对。',
      'pm:pageExpired': '本次管理已结束。请刷新页面状态，再核对设备和权限。',
      'pm:revoked': '已撤销该手机的授权。', 'pm:replaced': '已更新权限。手机重新连接后生效。', 'pm:ready': '手机已配对。',
      'pm:keepOpen': '请保持管理页打开，等待手机确认。', 'pm:cancelled': '已取消本次邀请。',
      'pm:remember': '开启后，电脑会记住这个网卡地址，并在重启时核对原网卡。关闭直连会停止监听并保留已授权的手机。',
      'pm:unknown': '未确认操作结果。请刷新核对，系统不会自动重试。',
      'pm:release': '为转托管永久停用个人入口',
      'pm:receipt': '核对消息受理', 'pm:receiptPrompt': '输入这台手机上显示的完整消息请求号。只查询原操作。',
      'pm:receiptAccepted': '已核实电脑受理了这条消息，回复进度请在原会话查看。', 'pm:receiptBefore': '已核实这条消息未投递。',
      'pm:releaseCheck': '这会永久停用本历史目录的个人入口，无法通过恢复个人备份撤回。请确认已查清未决操作并完成停机备份。此步骤不会授予平台权限，转托管仍需单独核实原历史归属。继续吗？',
      'pm:released': '个人入口已永久停用。请按原历史域接入流程核实平台和固定所有者。',
      'pm:lan': '电脑的局域网地址', 'pm:select': '选择网卡地址', 'pm:enable': '开启局域网直连', 'pm:disable': '关闭直连',
      'pm:enabled': '直连已开启', 'pm:disabled': '直连已关闭', 'pm:scope': '选择手机可访问的会话',
      'pm:empty': '暂无可授权的会话。请在 DSH 创建会话并发送首条消息，再刷新。',
      'pm:tools': '允许发消息或新建会话后，手机可能触发电脑工具。请核对下方的文件权限和审批设置。',
      'pm:read': '读取', 'pm:send': '允许发消息', 'pm:create': '允许在指定工作区新建会话', 'pm:noCreate': '不允许新建会话',
      'pm:approve': '处理工具审批', 'pm:answer': '回答提问', 'pm:files': '读取交付文件',
      'pm:sensitive': '审批可能允许电脑执行工具。手机上保存的文件无法通过撤销授权收回。新建会话不会自动获得这三项权限。',
      'pm:vpn': '已有系统 VPN', 'pm:vpnEnable': '开启 VPN 重连', 'pm:vpnDisable': '关闭 VPN 重连',
      'pm:vpnIntro': '仅供已配对手机重连。请确认双方已加入同一可信 VPN，再选择电脑上的 VPN 网卡地址。不能根据地址判断网卡类型。',
      'pm:vpnActive': 'VPN 重连已开启。请在手机的局域网连接中更新路径，再明确选择系统 VPN。',
      'pm:vpnInactive': 'VPN 重连已关闭。局域网连接与设备授权保留。',
      'pm:vpnMissing': '暂无其他可用的私网地址。请连接已有 VPN 后刷新。',
      'pm:vpnError': '无法核实 VPN 接口或启用状态，请刷新后检查。局域网入口仍可单独使用。',
      'pm:invite': '生成配对码', 'pm:scan': '在 Cetus 选择连接电脑，扫描下方二维码。请勿分享。', 'pm:qr': '本次配对二维码',
      'pm:cancel': '取消邀请', 'pm:again': '重新生成', 'pm:left': '秒后失效', 'pm:match': '请核对手机上显示的六位数与下方一致',
      'pm:allow': '核对一致，同意连接', 'pm:deny': '拒绝', 'pm:wait': '等待手机确认', 'pm:phoneOK': '手机已确认',
      'pm:devices': '已授权的手机', 'pm:none': '暂无已授权的手机', 'pm:replace': '保存授权', 'pm:revoke': '撤销授权',
      'pm:revokeCheck': '撤销这台手机的授权并断开连接？', 'pm:replaceCheck': '按当前选择替换这台手机的权限并断开旧连接？',
      'pm:edit': '修改权限', 'pm:editing': '正在修改', 'pm:back': '取消修改', 'pm:until': '有效期至', 'pm:paired': '已授权',
      'pm:review': '请重新核对会话与工作区。不可用的项目无法继续授权。', 'pm:clear': '清空选择', 'pm:scopeLabel': '本次授权范围',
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
      summary: "Connect a Cetus phone and manage access to this computer and its managed workbench.",
      title: "Cetus phones and workbench",
      intro: "The managed workbench and local diagnostics settings below apply after a DSH restart.",
      'pm:title': 'Connect a Cetus phone',
      'pm:intro': 'Only the owner of this computer can grant access. Join the same trusted local network on both devices.',
      'pm:blocked': 'Exclusive access could not be verified. Check the profile, history directory and platform ownership. You can still stop access or revoke devices.',
      'pm:offline': 'No local network address is available. Check your Wi-Fi or Ethernet connection.',
      'pm:local': 'Sign in on this computer using its local DSH address, then reopen this panel.',
      'pm:unavailable': 'Personal access is unavailable here. Check that this is an unmanaged local DSH instance with a compatible Bridge enabled.',
      'pm:storage': 'Device permissions are unavailable. Check the storage and verify whether the change took effect.',
      'pm:expired': 'This invitation is no longer valid. Refresh before creating another.',
      'pm:conflict': 'Settings changed. Refresh and review them again.',
      'pm:pageExpired': 'This management session ended. Refresh and review the devices and permissions.',
      'pm:revoked': 'Phone access revoked.', 'pm:replaced': 'Permissions updated. The phone must reconnect.', 'pm:ready': 'Phone paired.',
      'pm:keepOpen': 'Keep this panel open while the phone confirms.', 'pm:cancelled': 'Invitation cancelled.',
      'pm:remember': 'DSH remembers the address and checks the same interface on restart. Stopping access keeps the authorized phones.',
      'pm:unknown': 'The result is unknown. Refresh to check it. No action will be retried automatically.',
      'pm:release': 'Permanently retire personal access for migration',
      'pm:receipt': 'Check a message', 'pm:receiptPrompt': 'Enter the full message request ID shown on this phone. This only checks the original request.',
      'pm:receiptAccepted': 'The computer accepted this message. Check the session for a reply.', 'pm:receiptBefore': 'The message was never dispatched.',
      'pm:releaseCheck': 'Permanently retire personal access to this history? Confirm that you have checked pending operations and made a backup with all writers stopped. Restoring personal data cannot undo this. Platform access still needs separate ownership verification.',
      'pm:released': 'Personal access was retired. Verify the platform and fixed owner before connecting this history.',
      'pm:lan': 'Computer LAN address', 'pm:select': 'Choose an address', 'pm:enable': 'Enable LAN access', 'pm:disable': 'Stop LAN access',
      'pm:enabled': 'LAN access is on', 'pm:disabled': 'LAN access is off', 'pm:scope': 'Choose sessions this phone can access',
      'pm:empty': 'No eligible sessions. Create a DSH session and send a message, then refresh.',
      'pm:tools': 'A phone that sends messages or creates sessions can trigger tools on this computer. Review file access and approval settings below.',
      'pm:read': 'Read', 'pm:send': 'Allow sending messages', 'pm:create': 'Allow new sessions in one workspace', 'pm:noCreate': 'Do not allow new sessions',
      'pm:approve': 'Handle tool approvals', 'pm:answer': 'Answer questions', 'pm:files': 'Read delivered files',
      'pm:sensitive': 'Approvals can let tools run on this computer. Revocation cannot remove files saved on a phone. New sessions do not inherit these three permissions.',
      'pm:vpn': 'Existing system VPN', 'pm:vpnEnable': 'Enable VPN reconnection', 'pm:vpnDisable': 'Stop VPN reconnection',
      'pm:vpnIntro': 'For paired phones only. Join the same trusted VPN on both devices and select its interface address here. An address alone cannot identify a VPN.',
      'pm:vpnActive': 'VPN reconnection is enabled. While connected over LAN, refresh routes on the phone and select the system VPN.',
      'pm:vpnInactive': 'VPN reconnection is off. LAN connections and device permissions are unchanged.',
      'pm:vpnMissing': 'No other private address is available. Connect your existing VPN and refresh.',
      'pm:vpnError': 'Refresh to check the VPN interface and its status. LAN access works independently.',
      'pm:invite': 'Create pairing code', 'pm:scan': 'In Cetus, choose to connect a computer and scan this code. Keep it private.', 'pm:qr': 'Pairing code',
      'pm:cancel': 'Cancel invitation', 'pm:again': 'Create a new code', 'pm:left': 'seconds remaining', 'pm:match': 'Check that these six digits match the code on your phone',
      'pm:allow': 'Codes match, allow access', 'pm:deny': 'Decline', 'pm:wait': 'Waiting for phone confirmation', 'pm:phoneOK': 'Phone confirmed',
      'pm:devices': 'Authorized phones', 'pm:none': 'No authorized phones yet', 'pm:replace': 'Save permissions', 'pm:revoke': 'Revoke access',
      'pm:revokeCheck': 'Revoke this phone’s access and disconnect it?', 'pm:replaceCheck': 'Replace this phone’s permissions with the selected scope and disconnect the old session?',
      'pm:edit': 'Edit access', 'pm:editing': 'Editing', 'pm:back': 'Cancel edit', 'pm:until': 'Valid until', 'pm:paired': 'Authorized',
      'pm:review': 'Review sessions and workspaces again. Unavailable items cannot be granted.', 'pm:clear': 'Clear selection', 'pm:scopeLabel': 'Selected permissions',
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

    async function personalRequest(input, page, signal) {
      var location = window.location;
      if ((window.top && window.top !== window) || !['http:', 'https:'].includes(location.protocol) || !['127.0.0.1', '[::1]'].includes(location.hostname)) {
        throw Object.assign(new Error(), { code: 'auth/invalid' });
      }
      var headers = { 'content-type': 'application/json', 'x-cetus-panel': 'personal-v1' };
      if (page) {
        headers['x-cetus-page'] = page.pageId;
        headers['x-cetus-csrf'] = page.csrf;
      }
      var response = await fetch(new URL('/api/cetus/personal', location.origin), {
        method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
        headers: headers, body: JSON.stringify(input), signal: signal,
      });
      if (response.status === 404) throw Object.assign(new Error(), { code: 'capability/unavailable' });
      if ([401, 403].includes(response.status)) throw Object.assign(new Error(), { code: 'auth/invalid' });
      var value = await response.json();
      if (!response.ok) throw Object.assign(new Error(), { code: value.code });
      return value;
    }

    function changeScope(draft, type, id, actions) {
      var rules = draft.rules.filter(rule => rule.type !== type || (type === 'session' && rule.id !== id));
      if (id && actions) rules.push({ type: type, id: id, actions: actions });
      return Object.assign({}, draft, { rules: rules });
    }

    var sessionActions = [
      { action: 'session.send', flag: 'canSend', label: 'pm:send' },
      { action: 'pending.approval', flag: 'canApprove', label: 'pm:approve' },
      { action: 'pending.question', flag: 'canAnswer', label: 'pm:answer' },
      { action: 'file.read', flag: 'canReadFiles', label: 'pm:files' },
    ];
    function toggleSessionAction(draft, item, action, enabled) {
      var selected = draft.rules.find(r => r.type === 'session' && r.id === item.sessionId);
      var option = sessionActions.find(value => value.action === action);
      if (!selected?.actions.includes('session.read') || !option || (enabled && item[option.flag] !== true)) return draft;
      var next = selected.actions.filter(value => value !== action);
      if (enabled) next.push(action);
      return changeScope(draft, 'session', item.sessionId, next);
    }
    function grantAvailable(rule, item) {
      return rule.type === 'session' && rule.id === item.sessionId && rule.actions.includes('session.read')
        && rule.actions.every(action => action === 'session.read' || sessionActions.some(opt => opt.action === action && item[opt.flag] === true));
    }

    // The server returns the image once. A refresh may keep it only for the same, unclaimed invitation.
    function keepInviteImage(previous, next) {
      if (!next.invite) return next;
      var invite = Object.assign({}, next.invite);
      if (next.blocked || !next.enabled || next.pending) delete invite.svg;
      else if (!invite.svg && previous?.invite?.inviteId === invite.inviteId) invite.svg = previous.invite.svg;
      return Object.assign({}, next, { invite: invite });
    }

    exports.NS = NS;
    exports.inject = inject;
    /**
     * Test seam: the pure draft→mutation helpers. They are the one piece of this
     * file whose correctness a mount-less test can prove, and a wrong `undefined`
     * check here silently turns every save into "invalid fields".
     */
    exports.__test = { FIELDS: FIELDS, parseField: parseField, diff: diff, toDraft: toDraft,
      personalRequest: personalRequest, changeScope: changeScope, keepInviteImage: keepInviteImage,
      sessionActions: sessionActions, toggleSessionAction: toggleSessionAction, grantAvailable: grantAvailable };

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

      function PersonalPanel() {
        var [open, setOpen] = React.useState(false);
        return h('details', { style: S.slCard, onToggle: function (e) { setOpen(e.currentTarget.open); } },
          h('summary', { style: Object.assign({}, S.slTitle, { cursor: 'pointer' }) }, t('pm:title')),
          open && h(PersonalControls));
      }

      function PersonalControls() {
        var active = React.useRef(null);
        var [view, show] = React.useState(null);
        var [busy, lock] = React.useState(false);
        var [error, warn] = React.useState('');
        var [notice, notify] = React.useState('');
        var [host, chooseHost] = React.useState('');
        var [vpnHost, chooseVpn] = React.useState('');
        var [draft, select] = React.useState({ rules: [] });
        var [editing, setEditing] = React.useState(null);
        var [clock, tick] = React.useState(Date.now());

        function editDevice(device) {
          setEditing(device);
          select(device ? device.scope : { rules: [] });
        }

        async function run(action, args) {
          var current = active.current;
          if (!current || current.busy) return;
          current.busy = true;
          lock(true);
          warn('');
          notify('');
          var signal = AbortSignal.any([current.controller.signal, AbortSignal.timeout(15000)]);
          try {
            if (!current.page) {
              if (action !== 'status') throw new Error();
              current.page = await personalRequest({ action: 'open' }, null, signal);
              if (active.current !== current) return;
              clearTimeout(current.expiry);
              current.expiry = setTimeout(function () {
                if (active.current !== current) return;
                current.page = null;
                show(null);
                editDevice(null);
                warn('pm:pageExpired');
              }, 300000);
            }
            var command = action === 'status' ? { action: 'status' } : Object.assign({ action: action, revision: view.revision }, args);
            var next = await personalRequest(command, current.page, signal);
            if (active.current !== current) return;
            if (action === 'watch') {
              if (!current.page) return;
              if (next.revision !== view.revision || next.inviteId !== view.invite?.inviteId || typeof next.active !== 'boolean'
                  || (next.pending && next.pending.inviteId !== next.inviteId)) throw new Error();
              if (next.active) {
                show(keepInviteImage(view, Object.assign({}, view, { pending: next.pending })));
                return;
              }
              action = 'status';
              next = await personalRequest({ action: 'status' }, current.page, signal);
              if (active.current !== current) return;
            }
            if (action === 'receipt' && current.page) {
              notify(next.receipt === 'accepted' ? 'pm:receiptAccepted' : next.receipt === 'not_dispatched' ? 'pm:receiptBefore' : 'pm:unknown');
              return;
            }
            if (!Number.isSafeInteger(next.revision) || !Array.isArray(next.devices)) throw new Error();
            if (!current.page) return;
            if (action === 'revoke') notify('pm:revoked');
            else if (action === 'vpnDisable') notify(next.vpnHost ? 'pm:vpnError' : 'pm:vpnInactive');
            else if (action === 'vpnEnable' && next.vpnHost !== args.host) notify('pm:vpnError');
            else if (action === 'replace') notify('pm:replaced');
            else if (action === 'cancel' || (action === 'decide' && args.decision === 'deny')) notify('pm:cancelled');
            else if (view?.pending && next.devices.some(d => d.bindingId === view.pending.bindingId)) notify('pm:ready');
            else if (view?.invite && !next.invite && action === 'status') notify('pm:expired');
            if (next.blocked || action !== 'status' || (view && view.revision !== next.revision)) editDevice(null);
            if (!next.addresses?.includes(host)) chooseHost('');
            if (action !== 'status' || !next.vpnAddresses?.includes(vpnHost)) chooseVpn('');
            tick(Date.now());
            show(keepInviteImage(view, next));
          } catch (err) {
            if (active.current !== current) return;
            var code = err?.code;
            var expired = code === 'auth/invalid' && current.page;
            if (expired || code === 'capability/unavailable') { current.page = null; clearTimeout(current.expiry); }
            show(null);
            editDevice(null);
            warn(expired ? 'pm:pageExpired' : code === 'auth/invalid' ? 'pm:local' : code === 'capability/unavailable' ? 'pm:unavailable'
              : code === 'operation/conflict' ? 'pm:conflict'
              : (action === 'vpnEnable' || action === 'vpnDisable') && code !== 'storage/unavailable' ? 'pm:vpnError'
              : code === 'authority/unavailable' || code === 'permission/denied' ? 'pm:blocked'
              : code === 'storage/unavailable' ? 'pm:storage' : /^pair\//.test(code) ? 'pm:expired' : 'pm:unknown');
          } finally {
            current.busy = false;
            if (active.current === current) lock(false);
          }
        }

        React.useEffect(function () {
          var current = { controller: new AbortController(), page: null, busy: false };
          active.current = current;
          run('status');
          return function () {
            active.current = null;
            clearTimeout(current.expiry);
            current.controller.abort();
            if (current.page) personalRequest({ action: 'close' }, current.page, AbortSignal.timeout(3000)).catch(function () {});
          };
        }, []);
        React.useEffect(function () {
          if (!view?.invite || view.blocked) return;
          var timer = setInterval(function () { tick(Date.now()); }, 1000);
          var poll = !busy && setTimeout(function () { run('watch', { inviteId: view.invite.inviteId }); }, 2000);
          return function () { clearInterval(timer); clearTimeout(poll); };
        }, [view, busy]);

        function button(key, click, disabled, primary) {
          return h('button', { type: 'button', style: primary ? Object.assign({}, S.button, S.primary) : S.button,
            disabled: busy || !!disabled, onClick: click }, t(key));
        }
        var toolbar = h('div', { style: S.slHead }, h('p', { style: S.hint }, t('pm:intro')),
          button(busy ? 'sl:refreshing' : 'sl:refresh', function () { run('status'); }));
        if (!view) return h('div', { style: S.row }, toolbar, error && h('p', { role: 'alert', style: S.error }, t(error)));

        var addresses = view.addresses || [];
        var vpnAddresses = view.vpnAddresses || [];
        var sessions = view.sessions || [];
        var workspaces = view.workspaces || [];
        var invite = view.invite;
        var pending = view.pending;
        var left = invite ? Math.max(0, Math.ceil((invite.expiresAt - clock) / 1000)) : 0;
        var canManage = view.enabled && !view.blocked;
        function sessionLabel(item) {
          return (item.title ? item.title + ' · ' : '') + item.sessionId;
        }
        function workspaceLabel(item) { return (item.title ? item.title + ' · ' : '') + item.workspaceId; }
        function describe(scope) {
          return h('div', { style: Object.assign({}, S.hint, { overflowWrap: 'anywhere' }) }, scope.rules.map(function (rule) {
            var workspace = rule.type === 'workspace';
            var item = workspace ? workspaces.find(w => w.workspaceId === rule.id) : sessions.find(s => s.sessionId === rule.id);
            var label = item ? (workspace ? workspaceLabel(item) : sessionLabel(item)) : rule.id;
            var extras = sessionActions.filter(opt => rule.actions.includes(opt.action));
            return h('div', { key: rule.type + ':' + rule.id }, label, ' · ', t(workspace ? 'pm:create' : 'pm:read'),
              extras.map(opt => ' · ' + t(opt.label)), (workspace || extras.length > 0) && item?.permission && ' · ' + item.permission);
          }), scope.validUntil && h('span', null, t('pm:until') + ' ' + new Date(scope.validUntil).toLocaleString()));
        }

        function updateRule(type, id, actions) {
          select(changeScope(draft, type, id, actions));
        }
        var workspace = draft.rules.find(rule => rule.type === 'workspace');
        var valid = draft.rules.every(rule => rule.type === 'workspace' ? workspaces.some(w => w.workspaceId === rule.id)
          : sessions.some(s => grantAvailable(rule, s)));
        var choose = canManage && !invite && !pending && h('div', { style: S.row },
          editing && h('strong', null, t('pm:editing') + ' · ' + editing.deviceName + ' · ' + editing.bindingId),
          h('h4', { style: S.slTitle }, t('pm:scope')),
          h('p', { style: S.slCallout }, t('pm:tools')),
          h('p', { style: S.hint }, t('pm:sensitive')),
          !sessions.length && h('p', { style: S.hint }, t('pm:empty')),
          h('div', { style: Object.assign({}, S.row, { maxHeight: 245, overflowY: 'auto', overflowWrap: 'anywhere' }) }, sessions.map(function (s) {
            var selected = draft.rules.find(r => r.type === 'session' && r.id === s.sessionId);
            return h('div', { key: s.sessionId, style: S.slCell },
              h('label', { style: S.check }, h('input', { type: 'checkbox', disabled: busy, checked: !!selected,
                onChange: e => updateRule('session', s.sessionId, e.target.checked ? ['session.read'] : null) }), t('pm:read') + ' · ' + sessionLabel(s)),
              selected && s.permission && h('span', { style: S.hint }, s.permission),
              selected && h('div', { style: S.actions }, sessionActions.map(function (opt) {
                var checked = selected.actions.includes(opt.action);
                if (!checked && s[opt.flag] !== true) return null;
                return h('label', { style: S.check, key: opt.action }, h('input', { type: 'checkbox', disabled: busy, checked: checked,
                  onChange: e => select(toggleSessionAction(draft, s, opt.action, e.target.checked)) }), t(opt.label));
              })));
          })),
          workspaces.length > 0 && h('label', { style: S.row }, t('pm:create'),
            h('select', { style: S.input, disabled: busy, value: workspace?.id || '',
              onChange: e => updateRule('workspace', e.target.value, ['session.create']) },
              h('option', { value: '' }, t('pm:noCreate')), workspaces.map(w => h('option', { key: w.workspaceId, value: w.workspaceId },
                workspaceLabel(w) + ' · ' + w.permission)))),
          !valid && h('p', { role: 'alert', style: S.error }, t('pm:review')),
          editing && describe(draft),
          h('div', { style: S.actions },
            button(editing ? 'pm:replace' : 'pm:invite', function () {
              if (!editing) return run('invite', { host: view.host, scope: draft });
              if (window.confirm(t('pm:replaceCheck') + '\n' + editing.deviceName + ' · ' + editing.bindingId)) {
                run('replace', { bindingId: editing.bindingId, expectedRev: editing.grantRev, scope: draft });
              }
            }, !valid || !draft.rules.length, true),
            draft.rules.length > 0 && button('pm:clear', () => select(Object.assign({}, draft, { rules: [] }))),
            editing && button('pm:back', () => editDevice(null))));

        function decide(decision) {
          run('decide', { inviteId: pending.inviteId, bindingId: pending.bindingId, decision: decision });
        }
        var pairing = canManage && invite && h('div', { style: S.bindingsBox },
          h('div', { style: S.slHead }, h('strong', null, t('pm:scopeLabel')),
            h('span', { style: S.slBadge }, left ? left + ' ' + t('pm:left') : t('pm:expired'))),
          invite.scope && describe(invite.scope),
          !!left && !pending && invite.svg && h('div', { style: S.row },
            h('p', { style: S.intro }, t('pm:scan')),
            h('img', { alt: t('pm:qr'), src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(invite.svg),
              style: { width: 'min(100%, 340px)', alignSelf: 'center', imageRendering: 'pixelated' } })),
          !!left && pending && invite.scope && pending.inviteId === invite.inviteId && h('div', { style: S.row },
            h('strong', null, pending.deviceName), h('span', null, t('pm:match')),
            h('strong', { style: { fontSize: 32, letterSpacing: '0.16em', fontVariantNumeric: 'tabular-nums' } }, pending.shortCode),
            h('span', { role: 'status', style: S.status }, t(pending.phoneOK ? 'pm:phoneOK' : pending.ownerOK ? 'pm:keepOpen' : 'pm:wait')),
            h('div', { style: S.actions }, !pending.ownerOK && button('pm:allow', () => decide('allow'), false, true),
              button('pm:deny', () => decide('deny')))),
          h('div', { style: S.actions }, button('pm:cancel', () => run('cancel', { inviteId: invite.inviteId })),
            !pending && invite.scope && button('pm:again', () => run('invite', { host: view.host, scope: invite.scope }))));

        return h('div', { style: Object.assign({}, S.card, { paddingTop: 12, overflowWrap: 'anywhere' }) }, toolbar,
          notice && h('p', { role: 'status', style: S.slCallout }, t(notice)),
          view.blocked && h('p', { role: 'alert', style: S.error }, t(view.transition === 'released' ? 'pm:released' : 'pm:blocked')),
          h('div', { style: S.slHead }, h('strong', null, t(view.enabled ? 'pm:enabled' : 'pm:disabled'), view.enabled && ' · ' + view.host + ':' + view.port),
            view.enabled && button('pm:disable', () => run('disable'))),
          !view.blocked && h('p', { style: S.hint }, t('pm:remember')),
          !view.enabled && !view.blocked && (addresses.length ? h('div', { style: S.actions },
            h('label', { style: S.row }, t('pm:lan'), h('select', { style: S.input, value: host, disabled: busy, onChange: e => chooseHost(e.target.value) },
              h('option', { value: '' }, t('pm:select')), addresses.map(ip => h('option', { key: ip, value: ip }, ip)))),
            button('pm:enable', () => run('enable', { host: host }), !addresses.includes(host), true)) : h('p', { style: S.hint }, t('pm:offline'))),
          choose, pairing,
          (view.vpnHost || (canManage && view.devices.length > 0 && Array.isArray(view.vpnAddresses))) && h('div', { style: S.slCell },
            h('h4', { style: S.slTitle }, t('pm:vpn')),
            h('p', { style: S.hint }, t(view.vpnHost ? 'pm:vpnActive' : 'pm:vpnIntro')),
            view.vpnHost ? h('div', { style: S.slHead }, h('strong', null, view.vpnHost + ':' + view.vpnPort),
              button('pm:vpnDisable', () => run('vpnDisable'))) : vpnAddresses.length ? h('div', { style: S.actions },
              h('select', { style: S.input, 'aria-label': t('pm:vpn'), value: vpnHost, disabled: busy, onChange: e => chooseVpn(e.target.value) },
                h('option', { value: '' }, t('pm:select')), vpnAddresses.map(ip => h('option', { key: ip, value: ip }, ip))),
              button('pm:vpnEnable', () => run('vpnEnable', { host: vpnHost }), !vpnAddresses.includes(vpnHost)))
              : h('p', { style: S.hint }, t('pm:vpnMissing'))),
          h('div', { style: S.divider }), h('h4', { style: S.slTitle }, t('pm:devices')),
          !view.devices.length && h('p', { style: S.hint }, t('pm:none')),
          !view.devices.length && !view.enabled && view.transition === 'ready' && button('pm:release', function () {
            if (window.confirm(t('pm:releaseCheck'))) run('release', { confirm: 'retire-personal' });
          }),
          view.devices.map(function (device) {
            return h('div', { key: device.bindingId, style: S.slCell },
              h('strong', null, device.deviceName), h('span', { style: S.hint }, device.bindingId + ' · ' + t('pm:paired') + ' ' + new Date(device.createdAt).toLocaleString()),
              describe(device.scope),
              h('div', { style: S.actions }, canManage && !invite && !pending && button('pm:edit', () => editDevice(device)),
                canManage && !invite && !pending && button('pm:receipt', function () {
                  var id = window.prompt(t('pm:receiptPrompt'));
                  if (id === null) return;
                  if (!/^[a-f0-9]{32}$/.test(id.trim())) { notify('pm:unknown'); return; }
                  run('receipt', { bindingId: device.bindingId, expectedRev: device.grantRev, operationId: id.trim() });
                }),
                button('pm:revoke', function () {
                  if (window.confirm(t('pm:revokeCheck') + '\n' + device.deviceName + ' · ' + device.bindingId)) {
                    run('revoke', { bindingId: device.bindingId, expectedRev: device.grantRev });
                  }
                })));
          }));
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
          h(PersonalPanel),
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
          var stopBundle = ctx.slots.inject("plugins.bundle.config", function () {
            return ctx.slots.register({ name: "plugins.bundle.config", key: BUNDLE, locale: NS }, BridgeConfigPage);
          });
          var stopRemote;
          try {
            stopRemote = ctx.slots.inject('settings.remoteConnection.extensions', function () {
              return ctx.slots.register({ name: 'settings.remoteConnection.extensions', id: 'cetus-personal', order: 10,
                label: () => t('pm:title'), locale: NS }, PersonalPanel);
            });
          } catch (_) { /* Keep bundle settings available on shells without remote settings. */ }
          return function () { try { stopRemote?.(); } finally { stopBundle(); } };
        });
      }, "dsh-mobile-bridge: web configuration page");
    };

    return module.exports;
  },
});
