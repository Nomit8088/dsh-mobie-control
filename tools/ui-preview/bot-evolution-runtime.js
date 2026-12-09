(() => {
  const ASSETS = window.__CETUS_ASSETS__;

  // Exact constants mirrored from apps/mobile/src/
  const AVATAR_PRESETS = [
    { id: "whale", label: "Cetus 鲸鱼娘", avatar: "whale:blue" },
    { id: "gpt", label: "GPT 白龙娘", avatar: "wave:teal" },
    { id: "claude", label: "Claude 铜橙少女", avatar: "star:amber" },
    { id: "qwen", label: "Qwen 蓝扇少女", avatar: "spark:blue" },
    { id: "glm", label: "GLM 阔耳狐娘", avatar: "leaf:slate" },
    { id: "kimi", label: "Kimi 月白少女", avatar: "moon:violet" },
  ];

  const ACCESSORIES = [
    { id: null, label: "无配件" },
    { id: "scarf", label: "短围巾" },
    { id: "glasses", label: "黑框眼镜" },
    { id: "bow", label: "黑白领结" },
    { id: "topHat", label: "迷你礼帽" },
    { id: "starClip", label: "星星发夹" },
    { id: "cape", label: "小斗篷" },
  ];

  const PERSONA_PRESETS = [
    { value: "default", label: "默认自然", description: "温和、直接、有条理，像可靠的个人助理一样交流。" },
    { value: "companion", label: "随和陪伴", description: "轻松亲切、少一点公文味，适合日常聊天、规划与思考整理。" },
    { value: "assistant", label: "高效助理", description: "先给结论与下一步行动清单，聚焦推进事项与落地执行。" },
    { value: "expert", label: "严谨专家", description: "重视依据、边界条件与风险提示，适合技术或专业分析。" },
    { value: "concise", label: "极简直给", description: "能一句话说清绝不展开，默认精炼短句与要点。" },
    { value: "custom", label: "完全自定义", description: "不附加预设人格模板，仅遵循你的自定义指令与节点安全边界。" },
  ];

  const MEMORY_CATEGORIES = [
    { id: "profile", label: "个人画像" },
    { id: "preference", label: "偏好风格" },
    { id: "fact", label: "事实背景" },
    { id: "project", label: "项目进展" },
    { id: "workflow", label: "工作流程" },
    { id: "rule", label: "固定规则" },
    { id: "other", label: "其他" },
  ];

  const ROUTING_MODES = [
    { id: "auto", label: "自动", subtitle: "安排适合的 Bot 回复，按需交给另一位成员。" },
    { id: "mention_only", label: "仅 @", subtitle: "由消息中 @ 的 Bot 回复。" },
    { id: "all", label: "全员", subtitle: "未使用 @ 时，按成员顺序回复，直到达到发言上限。" },
  ];

  const ROLES = {
    full_dev: {
      label: "全权开发者（管理员）",
      accountId: "acc_owner",
      accountName: "陈工",
      // The single Gateway admin: only this account gets context.computer.enabled (Mac 电脑控制).
      isAdmin: true,
      hasWorkbench: true,
      hasPersonalBots: true,
      canCreateBot: true,
      enterpriseConnectors: true,
      intranetConnectors: true,
      dshDispatch: true,
      canCreatePersonalGroup: true,
      canCreateSharedGroup: true,
      canJoinSharedGroup: true,
      sharedRole: "owner",
    },
    regular_user: {
      label: "普通个人用户",
      accountId: "acc_regular",
      accountName: "林晓",
      isAdmin: false,
      hasWorkbench: false,
      hasPersonalBots: true,
      canCreateBot: true,
      enterpriseConnectors: false,
      intranetConnectors: false,
      dshDispatch: false,
      canCreatePersonalGroup: true,
      canCreateSharedGroup: false,
      canJoinSharedGroup: false,
      sharedRole: null,
    },
    collab_member: {
      label: "无 Bot 协作群成员",
      accountId: "acc_member",
      accountName: "王明",
      isAdmin: false,
      hasWorkbench: false,
      hasPersonalBots: false,
      canCreateBot: false,
      enterpriseConnectors: false,
      intranetConnectors: false,
      dshDispatch: false,
      canCreatePersonalGroup: false,
      canCreateSharedGroup: false,
      canJoinSharedGroup: true,
      sharedRole: "member",
    },
  };

  // severity: fixed = 本轮已在 apps/mobile 落地；deferred = 暂缓 / 已知限制；ok = 原本已齐备
  const AUDIT_ITEMS = [
    {
      id: "fixed-persona-menu",
      phase: "Phase 1 · Bot 预设",
      severity: "fixed",
      badge: "已修复",
      title: "Bot 设置主菜单副标题显示真实预设",
      desc: "打开设置时先读取一次个人设置：读取中显示「读取中…」，成功后显示如「严谨专家 · 自定义说明最多 8,000 字」，读取失败只显示「自定义说明最多 8,000 字」，不再显示未读取的预设名。文案由 personaMenuNote / memoryMenuNote 生成。",
      file: "PersonalBotSettings.tsx · personal-settings-view.ts",
      target: { phone: 2, tab: "settings" },
    },
    {
      id: "fixed-persona-editor",
      phase: "Phase 1 · Bot 预设",
      severity: "fixed",
      badge: "已修复",
      title: "预设改为紧凑单选，记忆开关移到「记忆设置」子页",
      desc: "PersonaPresetRadioList 每个预设一行，只有选中项展开说明；「自动记忆」和「继承我的账号记忆（L1）」移到新子页「记忆设置」（菜单行位于「本 Bot 记忆（L2）」之后，副标题如「自动记忆已开启 · 继承账号记忆」）。两页各自保存，只提交本页字段。",
      file: "PersonaPresetRadioList.tsx · PersonalBotSettings.tsx",
      target: { phone: 2, tab: "persona" },
    },
    {
      id: "fixed-persona-onboarding",
      phase: "Phase 1 · Bot 预设",
      severity: "fixed",
      badge: "已修复",
      title: "首次对话空白页提供「选个回复风格」",
      desc: "按设计不在创建 Bot 页加预设。个人 Bot 对话为空、在线且读取到预设仍为「默认自然」时，空白页显示随和陪伴 / 高效助理 / 严谨专家 / 极简直给四个 Pill，点选后保存并隐藏该行。",
      file: "PersonaOnboardingRow.tsx · BotChatScreen.tsx · personal-settings-view.ts",
      target: { phone: 2, tab: "onboarding" },
    },
    {
      id: "fixed-account-library",
      phase: "Phase 1 · 底座",
      severity: "fixed",
      badge: "已修复",
      title: "首页抽屉新增「我的记忆与 Skills」",
      desc: "有就绪个人 Bot 时抽屉显示该入口（副标题「按 Bot 节点分别保存」），无 Bot 协作群成员不显示。多节点先选节点；进入后借用该节点一只就绪个人 Bot 连接，提供「我的记忆（L1）· 节点名」（只有账号记忆，无 L2 切换）和「我的 Skills · 节点名」（无单 Bot 开关），断线时显示「重新连接」。",
      file: "PlatformHomeScreen.tsx · BotAccountLibraryScreen.tsx · bot-account-library.ts",
      target: { phone: 1, tab: "library" },
    },
    {
      id: "fixed-group-chat-rich",
      phase: "Phase 4a/4b · 群聊对话",
      severity: "fixed",
      badge: "已修复",
      title: "群聊显示工具进度、参考来源、记忆胶囊与附件",
      desc: "bot-group-transcript.ts 合并 bot/group/tool/progress 帧，进行中气泡复用单聊 BotToolCallGroup；Bot 消息下显示 BotReplySources（协作群只有网页来源）。个人群显示记忆胶囊：账号记忆与锚点 Bot 的记忆可撤销，其他 Bot 提示「请在「X」的对话中管理记忆」；输入栏有附件按钮、附件区与锚点提示。协作群无附件、无记忆胶囊。",
      file: "BotGroupChatScreen.tsx · bot-group-transcript.ts · useGroupAttachments.ts",
      target: { phone: 4, tab: "p_chat" },
    },
    {
      id: "fixed-shared-group-settings",
      phase: "Phase 4b · 群聊设置",
      severity: "fixed",
      badge: "已修复",
      title: "协作群可清空聊天记录，创建时可选回复方式",
      desc: "群主设置页新增「清空聊天记录」，确认文案说明会删除全部 N 位成员看到的记录、保留群共享记忆，有回复进行中时不可清空。创建协作群页新增回复方式与发言上限（默认仅 @、3 次）。「保存群资料」和「保存回复设置」两个按钮经产品确认保持现状。",
      file: "BotSharedGroupScreens.tsx",
      target: { phone: 4, tab: "s_settings" },
    },
    {
      id: "fixed-tool-humanize",
      phase: "Phase 2/3 · 对话展示",
      severity: "fixed",
      badge: "已修复",
      title: "GitLab / CTeam / Obsidian / DSH 工具名已汉化",
      desc: "CONNECTOR_TOOL_LABELS 为 bot_gitlab_read/write、bot_cteam_read、bot_obsidian_read/write、bot_dsh_read/dispatch/stop 提供进行中、完成、未完成与等待确认四种中文文案，单聊与群聊工具条不再显示英文工具名。",
      file: "bot-ui-helpers.ts",
      target: { phone: 2, tab: "chat" },
    },
    {
      id: "fixed-schedule-thread",
      phase: "Phase 1/2 · 定时例程",
      severity: "fixed",
      badge: "已修复",
      title: "定时例程显示所属话题与只读说明",
      desc: "多话题时每条例程显示「当前话题 · 名称」「话题：名称」或「其他话题」；列表顶部提示「定时例程在后台运行，只能读取信息，不会发送邮件、写入外部服务或操作电脑。」，新建表单提示「结果会发到当前话题。」。",
      file: "BotSchedulesSheet.tsx · personal-settings-view.ts",
      target: { phone: 2, tab: "schedules" },
    },
    {
      id: "fixed-switch-icons",
      phase: "Phase 2 · 连接器细节",
      severity: "fixed",
      badge: "已修复",
      title: "连接器单 Bot 开关统一为 CodexSwitch，GitLab / CTeam 换用 PNG 图标",
      desc: "BotAppConnectionScreen 的「允许此 Bot 使用」改用 CodexSwitch。ConnectorIcon 中 GitLab 使用 gitlab.png（白底 tile、留边），CTeam 使用 cteam.png（满铺）；Obsidian 仍为紫色色块加文件图标。",
      file: "BotAppConnectionScreen.tsx · ConnectorIcon.tsx",
      target: { phone: 3, tab: "gitlab" },
    },
    {
      id: "fixed-home-layout",
      phase: "Phase 4 · Bots 首页",
      severity: "fixed",
      badge: "已修复",
      title: "首页改为置顶区 →「群聊」→「我的 Bot」，群聊可置顶",
      desc: "置顶区按置顶时间混排 Bot 与群聊（最新在前），群聊用成员头像叠放加同样的星标。「群聊」与「我的 Bot」同样可折叠、显示数量，只列未置顶的群，没有时整段隐藏；搜索时置顶区收起。长按群聊行或置顶块打开小菜单「置顶 / 取消置顶」，置顶键与 Bot 共用一个列表（botGroupPinKey）。",
      file: "bot-home-view.ts · BotHomeSection.tsx · BotGroupHomeSection.tsx · BotGroupContextMenu.tsx · bot-home-prefs.ts",
      target: { phone: 1, tab: "home" },
    },
    {
      id: "fixed-home-create",
      phase: "Phase 4 · Bots 首页",
      severity: "fixed",
      badge: "已修复",
      title: "右上角「+」成为创建与加入的统一入口",
      desc: "原「输入邀请码」「新建群聊」按钮移除。能创建个人 Bot、新建个人群、新建协作群或输入邀请码加入任一项时显示「+」，否则显示刷新。创建页用「个人 Bot | 群聊」切换，默认个人 Bot；个人 Bot 不可创建时打开群聊页，原因显示在个人 Bot 页；只有一侧时不显示切换。群聊页列出新建个人群（同一节点不足 2 个就绪 Bot 时置灰说明）、新建协作群、输入邀请码加入。",
      file: "bot-create-view.ts · CreatePersonalBotScreen.tsx · PlatformHomeScreen.tsx",
      target: { phone: 1, tab: "create" },
    },
    {
      id: "fixed-thread-capsule",
      phase: "Phase 1 · 多话题",
      severity: "fixed",
      badge: "已修复",
      title: "话题改为输入框底栏的胶囊，顶栏话题栏移除",
      desc: "单聊顶栏下方的话题栏已删除。输入框底栏在模型胶囊旁显示当前话题（气泡图标 + 标题）；只有主话题时只显示图标，模型与话题胶囊各自可用宽度小于 70dp（随字号放大）时收起为图标。点胶囊打开「话题与上下文」。",
      file: "Composer.tsx · bot-thread-view.ts · BotChatScreen.tsx",
      target: { phone: 2, tab: "chat" },
    },
    {
      id: "fixed-thread-sheet",
      phase: "Phase 1 · 多话题",
      severity: "fixed",
      badge: "已修复",
      title: "一键「新话题」与自动命名",
      desc: "面板顶部「新话题」一键新建并切换，「命名后新建…」先填名称，「清空当前上下文」保留 L1 / L2 记忆。未命名的新话题在第一轮回复后由节点按首条消息确定性命名（去 Markdown / URL / @，按宽字符 1.75 截到 28 个单位并以「…」结尾），改过名的话题不再覆盖。",
      file: "BotThreadsSheet.tsx · packages/bot-runtime/src/thread-titles.ts",
      target: { phone: 2, tab: "threads" },
    },
    {
      id: "fixed-thread-suggest",
      phase: "Phase 1 · 多话题",
      severity: "fixed",
      badge: "已修复",
      title: "最新回复下的「另开话题「…」继续」",
      desc: "节点在新请求与当前话题明显无关且话题已有较多对话时附带 threadSuggestion。按钮只出现在最新一条助手回复下：点按新建并切换到该话题，原问题填入空输入框不自动发送并提示；× 关闭。离线只读、撤权与生成中不显示。",
      file: "bot-thread-view.ts · BotChatScreen.tsx · packages/bot-runtime/src/capabilities/thread-suggest.ts",
      target: { phone: 2, tab: "chat" },
    },
    {
      id: "deferred-obsidian",
      phase: "Phase 2 · Obsidian",
      severity: "deferred",
      badge: "暂缓",
      title: "Obsidian 卡片的同步时间、导入 Skill 数与官方图标",
      desc: "产品决定 Obsidian 暂缓：连接卡片显示上次同步时间和已导入 Skill 数需要协议改动；官方图标同样暂缓，当前保留紫色占位图标。",
      file: "BotAppConnectionScreen.tsx · ConnectorIcon.tsx",
      target: { phone: 3, tab: "obsidian" },
    },
    {
      id: "deferred-connector-sources",
      phase: "Phase 2 · 参考来源",
      severity: "deferred",
      badge: "待定",
      title: "GitLab / CTeam / Obsidian 进入「参考来源」",
      desc: "BotReplySources 的来源类型目前为网页、附件、GitHub、Google、飞书、企业微信、QQ 邮箱与自定义 MCP。让三类连接器结果出现在来源里需要协议与 Bot Runtime 同时改动，方案待定。",
      file: "BotReplySources.tsx",
      target: { phone: 2, tab: "chat" },
    },
    {
      id: "deferred-group-image",
      phase: "Phase 4a · 群聊附件",
      severity: "deferred",
      badge: "已知限制",
      title: "群聊图片附件按锚点 Bot 判断格式",
      desc: "个人群允许的附件格式取自锚点 Bot（附件上传与读取都经它）。若实际发言的 Bot 是纯文字模型，带图片的这一轮会失败，界面不会提前拦截。",
      file: "useGroupAttachments.ts · BotGroupChatScreen.tsx",
      target: { phone: 4, tab: "p_chat" },
    },
    {
      id: "ok-phase1",
      phase: "Phase 1 · 已齐备",
      severity: "ok",
      badge: "已齐备",
      title: "多话题、L1/L2 透明记忆、记忆撤销胶囊、声明式 Skills 与 6 种预设",
      desc: "BotThreadsSheet（切换/新建/重命名/置顶/归档/清空上下文保 L1/L2）、BotMemoryCapsule（查看/撤销）、BotMemoryScreen（搜索/7 分类/置顶锁定/一键清空）、BotSkillsScreen（手动+Obsidian 只读+公共覆盖+16 KiB 校验）均已接线。",
      file: "BotThreadsSheet · BotMemoryCapsule · BotMemoryScreen · BotSkillsScreen",
      target: { phone: 2, tab: "memory" },
    },
    {
      id: "ok-phase2",
      phase: "Phase 2 · 已齐备",
      severity: "ok",
      badge: "已齐备",
      title: "GitLab / CTeam / Obsidian 表单直连、企业隔离与写入确认卡片",
      desc: "无企业权限账号完全隐藏 CTeam；GitLab 支持多实例（最多 16），Obsidian 支持写入策略（写入前确认/自动写笔记）与立即同步；GitLab/Obsidian 写操作均有中文结构化二次确认卡片。",
      file: "AppConnectionsScreen · BotAppConnectionScreen · BotConfirmationCard",
      target: { phone: 3, tab: "hub" },
    },
    {
      id: "ok-phase3",
      phase: "Phase 3 · 已齐备",
      severity: "ok",
      badge: "已齐备",
      title: "DSH 逐机授权、单 Bot 派发开关、禁用免再问的派发确认与工作台跳转",
      desc: "BotDshHostsScreen 支持单 Bot 派发开关 + 逐台电脑授权与在线状态；bot_dsh_dispatch / stop 强制二次确认且禁本回合免再问；消息下带「在工作台打开会话」回执卡片。",
      file: "BotDshHostsScreen · bot-dsh-view · AppNavigator.tsx",
      target: { phone: 3, tab: "dsh" },
    },
    {
      id: "ok-phase4",
      phase: "Phase 4a/4b · 已齐备",
      severity: "ok",
      badge: "已齐备",
      title: "个人群 & 多人协作群闭环：@多选、串行进度、邀请码、成员移除与权限分级",
      desc: "首页区分个人群/协作群并支持无个人 Bot 账号通过邀请码入群；协作群常驻隐私边界横幅、区分群主/成员操作权（移除成员/解散/退出/管理邀请/锁定记忆保护）及停止按钮按触发者鉴权。",
      file: "BotGroupHomeSection · BotGroupChatScreen · BotGroupSettingsScreen · BotSharedGroupScreens",
      target: { phone: 4, tab: "s_invites" },
    },    {
      id: "ok-computer-header",
      phase: "Admin · Mac 电脑控制",
      severity: "ok",
      badge: "已齐备",
      title: "顶栏「电脑屏幕」胶囊与注意力状态条（仅管理员）",
      desc: "context.computer.enabled 只对唯一管理员下发，普通账号不显示任何电脑入口。胶囊按 Mac 未连接 / 接管中 / 已锁屏 / 权限缺失 / 本机使用中 / 其他 Bot 占用 / 正在操作 Mac（脉冲）/ 已急停 / 电脑屏幕排序；窄屏（<520）显示图标按钮加状态圆点，宽屏显示文字胶囊。状态条只在接管、锁屏、缺权、礼让、其他 Bot 占用和急停时出现。",
      file: "BotChatScreen.tsx · bot-ui-helpers.ts（describeBotComputerCapsule / describeBotComputerStatusStrip）",
      target: { phone: 5, tab: "chat" },
    },
    {
      id: "ok-computer-exec",
      phase: "Admin · Mac 电脑控制",
      severity: "ok",
      badge: "已齐备",
      title: "bot_computer_exec 四级风险审批",
      desc: "风险等级由服务端 classifyComputerExecRisk 判定，App 卡片不显示等级。L0 硬禁红线永不放行；L1 严格只读在智能授权与自动执行下自动放行；L2 常规变更在智能授权下给出「仅本次允许 / 本回合免再问 / 拒绝」，自动执行下自动放行；L3 高危始终确认（批准执行 / 拒绝 / 说明原因）。每次批准都要再点一次确认。",
      file: "BotConfirmationCard.tsx · bot-ui-helpers.ts（getBotConfirmationActions / formatBotConfirmation）",
      target: { phone: 5, tab: "approval" },
    },
    {
      id: "ok-computer-fold",
      phase: "Admin · Mac 电脑控制",
      severity: "ok",
      badge: "已齐备",
      title: "多步电脑操作折叠为单行汇总条，回合内嵌 16:10 预览卡",
      desc: "两步及以上的 bot_computer_* 步骤折叠为「N 步工具调用 · x/N 完成 · 1 项进行中」并显示当前步骤，可展开；当前回合显示「正在操作 Mac」预览卡，回合结束后保留「本轮操作已完成」，下一轮开始后旧卡变为「实时窗口已失效」。",
      file: "BotToolCallGroup.tsx · BotComputerPreviewCard.tsx · bot-ui-helpers.ts",
      target: { phone: 5, tab: "chat" },
    },
    {
      id: "ok-computer-queue",
      phase: "Admin · Mac 电脑控制",
      severity: "ok",
      badge: "已齐备",
      title: "多 Bot 同时操作时按 FIFO 排队提示",
      desc: "另一只 Bot 持有副屏时，胶囊显示「其他 Bot 占用」，状态条与屏幕弹窗提示「另一只 Bot（X）正在使用 Mac 副屏，当前 Bot 将自动排队等待」。",
      file: "bot-ui-helpers.ts（describeOtherBotComputerOwner）· BotComputerModal.tsx",
      target: { phone: 5, tab: "chat" },
    },
    {
      id: "ok-computer-modal",
      phase: "Admin · Mac 电脑控制",
      severity: "ok",
      badge: "已齐备",
      title: "横屏电脑屏幕：只读观看、接管电脑、交还 Bot 与急停",
      desc: "默认只读观看（双指缩放平移，放大后出现 1:1）；「接管电脑」后解锁触控板 / 直点、快捷键条（Esc、Tab、Enter、⌫、⌘C、⌘V、⌘Space、⌘A）与整句中文输入；「交还 Bot」补拍续跑；红色「急停」中止回合并回到只读。弹窗内可直接处理待审批命令。",
      file: "BotComputerModal.tsx · computer/policy.ts（BOT_COMPUTER_QUICK_KEYS）",
      target: { phone: 5, tab: "modal" },
    },
    {
      id: "ok-computer-settings",
      phase: "Admin · Mac 电脑控制",
      severity: "ok",
      badge: "已齐备",
      title: "每只 Bot 的「Mac 电脑控制」设置",
      desc: "「Bot 设置与详情 → Mac 电脑控制」可开关「允许此 Bot 控制我的 Mac」并选择本机命令授权模式（智能授权（推荐）/ 本 Bot 自动执行 / 每次都确认）。关闭后不挂载工具，顶栏入口与预览卡隐藏。",
      file: "PersonalBotSettings.tsx · bot-ui-helpers.ts（BOT_COMPUTER_EXEC_POLICY_OPTIONS）",
      target: { phone: 5, tab: "settings" },
    },
  ];

  // Shared live state across all 4 phones
  const state = {
    role: "full_dev",
    scheme: "light",
    width: "standard", // standard (412) | wide (560, BotChatScreen wideHeader ≥ 520)
    font: "1",
    audit: "on",
    auditFilter: "all",
    highlightPhone: null,

    // Phone navigation tabs
    p1Tab: "home",
    p2Tab: "chat",
    p3Tab: "hub",
    p4Tab: "p_chat",

    // Phone 1 state
    homeSearch: "",
    botsCollapsed: false,
    pinnedKeys: ["dev", "group:grp_p1", "daily"], // botHomePrefs.pinnedKeys: Bots and groups share one list, newest first
    groupsCollapsed: false,
    p1GroupMenu: null,
    createChosenTab: null,
    quotaFull: false,
    fewBots: false,
    p1ContextBotId: "dev",
    createName: "",
    createPresetId: "whale",
    createAccessory: null,

    // Phone 1: drawer「我的记忆与 Skills」→ BotAccountLibraryScreen
    libPicked: null, // nodeId, or null while the node picker shows
    libState: "connecting", // connecting | online | offline
    libPanel: null, // null | "memory" | "skills"
    libViewingSkill: null,

    // Bots data (shared across all 4 phones)
    bots: [
      {
        id: "dev", name: "开发助手", presetId: "claude", accessory: "glasses",
        workbench: true, online: true, model: "DeepSeek-R1",
        lastMsg: "已向 Mac mini 备选机派发构建回归，点击下方回执可在工作台查看", time: "11:42",
        personaPreset: "expert",
        instructions: "回复技术问题时先给结论和风险点，涉及代码变更优先调用 DSH 开发主机，不要臆测未读文件内容。",
        memoryEnabled: true, inheritAccountMemory: true,
      },
      {
        id: "daily", name: "日常伙伴", presetId: "whale", accessory: "scarf",
        workbench: false, online: true, model: "DeepSeek-V3",
        lastMsg: "明早 8:30 定时简报已就绪，包含未读邮件与 Obsidian 待办", time: "10:18",
        personaPreset: "companion",
        instructions: "用自然轻松的口吻交流，日程和提醒尽量帮我排清优先级。",
        memoryEnabled: true, inheritAccountMemory: true,
      },
      {
        id: "docs", name: "文档助手", presetId: "qwen", accessory: "starClip",
        workbench: true, online: true, model: "DeepSeek-V3",
        lastMsg: "已按 Obsidian 模板整理本周技术调研笔记", time: "昨天",
        personaPreset: "assistant",
        instructions: "输出结构化 Markdown，必要时引用 Obsidian 相对路径。",
        memoryEnabled: true, inheritAccountMemory: true,
      },
      {
        id: "reviewer", name: "评审官", presetId: "kimi", accessory: "topHat",
        workbench: false, online: true, model: "DeepSeek-R1",
        lastMsg: "建议补充跨账号退权边界的集成回归用例", time: "12/07",
        personaPreset: "concise",
        instructions: "只指出阻塞级安全隐患和逻辑缺陷。",
        memoryEnabled: false, inheritAccountMemory: false,
      },
      {
        id: "writer", name: "写作搭子", presetId: "gpt", accessory: null,
        workbench: false, online: true, model: "DeepSeek-V3",
        lastMsg: "暂无对话", time: "刚刚", fresh: true,
        personaPreset: "default",
        instructions: "",
        memoryEnabled: true, inheritAccountMemory: true,
      },
    ],

    // Phone 2 state (active bot chat, threads, memory, skills, schedules, confirm)
    activeBotId: "dev",
    toolsExpanded: true,
    undoneMemEvents: [],
    multiMemExpanded: false,
    p2Draft: "",
    p2SourcesOpen: false,
    settingsReadMode: "ok", // ok | fail — stage control for the menu summary read
    settingsSummary: {}, // botId → "loading" | "ready" | "failed"
    onboardingSaving: null,
    threads: [
      { id: "main", title: "默认主话题", isMain: true, pinned: true, archived: false, count: 28, updated: "12/9 11:42", summary: "日常研发调度与 GitLab MR 评审主线。" },
      { id: "th_api", title: "网关 Schema 19 升级方案", isMain: false, pinned: false, archived: false, count: 14, updated: "12/9 09:15", summary: "核对多人群表结构与邀请码哈希落库细节。" },
      // Created with one tap as「新话题」; the node titled it from the first user message (titleAuto).
      { id: "th_auto", title: "整理 Mac mini 外置盘备份方案，按…", titleAuto: true, isMain: false, pinned: false, archived: false, count: 6, updated: "12/9 10:02", summary: "" },
      { id: "th_old", title: "上月构建优化归档", isMain: false, pinned: false, archived: true, count: 42, updated: "11/28 18:03", summary: "已完成并归档。" },
    ],
    activeThreadId: "main",
    showArchivedThreads: false,
    creatingThread: false,
    newThreadTitle: "",
    renamingThreadId: null,
    renameDraft: "",
    confirmDeleteThread: null,
    demoOnlyMain: false,
    dismissedSuggestions: [],
    confirmClearThread: false,
    chatExtraMsgs: [],

    // Persona draft state in Phone 2
    personaDraftPreset: "expert",
    personaDraftInstr: "回复技术问题时先给结论和风险点，涉及代码变更优先调用 DSH 开发主机，不要臆测未读文件内容。",
    memDraftEnabled: true,
    memDraftInherit: true,

    // Memory L1 & L2
    memScope: "account",
    memCategory: "all",
    memQuery: "",
    memConfirmDeleteId: null,
    memEditorOpen: false,
    memDraftContent: "",
    memDraftCat: "preference",
    memDraftPinned: false,
    memDraftLocked: false,
    memClearOpen: false,
    memClearLocked: false,
    memories: {
      account: [
        { id: "m1", cat: "preference", key: "reply_style", content: "回复一律先给核心结论，再列关键依据与下一步清单，避免空泛套话。", tags: ["风格", "高频"], pinned: true, locked: true, source: "explicit", updated: "12/8 21:10" },
        { id: "m2", cat: "profile", key: "work_devices", content: "主力开发在 Windows 办公电脑（会关机），7×24 备选开发机与 Bot 节点运行在 Mac mini。", tags: ["设备"], pinned: true, locked: false, source: "tool", updated: "12/9 09:30" },
        { id: "m3", cat: "workflow", key: "obsidian_daily", content: "每日复盘笔记写入 vault:/Daily/ 目录，文件名按 YYYY-MM-DD.md 命名。", tags: ["Obsidian"], pinned: false, locked: false, source: "auto", updated: "12/9 10:15" },
      ],
      bot: [
        { id: "b1", cat: "rule", key: "dsh_fallback", content: "当办公电脑离线时，优先提示并询问是否改派至 Mac mini 备选机执行代码任务。", tags: ["DSH", "调度"], pinned: true, locked: true, source: "explicit", updated: "12/8 19:20" },
        { id: "b2", cat: "project", key: "release_gate", content: "所有跨模块协议变更提交前必须通过 pnpm verify 与 Android export:android。", tags: ["验证"], pinned: false, locked: false, source: "tool", updated: "12/9 11:20" },
      ],
    },

    // Skills
    skills: [
      { slug: "weekly-report", name: "周报结构化整理", source: "manual", editable: true, version: "1.2", desc: "按项目进展、阻塞风险与下周计划汇总周报", tags: ["writing", "summary"], req: [], enabledForBot: true, overridden: false, content: "# 周报整理规范\n\n1. 先列本周已交付的核心成果（量化指标）\n2. 列出需协调的风险与阻塞项\n3. 给出下周 P0/P1 计划" },
      { slug: "obsidian-note-guide", name: "Obsidian 知识库归档规范", source: "obsidian", editable: false, version: "2.0", desc: "使用逻辑路径 {{VAULT_ROOT}} 组织笔记目录与双链", tags: ["obsidian", "notes"], req: ["obsidian"], enabledForBot: true, overridden: false, content: "# Obsidian 归档指南\n\n- 根目录统一引用逻辑路径 `vault:/`\n- 技术笔记放 `vault:/Tech/`，每日简报放 `vault:/Daily/`\n- 由 Obsidian 仓库自动同步，App 内只读" },
      { slug: "code-review-checklist", name: "安全与边界评审清单", source: "manual", editable: true, version: "1.0", desc: "核对多租户隔离、退权时限与审批防重放", tags: ["security"], req: [], enabledForBot: true, overridden: false, content: "# 安全评审清单\n\n- 严禁跨 accountId 泄露凭据/记忆/连接器\n- 写操作必须经 6 元组确认卡片签名核对" },
      { slug: "code-review-checklist-pub", realSlug: "code-review-checklist", name: "代码评审模板（节点默认）", source: "public", editable: false, version: "1.0", desc: "节点公共代码审查 checklist", tags: ["dev"], req: [], enabledForBot: true, overridden: true, content: "# 节点公共代码评审模板\n\n已被你的同名私有 Skill 覆盖。" },
      { slug: "cteam-issue-lookup", name: "CTeam 工作项查询指南", source: "public", editable: false, version: "1.1", desc: "先按编号检索 32 位 UUID 再拉取工作项详情", tags: ["cteam"], req: ["cteam"], enabledForBot: true, overridden: false, enterpriseOnly: true, content: "# CTeam OpenAPI 查单步骤\n\n1. 先调用搜索接口按编号定位 32 位 UUID\n2. 再拉取工作项只读详情" },
    ],
    viewingSkill: null,
    skillEditorOpen: false,
    skillDraftContent: "---\nslug: my-skill\nname: 我的工作流指南\ndescription: 描述何时使用这篇只读指南\ntags: [workflow]\n---\n\n# 步骤说明\n\n1. 先确认目标与背景\n2. 给出结构化结论\n",

    // Schedules
    schedules: [
      { id: "sc1", threadId: "main", name: "工作日晨间简报", prompt: "汇总未读重要邮件、今日日历和 Obsidian 待办清单", cadence: "工作日 08:30", next: "下次 12/10 08:30", last: "上次 12/9 08:30", status: "active" },
      { id: "sc2", threadId: "th_api", name: "每周五项目复盘", prompt: "回顾本周 GitLab 已合并 MR 与待处理议题，生成复盘草稿", cadence: "每周五 17:30", next: "下次 12/11 17:30", last: "上次 12/4 17:30", status: "paused" },
      { id: "sc3", threadId: "th_removed", name: "月度依赖巡检", prompt: "列出 Mac mini 节点上需要升级的依赖与安全公告", cadence: "每月 1 日 09:00", next: "下次 1/1 09:00", last: "上次 12/1 09:00", status: "active" },
    ],
    schedCreating: false,
    schedPreset: "daily",
    schedAdvancedCron: false,
    schedConfirmDel: null,

    // Confirmation Card demo in Phone 2
    confirmSample: "dsh", // dsh | gitlab | obsidian
    confirmStep: null, // null | "once" | "done" | "rejected"
    confirmShowRaw: false,
    confirmRejecting: false,
    confirmRejectReason: "",

    // Phone 3 state (Connectors & DSH)
    connFromBot: true, // toggle between Bot-scoped entry (shows per-bot toggle) vs Home account-level entry
    connCategory: "all",
    connQuery: "",
    gitlabAdding: false,
    gitlabDraftUrl: "",
    gitlabDraftAlias: "",
    gitlabDraftToken: "",
    gitlabInstances: [
      { id: "gl_1", alias: "公司内网 GitLab", baseUrl: "https://git.internal.example", state: "connected", botEnabled: true, intranet: true },
      { id: "gl_2", alias: "GitLab.com", baseUrl: "https://gitlab.com", state: "connected", botEnabled: false, intranet: false },
    ],
    cteamConn: { userId: "dev_chen_042", state: "connected", botEnabled: true },
    obsidianConn: {
      remoteUrl: "https://git.example.com/user/my-vault.git",
      branch: "main",
      notesSubdir: "Notes",
      skillsSubdir: "CetusSkills",
      writePolicy: "always_ask",
      state: "connected",
      botEnabled: true,
      lastNotice: "",
    },
    dshBotEnabled: true,
    dshHosts: [
      { hostId: "h_office", name: "办公电脑（Windows）", enabled: true, online: false },
      { hostId: "h_macmini", name: "Mac mini 备选机", enabled: true, online: true },
      { hostId: "h_gaming", name: "娱乐电脑（Windows）", enabled: false, online: false },
    ],

    // Phone 4 state (Groups 4a + 4b)
    personalGroup: {
      id: "grp_p1",
      title: "研发架构讨论组",
      botIds: ["dev", "docs", "reviewer"],
      routingMode: "auto",
      maxChainReplies: 3,
      running: true,
      messages: [
        { id: "pm1", kind: "account", sender: "陈工", self: true, mentions: ["dev", "docs"], text: "先核对一下 Phase 3 DSH 派发和 Obsidian 归档流程，没问题就派发测试。", time: "11:38",
          attachments: [{ kind: "file", name: "release-checklist.md" }] },
        { id: "pm2", kind: "bot", botId: "dev", text: "办公电脑当前离线，已确认 **Mac mini 备选机**在线。我已准备好在 `dsh-mobie-control` 工作区新建会话执行回归检查。", time: "11:39", receipt: { hostName: "Mac mini 备选机", workspaceName: "dsh-mobie-control", sessionId: "sess_9c41f0" },
          sources: [{ kind: "web", label: "DSH 文档 · 在已有工作区新建会话" }],
          memoryEvents: [{ id: "gev1", scope: "account", action: "created", summary: "办公电脑离线时改派 Mac mini" }] },
        { id: "pm3", kind: "bot", botId: "docs", text: "好的，待回归完成后我会把验收摘要整理到 Obsidian `vault:/Notes/release-log.md`。", time: "11:40",
          sources: [{ kind: "attachment", label: "release-checklist.md" }, { kind: "web", label: "Obsidian 帮助 · 内部链接" }],
          memoryEvents: [{ id: "gev2", scope: "bot", action: "created", summary: "验收摘要写入 release-log.md" }] },
      ],
    },
    p4MentionPicker: false,
    p4Mentions: [],
    p4Draft: "",
    p4ClearConfirm: null, // null | "clear" | "delete"
    p4ToolsExpanded: false,
    p4SourcesOpen: {}, // messageId → expanded
    p4AttachSheet: false,
    p4Attachments: [],
    p4UndoneMem: [],
    gcRouting: { personal: "auto", shared: "mention_only" },
    gcMax: { personal: 3, shared: 3 },

    sharedGroup: {
      id: "grp_s1",
      title: "产品需求评审群",
      botIds: ["daily", "docs"],
      routingMode: "mention_only",
      maxChainReplies: 3,
      members: [
        { accountId: "acc_owner", displayName: "陈工", role: "owner" },
        { accountId: "acc_member", displayName: "王明", role: "member" },
        { accountId: "acc_li", displayName: "李敏", role: "member" },
      ],
      running: true,
      triggerAccountId: "acc_owner",
      messages: [
        { id: "sm0", kind: "system", text: "王明 加入了协作群" },
        { id: "sm1", kind: "account", accountId: "acc_member", sender: "王明", mentions: [], text: "下周真机验收，群聊这块先看哪些改动？" },
        { id: "sm2", kind: "account", accountId: "acc_owner", sender: "陈工", mentions: ["docs"], text: "同意，@文档助手 帮我们基于群共享记忆列一下本轮 UI 核查的 P0 清单。" },
        { id: "sm3", kind: "bot", botId: "docs", text: "已结合**群共享记忆**整理真机验收清单（本回复仅使用公共能力，不读取成员私人记忆或连接器）：\n1. 群聊回复中的工具进度与参考来源\n2. 群主「清空聊天记录」与确认文案\n3. 创建协作群时的回复方式与发言上限",
          sources: [{ kind: "web", label: "Material Design · Progress indicators" }] },
      ],
    },
    sSettingsConfirm: null, // null | { kind: "member"|"leave"|"dissolve"|"clear", member? }
    sGroupCreateSub: "personal", // personal | shared | join
    sJoinToken: "",
    inviteUses: "3",
    newInviteToken: "cetus_inv_9xK4mQ2pR8vL7wN3",
    invites: [
      { id: "inv1", status: "active", used: 1, max: 3, expires: "12/10 11:30" },
      { id: "inv2", status: "used", used: 1, max: 1, expires: "12/09 22:00" },
      { id: "inv3", status: "revoked", used: 0, max: 5, expires: "12/10 09:00" },
    ],
    groupMemMode: "shared", // personal | shared
    groupMemories: {
      personal: [
        { id: "gm1", cat: "rule", key: "review_order", content: "架构方案先由开发助手给实现路径，再由评审官核查安全红线。", tags: ["协作"], pinned: true, locked: true, source: "explicit", updated: "12/8 16:00" },
      ],
      shared: [
        { id: "sgm1", cat: "rule", key: "group_scope", content: "本群仅讨论公开产品需求与 UI 验收，禁止粘贴客户密钥或内网地址。", tags: ["群规"], pinned: true, locked: true, source: "explicit", updated: "12/9 10:00" },
        { id: "sgm2", cat: "project", key: "sprint_goal", content: "本周目标：完成四期 UI 完备性检查并准备真机 APK 验收。", tags: ["迭代"], pinned: false, locked: false, source: "explicit", updated: "12/9 11:10" },
      ],
    },
    gMemQuery: "",

    // Phone 5: admin-only Mac computer control
    p5Tab: "chat",
    cMode: "bot_active", // idle | bot_active | other_bot | yielding | human_takeover | estop | locked | tcc | offline
    cToolsExpanded: false,
    cHistExpanded: false,
    cComputer: { // per-Bot BotComputerSettings (enabled + execPolicy)
      dev: { enabled: true, policy: "smart" },
      daily: { enabled: true, policy: "smart" },
      docs: { enabled: true, policy: "auto_safe" },
      reviewer: { enabled: false, policy: "always_ask" },
      writer: { enabled: true, policy: "smart" },
    },
    cRisk: "L2",
    cApproval: null, // null | "once" | "turn" (second tap pending)
    cApprovalResult: null, // null | "approved_once" | "approved_turn" | "rejected" | "rejected_reason"
    cRejecting: false,
    cRejectReason: "",
    cShowRaw: false,
    cOrientation: "landscape",
    cInputMode: "trackpad",
    cAuxExpanded: true,
    cProgressExpanded: false,
    cPendingInModal: false,
    cConfirmExpanded: true,
    cZoom: 1,
    cPan: { x: 0, y: 0 },
    cCursor: { x: 46, y: 56 },
    cTextInput: "",
    cBusy: null,

    // Per-phone toast
    toasts: { 1: "", 2: "", 3: "", 4: "", 5: "" },
  };

  const ICO = {
    back: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`,
    chevR: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 6 15 12 9 18"/></svg>`,
    menu: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/></svg>`,
    plus: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
    gear: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
    clock: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>`,
    search: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.2" y2="16.2"/></svg>`,
    plug: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M17.5 14v7M14 17.5h7"/></svg>`,
    laptop: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><line x1="2" y1="20" x2="22" y2="20"/></svg>`,
    clip: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>`,
    pin: `<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M16 3l5 5-4 4 1 6-3-3-6 6-1-1 6-6-3-3 6 1 4-4-5-5z"/></svg>`,
    inbox: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>`,
    lock: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`,
    stop: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="3"/></svg>`,
    globe: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18z"/></svg>`,
    file: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`,
    gallery: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 17l-5-5-9 8"/></svg>`,
    think: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6"/><path d="M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/></svg>`,
    obsidian: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`,
  };

  function esc(str) {
    return String(str ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function renderMd(str) {
    return esc(str)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, '<code style="background:var(--bgRow);padding:1px 5px;border-radius:5px">$1</code>');
  }

  function showToast(phoneNum, msg) {
    state.toasts[phoneNum] = msg;
    render();
    clearTimeout(showToast[`t_${phoneNum}`]);
    showToast[`t_${phoneNum}`] = setTimeout(() => {
      state.toasts[phoneNum] = "";
      render();
    }, 2400);
  }

  function currentRole() {
    return ROLES[state.role];
  }

  function getBot(id) {
    return state.bots.find(b => b.id === id) || state.bots[0];
  }

  function presetLabel(val) {
    return (PERSONA_PRESETS.find(p => p.value === val) || PERSONA_PRESETS[0]).label;
  }

  function catLabel(id) {
    return (MEMORY_CATEGORIES.find(c => c.id === id) || { label: "其他" }).label;
  }

  function utf8Bytes(str) {
    return new TextEncoder().encode(str).length;
  }

  function avatarHtml(presetId, accessory, size, opts = {}) {
    const src = ASSETS.portraits[presetId] || ASSETS.portraits.whale;
    const accSrc = accessory ? ASSETS.overlays[`${presetId}:${accessory}`] : null;
    const ratio = presetId === "whale" ? 0.78 : 0.86;
    const inner = Math.round(size * ratio);
    const inset = Math.round((size - inner) / 2);
    return `<span class="avatar" style="width:${size}px;height:${size}px">
      <img class="base" src="${src}" style="width:${inner}px;height:${inner}px;top:${inset}px;left:${inset}px" alt="" />
      ${accSrc ? `<img class="acc" src="${accSrc}" style="width:${inner}px;height:${inner}px;top:${inset}px;left:${inset}px" alt="" />` : ""}
      ${opts.pin ? `<span class="pin-star" style="width:${Math.max(18, Math.round(size * 0.28))}px;height:${Math.max(18, Math.round(size * 0.28))}px">★</span>` : ""}
      ${opts.presence ? `<span class="pres-dot ${opts.presence}"></span>` : ""}
    </span>`;
  }

  function avatarStackHtml(botIds, size = 30) {
    const bots = botIds.map(id => getBot(id)).filter(Boolean);
    return `<span class="avatar-stack">
      ${bots.slice(0, 3).map(b => avatarHtml(b.presetId, b.accessory, size)).join("")}
      ${bots.length > 3 ? `<span class="more-cnt">+${bots.length - 3}</span>` : ""}
    </span>`;
  }

  function connectorIconHtml(kind, muted = false) {
    const op = muted ? "opacity:0.48;" : "";
    if (kind === "dsh") {
      return `<span class="conn-icon dsh" style="${op}">${ICO.laptop}</span>`;
    }
    // ConnectorIcon.tsx: Obsidian keeps the purple vector placeholder (official artwork deferred).
    if (kind === "obsidian") {
      return `<span class="conn-icon vector" style="background:#6545B3;${op}">${ICO.obsidian}</span>`;
    }
    const fullBleed = new Set(["github", "cteam", "wecom", "qq-mail", "mcp", "linear"]);
    const src = ASSETS.connectors[kind];
    if (!src) return `<span class="conn-icon" style="${op}">🔌</span>`;
    if (fullBleed.has(kind)) {
      return `<span class="conn-icon full" style="${op}"><img src="${src}" alt="" /></span>`;
    }
    return `<span class="conn-icon" style="${op}"><img class="padded" src="${src}" alt="" /></span>`;
  }

  // kind: "fixed" (green, 本轮已修复的实现说明) | "deferred" (amber, 暂缓 / 已知限制)
  function auditNoteHtml(tag, text, kind = "fixed", extraHtml = "") {
    return `<div class="audit-note ${kind}"><strong>${esc(tag)}</strong><span>${esc(text)}${extraHtml}</span></div>`;
  }

  // ---- Mirrors of apps/mobile/src/ui/codex/personal-settings-view.ts ----
  const PERSONAL_SETTINGS_LOADING_NOTE = "读取中…";
  const INSTRUCTIONS_LIMIT_NOTE = "自定义说明最多 8,000 字";
  const BOT_SCHEDULE_UNATTENDED_HINT = "定时例程在后台运行，只能读取信息，不会发送邮件、写入外部服务或操作电脑。";
  const PERSONA_ONBOARDING_OPTIONS = PERSONA_PRESETS.filter(p => p.value !== "default" && p.value !== "custom");

  function personaMenuNote(status, preset) {
    if (status === "loading") return PERSONAL_SETTINGS_LOADING_NOTE;
    if (status === "failed") return INSTRUCTIONS_LIMIT_NOTE;
    return `${presetLabel(preset)} · ${INSTRUCTIONS_LIMIT_NOTE}`;
  }

  function memoryMenuNote(status, memoryEnabled, inherit) {
    if (status === "loading") return PERSONAL_SETTINGS_LOADING_NOTE;
    if (status === "failed") return "自动记忆与账号记忆继承";
    return `自动记忆${memoryEnabled ? "已开启" : "已关闭"} · ${inherit ? "继承" : "不继承"}账号记忆`;
  }

  function scheduleThreadLabel(threadId, currentThreadId) {
    const t = state.threads.find(x => x.id === threadId);
    const title = t ? (t.title.trim() || (t.isMain ? "主话题" : "未命名话题")) : null;
    if (currentThreadId && threadId === currentThreadId) {
      return { label: title ? `当前话题 · ${title}` : "当前话题", current: true };
    }
    return { label: title ? `话题：${title}` : "其他话题", current: false };
  }

  // ---- Mirrors of humanizeBotTool / CONNECTOR_TOOL_LABELS (bot-ui-helpers.ts) ----
  const CONNECTOR_TOOL_LABELS = {
    bot_gitlab_read: ["正在读取 GitLab", "已读取 GitLab", "读取 GitLab 未完成"],
    bot_gitlab_write: ["正在写入 GitLab", "已写入 GitLab", "写入 GitLab 未完成", "等待确认写入 GitLab"],
    bot_cteam_read: ["正在查询 CTeam 工作项", "已查询 CTeam 工作项", "查询 CTeam 未完成"],
    bot_obsidian_read: ["正在读取 Obsidian 笔记", "已读取 Obsidian 笔记", "读取 Obsidian 笔记未完成"],
    bot_obsidian_write: ["正在写入 Obsidian 笔记", "已写入 Obsidian 笔记", "写入 Obsidian 笔记未完成", "等待确认写入 Obsidian 笔记"],
    bot_dsh_read: ["正在查看 DSH 主机", "已查看 DSH 主机", "查看 DSH 主机未完成"],
    bot_dsh_dispatch: ["正在向 DSH 主机派发任务", "已向 DSH 主机派发任务", "向 DSH 主机派发任务未完成", "等待确认派发任务到 DSH 主机"],
    bot_dsh_stop: ["正在停止 DSH 会话回合", "已停止 DSH 会话回合", "停止 DSH 会话回合未完成", "等待确认停止 DSH 会话回合"],
  };

  function toolLabel(tool) {
    const c = CONNECTOR_TOOL_LABELS[tool.name];
    if (c) {
      const [running, completed, failed, awaiting] = c;
      return tool.phase === "awaiting_confirmation" && awaiting ? awaiting
        : tool.phase === "completed" ? completed : tool.phase === "failed" ? failed : running;
    }
    const COMPUTER_TOOL_LABELS = {
      bot_computer_profile: ["正在读取 Mac 主机配置", "已获取 Mac 主机配置", "读取 Mac 主机配置未完成"],
      bot_computer_observe: ["正在查看 Mac 副屏画面", "已捕获 Mac 副屏画面", "查看 Mac 副屏未完成"],
      bot_computer_mouse: ["正在操控 Mac 鼠标", "已完成 Mac 鼠标操作", "Mac 鼠标操作未完成"],
      bot_computer_keyboard: ["正在向 Mac 输入按键或文本", "已完成 Mac 键盘输入", "Mac 键盘输入未完成"],
      bot_computer_app: ["正在打开或切换 Mac 应用", "已切换 Mac 应用窗口", "Mac 应用操作未完成"],
      bot_computer_exec: ["正在执行 Mac 本机命令", "已完成 Mac 本机命令", "Mac 本机命令执行未完成", "等待审批执行 Mac 本机命令"],
    };
    const ct = COMPUTER_TOOL_LABELS[tool.name];
    if (ct) {
      return tool.phase === "awaiting_confirmation" && ct[3] ? ct[3]
        : tool.phase === "completed" ? ct[1] : tool.phase === "failed" ? ct[2] : ct[0];
    }
    if (tool.name === "bot_skill_read") return tool.phase === "completed" ? "已读取 Skill 指南" : "正在读取 Skill 指南";
    if (tool.name === "bot_memory_write") return tool.phase === "completed" ? "已记录记忆" : "正在记录记忆";
    if (tool.name.includes("search")) return tool.phase === "completed" ? "已完成联网检索" : tool.phase === "failed" ? "联网检索未完成" : "正在联网检索";
    return tool.name;
  }

  // BotToolCallGroup: one step renders as a single row; more steps collapse behind a headline.
  function toolGroupHtml(tools, expanded, act) {
    if (!tools.length) return "";
    const stepHtml = (t) => `<div class="tool-step"><span class="t-dot ${t.phase === "completed" ? "ok" : t.phase === "failed" ? "fail" : "warn"}"></span><span>${esc(toolLabel(t))}${t.detail ? ` <span style="color:var(--textSecondary)">· ${esc(t.detail)}</span>` : ""}</span></div>`;
    if (tools.length === 1) return stepHtml(tools[0]);
    const done = tools.filter(t => t.phase === "completed").length;
    const running = tools.filter(t => t.phase === "running").length;
    const awaiting = tools.filter(t => t.phase === "awaiting_confirmation").length;
    const failed = tools.filter(t => t.phase === "failed").length;
    const parts = [`${tools.length} 步工具调用`];
    if (done === tools.length) parts.push("全部完成");
    else {
      parts.push(`${done}/${tools.length} 完成`);
      if (failed) parts.push(`${failed} 项未完成`);
      else if (awaiting) parts.push(`${awaiting} 项待审批`);
      else if (running) parts.push(`${running} 项进行中`);
    }
    const active = tools.find(t => t.phase === "running" || t.phase === "awaiting_confirmation");
    const brief = active ? `${toolLabel(active)}${active.detail ? ` · ${active.detail}` : ""}` : "";
    return `<div class="tool-group">
      <button class="tool-group-hd" data-act="${act}">
        <span class="badge ${active ? "online" : ""}">⚙</span>
        <div class="m-row-body">
          <span style="font-size:var(--f-small);font-weight:500">${esc(parts.join(" · "))}</span>
          ${brief ? `<span class="m-row-sub">${esc(brief)}</span>` : ""}
        </div>
        <span style="font-size:var(--f-tiny);color:var(--textTertiary)">${expanded ? "收起 ▾" : "展开 ▸"}</span>
      </button>
      ${expanded ? `<div class="tool-group-body">${tools.map(stepHtml).join("")}</div>` : ""}
    </div>`;
  }

  // BotReplySources: collapsed「参考来源 · N」, rows show「类型 · 标题」.
  const SOURCE_LABELS = { web: "网页", attachment: "附件", github: "GitHub", google: "Google", feishu: "飞书", wecom: "企业微信", mail: "QQ 邮箱", mcp: "自定义 MCP" };
  function sourcesHtml(key, sources, open, act) {
    if (!sources || !sources.length) return "";
    return `<div style="display:flex;flex-direction:column;gap:4px;width:100%">
      <button class="src-toggle" data-act="${act}" data-val="${esc(key)}">${ICO.globe}<span>参考来源 · ${sources.length}</span><span>${open ? "▾" : "›"}</span></button>
      ${open ? sources.map(src => `<div class="src-row"><span style="color:var(--textSecondary);display:inline-flex">${src.kind === "attachment" ? ICO.file : ICO.globe}</span><span class="lbl">${esc(SOURCE_LABELS[src.kind])} · ${esc(src.label)}</span>${src.kind === "web" ? `<span style="color:var(--textSecondary)">›</span>` : ""}</div>`).join("") : ""}
    </div>`;
  }

  // BotMemoryCapsule (single event, collapsed form)
  const MEM_ACTION_LABELS = { created: "新增", updated: "更新", deleted: "移除" };
  const MEM_SCOPE_LABELS = { account: "我的记忆", bot: "本 Bot" };
  function memCapsuleHtml(ev, undone, canMutate, inspectAct, inspectVal, undoAct) {
    return `<div class="mem-capsule">
      <span class="mem-dot ${undone ? "undone" : ""}"></span>
      <span style="flex:1;color:var(--textSecondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
        ${undone ? `已撤销记忆变更 · ${esc(ev.summary)}` : `已${MEM_ACTION_LABELS[ev.action]}记忆（${MEM_SCOPE_LABELS[ev.scope]}）· ${esc(ev.summary)}`}
      </span>
      <button class="mem-cap-btn" data-act="${inspectAct}" data-val="${esc(inspectVal)}">查看</button>
      ${canMutate && !undone ? `<button class="mem-cap-btn" style="color:var(--warn)" data-act="${undoAct}" data-val="${esc(ev.id)}">撤销</button>` : ""}
    </div>`;
  }

  function memoryCardHtml(m, scope) {
    return `
      <div class="card ${m.pinned ? "accent" : ""}">
        <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
          <span class="badge idle">${catLabel(m.cat)}</span>
          ${m.pinned ? `<span class="badge online">常驻置顶</span>` : ""}
          ${m.locked ? `<span class="badge warn">已锁定</span>` : ""}
          <span class="badge">${m.source === "explicit" ? "手动" : m.source === "tool" ? "对话记录" : "自动提炼"}</span>
          <span style="margin-left:auto;font-size:var(--f-micro);color:var(--textTertiary)">${esc(m.updated)}</span>
        </div>
        <div style="font-size:var(--f-body);line-height:1.48">${esc(m.content)}</div>
        ${(m.key || m.tags.length) ? `<div style="font-size:var(--f-micro);color:var(--textTertiary)">${[m.key ? `槽位 ${m.key}` : "", m.tags.map(t => `#${t}`).join(" ")].filter(Boolean).join(" · ")}</div>` : ""}
        <div style="display:flex;gap:14px;padding-top:2px">
          <button class="mem-cap-btn" style="color:var(--textSecondary)" data-act="mem-pin" data-scope="${scope}" data-val="${m.id}">${m.pinned ? "取消置顶" : "置顶"}</button>
          <button class="mem-cap-btn" style="color:var(--textSecondary)" data-act="mem-lock" data-scope="${scope}" data-val="${m.id}">${m.locked ? "解锁" : "锁定"}</button>
          <button class="mem-cap-btn" style="color:var(--danger)" data-act="mem-del" data-scope="${scope}" data-val="${m.id}">${state.memConfirmDeleteId === m.id ? "确认删除" : "删除"}</button>
        </div>
      </div>`;
  }

  function skillCardHtml(s, opts) {
    const srcBadge = s.source === "manual" ? `<span class="badge online">私有手动</span>`
      : s.source === "obsidian" ? `<span class="badge warn">Obsidian 同步</span>`
        : `<span class="badge idle">节点公共</span>`;
    return `
      <div class="card">
        <div style="display:flex;align-items:flex-start;gap:10px">
          <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:3px">
            <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
              <strong style="font-size:var(--f-body)">${esc(s.name)}</strong>
              ${srcBadge}
              ${s.overridden ? `<span class="badge">已被私有覆盖</span>` : ""}
            </div>
            <div class="mono" style="font-size:var(--f-micro);color:var(--textTertiary)">${esc(s.realSlug || s.slug)} · v${s.version}</div>
            <div style="font-size:var(--f-small);color:var(--textSecondary)">${esc(s.desc)}</div>
            ${(s.tags.length || s.req.length) ? `<div style="font-size:var(--f-micro);color:var(--textTertiary)">${[s.tags.map(t => `#${t}`).join(" "), s.req.length ? `需连接器：${s.req.join("、")}` : ""].filter(Boolean).join(" · ")}</div>` : ""}
          </div>
          ${opts.toggleForBot && !s.overridden ? `<button class="switch ${s.enabledForBot ? "on" : ""}" data-act="skill-toggle" data-val="${s.slug}" title="为 ${esc(opts.botName)} 启用"></button>` : ""}
        </div>
        <div style="display:flex;gap:14px">
          <button class="mem-cap-btn" data-act="${opts.viewAct}" data-val="${s.slug}">查看正文</button>
          ${s.editable ? `<button class="mem-cap-btn" style="color:var(--textSecondary)" data-act="toast${opts.phone}" data-val="已打开编辑：${esc(s.name)}">编辑</button>` : ""}
        </div>
      </div>`;
  }

  function skillViewSheetHtml(slug, closeAct) {
    const s = state.skills.find(item => item.slug === slug);
    if (!s) return "";
    return `
      <div class="sheet-backdrop" data-act="${closeAct}">
        <div class="sheet">
          <div class="sheet-handle"></div>
          <div class="sheet-hd"><h4>${esc(s.name)}</h4><button class="icon-btn" data-act="${closeAct}">×</button></div>
          <div class="sheet-body">
            <div class="hint">${s.source === "obsidian" ? "此 Skill 由 Obsidian 自动同步，为只读副本。" : s.source === "public" ? "此 Skill 为节点公共模板，可创建同名私有 Skill 覆盖。" : "账号私有手动 Skill。"}</div>
            <pre class="raw-pre" style="max-height:260px;white-space:pre-wrap">${esc(s.content)}</pre>
          </div>
        </div>
      </div>`;
  }

  // ==================== Bot chat topics (bot-thread-view.ts / Composer.tsx / thread-titles.ts) ====================
  const WIDE_CHAR_RE = /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]|\p{Extended_Pictographic}/u;
  const titleUnits = (t) => [...t].reduce((n, ch) => n + (WIDE_CHAR_RE.test(ch) ? 1.75 : 1), 0);
  function autoThreadTitle(raw) {
    const text = String(raw)
      .replace(/```[\s\S]*?(?:```|$)/g, "\n")
      .replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, "$1")
      .replace(/\[(?:附件|图片|文件|语音|视频|attachment|image|file)(?:[\s:：][^\]\n]*)?\]/giu, " ")
      .replace(/\b(?:https?|ftp|file):\/\/[^\s<>()（）]+|\bwww\.[^\s<>()（）]+/giu, " ")
      .replace(/(^|[^\p{L}\p{N}_.@])@[\p{L}\p{N}_.-]+/gu, "$1 ");
    const lines = text.split("\n").map(line => line
      .replace(/^\s{0,3}#{1,6}\s+/, "").replace(/^\s*>+\s?/, "").replace(/^\s*(?:[-*+]|\d{1,3}[.)])\s+/, "")
      .replace(/`+/g, "").replace(/\*\*|__|~~/g, "").replace(/\s+/g, " ")
      .replace(/^[\s,.;:!?，。；：！？、·…\-—~～]+|[\s,.;:，。；：、·…\-—~～]+$/gu, "").trim())
      .filter(line => /[\p{L}\p{N}]/u.test(line));
    if (!lines.length) return "";
    let title = lines.length > 1 && titleUnits(lines[0]) < 6 ? lines.join(" ") : lines[0];
    if (titleUnits(title) <= 28) return title;
    let used = 0; let out = "";
    for (const ch of title) { const u = WIDE_CHAR_RE.test(ch) ? 1.75 : 1; if (used + u > 28) break; used += u; out += ch; }
    const space = out.lastIndexOf(" ");
    if (!WIDE_CHAR_RE.test(out) && space > out.length * 0.6) out = out.slice(0, space);
    return `${out.replace(/[\s,.;:，。；：、·…\-—~～]+$/u, "")}…`;
  }

  function visibleThreads() {
    return state.threads.filter(t => (state.demoOnlyMain ? t.isMain : true));
  }

  function threadCapsuleView() {
    const threads = visibleThreads().filter(t => !t.archived || t.id === state.activeThreadId);
    const active = threads.find(t => t.id === state.activeThreadId) || threads.find(t => t.isMain) || null;
    const onMain = !active || active.isMain;
    const onlyMain = onMain && !threads.some(t => !t.isMain);
    const label = (active && active.title.trim()) || "默认主话题";
    return {
      label, iconOnly: onlyMain,
      a11y: onlyMain ? "话题，当前为主话题，点按新建话题或清空上下文" : `话题，当前话题 ${label}，共 ${threads.length} 个，点按切换、新建或清空上下文`,
    };
  }

  const PHONE_WIDTHS = { narrow: 320, standard: 412, wide: 560 };
  const FONT_SCALES = { "1": 1, "1.2": 1.15, "1.35": 1.28 };
  // Composer.tsx stacked (portrait) toolbar: [+][model][topic][mic][send]; capsules collapse below 70dp each.
  function composerLayout() {
    const width = PHONE_WIDTHS[state.width] || 412;
    const toolCount = 3;
    const capsuleCount = 2;
    const gutter = Math.min(16, Math.max(0, Math.floor((width - (toolCount + capsuleCount) * 44) / 2) - 8 - 1));
    const innerWidth = width - 2 * (gutter + 8 + 1);
    const capsuleSpace = innerWidth - toolCount * 44;
    const threshold = 70 * (FONT_SCALES[state.font] || 1);
    const cap = threadCapsuleView();
    const threadIconOnly = cap.iconOnly || capsuleSpace / capsuleCount < threshold;
    const threadWidth = threadIconOnly ? 44 : Math.floor(capsuleSpace / 2);
    const modelWidth = capsuleSpace - threadWidth;
    return { cap, threadIconOnly, modelIconOnly: modelWidth < threshold, perCapsule: Math.round(capsuleSpace / capsuleCount), threshold: Math.round(threshold), width };
  }

  const bubbleSvg = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1.1-4.4A8 8 0 1 1 21 12z"/></svg>`;
  const slidersSvg = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="17" x2="20" y2="17"/><circle cx="9" cy="7" r="2.2" fill="var(--capsule)"/><circle cx="15" cy="17" r="2.2" fill="var(--capsule)"/></svg>`;
  const micSvg = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/><line x1="12" y1="18" x2="12" y2="21"/></svg>`;

  function botComposerHtml(bot, opts) {
    const lay = composerLayout();
    return `
      <div class="composer-area">
        <div class="bc-box">
          <input id="${opts.inputId}" placeholder="给 ${esc(bot.name)} 发消息…" value="${esc(opts.draft || "")}" />
          <div class="bc-toolbar">
            <button class="bc-icon" title="添加附件" data-act="${opts.attachAct}" data-val="选择相册图片或文档附件（最多 4 个）">${ICO.plus}</button>
            <button class="bc-cap" style="flex:1" aria-label="模型设置，${esc(bot.model)}" data-act="${opts.attachAct}" data-val="打开模型与思考强度选择器（${esc(bot.model)}）">
              ${lay.modelIconOnly ? `<span style="width:44px;display:inline-flex;justify-content:center;color:var(--textSecondary)">${slidersSvg}</span>` : `<span class="bc-lbl">${esc(bot.model)}</span><span class="bc-chev">▾</span>`}
            </button>
            <button class="bc-cap ${lay.threadIconOnly ? "icon" : ""}" style="${lay.threadIconOnly ? "width:44px;flex:none;justify-content:center" : "flex:1"}" aria-label="${esc(lay.cap.a11y)}" title="${esc(lay.cap.a11y)}" data-act="${opts.threadAct}" data-val="${esc(opts.threadVal || "threads")}">
              <span style="display:inline-flex;color:var(--textSecondary)">${bubbleSvg}</span>
              ${lay.threadIconOnly ? "" : `<span class="bc-lbl">${esc(lay.cap.label)}</span><span class="bc-chev">▾</span>`}
            </button>
            <button class="bc-icon" title="语音输入" data-act="${opts.attachAct}" data-val="语音输入">${micSvg}</button>
            <button class="send-circle" style="width:44px;height:44px;border-radius:22px" ${opts.canSend ? "" : "disabled"} data-act="${opts.sendAct}">↑</button>
          </div>
        </div>
      </div>`;
  }

  // ==================== Bot home & create rules (bot-home-view.ts / bot-create-view.ts) ====================
  function createOptions(role) {
    const personalAccess = role.hasPersonalBots || role.canCreateBot;
    const personalGroupFeature = role.canCreatePersonalGroup;
    return {
      personal: role.canCreateBot && !state.quotaFull,
      personalAccess,
      personalGroupFeature,
      personalGroup: personalGroupFeature && !state.fewBots && state.bots.length >= 2,
      sharedGroup: role.canCreateSharedGroup,
      joinShared: role.canJoinSharedGroup,
    };
  }
  const hasGroupCreateAction = (o) => o.personalGroup || o.sharedGroup || o.joinShared;
  const showsCreateButton = (o) => o.personal || hasGroupCreateAction(o);
  function createButtonLabel(o) {
    if (!hasGroupCreateAction(o)) return "创建个人 Bot";
    return o.personal ? "创建 Bot 或群聊" : "新建或加入群聊";
  }
  function createLayout(o) {
    const groupSide = hasGroupCreateAction(o) || o.personalGroupFeature;
    const personalSide = o.personal || o.personalAccess;
    return {
      initialTab: o.personal || !groupSide ? "personal" : "group",
      showToggle: personalSide && groupSide,
      personalForm: o.personal || !groupSide,
    };
  }

  function stripMd(text) {
    return String(text || "").split("\n")[0].replace(/\*\*|`/g, "").trim();
  }

  // homeGroupEntries: personal groups first, then collaboration groups; key = botGroupPinKey.
  function homeGroupEntries(role) {
    const list = [];
    if (role.hasPersonalBots) {
      const g = state.personalGroup;
      const latest = [...g.messages].reverse().find(m => m.kind !== "system");
      const sender = latest ? (latest.kind === "bot" ? getBot(latest.botId).name : latest.sender) : null;
      list.push({
        key: `group:${g.id}`, kind: "personal", kindLabel: "个人群", tab: "p_chat", title: g.title, botIds: g.botIds, running: g.running,
        preview: latest ? `${sender} · ${stripMd(latest.text) || "消息"}` : `${g.botIds.length} 位 Bot`,
        match: [g.title, sender || "", ...g.botIds.map(id => getBot(id).name)],
      });
    }
    if (role.sharedRole) {
      const g = state.sharedGroup;
      list.push({
        key: `shared:${g.id}`, kind: "shared", kindLabel: "协作群", tab: "s_chat", title: g.title, botIds: g.botIds, running: false,
        preview: `${g.members.length} 位成员 · ${g.botIds.length} 位 Bot`,
        match: [g.title, ...g.members.map(m => m.displayName), ...g.botIds.map(id => getBot(id).name)],
      });
    }
    return list;
  }

  // projectHomePins: pinnedKeys order; keys without a listed Bot or group render nothing.
  function homePinnedItems(bots, groups) {
    const items = [];
    for (const key of state.pinnedKeys) {
      const bot = bots.find(b => b.id === key);
      const group = bot ? null : groups.find(g => g.key === key);
      if (bot) items.push({ kind: "bot", bot });
      else if (group) items.push({ kind: "group", group });
    }
    return items;
  }

  function togglePin(key) {
    const exists = state.pinnedKeys.includes(key);
    state.pinnedKeys = exists ? state.pinnedKeys.filter(k => k !== key) : [key, ...state.pinnedKeys];
    return !exists;
  }

  // ==================== BotAccountLibraryScreen (drawer「我的记忆与 Skills」) ====================
  const LIB_TITLE = "我的记忆与 Skills";
  const LIB_PER_NODE_NOTE = "每个 Bot 节点各自保存一份账号记忆，私有 Skills 也只保存在所在节点，不会同步到其他节点。";

  function libNodes(role) {
    if (!role.hasPersonalBots) return [];
    const mac = { nodeId: "mac", label: "Mac mini 主节点", online: true, anchors: state.bots.length, botName: "开发助手" };
    if (role.accountId !== "acc_owner") return [{ ...mac, botName: "日常伙伴" }];
    return [mac, { nodeId: "nas", label: "NAS 备用节点", online: false, anchors: 1, botName: "日常伙伴" }];
  }

  function libCurrentNode(role) {
    const nodes = libNodes(role);
    const id = state.libPicked ?? (nodes.length === 1 ? nodes[0].nodeId : null);
    return { nodes, node: nodes.find(n => n.nodeId === id) || null };
  }

  function startLibConnect(node) {
    state.libState = "connecting";
    state.libPanel = null;
    clearTimeout(startLibConnect.t);
    startLibConnect.t = setTimeout(() => {
      state.libState = node.online ? "online" : "offline";
      render();
    }, 700);
  }

  function renderAccountLibrary(role) {
    const { nodes, node } = libCurrentNode(role);
    const back = `<button class="icon-btn" data-act="lib-back">←</button>`;
    if (!role.hasPersonalBots) {
      return `
        <div class="app-bar">${back}<strong style="flex:1;font-size:var(--f-title)">${LIB_TITLE}</strong></div>
        <div class="scroll-body"><div class="pad-page">
          <div class="card"><strong>此角色没有入口</strong><div class="hint">当前角色（${esc(role.label)}）没有就绪的个人 Bot，抽屉不显示「${LIB_TITLE}」。切换「全权开发者」或「普通用户」查看此页。</div></div>
        </div></div>`;
    }
    if (!node) {
      return `
        <div class="app-bar">${back}<strong style="flex:1;font-size:var(--f-title)">${LIB_TITLE}</strong></div>
        <div class="scroll-body"><div class="pad-page">
          <div class="hint">${LIB_PER_NODE_NOTE}</div>
          <div class="m-group">
            <div class="m-group-title">选择节点</div>
            <div class="m-group-box">
              ${nodes.map(n => `
                <button class="m-row" data-act="lib-pick" data-val="${n.nodeId}">
                  <div class="m-row-body"><span class="m-row-title">${esc(n.label)}</span><span class="m-row-sub">${n.online ? "在线" : "离线或状态未知"} · ${n.anchors} 只就绪个人 Bot</span></div>
                  <span>›</span>
                </button>`).join("")}
            </div>
            <div class="m-group-hint">账号记忆和 Skills 按节点分别保存，请选择要管理的节点。</div>
          </div>
          ${auditNoteHtml("已修复", "多节点时先选节点；只有一个节点时直接进入（BotAccountLibraryScreen.tsx）。")}
        </div></div>`;
    }

    const label = node.label;
    if (state.libPanel === "memory" && state.libState === "online") {
      const list = state.memories.account;
      return `
        <div class="app-bar">
          <button class="icon-btn" data-act="lib-panel" data-val="">×</button>
          <strong style="flex:1;font-size:var(--f-title);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">我的记忆（L1）· ${esc(label)}</strong>
          <button class="btn sm primary" data-act="toast1" data-val="新建一条此节点的账号记忆">新建</button>
        </div>
        <div class="scroll-body"><div class="pad-page">
          <div class="hint">这是此节点「${esc(label)}」保存的账号记忆。每个 Bot 节点各自保存一份账号记忆。</div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
            <span class="hint">已存 ${list.length} / 500 条 · 置顶与锁定优先常驻注入</span>
            <button style="border:0;background:transparent;color:var(--danger);font-size:var(--f-tiny);font-weight:600" data-act="toast1" data-val="将清除此节点保存的当前账号 L1 长期记忆，其他节点的账号记忆不受影响。操作不可恢复。">一键清空</button>
          </div>
          ${list.map(m => memoryCardHtml(m, "account")).join("")}
          ${auditNoteHtml("已修复", "accountOnly 模式：只显示账号记忆，没有「本 Bot 记忆（L2）」切换，所有请求固定 scope: account（BotMemoryScreen.tsx）。")}
        </div></div>`;
    }
    if (state.libPanel === "skills" && state.libState === "online") {
      const visibleSkills = state.skills.filter(sk => !sk.enterpriseOnly || role.enterpriseConnectors);
      const priv = visibleSkills.filter(sk => sk.source !== "public");
      const pub = visibleSkills.filter(sk => sk.source === "public");
      const opts = { toggleForBot: false, viewAct: "lib-skill-view", phone: 1 };
      return `
        <div class="app-bar">
          <button class="icon-btn" data-act="lib-panel" data-val="">×</button>
          <strong style="flex:1;font-size:var(--f-title);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">我的 Skills · ${esc(label)}</strong>
          <button class="btn sm primary" data-act="toast1" data-val="新建 / 导入此节点的私有 Skill">新建 / 导入</button>
        </div>
        <div class="scroll-body"><div class="pad-page">
          <div class="hint">这是此节点「${esc(label)}」上的 Skills。私有 Skills 只保存在此节点，按 Bot 启用或停用请在对应 Bot 的设置中调整。</div>
          <div class="hint">Skill 为只读声明式 Markdown 指南（≤ 16 KiB，禁止脚本执行）。模型在对话中只看目录摘要，需要时再按需读取正文。同名 slug 下你的私有 Skill 优先于节点公共 Skill。</div>
          <div class="m-group-title">我的私有 Skills（${priv.length} / 64）</div>
          ${priv.map(sk => skillCardHtml(sk, opts)).join("")}
          <div class="m-group-title">节点公共 Skills（${pub.length}）</div>
          ${pub.map(sk => skillCardHtml(sk, opts)).join("")}
          ${auditNoteHtml("已修复", "canToggleForBot={false}：此入口不显示单 Bot 开关（BotSkillsScreen.tsx）。")}
        </div></div>
        ${state.libViewingSkill ? skillViewSheetHtml(state.libViewingSkill, "lib-skill-close") : ""}`;
    }

    const stageBar = `
      <div class="notice-banner" style="justify-content:space-between">
        <span>演示：连接状态 <strong>${state.libState === "online" ? "在线" : state.libState === "offline" ? "已断开" : "连接中"}</strong></span>
        <button class="btn sm" style="min-height:24px;padding:0 8px" data-act="lib-drop" ${state.libState !== "online" ? "disabled" : ""}>模拟断线</button>
      </div>`;
    let body = "";
    if (state.libState === "connecting") {
      body = `<div class="card" style="flex-direction:row;align-items:center"><span class="spinner"></span><span class="hint" style="flex:1">正在通过个人 Bot「${esc(node.botName)}」连接此节点…</span></div>`;
    } else if (state.libState === "offline") {
      body = `<div class="card">
          <span class="hint">${node.online ? "与此节点的连接已断开。" : "暂时无法连接此节点，请稍后重试。"}</span>
          <button class="btn sm" style="align-self:flex-start" data-act="lib-reconnect">重新连接</button>
        </div>`;
    } else {
      body = `
        <div class="hint">已通过个人 Bot「${esc(node.botName)}」连接。</div>
        <div class="m-group">
          <div class="m-group-title">此节点</div>
          <div class="m-group-box">
            <button class="m-row" data-act="lib-panel" data-val="memory"><div class="m-row-body"><span class="m-row-title">我的记忆（L1）</span><span class="m-row-sub">此节点上的账号记忆，供你在此节点的个人 Bot 共用</span></div><span>›</span></button>
            <button class="m-row" data-act="lib-panel" data-val="skills"><div class="m-row-body"><span class="m-row-title">我的 Skills</span><span class="m-row-sub">此节点上的私有、Obsidian 同步与节点公共 Skills</span></div><span>›</span></button>
          </div>
        </div>`;
    }
    return `
      <div class="app-bar">${back}<strong style="flex:1;font-size:var(--f-title);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${LIB_TITLE} · ${esc(label)}</strong></div>
      ${stageBar}
      <div class="scroll-body"><div class="pad-page">
        <div class="hint">以下内容保存在「${esc(label)}」这个节点。${LIB_PER_NODE_NOTE}</div>
        ${body}
        ${auditNoteHtml("已修复", "页面借用该节点一只就绪个人 Bot 建立连接，离开页面即关闭；断线、授权或登记变化时显示提示与「重新连接」（bot-account-library.ts）。")}
      </div></div>`;
  }

  // ==================== PHONE 1: HOME, WORKBENCH, CREATE BOT, CONTEXT MENU ====================
  function renderPhone1() {
    const role = currentRole();
    const tab = state.p1Tab;
    const tabs = [
      { id: "home", label: "Bot 首页" },
      { id: "workbench", label: "工作台" },
      { id: "create", label: "创建 Bot" },
      { id: "context", label: "长按菜单" },
      { id: "drawer", label: "抽屉", mark: "fixed" },
      { id: "library", label: "记忆与 Skills", mark: "fixed" },
    ];

    let screen = "";
    if (tab === "create") {
      // CreatePersonalBotScreen.tsx + bot-create-view.ts: one entry, 「个人 Bot | 群聊」.
      const opts = createOptions(role);
      const layout = createLayout(opts);
      const ctab = layout.showToggle ? (state.createChosenTab ?? layout.initialTab) : layout.initialTab;
      const len = [...state.createName.trim()].length;
      const over = len > 32;
      const remaining = Math.max(0, 8 - (state.quotaFull ? 8 : state.bots.length));
      const groupReason = opts.personalGroup ? null : opts.personalGroupFeature ? "同一节点上至少需要 2 个就绪的个人 Bot" : "暂无支持群聊的 Bot 节点";
      const stage = opts.personalAccess ? `
        <div class="notice-banner" style="justify-content:space-between;flex-wrap:wrap">
          <span>演示资格</span>
          <span style="display:flex;gap:6px">
            <button class="btn sm ${state.quotaFull ? "primary" : ""}" style="min-height:24px;padding:0 8px" data-act="demo-quota">名额已满</button>
            <button class="btn sm ${state.fewBots ? "primary" : ""}" style="min-height:24px;padding:0 8px" data-act="demo-fewbots">节点仅 1 个就绪 Bot</button>
          </span>
        </div>` : "";
      const toggle = layout.showToggle ? `
        <div class="seg" role="radiogroup" aria-label="创建类型">
          <button class="${ctab === "personal" ? "on" : ""}" data-act="create-tab" data-val="personal">个人 Bot</button>
          <button class="${ctab === "group" ? "on" : ""}" data-act="create-tab" data-val="group">群聊</button>
        </div>` : "";
      const groupRows = `
        <div class="m-group-box">
          <button class="m-row" ${opts.personalGroup ? `data-act="jump-p4-create" data-val="personal"` : "disabled"} style="${opts.personalGroup ? "" : "opacity:0.5;cursor:not-allowed"}">
            <div class="m-row-body"><span class="m-row-title">新建个人群</span><span class="m-row-sub">${esc(groupReason ?? "和自己的多个 Bot 聊天")}</span></div><span>›</span>
          </button>
          ${opts.sharedGroup ? `<button class="m-row" data-act="jump-p4-create" data-val="shared"><div class="m-row-body"><span class="m-row-title">新建协作群</span><span class="m-row-sub">邀请其他账号一起和 Bot 聊天</span></div><span>›</span></button>` : ""}
          ${opts.joinShared ? `<button class="m-row" data-act="jump-p4-create" data-val="join"><div class="m-row-body"><span class="m-row-title">输入邀请码加入</span><span class="m-row-sub">加入其他账号创建的协作群</span></div><span>›</span></button>` : ""}
        </div>`;
      const personalBlocked = `
        <div class="card">
          <span class="hint">${esc(!opts.personalAccess ? "当前账号未开通个人 Bot。" : state.quotaFull ? "个人 Bot 名额已满（8/8）。" : "当前暂无可用的创建名额。")}</span>
          ${opts.personalAccess ? `<button class="btn sm" style="align-self:flex-start" data-act="toast1" data-val="已刷新创建资格">刷新资格</button>` : ""}
        </div>`;
      const personalFormHtml = `
            <div style="display:flex;justify-content:center;padding-top:4px">
              ${avatarHtml(state.createPresetId, state.createAccessory, 134)}
            </div>
            <div style="display:flex;flex-direction:column;gap:6px">
              <div style="display:flex;justify-content:space-between;font-size:var(--f-small);color:var(--textSecondary)">
                <strong>名称</strong>
                <span style="color:${over ? "var(--danger)" : "var(--textTertiary)"}">${len} / 32</span>
              </div>
              <input class="capsule-input" id="create-bot-name" placeholder="为BOT取个名字" value="${esc(state.createName)}" />
            </div>
            <div style="display:flex;flex-direction:column;gap:6px">
              <div style="font-size:var(--f-small);font-weight:600;color:var(--textSecondary)">角色</div>
              <div class="track-grid">
                ${AVATAR_PRESETS.map(p => `
                  <button class="appear-tile ${state.createPresetId === p.id ? "selected" : ""}" title="${esc(p.label)}" data-act="create-preset" data-val="${p.id}">
                    ${avatarHtml(p.id, state.createPresetId === p.id ? state.createAccessory : null, 38)}
                  </button>`).join("")}
              </div>
            </div>
            <div style="display:flex;flex-direction:column;gap:6px">
              <div style="font-size:var(--f-small);font-weight:600;color:var(--textSecondary)">配件</div>
              <div class="track-grid">
                ${ACCESSORIES.map(a => `
                  <button class="appear-tile ${state.createAccessory === a.id ? "selected" : ""}" title="${esc(a.label)}" data-act="create-acc" data-val="${a.id ?? ""}">
                    ${a.id === null ? `<span style="font-size:17px;color:var(--textSecondary)">⊘</span>` : `<img src="${ASSETS.pickers[a.id]}" alt="${esc(a.label)}" />`}
                  </button>`).join("")}
              </div>
            </div>
            <button class="btn primary block" ${!opts.personal || !len || over ? "disabled" : ""} data-act="submit-create-bot">创建 Bot</button>`;
      const note = !layout.showToggle && ctab === "group"
        ? auditNoteHtml("已修复", "此角色只有群聊一侧（没有个人 Bot），不显示切换，直接列出群聊选项（botCreateLayout）。")
        : ctab === "group"
          ? auditNoteHtml("已修复", `群聊页列出新建个人群（不满足条件时置灰并说明原因）、新建协作群、输入邀请码加入，分别进入手机 4 的创建 / 加入页${layout.personalForm ? "" : "；个人 Bot 无法创建时默认打开这一页，原因显示在「个人 Bot」页"}（CreatePersonalBotScreen.tsx、bot-create-view.ts）。`)
          : auditNoteHtml("已修复", "首页右上角「+」打开此页，默认「个人 Bot」。新 Bot 首次进入空白对话时显示「选个回复风格」（PersonaOnboardingRow）。");
      screen = `
        <div class="app-bar">
          <button class="icon-btn" data-act="p1-tab" data-val="home">←</button>
          <strong style="flex:1;font-size:var(--f-title)">${ctab === "group" ? "新建群聊" : "创建 Bot"}</strong>
          ${ctab === "personal" && opts.personalAccess ? `<span class="badge ${remaining > 0 ? "online" : ""}">剩余 ${remaining} / 8 名额</span>` : ""}
        </div>
        ${stage}
        <div class="scroll-body"><div class="pad-page">
          ${toggle}
          ${ctab === "group" ? groupRows : layout.personalForm ? personalFormHtml : personalBlocked}
          ${note}
        </div></div>`;
    } else if (tab === "library") {
      screen = renderAccountLibrary(role);
    } else if (tab === "workbench") {
      if (!role.hasWorkbench) {
        screen = `
          <div class="app-bar">
            <button class="icon-btn" data-act="p1-tab" data-val="home">←</button>
            <strong style="flex:1;font-size:var(--f-title)">工作台模式（无权限）</strong>
          </div>
          <div class="scroll-body"><div class="pad-page">
            <div class="card">
              <strong>权限严格隔离</strong>
              <div class="hint">当前角色为「${esc(role.label)}」，无 DSH 工作台权限，顶部鲸鱼不显示模式切换箭头，App 始终保持纯粹的 Personal Agent 首页。</div>
              <button class="btn sm primary" data-act="p1-tab" data-val="home">返回 Bot 首页</button>
            </div>
          </div></div>`;
      } else {
        const wbBots = state.bots.filter(b => b.workbench);
        screen = `
          <div class="app-bar">
            <button class="icon-btn" data-act="p1-tab" data-val="drawer">${ICO.menu}</button>
            <button class="whale-switcher can-switch" data-act="p1-tab" data-val="home" title="切回 BOTS 模式">
              <img src="${ASSETS.portraits.whale}" alt="Cetus" />
              <span class="mode-tag"><span class="mode-glyph">⌘</span>工作台</span>
              <span class="swap-cue">⇅</span>
            </button>
            <button class="icon-btn" data-act="toast1" data-val="全局待处理收件箱：1 项待审批">${ICO.inbox}</button>
          </div>
          <div style="display:flex;gap:6px;padding:8px 12px;border-bottom:1px solid var(--hairline);overflow-x:auto">
            <span class="pill active">● Mac mini 备选机</span>
            <span class="pill">○ 办公电脑（离线）</span>
          </div>
          <div class="scroll-body">
            ${wbBots.length ? `
              <div class="group-home-sec">
                <div class="sec-head">
                  <h3 style="font-size:var(--f-small);color:var(--textSecondary)">▾ Bots · ${wbBots.length}</h3>
                  <button class="icon-btn" style="width:32px;height:32px" data-act="p1-tab" data-val="create">＋</button>
                </div>
                ${wbBots.map(b => `
                  <button class="bot-row" data-act="open-bot" data-val="${b.id}">
                    ${avatarHtml(b.presetId, b.accessory, 38, { presence: b.online ? "online" : "warn" })}
                    <div class="m-row-body">
                      <span class="m-row-title">${esc(b.name)}</span>
                      <span class="m-row-sub">我的 Bot · 主聊天</span>
                    </div>
                  </button>`).join("")}
              </div>` : ""}
            <div class="pad-page">
              <div class="card">
                <div style="display:flex;justify-content:space-between;align-items:center">
                  <strong>dsh-mobie-control</strong>
                  <span class="badge online">● 1 运行中</span>
                </div>
                <div class="hint">sess_9c41f0 · 由「开发助手」经 Phase 3 Bridge 派发</div>
                <div style="display:flex;gap:8px">
                  <button class="btn sm" data-act="jump-p3" data-val="dsh">管理 DSH 主机授权</button>
                </div>
              </div>
              <div class="card">
                <strong>全部工作区</strong>
                <div class="hint">工作台顶部仅展示已勾选「在工作台显示」的 Bot，点击顶部鲸鱼可随时切回 BOTS 模式。</div>
              </div>
            </div>
          </div>`;
      }
    } else {
      // Home view: botHomeBlocks order — pin stage → 「群聊」 → 「我的 Bot」 (bot-home-view.ts).
      const q = state.homeSearch.trim().toLowerCase();
      const searching = Boolean(q);
      const myBots = role.hasPersonalBots ? state.bots : [];
      const groups = homeGroupEntries(role);
      const pinnedItems = searching ? [] : homePinnedItems(myBots, groups);
      const groupRows = searching
        ? groups.filter(g => g.match.some(v => v.toLowerCase().includes(q)))
        : groups.filter(g => !state.pinnedKeys.includes(g.key));
      const listBots = searching ? myBots.filter(b => b.name.toLowerCase().includes(q)) : myBots.filter(b => !state.pinnedKeys.includes(b.id));
      const opts = createOptions(role);
      const showCreate = showsCreateButton(opts);
      const groupsExpanded = searching || !state.groupsCollapsed;
      const lp = (kind, key) => `data-lp="${kind}:${esc(key)}"`;

      screen = `
        <div class="app-bar">
          <button class="icon-btn" data-act="p1-tab" data-val="drawer" title="打开菜单">${ICO.menu}</button>
          <button class="whale-switcher ${role.hasWorkbench ? "can-switch" : ""}" ${role.hasWorkbench ? 'data-act="p1-tab" data-val="workbench"' : ""} title="${role.hasWorkbench ? "切换工作台/BOTS" : "纯 Bot 模式"}">
            <img src="${ASSETS.portraits.whale}" alt="Cetus" />
            <span class="mode-tag"><span class="mode-glyph">✦</span>BOTS</span>
            ${role.hasWorkbench ? `<span class="swap-cue">⇅</span>` : ""}
          </button>
          ${showCreate
            ? `<button class="icon-btn circle" data-act="open-create" title="${esc(createButtonLabel(opts))}" aria-label="${esc(createButtonLabel(opts))}">${ICO.plus}</button>`
            : `<button class="icon-btn" data-act="toast1" data-val="已刷新 Bot 与群聊目录" title="刷新">↻</button>`}
        </div>
        <div class="scroll-body">
          ${pinnedItems.length ? `
            <div class="pinned-stage">
              ${pinnedItems.map(item => item.kind === "bot" ? `
                <button class="pinned-tile" data-act="open-bot" data-val="${item.bot.id}" ${lp("bot", item.bot.id)} aria-label="置顶 Bot ${esc(item.bot.name)}">
                  ${avatarHtml(item.bot.presetId, item.bot.accessory, 74, { pin: true })}
                  <span>${esc(item.bot.name)}</span>
                </button>` : `
                <button class="pinned-tile" data-act="jump-p4" data-val="${item.group.tab}" ${lp("group", item.group.key)} aria-label="置顶${item.group.kindLabel} ${esc(item.group.title)}">
                  <span class="pin-stack">${avatarStackHtml(item.group.botIds, 28)}<span class="pin-star">★</span></span>
                  <span>${esc(item.group.title)}</span>
                </button>`).join("")}
            </div>` : ""}

          ${groupRows.length ? `
            <div style="padding:2px 12px 4px">
              <button class="sec-head" style="width:100%;border:0;background:transparent;padding:0 6px;color:var(--textSecondary)" data-act="toggle-groups-col" aria-label="群聊，${groupRows.length} 个">
                <span style="font-size:var(--f-small);font-weight:500">群聊</span>
                <span style="font-size:var(--f-tiny);color:var(--textTertiary)">${groupRows.length}</span>
                <span style="font-size:11px;color:var(--textTertiary)">${groupsExpanded ? "▾" : "▸"}</span>
              </button>
              ${groupsExpanded ? groupRows.map(g => `
                <button class="bot-row" data-act="jump-p4" data-val="${g.tab}" ${lp("group", g.key)}>
                  ${avatarStackHtml(g.botIds, 32)}
                  <div class="m-row-body">
                    <div style="display:flex;align-items:center;gap:6px">
                      <span class="m-row-title" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(g.title)}</span>
                      <span class="badge">${g.kindLabel}</span>
                      ${g.running ? `<span class="badge online">回复中</span>` : ""}
                    </div>
                    <span class="m-row-sub" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(g.preview)}</span>
                  </div>
                </button>`).join("") : ""}
            </div>` : ""}

          ${listBots.length ? `
            <div style="padding:2px 12px 14px">
              <button class="sec-head" style="width:100%;border:0;background:transparent;padding:0 6px;color:var(--textSecondary)" data-act="toggle-bots-col">
                <span style="font-size:var(--f-small);font-weight:500">${searching ? "搜索结果" : "我的 Bot"}</span>
                <span style="font-size:var(--f-tiny);color:var(--textTertiary)">${listBots.length}</span>
                <span style="font-size:11px;color:var(--textTertiary)">${state.botsCollapsed && !searching ? "▸" : "▾"}</span>
                ${role.canCreateBot ? `<span style="margin-left:auto;font-size:var(--f-micro);color:var(--textTertiary)">${state.quotaFull ? "名额已满" : `剩 ${Math.max(0, 8 - state.bots.length)}/8 名额`}</span>` : ""}
              </button>
              ${!state.botsCollapsed || searching ? listBots.map(b => `
                <button class="bot-row" data-act="open-bot" data-val="${b.id}" ${lp("bot", b.id)}>
                  ${avatarHtml(b.presetId, b.accessory, 44, { presence: b.online ? "online" : "warn" })}
                  <div class="m-row-body">
                    <div style="display:flex;align-items:center;gap:6px">
                      <span class="m-row-title" style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(b.name)}</span>
                      <span style="font-size:var(--f-micro);color:var(--textTertiary)">${esc(b.time)}</span>
                    </div>
                    <span class="m-row-sub" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(b.lastMsg)}</span>
                  </div>
                </button>`).join("") : ""}
            </div>` : searching && myBots.length ? `<div class="hint" style="padding:8px 22px">没有匹配的 Bot。</div>` : ""}

          ${!myBots.length ? `
            <div style="padding:26px 22px;text-align:center;display:flex;flex-direction:column;align-items:center;gap:10px">
              ${avatarHtml("whale", null, 76)}
              <strong style="font-size:var(--f-large)">暂无可用远端 Bot</strong>
              <div class="hint">联系管理员在 Gateway 为当前账号启用 Bot 权限并分配模型后即可创建，也可从左上角菜单使用本机助手。</div>
              <button class="btn sm" data-act="p1-tab" data-val="drawer">打开侧边栏菜单</button>
            </div>` : ""}

          <div style="padding:0 14px 14px">
            ${auditNoteHtml("已修复", `顺序为置顶区（Bot 与群聊按置顶时间混排，最新在前）→「群聊」（只列未置顶的群，没有时整段隐藏）→「我的 Bot」。长按（按住约 0.3 秒）或右键 Bot / 群聊打开菜单置顶或取消置顶；「输入邀请码」「新建群聊」按钮已移到右上角「+」${showCreate ? "" : "（当前角色与演示资格下没有可创建或加入的项，显示刷新按钮）"}（bot-home-view.ts、BotHomeSection.tsx、BotGroupHomeSection.tsx、PlatformHomeScreen.tsx）。`)}
          </div>
        </div>

        <div class="home-toolbar">
          <button class="conn-entry-btn" title="连接应用" data-act="jump-p3" data-val="hub">${ICO.plug}</button>
          <div class="search-box" style="flex:1">
            <span style="color:var(--textTertiary);display:inline-flex">${ICO.search}</span>
            <input id="home-search-input" placeholder="搜索 Bot" value="${esc(state.homeSearch)}" />
            ${state.homeSearch ? `<button class="icon-btn" style="width:24px;height:24px" data-act="clear-home-search">×</button>` : ""}
          </div>
        </div>

        ${state.p1GroupMenu ? (() => {
          const g = groups.find(x => x.key === state.p1GroupMenu);
          if (!g) return "";
          const pinned = state.pinnedKeys.includes(g.key);
          return `
            <div class="sheet-backdrop center" data-act="close-group-menu" aria-label="关闭群聊菜单">
              <div class="popover-menu">
                <div style="display:flex;align-items:center;gap:10px;padding:8px 10px 10px;border-bottom:1px solid var(--hairline);margin-bottom:4px">
                  ${avatarStackHtml(g.botIds, 26)}
                  <div class="m-row-body">
                    <span class="m-row-title" style="font-weight:700">${esc(g.title)}</span>
                    <span class="m-row-sub" style="color:var(--textTertiary)">${[g.kindLabel, pinned ? "已置顶" : null].filter(Boolean).join(" · ")}</span>
                  </div>
                </div>
                <button class="m-row" data-act="group-pin" data-val="${esc(g.key)}"><span>📌</span><span class="m-row-body">${pinned ? "取消置顶" : "置顶"}</span></button>
              </div>
            </div>`;
        })() : ""}

        ${tab === "context" ? (() => {
          const b = getBot(state.p1ContextBotId);
          return `
            <div class="sheet-backdrop center" data-act="p1-tab" data-val="home">
              <div class="popover-menu">
                <div style="display:flex;align-items:center;gap:10px;padding:8px 10px 10px;border-bottom:1px solid var(--hairline);margin-bottom:4px">
                  ${avatarHtml(b.presetId, b.accessory, 34)}
                  <div class="m-row-body">
                    <span class="m-row-title">${esc(b.name)}</span>
                    <span class="m-row-sub">我的 Bot${role.hasWorkbench && b.workbench ? " · 已在工作台显示" : ""}</span>
                  </div>
                </div>
                <button class="m-row" data-act="ctx-pin" data-val="${b.id}"><span>📌</span><span class="m-row-body">${state.pinnedKeys.includes(b.id) ? "取消置顶" : "置顶"}</span></button>
                <button class="m-row" data-act="toast1" data-val="移动到分组：未分组 / 工作 / 生活"><span>📁</span><span class="m-row-body">移动到</span><span>›</span></button>
                ${role.hasWorkbench ? `<button class="m-row" data-act="ctx-wb" data-val="${b.id}"><span>💻</span><span class="m-row-body">${b.workbench ? "从工作台移除" : "在工作台显示"}</span></button>` : ""}
                <button class="m-row" data-act="open-bot-settings" data-val="${b.id}"><span>⚙</span><span class="m-row-body">名称与头像</span><span>›</span></button>
                <button class="m-row danger" data-act="toast1" data-val="删除个人 Bot 需在确认页提交"><span>🗑</span><span class="m-row-body">删除 Bot</span></button>
              </div>
            </div>`;
        })() : ""}

        ${tab === "drawer" ? `
          <div class="drawer-backdrop" data-act="p1-tab" data-val="home">
            <div class="drawer-panel">
              <div style="display:flex;align-items:center;gap:10px;padding:4px 8px 10px">
                <img src="${ASSETS.portraits.whale}" style="width:32px;height:32px;object-fit:contain" alt="" />
                <strong style="font-size:var(--f-header)">Cetus</strong>
              </div>
              <div class="card" style="padding:2px 0">
                <button class="m-row" data-act="toast1" data-val="当前账号：${esc(role.accountName)}（${esc(role.label)}）">
                  <span class="sender-initial">${esc([...role.accountName][0])}</span>
                  <div class="m-row-body"><span class="m-row-title">${esc(role.accountName)}</span><span class="m-row-sub">账号管理</span></div>
                </button>
              </div>
              <button class="m-row" data-act="toast1" data-val="打开本机助手"><span>✦</span><span class="m-row-body">本机助手</span></button>
              ${role.hasPersonalBots ? `<button class="m-row" data-act="p1-tab" data-val="library"><span style="display:inline-flex">${ICO.think}</span><div class="m-row-body"><span class="m-row-title">我的记忆与 Skills</span><span class="m-row-sub">按 Bot 节点分别保存</span></div></button>` : ""}
              ${role.hasWorkbench ? `<button class="m-row" data-act="toast1" data-val="打开电脑管理"><span>💻</span><span class="m-row-body">电脑管理</span></button>` : ""}
              <button class="m-row" data-act="toast1" data-val="打开设置"><span>⚙</span><span class="m-row-body">设置</span></button>
              <div style="margin-top:8px">
                ${role.hasPersonalBots
                  ? auditNoteHtml("已修复", "抽屉新增「我的记忆与 Skills」：有就绪个人 Bot 时显示，点开进入按节点管理账号记忆（L1）与 Skills 的页面（PlatformHomeScreen.tsx → BotAccountLibraryScreen.tsx）。")
                  : auditNoteHtml("显隐规则", "无 Bot 协作群成员没有就绪个人 Bot，抽屉不显示「我的记忆与 Skills」（showsAccountLibraryEntry）。")}
              </div>
            </div>
          </div>` : ""}
      `;
    }

    return renderPhoneColumn(1, "1. 首页、双形态、创建 Bot 与入口", "Phase 1 + 4", tabs, tab, screen);
  }

  // ==================== PHONE 2: BOT CHAT, THREADS, PERSONA PRESETS, MEMORY, SKILLS, SCHEDULES, CONFIRM ====================
  function renderPhone2() {
    const role = currentRole();
    const bot = getBot(state.activeBotId);
    const tab = state.p2Tab;
    const tabs = [
      { id: "chat", label: "单聊", mark: "fixed" },
      { id: "onboarding", label: "首聊引导", mark: "fixed" },
      { id: "settings", label: "Bot 设置", mark: "fixed" },
      { id: "persona", label: "人格预设", mark: "fixed" },
      { id: "memset", label: "记忆设置", mark: "fixed" },
      { id: "threads", label: "多话题" },
      { id: "memory", label: "记忆 L1/L2" },
      { id: "skills", label: "Skills" },
      { id: "schedules", label: "定时例程", mark: "fixed" },
      { id: "confirm", label: "确认卡片" },
    ];
    // The「首聊引导」pill is the chat view of a Bot whose transcript is still empty.
    const activeTabId = tab === "chat" && bot.fresh ? "onboarding" : tab;

    let screen = "";

    if (tab === "memory") {
      const list = state.memories[state.memScope];
      const q = state.memQuery.trim().toLowerCase();
      const filtered = list.filter(m =>
        (state.memCategory === "all" || m.cat === state.memCategory) &&
        (!q || m.content.toLowerCase().includes(q) || m.tags.some(t => t.toLowerCase().includes(q)) || (m.key && m.key.includes(q))),
      );
      screen = `
        <div class="app-bar">
          <button class="icon-btn" data-act="p2-tab" data-val="chat">×</button>
          <strong style="flex:1;font-size:var(--f-title)">记忆管理</strong>
          <button class="btn sm primary" data-act="mem-open-new">新建</button>
        </div>
        <div class="scroll-body"><div class="pad-page">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
            <button class="card ${state.memScope === "account" ? "accent" : ""}" style="text-align:left;padding:10px 12px;background:${state.memScope === "account" ? "var(--bgPill)" : "var(--bgElevated)"}" data-act="mem-scope" data-val="account">
              <strong style="font-size:var(--f-small)">我的记忆（L1）</strong>
              <span style="font-size:var(--f-micro);color:var(--textSecondary)">跨 Bot 共享偏好与画像</span>
            </button>
            <button class="card ${state.memScope === "bot" ? "accent" : ""}" style="text-align:left;padding:10px 12px;background:${state.memScope === "bot" ? "var(--bgPill)" : "var(--bgElevated)"}" data-act="mem-scope" data-val="bot">
              <strong style="font-size:var(--f-small)">本 Bot 记忆（L2）</strong>
              <span style="font-size:var(--f-micro);color:var(--textSecondary)">仅「${esc(bot.name)}」使用</span>
            </button>
          </div>
          <div class="search-box">
            <span style="color:var(--textTertiary)">🔍</span>
            <input id="mem-search-input" placeholder="${state.memScope === "account" ? "搜索我的长期记忆…" : "搜索本 Bot 记忆…"}" value="${esc(state.memQuery)}" />
          </div>
          <div style="display:flex;gap:6px;overflow-x:auto;padding-bottom:2px">
            <button class="pill ${state.memCategory === "all" ? "active" : ""}" data-act="mem-cat" data-val="all">全部</button>
            ${MEMORY_CATEGORIES.map(c => `<button class="pill ${state.memCategory === c.id ? "active" : ""}" data-act="mem-cat" data-val="${c.id}">${c.label}</button>`).join("")}
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
            <span class="hint">已存 ${list.length} / 500 条 · 置顶与锁定优先常驻注入</span>
            <button style="border:0;background:transparent;color:var(--danger);font-size:var(--f-tiny);font-weight:600" data-act="mem-open-clear">一键清空</button>
          </div>
          ${filtered.length === 0 ? `<div class="card"><strong>没有匹配的记忆</strong><div class="hint">敏感密码与密钥写入会被服务端记忆守卫自动拦截。</div></div>` : filtered.map(m => memoryCardHtml(m, state.memScope)).join("")}
        </div></div>
        ${state.memEditorOpen ? `
          <div class="sheet-backdrop" data-act="mem-close-new">
            <div class="sheet">
              <div class="sheet-handle"></div>
              <div class="sheet-hd"><h4>${state.memScope === "account" ? "新建我的记忆（L1）" : "新建本 Bot 记忆（L2）"}</h4><button class="icon-btn" data-act="mem-close-new">×</button></div>
              <div class="sheet-body">
                <textarea class="field-textarea" id="mem-draft-text" placeholder="例如：请默认用简洁中文回复，先给结论再给细节">${esc(state.memDraftContent)}</textarea>
                <div style="display:flex;flex-wrap:wrap;gap:5px">
                  ${MEMORY_CATEGORIES.map(c => `<button class="pill ${state.memDraftCat === c.id ? "active" : ""}" data-act="mem-draft-cat" data-val="${c.id}">${c.label}</button>`).join("")}
                </div>
                <div style="display:flex;align-items:center;justify-content:space-between">
                  <div><strong style="font-size:var(--f-small)">置顶常驻</strong><div class="hint">优先常驻注入每轮系统提示词</div></div>
                  <button class="switch ${state.memDraftPinned ? "on" : ""}" data-act="mem-draft-pin"></button>
                </div>
                <div style="display:flex;align-items:center;justify-content:space-between">
                  <div><strong style="font-size:var(--f-small)">锁定保护</strong><div class="hint">禁止 AI 在对话中自动修改或删除此条目</div></div>
                  <button class="switch ${state.memDraftLocked ? "on" : ""}" data-act="mem-draft-lock"></button>
                </div>
                <button class="btn primary block" data-act="mem-save-new">保存记忆</button>
              </div>
            </div>
          </div>` : ""}
        ${state.memClearOpen ? `
          <div class="sheet-backdrop" data-act="mem-close-clear">
            <div class="sheet">
              <div class="sheet-handle"></div>
              <div class="sheet-hd"><h4>${state.memScope === "account" ? "清空我的记忆（L1）" : "清空本 Bot 记忆（L2）"}</h4><button class="icon-btn" data-act="mem-close-clear">×</button></div>
              <div class="sheet-body">
                <div class="hint">操作不可恢复。默认保留手动锁定的重要记忆。</div>
                <div style="display:flex;align-items:center;justify-content:space-between">
                  <div><strong style="font-size:var(--f-small)">同时清除已锁定条目</strong><div class="hint">默认关闭以保留手动锁定的重要记忆</div></div>
                  <button class="switch ${state.memClearLocked ? "on" : ""}" data-act="mem-toggle-clear-locked"></button>
                </div>
                <button class="btn danger block" data-act="mem-exec-clear">确认清空</button>
                <button class="btn block" data-act="mem-close-clear">取消</button>
              </div>
            </div>
          </div>` : ""}`;
    } else if (tab === "skills") {
      const visibleSkills = state.skills.filter(s => !s.enterpriseOnly || role.enterpriseConnectors);
      const priv = visibleSkills.filter(s => s.source !== "public");
      const pub = visibleSkills.filter(s => s.source === "public");
      const bytes = utf8Bytes(state.skillDraftContent);
      const renderSkillCard = (sk) => skillCardHtml(sk, { toggleForBot: true, botName: bot.name, viewAct: "skill-view", phone: 2 });
      screen = `
        <div class="app-bar">
          <button class="icon-btn" data-act="p2-tab" data-val="chat">×</button>
          <strong style="flex:1;font-size:var(--f-title)">我的 Skills</strong>
          <button class="btn sm primary" data-act="skill-open-new">新建 / 导入</button>
        </div>
        <div class="scroll-body"><div class="pad-page">
          <div class="hint">Skill 为只读声明式 Markdown 指南（≤ 16 KiB，禁止脚本执行）。模型在对话中只看目录摘要，需要时按需读取正文。同名 slug 下私有 Skill 优先于节点公共 Skill。</div>
          <div class="m-group-title">我的私有 Skills（${priv.length} / 64）</div>
          ${priv.map(renderSkillCard).join("")}
          <div class="m-group-title">节点公共 Skills（${pub.length}）</div>
          ${pub.map(renderSkillCard).join("")}
        </div></div>
        ${state.viewingSkill ? skillViewSheetHtml(state.viewingSkill, "skill-close-view") : ""}
        ${state.skillEditorOpen ? `
          <div class="sheet-backdrop" data-act="skill-close-new">
            <div class="sheet">
              <div class="sheet-handle"></div>
              <div class="sheet-hd"><h4>新建 / 导入私有 Skill</h4><button class="icon-btn" data-act="skill-close-new">×</button></div>
              <div class="sheet-body">
                <div style="display:flex;justify-content:space-between;font-size:var(--f-tiny);color:var(--textSecondary)">
                  <span>Markdown 正文（含 frontmatter）</span>
                  <span style="color:${bytes > 16384 ? "var(--danger)" : "var(--textTertiary)"}">${(bytes / 1024).toFixed(1)} / 16.0 KiB</span>
                </div>
                <textarea class="field-textarea mono" id="skill-draft-content" style="min-height:170px;font-size:12px">${esc(state.skillDraftContent)}</textarea>
                <button class="btn primary block" ${bytes > 16384 ? "disabled" : ""} data-act="skill-save-new">保存 Skill</button>
              </div>
            </div>
          </div>` : ""}`;
    } else if (tab === "confirm") {
      const sample = state.confirmSample;
      const cfg = sample === "dsh" ? {
        title: "新建 DSH 会话并派发",
        approve: "允许派发",
        again: "再次点击 · 确认派发",
        allowTurn: false,
        rows: [
          ["电脑", "Mac mini 备选机"],
          ["电脑 ID", "h_8f2a91c0...4e7b"],
          ["工作区", "dsh-mobie-control"],
          ["会话名称", "验证 Phase 4b 回归"],
          ["指令预览", "运行 pnpm verify 并汇报失败项与定位结论"],
        ],
        raw: { tool: "bot_dsh_dispatch", action: "create_and_send", hostId: "h_8f2a91c0...", workspaceId: "ws_1", grantEpoch: 4, toggleRev: 2 },
      } : sample === "gitlab" ? {
        title: "确认写入 GitLab",
        approve: "允许写入",
        again: "再次点击 · 确认写入",
        allowTurn: false,
        rows: [
          ["操作", "创建合并请求"],
          ["项目", "platform/core-service"],
          ["来源分支", "feat/bot-v4"],
          ["目标分支", "main"],
          ["标题", "feat: add multi-user bot group chat"],
        ],
        raw: { tool: "bot_gitlab_write", action: "create_merge_request", instanceId: "gl_1", projectId: "platform/core-service" },
      } : {
        title: "确认写入 Obsidian",
        approve: "允许写入",
        again: "再次点击 · 确认写入",
        allowTurn: false,
        rows: [
          ["操作", "追加笔记内容"],
          ["笔记路径", "vault:/Notes/2026-12-09.md"],
          ["正文预览", "## 今日验收结论\n- Phase 1–4 自动化回归全部通过"],
        ],
        raw: { tool: "bot_obsidian_write", action: "append_note", path: "Notes/2026-12-09.md" },
      };
      screen = `
        <div class="app-bar header-band">
          <button class="icon-btn" data-act="p2-tab" data-val="chat">←</button>
          <strong style="flex:1;font-size:var(--f-title)">6 元组确认卡片（Phase 2 & 3）</strong>
        </div>
        <div class="scroll-body"><div class="pad-page">
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button class="pill ${sample === "dsh" ? "solid-active" : ""}" data-act="cfm-sample" data-val="dsh">DSH 派发</button>
            <button class="pill ${sample === "gitlab" ? "solid-active" : ""}" data-act="cfm-sample" data-val="gitlab">GitLab 写入</button>
            <button class="pill ${sample === "obsidian" ? "solid-active" : ""}" data-act="cfm-sample" data-val="obsidian">Obsidian 写入</button>
          </div>
          <div class="confirm-card">
            <div style="display:flex;align-items:center;gap:8px">
              <span class="badge warn" style="width:30px;height:30px;justify-content:center;border-radius:10px">⚠</span>
              <strong style="flex:1;font-size:var(--f-body)">${esc(cfg.title)}</strong>
              <span class="badge warn">剩余 04:38</span>
            </div>
            <div class="kv-box">
              ${cfg.rows.map(([k, v]) => `<div class="kv-row"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span></div>`).join("")}
            </div>
            <button style="border:0;background:transparent;padding:2px 0;text-align:left;font-size:var(--f-micro);font-weight:600;color:var(--textTertiary)" data-act="cfm-raw">
              ${state.confirmShowRaw ? "▾ 收起原始参数" : "▸ 查看原始参数（6 元组签名核对）"}
            </button>
            ${state.confirmShowRaw ? `<pre class="raw-pre">${esc(JSON.stringify(cfg.raw, null, 2))}</pre>` : ""}
            ${state.confirmStep === "done" ? `<div class="badge online" style="align-self:flex-start">✓ 已提交批准（单次防重放已消费）</div>`
              : state.confirmStep === "rejected" ? `<div class="badge danger" style="align-self:flex-start">已拒绝${state.confirmRejectReason ? `：${esc(state.confirmRejectReason)}` : ""}</div>`
                : state.confirmStep === "once" ? `
                  <div style="display:flex;gap:8px;flex-wrap:wrap">
                    <button class="btn primary sm" data-act="cfm-approve-final">${esc(cfg.again)}</button>
                    <button class="btn sm" data-act="cfm-reset">取消</button>
                  </div>`
                  : `
                  <div style="display:flex;gap:8px;flex-wrap:wrap">
                    <button class="btn primary sm" data-act="cfm-approve-step1">${esc(cfg.approve)}</button>
                    <button class="btn danger sm" data-act="cfm-reject-now">拒绝</button>
                    <button class="btn sm" data-act="cfm-toggle-reason">说明原因</button>
                  </div>`}
            ${state.confirmRejecting ? `
              <div class="card" style="background:var(--bgRow);padding:10px">
                <span class="hint">向 Bot 说明拒绝原因或修改建议</span>
                <div style="display:flex;flex-wrap:wrap;gap:5px">
                  ${["先不执行，仅给我看摘要", "调整触发时间或频率", "换一个目标来源再试"].map(p => `<button class="pill ${state.confirmRejectReason === p ? "active" : ""}" data-act="cfm-reason-preset" data-val="${esc(p)}">${esc(p)}</button>`).join("")}
                </div>
                <div style="display:flex;justify-content:flex-end;gap:6px">
                  <button class="btn sm" data-act="cfm-toggle-reason">取消</button>
                  <button class="btn danger sm" ${!state.confirmRejectReason ? "disabled" : ""} data-act="cfm-reject-with-reason">拒绝并发送</button>
                </div>
              </div>` : ""}
          </div>
          <div class="hint">安全规则核对：DSH 写工具（bot_dsh_dispatch / bot_dsh_stop）强制关闭「本回合免再问」，且所有写确认均绑定 6 元组签名防重放。</div>
        </div></div>`;
    } else {
      // Base Chat Screen + overlays for settings / persona / memory settings / threads / schedules
      const curThread = state.threads.find(t => t.id === state.activeThreadId) || state.threads[0];
      const activeSchedCount = state.schedules.filter(s => s.status === "active").length;
      const cap1Undone = state.undoneMemEvents.includes("ev1");
      const extraMsgs = state.chatExtraMsgs.filter(m => m.botId === bot.id && m.threadId === state.activeThreadId);
      // The seeded demo transcript lives in the main thread of an existing Bot; other topics start empty.
      const seeded = !bot.fresh && state.activeThreadId === "main";
      const emptyTranscript = !seeded && extraMsgs.length === 0;
      // botThreadSuggestionTarget: only when the latest message is an assistant reply carrying threadSuggestion.
      const suggestion = seeded && extraMsgs.length === 0 && !state.dismissedSuggestions.includes("sugg1")
        ? { messageId: "sugg1", title: "杭州出差清单", label: "另开话题「杭州出差清单」继续", triggerText: "下周去杭州出差三天，帮我列一下要带的东西和要提前订的行程。" }
        : null;
      const summary = state.settingsSummary[bot.id] || "loading";
      // shouldShowPersonaOnboarding: owner of a ready personal Bot, empty transcript, stored preset still default.
      const showOnboarding = emptyTranscript && role.hasPersonalBots && bot.personaPreset === "default";
      const chatTools = [
        { name: "bot_skill_read", phase: "completed", detail: "code-review-checklist" },
        { name: "bot_memory_write", phase: "completed", detail: "回复先给结论" },
        { name: "bot_gitlab_read", phase: "completed", detail: "MR !142 · platform/core-service" },
        ...(role.dshDispatch ? [
          { name: "bot_dsh_read", phase: "completed", detail: "2 台已授权电脑" },
          { name: "bot_dsh_dispatch", phase: "completed", detail: "Mac mini 备选机 · dsh-mobie-control" },
        ] : []),
      ];
      const switchCard = (title, sub, on, act) => `
        <div class="card" style="flex-direction:row;align-items:center">
          <div class="m-row-body"><span class="m-row-title">${title}</span><span class="m-row-sub">${sub}</span></div>
          <button class="switch ${on ? "on" : ""}" data-act="${act}"></button>
        </div>`;

      const transcript = emptyTranscript ? `
          <div class="empty-chat">
            ${avatarHtml(bot.presetId, bot.accessory, 64)}
            <strong style="font-size:var(--f-title)">${esc(bot.name)}</strong>
            ${showOnboarding ? `
              <div class="onboard-row">
                <span style="font-size:var(--f-small);font-weight:600;color:var(--textSecondary)">选个回复风格</span>
                <div class="onboard-pills">
                  ${PERSONA_ONBOARDING_OPTIONS.map(o => `<button class="pill ${state.onboardingSaving === o.value ? "active" : ""}" style="color:var(--text)" ${state.onboardingSaving ? "disabled" : ""} data-act="onboard-pick" data-val="${o.value}">${state.onboardingSaving === o.value ? `<span class="spinner"></span>` : ""}${esc(o.label)}</button>`).join("")}
                </div>
                <span style="font-size:var(--f-micro);color:var(--textTertiary)">当前为默认自然，之后可在 Bot 设置中修改</span>
              </div>` : ""}
            <div style="display:flex;justify-content:center;flex-wrap:wrap;gap:8px">
              <button class="btn sm" data-act="p2-example" data-val="请总结这个网页的要点，并附上来源链接：">总结网页</button>
              <button class="btn sm" data-act="p2-example" data-val="请从我附上的 PDF 里提取待办，按事项、负责人和截止时间列出。">提取 PDF 待办</button>
            </div>
            ${showOnboarding
              ? auditNoteHtml("已修复", "空白对话且读取到预设为「默认自然」时显示四个回复风格；点选后重新读取 revision 再保存，并隐藏此行（PersonaOnboardingRow.tsx、BotChatScreen.tsx）。")
              : auditNoteHtml("已修复", `已使用「${presetLabel(bot.personaPreset)}」，引导行只在预设为默认自然时显示。`, "fixed",
                `<span class="stage-seg"><button data-act="onboard-reset">演示：恢复为默认自然</button></span>`)}
          </div>` : `
          <div class="msg-user">帮我查一下内网 GitLab 最新 MR 状态，顺便记住以后回复都先给结论；如果办公电脑离线，帮我切到 Mac mini 跑回归。</div>

          <div class="msg-bot">
            <div class="msg-speaker">${avatarHtml(bot.presetId, bot.accessory, 22)}<span>${esc(bot.name)}</span><span class="time">11:41</span></div>
            ${toolGroupHtml(chatTools, state.toolsExpanded, "toggle-tools")}
            ${auditNoteHtml("已修复", "工具条文案来自 CONNECTOR_TOOL_LABELS：GitLab / CTeam / Obsidian / DSH 工具显示中文进行中、完成与等待确认状态（bot-ui-helpers.ts）。")}
            <div class="msg-bot-body">
              <strong>结论：</strong>MR #142 已通过审查待合并；已为你记住「先给结论」的偏好。${role.dshDispatch ? "检测到办公电脑离线，已向 <strong>Mac mini 备选机</strong>派发回归任务。" : ""}
            </div>
            ${role.dshDispatch ? `
              <button class="receipt-card" data-act="toast2" data-val="跳转工作台打开 Mac mini 备选机 · dsh-mobie-control（sess_9c41f0）">
                <span style="color:var(--textSecondary);display:inline-flex">${ICO.laptop}</span>
                <div class="m-row-body">
                  <span style="font-size:var(--f-small);font-weight:600">在工作台打开会话</span>
                  <span class="m-row-sub">Mac mini 备选机 · dsh-mobie-control</span>
                  <span class="mono" style="font-size:var(--f-micro);color:var(--textTertiary)">sess_9c41f0</span>
                </div>
                <span style="color:var(--textTertiary);display:inline-flex">${ICO.chevR}</span>
              </button>` : ""}
            ${sourcesHtml("chat1", [{ kind: "web", label: "GitLab Docs · Merge request approvals" }], state.p2SourcesOpen, "p2-src")}
            ${auditNoteHtml("待定", "MR 内容来自 GitLab 读取工具，但「参考来源」只列网页等既有类型；GitLab / CTeam / Obsidian 进入来源需要协议与 Bot Runtime 改动，方案待定。", "deferred")}
            ${memCapsuleHtml({ id: "ev1", scope: "account", action: "created", summary: "回复偏好先给结论" }, cap1Undone, true, "p2-open-mem", "account", "undo-mem")}
          </div>

          <div class="msg-user">下周去杭州出差三天，帮我列一下要带的东西和要提前订的行程。</div>
          <div class="msg-bot">
            <div class="msg-speaker">${avatarHtml(bot.presetId, bot.accessory, 22)}<span>${esc(bot.name)}</span><span class="time">11:44</span></div>
            <div class="msg-bot-body" style="white-space:pre-line"><strong>结论：</strong>先订往返高铁和酒店，其余按清单收拾。
1. 证件：身份证、工牌
2. 设备：笔记本、充电器、转接头
3. 行程：提前订往返高铁与靠近客户的酒店</div>
            ${suggestion ? `
              <div class="th-suggest-row">
                <button class="th-suggest" data-act="th-suggest" aria-label="${esc(suggestion.label)}" title="新建这个话题并把原问题填入输入框，不会自动发送">
                  <span style="display:inline-flex;color:var(--textSecondary)">${bubbleSvg}</span><span>${esc(suggestion.label)}</span>
                </button>
                <button class="th-suggest-x" aria-label="不用另开话题" data-act="th-suggest-dismiss">×</button>
              </div>
              ${auditNoteHtml("已修复", "节点判断新请求与当前话题明显无关时，最新回复下出现「另开话题「标题」继续」：点按新建并切换到该话题，原问题填入空输入框，由你确认后发送；点 × 关闭。离线只读、撤权和生成中不显示（bot-thread-view.ts、BotChatScreen.tsx）。")}` : ""}
          </div>`;

      screen = `
        <div class="app-bar header-band">
          <button class="icon-btn" data-act="jump-p1" data-val="home">←</button>
          ${avatarHtml(bot.presetId, bot.accessory, 34)}
          <div class="m-row-body">
            <span class="m-row-title" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(bot.name)}</span>
            <span class="m-row-sub"><span style="color:var(--online);font-weight:600">在线</span> · ${esc(bot.model)}</span>
          </div>
          <button class="icon-btn" title="定时例程" data-act="p2-tab" data-val="schedules">
            ${ICO.clock}${activeSchedCount ? `<span style="position:absolute;top:8px;right:8px;width:7px;height:7px;border-radius:4px;background:var(--online)"></span>` : ""}
          </button>
          <button class="icon-btn" title="Bot 设置与详情" data-act="p2-tab" data-val="settings">⋯</button>
        </div>

        <div class="scroll-body"><div class="chat-list">
          ${transcript}
          ${extraMsgs.map(m => m.role === "user"
            ? `<div class="msg-user">${esc(m.text)}</div>`
            : `<div class="msg-bot"><div class="msg-speaker">${avatarHtml(bot.presetId, bot.accessory, 22)}<span>${esc(bot.name)}</span></div><div class="msg-bot-body">${esc(m.text)}</div></div>`).join("")}
          ${auditNoteHtml("已修复", `顶栏下的话题栏已移除，话题改为输入框底栏模型旁的胶囊：只有主话题时只显示图标，每个胶囊可用宽度小于 70dp（随字号放大）时也收起为图标；点胶囊打开「话题与上下文」（Composer.tsx、bot-thread-view.ts）。`)}
        </div></div>

        ${botComposerHtml(bot, { inputId: "p2-chat-input", draft: state.p2Draft, canSend: Boolean(state.p2Draft.trim()), attachAct: "toast2", threadAct: "p2-tab", sendAct: "p2-send" })}

        ${tab === "settings" ? `
          <div class="sheet-backdrop" data-act="p2-tab" data-val="chat">
            <div class="sheet">
              <div class="sheet-handle"></div>
              <div class="sheet-hd"><h4>Bot 设置与详情</h4><button class="icon-btn" data-act="p2-tab" data-val="chat">×</button></div>
              <div class="sheet-body">
                <div class="card" style="flex-direction:row;align-items:center">
                  ${avatarHtml(bot.presetId, bot.accessory, 44)}
                  <div class="m-row-body"><span class="m-row-title">${esc(bot.name)}</span><span class="m-row-sub">我的 Bot · ${esc(bot.model)}</span></div>
                  <button class="btn sm" data-act="toast2" data-val="正在重连 Bot…">重连</button>
                </div>
                <div class="hint">联网搜索 可用 · 网页读取 可用</div>
                ${role.hasWorkbench ? `
                  <div class="card" style="flex-direction:row;align-items:center">
                    <div class="m-row-body"><span class="m-row-title">在工作台显示</span><span class="m-row-sub">开启后在工作台顶部 Bots 折叠区快速进入</span></div>
                    <button class="switch ${bot.workbench ? "on" : ""}" data-act="ctx-wb" data-val="${bot.id}"></button>
                  </div>` : ""}
                <div class="m-group-box">
                  <button class="m-row" data-act="toast2" data-val="编辑名称与头像（Grok 风格无框立绘）"><div class="m-row-body"><span class="m-row-title">名称与头像</span><span class="m-row-sub">${esc(bot.name)}</span></div><span>›</span></button>
                  <button class="m-row" data-act="p2-open-persona">
                    <div class="m-row-body">
                      <span class="m-row-title">人格预设与使用说明</span>
                      <span class="m-row-sub">${esc(personaMenuNote(summary, bot.personaPreset))}</span>
                    </div>
                    <span>›</span>
                  </button>
                  <button class="m-row" data-act="p2-open-mem" data-val="account"><div class="m-row-body"><span class="m-row-title">我的记忆（L1）</span><span class="m-row-sub">跨 Bot 共享的称呼、偏好与长期背景</span></div><span>›</span></button>
                  <button class="m-row" data-act="p2-open-mem" data-val="bot"><div class="m-row-body"><span class="m-row-title">本 Bot 记忆（L2）</span><span class="m-row-sub">仅本 Bot 生效的工作记忆与项目背景</span></div><span>›</span></button>
                  <button class="m-row" data-act="p2-open-memset">
                    <div class="m-row-body">
                      <span class="m-row-title">记忆设置</span>
                      <span class="m-row-sub">${esc(memoryMenuNote(summary, bot.memoryEnabled, bot.inheritAccountMemory))}</span>
                    </div>
                    <span>›</span>
                  </button>
                  <button class="m-row" data-act="p2-tab" data-val="skills"><div class="m-row-body"><span class="m-row-title">我的 Skills</span><span class="m-row-sub">私有 3 / 64 · 公共 ${role.enterpriseConnectors ? 2 : 1}</span></div><span>›</span></button>
                  ${role.isAdmin ? `<button class="m-row" data-act="p2-tab" data-val="computer"><div class="m-row-body"><span class="m-row-title">Mac 电脑控制</span><span class="m-row-sub">${esc(computerMenuNote(bot.id))}</span></div><span>›</span></button>` : ""}
                  <button class="m-row" data-act="jump-p3-from-bot" data-val="hub"><div class="m-row-body"><span class="m-row-title">连接应用</span><span class="m-row-sub">管理账号连接和此 Bot 的应用权限</span></div><span>›</span></button>
                  ${role.dshDispatch ? `<button class="m-row" data-act="jump-p3-from-bot" data-val="dsh"><div class="m-row-body"><span class="m-row-title">DSH 开发主机</span><span class="m-row-sub">管理此 Bot 的派发开关与电脑授权</span></div><span>›</span></button>` : ""}
                  <button class="m-row danger" data-act="toast2" data-val="删除个人 Bot 确认">删除 Bot</button>
                </div>
                ${auditNoteHtml("已修复", "打开设置即读取一次个人设置：读取中显示「读取中…」，成功后显示真实预设与记忆开关，失败时不显示预设名（personaMenuNote / memoryMenuNote）。", "fixed",
                  `<span class="stage-seg">
                    <button class="${state.settingsReadMode === "ok" ? "active" : ""}" data-act="settings-read-mode" data-val="ok">演示：读取成功</button>
                    <button class="${state.settingsReadMode === "fail" ? "active" : ""}" data-act="settings-read-mode" data-val="fail">演示：读取失败</button>
                  </span>`)}
              </div>
            </div>
          </div>` : ""}

        ${tab === "persona" ? (() => {
          const dirty = state.personaDraftPreset !== bot.personaPreset || state.personaDraftInstr !== bot.instructions;
          return `
          <div class="sheet-backdrop" data-act="p2-tab" data-val="chat">
            <div class="sheet">
              <div class="sheet-handle"></div>
              <div class="sheet-hd">
                <button class="icon-btn" data-act="p2-tab" data-val="settings">←</button>
                <h4>人格预设与使用说明</h4>
                <button class="icon-btn" data-act="p2-tab" data-val="chat">×</button>
              </div>
              <div class="sheet-body" style="max-height:460px">
                <div style="font-size:var(--f-small);font-weight:600;color:var(--textSecondary)">人格预设</div>
                <div class="radio-list" role="radiogroup">
                  ${PERSONA_PRESETS.map(p => {
                    const sel = state.personaDraftPreset === p.value;
                    return `<button class="radio-row" role="radio" aria-checked="${sel}" data-act="persona-pick" data-val="${p.value}">
                      <span class="radio-line"><span class="radio-dot ${sel ? "sel" : ""}"></span><span style="font-weight:${sel ? 600 : 400}">${esc(p.label)}</span></span>
                      ${sel ? `<span class="radio-desc">${esc(p.description)}</span>` : ""}
                    </button>`;
                  }).join("")}
                </div>
                <div style="display:flex;justify-content:space-between;font-size:var(--f-small);color:var(--textSecondary);margin-top:4px">
                  <strong>自定义使用说明</strong>
                  <span style="font-size:var(--f-micro);color:var(--textTertiary)">${state.personaDraftInstr.length} / 8000</span>
                </div>
                <div class="hint">设置后，Bot 会在后续对话中参考这些说明（节点安全底线始终优先）。留空可清除。</div>
                <textarea class="field-textarea" id="persona-instr-input" style="min-height:132px" placeholder="例如：先给简要结论，再说明依据">${esc(state.personaDraftInstr)}</textarea>
                <button class="btn primary block" ${dirty ? "" : "disabled"} data-act="persona-save">保存人格与说明</button>
                ${auditNoteHtml("已修复", "预设改为紧凑单选，只有选中项展开说明；记忆开关移到「记忆设置」，此页只提交预设与说明（PersonaPresetRadioList.tsx、instructionsSavePayload）。")}
              </div>
            </div>
          </div>`;
        })() : ""}

        ${tab === "memset" ? (() => {
          const dirty = state.memDraftEnabled !== bot.memoryEnabled || state.memDraftInherit !== bot.inheritAccountMemory;
          return `
          <div class="sheet-backdrop" data-act="p2-tab" data-val="chat">
            <div class="sheet">
              <div class="sheet-handle"></div>
              <div class="sheet-hd">
                <button class="icon-btn" data-act="p2-tab" data-val="settings">←</button>
                <h4>记忆设置</h4>
                <button class="icon-btn" data-act="p2-tab" data-val="chat">×</button>
              </div>
              <div class="sheet-body">
                ${switchCard("自动记忆", "允许此 Bot 在对话中记录重要偏好、决定与工作记忆（敏感密钥会自动拦截）", state.memDraftEnabled, "memset-toggle-mem")}
                ${switchCard("继承我的账号记忆（L1）", "关闭后此 Bot 将不再读取你在「我的记忆（L1）」中保存的跨 Bot 通用信息", state.memDraftInherit, "memset-toggle-inherit")}
                <button class="btn primary block" ${dirty ? "" : "disabled"} data-act="memset-save">保存记忆设置</button>
                ${auditNoteHtml("已修复", "新子页「记忆设置」只提交两个记忆开关（memorySavePayload），与人格预设页分别保存。")}
              </div>
            </div>
          </div>`;
        })() : ""}

        ${tab === "threads" ? (() => {
          const list = visibleThreads().filter(t => state.showArchivedThreads || !t.archived);
          const current = visibleThreads().find(t => t.id === state.activeThreadId) || state.threads[0];
          return `
            <div class="sheet-backdrop" data-act="p2-tab" data-val="chat">
              <div class="sheet">
                <div class="sheet-handle"></div>
                <div class="sheet-hd"><h4>话题与上下文</h4><button class="icon-btn" data-act="p2-tab" data-val="chat">×</button></div>
                <div class="sheet-body">
                  <div style="display:flex;gap:8px">
                    <button class="btn sm primary" style="flex:1" data-act="th-new">新话题</button>
                    <button class="btn sm ${state.confirmClearThread ? "danger" : ""}" style="flex:1" data-act="th-clear">${state.confirmClearThread ? "确认清空上下文" : "清空当前上下文"}</button>
                  </div>
                  ${!state.creatingThread ? `<button style="align-self:flex-start;border:0;background:transparent;padding:0;font-size:var(--f-tiny);font-weight:600;color:var(--textSecondary)" data-act="th-toggle-create">命名后新建…</button>` : ""}
                  ${state.confirmClearThread ? `<div class="hint">再次点击「确认清空上下文」将重置该话题的近期对话历史与阶段摘要，但你的账号记忆（L1）和本 Bot 记忆（L2）不会受影响。</div>` : ""}
                  ${state.creatingThread ? `
                    <div class="card">
                      <strong style="font-size:var(--f-small)">新建话题</strong>
                      <input class="field-input" id="new-thread-input" placeholder="输入话题名称（留空则按首条消息自动命名）" value="${esc(state.newThreadTitle)}" />
                      <div style="display:flex;justify-content:flex-end;gap:6px">
                        <button class="btn sm" data-act="th-toggle-create">取消</button>
                        <button class="btn sm primary" data-act="th-create-submit">创建并切换</button>
                      </div>
                    </div>` : ""}
                  <div style="display:flex;justify-content:space-between;align-items:center;font-size:var(--f-tiny);color:var(--textSecondary);font-weight:600">
                    <span>共 ${list.length} 个话题</span>
                    <span style="display:flex;gap:10px">
                      <button style="border:0;background:transparent;color:var(--textSecondary);font-weight:600;padding:0" data-act="th-toggle-arch">${state.showArchivedThreads ? "隐藏归档" : "显示已归档"}</button>
                      <button style="border:0;background:transparent;color:var(--text);font-weight:600;padding:0" data-act="toast2" data-val="已刷新话题列表">刷新</button>
                    </span>
                  </div>
                  ${list.map(t => {
                    const act = t.id === current.id;
                    const renaming = state.renamingThreadId === t.id;
                    return `<div class="card ${act ? "accent" : ""}" style="padding:12px">
                      <button style="border:0;background:transparent;text-align:left;padding:0;display:flex;flex-direction:column;gap:4px" data-act="th-select" data-val="${t.id}" ${renaming ? "disabled" : ""}>
                        <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
                          <strong style="font-weight:${act ? 700 : 600}">${esc(t.title)}</strong>
                          ${act ? `<span class="badge online">当前</span>` : ""}
                          ${t.isMain ? `<span class="badge idle">主话题</span>` : ""}
                          ${t.pinned ? `<span class="badge warn">置顶</span>` : ""}
                          ${t.archived ? `<span class="badge">已归档</span>` : ""}
                        </div>
                        <span style="font-size:var(--f-micro);color:var(--textTertiary)">${t.count} 条消息${t.updated ? ` · 最近 ${t.updated}` : ""}</span>
                        ${t.summary ? `<span class="hint">${esc(t.summary)}</span>` : ""}
                      </button>
                      ${renaming ? `
                        <div style="display:flex;flex-direction:column;gap:6px">
                          <input class="field-input" id="rename-thread-input" style="min-height:36px;padding:6px 10px;font-size:var(--f-small)" value="${esc(state.renameDraft)}" />
                          <div style="display:flex;justify-content:flex-end;gap:6px">
                            <button class="btn sm" data-act="th-rename-cancel">取消</button>
                            <button class="btn sm primary" data-act="th-rename-save" data-val="${t.id}">保存</button>
                          </div>
                        </div>` : `
                        <div style="display:flex;gap:14px">
                          <button class="mem-cap-btn" style="color:var(--textSecondary)" data-act="th-rename" data-val="${t.id}">重命名</button>
                          <button class="mem-cap-btn" style="color:var(--textSecondary)" data-act="th-pin" data-val="${t.id}">${t.pinned ? "取消置顶" : "置顶"}</button>
                          ${!t.isMain ? `<button class="mem-cap-btn" style="color:var(--textSecondary)" data-act="th-arch" data-val="${t.id}">${t.archived ? "取消归档" : "归档"}</button>` : ""}
                          ${!t.isMain ? `<button class="mem-cap-btn" style="color:var(--danger)" data-act="th-del" data-val="${t.id}">${state.confirmDeleteThread === t.id ? "确认删除" : "删除"}</button>` : ""}
                        </div>`}
                    </div>`;
                  }).join("")}
                  ${auditNoteHtml("已修复", "顶部「新话题」一键新建并切换（标题先为「新话题」，第一轮回复后由节点按首条消息自动命名，如「整理 Mac mini 外置盘备份方案，按…」）；「命名后新建…」可先填名称；「清空当前上下文」保留 L1 / L2 记忆。改过名的话题不再自动覆盖（BotThreadsSheet.tsx、thread-titles.ts）。")}
                </div>
              </div>
            </div>`;
        })() : ""}

        ${tab === "computer" && role.isAdmin ? `
          <div class="sheet-backdrop" data-act="p2-tab" data-val="chat">
            <div class="sheet">
              <div class="sheet-handle"></div>
              <div class="sheet-hd">
                <button class="icon-btn" data-act="p2-tab" data-val="settings">←</button>
                <h4>Mac 电脑控制</h4>
                <button class="icon-btn" data-act="p2-tab" data-val="chat">×</button>
              </div>
              <div class="sheet-body">${computerSettingsBodyHtml(bot.id)}</div>
            </div>
          </div>` : ""}

        ${tab === "schedules" ? `
          <div class="sheet-backdrop" data-act="p2-tab" data-val="chat">
            <div class="sheet">
              <div class="sheet-handle"></div>
              <div class="sheet-hd">
                ${state.schedCreating ? `<button class="icon-btn" data-act="sched-toggle-new">←</button>` : ""}
                <h4>${state.schedCreating ? "新建定时例程" : "定时例程"}</h4>
                <button class="icon-btn" data-act="p2-tab" data-val="chat">×</button>
              </div>
              <div class="sheet-body">
                ${!state.schedCreating ? `
                  <div class="hint">${BOT_SCHEDULE_UNATTENDED_HINT}</div>
                  <div style="display:flex;gap:8px">
                    <button class="btn sm primary" data-act="sched-toggle-new">新建例程</button>
                    <button class="btn sm" data-act="toast2" data-val="已刷新定时例程">刷新</button>
                  </div>
                  <div class="hint">已启用 ${activeSchedCount} 条 · 也可直接在对话中让 Bot 创建</div>
                  ${state.schedules.map(s => {
                    const thread = scheduleThreadLabel(s.threadId, state.activeThreadId);
                    return `
                    <div class="card">
                      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
                        <strong>${esc(s.name)}</strong>
                        <span class="badge ${s.status === "active" ? "online" : ""}">${s.status === "active" ? "启用中" : "已暂停"}</span>
                      </div>
                      <div style="font-size:var(--f-micro);font-weight:600;color:${thread.current ? "var(--text)" : "var(--textSecondary)"};overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(thread.label)}</div>
                      <div style="font-size:var(--f-small);color:var(--textSecondary)">${esc(s.prompt)}</div>
                      <div style="font-size:var(--f-micro);color:var(--textTertiary)">${esc(s.cadence)} · ${esc(s.next)} · ${esc(s.last)}</div>
                      <div style="display:flex;gap:8px">
                        <button class="btn sm" data-act="sched-toggle-status" data-val="${s.id}">${s.status === "active" ? "暂停" : "恢复"}</button>
                        <button class="btn sm danger" data-act="sched-del" data-val="${s.id}">${state.schedConfirmDel === s.id ? "确认删除" : "删除"}</button>
                      </div>
                    </div>`;
                  }).join("")}
                  ${auditNoteHtml("已修复", "每条例程显示所属话题（当前话题 · 名称 / 话题：名称 / 其他话题），顶部常驻只读说明；切换话题后标签随之变化（BotSchedulesSheet.tsx、scheduleThreadLabel）。")}
                ` : `
                  <div class="hint">结果会发到当前话题。${BOT_SCHEDULE_UNATTENDED_HINT}</div>
                  <input class="field-input" placeholder="例程名称（可选，如：早报汇总）" />
                  <textarea class="field-textarea" style="min-height:74px" placeholder="到点时让 Bot 为你做什么…"></textarea>
                  <div style="display:flex;gap:6px;flex-wrap:wrap">
                    ${[["daily", "每天"], ["weekday", "工作日"], ["weekly", "每周一"], ["once", "仅一次"]].map(([id, lb]) =>
                      `<button class="pill ${state.schedPreset === id ? "active" : ""}" data-act="sched-preset" data-val="${id}">${lb}</button>`).join("")}
                  </div>
                  <div style="display:flex;align-items:center;gap:8px">
                    <span class="hint">${state.schedPreset === "once" ? "延后分钟" : "执行时间"}</span>
                    <input class="field-input" style="width:94px" value="${state.schedPreset === "once" ? "30" : "09:00"}" />
                    <span class="hint">${state.schedPreset === "once" ? "分钟后执行一次" : "按本机时区"}</span>
                  </div>
                  <button class="btn primary block" data-act="sched-save">保存例程</button>
                `}
              </div>
            </div>
          </div>` : ""}
      `;
    }

    const lay = composerLayout();
    const p2Stage = tab === "chat" ? `
      <div class="notice-banner" style="border:1px solid var(--stage-border);border-radius:12px;background:var(--stage-panel);color:var(--stage-muted);flex-wrap:wrap">
        <span>演示话题</span>
        <span class="tb-seg"><button class="${state.demoOnlyMain ? "" : "active"}" data-act="demo-only-main" data-val="off">多个话题</button><button class="${state.demoOnlyMain ? "active" : ""}" data-act="demo-only-main" data-val="on">仅主话题</button></span>
        <span>胶囊 ${lay.perCapsule}dp / 阈值 ${lay.threshold}dp（宽 ${lay.width}）</span>
      </div>` : "";
    return renderPhoneColumn(2, "2. 单聊、多话题、人格预设、记忆与 Skills", "Phase 1 + 确认卡片", tabs, activeTabId, screen, false, p2Stage);
  }

  // ==================== PHONE 3: APP CONNECTIONS HUB + GITLAB / CTEAM / OBSIDIAN + DSH HOSTS ====================
  function renderPhone3() {
    const role = currentRole();
    const bot = getBot(state.activeBotId);
    const tab = state.p3Tab;
    const tabs = [
      { id: "hub", label: "连接应用" },
      { id: "gitlab", label: "GitLab", mark: "fixed" },
      { id: "cteam", label: "CTeam", mark: "fixed" },
      { id: "obsidian", label: "Obsidian", mark: "deferred" },
      { id: "dsh", label: "DSH 主机" },
    ];

    const scopeBar = `
      <div class="notice-banner" style="justify-content:space-between">
        <span>进入来源：<strong>${state.connFromBot ? `Bot 设置（${esc(bot.name)}）` : "首页底部栏（账号级）"}</strong></span>
        <button class="btn sm" style="min-height:24px;padding:0 8px" data-act="toggle-conn-from-bot">切换</button>
      </div>`;

    let screen = "";

    if (tab === "gitlab") {
      screen = `
        <div class="app-bar">
          <button class="icon-btn" data-act="p3-tab" data-val="hub">←</button>
          <strong style="flex:1;font-size:var(--f-title)">GitLab</strong>
          <button class="icon-btn" data-act="toast3" data-val="已刷新 GitLab 实例列表">↻</button>
        </div>
        ${scopeBar}
        <div class="scroll-body"><div class="pad-page">
          <div style="display:flex;align-items:center;gap:12px">
            ${connectorIconHtml("gitlab")}
            <div class="m-row-body"><span class="m-row-title">GitLab</span><span class="m-row-sub">访问项目、议题和合并请求</span></div>
          </div>
          ${state.gitlabInstances.filter(g => !g.intranet || role.intranetConnectors).map(g => `
            <div class="m-group-box">
              <div class="m-row static">
                <div class="m-row-body">
                  <span class="m-row-title">${esc(g.alias || g.baseUrl)}</span>
                  <span class="m-row-sub">${esc(g.baseUrl)}${g.intranet ? " · 内网白名单" : ""}</span>
                </div>
                <span class="badge online">已连接</span>
              </div>
              ${state.connFromBot ? `
                <div class="m-row static">
                  <div class="m-row-body"><span class="m-row-title">允许此 Bot 使用</span><span class="m-row-sub">${esc(bot.name)}</span></div>
                  <button class="switch ${g.botEnabled ? "on" : ""}" data-act="gl-toggle-bot" data-val="${g.id}"></button>
                </div>` : ""}
              <div style="display:flex;gap:8px;padding:10px 14px;border-top:1px solid var(--hairline);flex-wrap:wrap">
                <button class="btn sm" data-act="toast3" data-val="连接测试通过（${esc(g.alias)}）">测试连接</button>
                <button class="btn sm" data-act="toast3" data-val="更新访问令牌">重新授权</button>
                <button class="btn sm danger" data-act="gl-disconnect" data-val="${g.id}">断开连接</button>
              </div>
            </div>`).join("")}
          ${state.gitlabAdding ? `
            <div class="m-group">
              <div class="m-group-title">连接设置</div>
              <div class="card">
                <span style="font-size:var(--f-tiny);font-weight:600">GitLab 实例地址</span>
                <input class="field-input" id="gl-url" placeholder="https://gitlab.example.com" value="${esc(state.gitlabDraftUrl)}" />
                <span style="font-size:var(--f-tiny);font-weight:600">实例别名（可选）</span>
                <input class="field-input" id="gl-alias" placeholder="例如：研发主库" value="${esc(state.gitlabDraftAlias)}" />
                <span style="font-size:var(--f-tiny);font-weight:600">访问令牌</span>
                <input class="field-input" id="gl-token" type="password" placeholder="glpat-..." value="${esc(state.gitlabDraftToken)}" />
                <div style="display:flex;gap:8px">
                  <button class="btn primary sm" data-act="gl-save">验证并保存</button>
                  <button class="btn sm" data-act="gl-toggle-add">取消</button>
                </div>
              </div>
            </div>` : `
            <button class="btn primary block" data-act="gl-toggle-add">添加 GitLab 实例</button>
            <div class="hint">已配置 ${state.gitlabInstances.filter(g => !g.intranet || role.intranetConnectors).length} 个实例（上限 16 个）。${role.intranetConnectors ? "当前账号已获批内网白名单实例访问。" : "当前账号仅允许连接公网 GitLab，私网地址将被双门禁拦截。"}</div>
          `}
          ${auditNoteHtml("已修复", "「允许此 Bot 使用」改用 CodexSwitch，与其他页面一致；GitLab 图标换成 gitlab.png（白底 tile）（BotAppConnectionScreen.tsx、ConnectorIcon.tsx）。")}
        </div></div>`;
    } else if (tab === "cteam") {
      if (!role.enterpriseConnectors) {
        screen = `
          <div class="app-bar">
            <button class="icon-btn" data-act="p3-tab" data-val="hub">←</button>
            <strong style="flex:1;font-size:var(--f-title)">CTeam（不可见）</strong>
          </div>
          <div class="scroll-body"><div class="pad-page">
            <div class="card">
              <strong>企业连接器四层隔离生效</strong>
              <div class="hint">当前角色（${esc(role.label)}）未在 Gateway 获批 <code>enterpriseConnectors</code> 权限：连接应用列表、搜索、Prompt 状态摘要和详情路由均完全隐藏 CTeam（零暴露）。</div>
              <button class="btn sm primary" data-act="p3-tab" data-val="hub">返回连接应用</button>
            </div>
          </div></div>`;
      } else {
        const c = state.cteamConn;
        screen = `
          <div class="app-bar">
            <button class="icon-btn" data-act="p3-tab" data-val="hub">←</button>
            <strong style="flex:1;font-size:var(--f-title)">CTeam</strong>
            <button class="icon-btn" data-act="toast3" data-val="已刷新 CTeam 连接">↻</button>
          </div>
          ${scopeBar}
          <div class="scroll-body"><div class="pad-page">
            <div style="display:flex;align-items:center;gap:12px">
              ${connectorIconHtml("cteam")}
              <div class="m-row-body"><span class="m-row-title">CTeam</span><span class="m-row-sub">搜索和查看获授权的团队工作项</span></div>
            </div>
            <div class="m-group-box">
              <div class="m-row static">
                <div class="m-row-body"><span class="m-row-title">CTeam 账号</span><span class="m-row-sub mono">${esc(c.userId)}</span></div>
                <span class="badge online">已连接</span>
              </div>
              ${state.connFromBot ? `
                <div class="m-row static">
                  <div class="m-row-body"><span class="m-row-title">允许此 Bot 使用</span><span class="m-row-sub">${esc(bot.name)}</span></div>
                  <button class="switch ${c.botEnabled ? "on" : ""}" data-act="ct-toggle-bot"></button>
                </div>` : ""}
              <div style="display:flex;gap:8px;padding:10px 14px;border-top:1px solid var(--hairline);flex-wrap:wrap">
                <button class="btn sm" data-act="toast3" data-val="CTeam OpenAPI 连接测试通过">测试连接</button>
                <button class="btn sm" data-act="toast3" data-val="重新填入 userId 与 access_token">重新授权</button>
                <button class="btn sm danger" data-act="toast3" data-val="已提示确认断开 CTeam">断开连接</button>
              </div>
            </div>
            <div class="hint">节点原生直连模式：用户填入 userId 与 OpenAPI access_token，无需 OAuth 跳转，凭据按账号加密落库。</div>
            ${auditNoteHtml("已修复", "CTeam 图标换成 cteam.png（满铺）；单 Bot 开关为 CodexSwitch（ConnectorIcon.tsx、BotAppConnectionScreen.tsx）。")}
          </div></div>`;
      }
    } else if (tab === "obsidian") {
      const o = state.obsidianConn;
      screen = `
        <div class="app-bar">
          <button class="icon-btn" data-act="p3-tab" data-val="hub">←</button>
          <strong style="flex:1;font-size:var(--f-title)">Obsidian</strong>
          <button class="icon-btn" data-act="toast3" data-val="已刷新 Obsidian 仓库状态">↻</button>
        </div>
        ${scopeBar}
        <div class="scroll-body"><div class="pad-page">
          <div style="display:flex;align-items:center;gap:12px">
            ${connectorIconHtml("obsidian")}
            <div class="m-row-body"><span class="m-row-title">Obsidian</span><span class="m-row-sub">从 Git 仓库同步笔记和 Skills</span></div>
          </div>
          ${o.lastNotice ? `<div style="font-size:var(--f-small);color:var(--online);font-weight:600">${esc(o.lastNotice)}</div>` : ""}
          <div class="m-group-box">
            <div class="m-row static">
              <div class="m-row-body"><span class="m-row-title">Obsidian 仓库</span><span class="m-row-sub">${esc(o.remoteUrl)}</span></div>
              <span class="badge online">已连接</span>
            </div>
            <div class="m-row static"><span class="m-row-body">分支</span><span class="m-row-val mono">${esc(o.branch)}</span></div>
            <div class="m-row static"><span class="m-row-body">笔记目录</span><span class="m-row-val mono">${esc(o.notesSubdir)}</span></div>
            <div class="m-row static"><span class="m-row-body">Skills 目录</span><span class="m-row-val mono">${esc(o.skillsSubdir)}</span></div>
            ${state.connFromBot ? `
              <div class="m-row static">
                <div class="m-row-body"><span class="m-row-title">允许此 Bot 使用</span><span class="m-row-sub">${esc(bot.name)}</span></div>
                <button class="switch ${o.botEnabled ? "on" : ""}" data-act="ob-toggle-bot"></button>
              </div>` : ""}
            <div style="display:flex;gap:8px;padding:10px 14px;border-top:1px solid var(--hairline);flex-wrap:wrap">
              <button class="btn sm" data-act="toast3" data-val="Obsidian HTTPS 仓库测试通过">测试连接</button>
              <button class="btn sm" data-act="toast3" data-val="编辑仓库地址 / 目录与令牌">重新授权</button>
              <button class="btn sm danger" data-act="toast3" data-val="断开将删除节点上的仓库副本及导入的 Skills">断开连接</button>
            </div>
          </div>
          <div class="m-group">
            <div class="m-group-title">写入策略</div>
            <div class="card">
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                <button class="pill ${o.writePolicy === "always_ask" ? "solid-active" : ""}" data-act="ob-policy" data-val="always_ask">写入前确认</button>
                <button class="pill ${o.writePolicy === "auto_notes" ? "solid-active" : ""}" data-act="ob-policy" data-val="auto_notes">允许自动写笔记</button>
              </div>
            </div>
            <div class="m-group-hint">允许自动写笔记时，Skills 目录仍受保护。</div>
          </div>
          <button class="btn primary block" data-act="ob-sync">立即同步</button>
          ${auditNoteHtml("暂缓", "产品决定 Obsidian 暂缓：卡片显示上次同步时间与已导入 Skill 数需要协议改动；官方图标同样暂缓，当前为紫色占位图标。单 Bot 开关已统一为 CodexSwitch。", "deferred")}
        </div></div>`;
    } else if (tab === "dsh") {
      if (!role.dshDispatch) {
        screen = `
          <div class="app-bar">
            <button class="icon-btn" data-act="p3-tab" data-val="hub">←</button>
            <strong style="flex:1;font-size:var(--f-title)">DSH 开发主机（不可见）</strong>
          </div>
          <div class="scroll-body"><div class="pad-page">
            <div class="card">
              <strong>DSH 调度权限隔离</strong>
              <div class="hint">当前角色（${esc(role.label)}）无 Gateway <code>dshDispatch</code> 权限或无本人独享主机，「连接应用」和「Bot 设置」均完全隐藏此入口。</div>
              <button class="btn sm primary" data-act="p3-tab" data-val="hub">返回连接应用</button>
            </div>
          </div></div>`;
      } else {
        screen = `
          <div class="app-bar">
            <button class="icon-btn" data-act="p3-tab" data-val="hub">←</button>
            <strong style="flex:1;font-size:var(--f-title)">DSH 开发主机</strong>
            <button class="icon-btn" data-act="toast3" data-val="已刷新主机授权与在线状态">↻</button>
          </div>
          ${scopeBar}
          <div class="scroll-body"><div class="pad-page">
            ${state.connFromBot ? `
              <div class="m-group-box">
                <div class="m-row static">
                  <div class="m-row-body"><span class="m-row-title">允许「${esc(bot.name)}」派发</span><span class="m-row-sub">此设置仅对当前 Bot 生效</span></div>
                  <button class="switch ${state.dshBotEnabled ? "on" : ""}" data-act="dsh-toggle-bot"></button>
                </div>
              </div>` : ""}
            <div style="display:flex;flex-direction:column;gap:4px">
              <strong style="font-size:var(--f-title)">账号授权的电脑</strong>
              <div class="hint">逐台选择允许派发的电脑（仅限本人 exclusive 独享主机）。每个 Bot 需要单独开启派发。</div>
            </div>
            ${state.dshHosts.map(h => {
              const status = h.enabled ? (h.online ? "已授权 · 在线" : "已授权 · 离线") : "未授权";
              return `<div class="m-group-box">
                <div class="m-row static">
                  <div class="m-row-body">
                    <span class="m-row-title">${esc(h.name)}</span>
                    <span class="m-row-sub" style="color:${h.enabled && h.online ? "var(--online)" : "var(--textSecondary)"}">${status}</span>
                  </div>
                  <button class="switch ${h.enabled ? "on" : ""}" data-act="dsh-toggle-host" data-val="${h.hostId}"></button>
                </div>
              </div>`;
            }).join("")}
            <div class="hint">定时任务永不挂载 DSH 派发工具；取消某台主机授权后，节点与 Bridge 最晚 30 秒内断流。</div>
          </div></div>`;
      }
    } else {
      // Connector Hub (AppConnectionsScreen)
      const apps = [
        { id: "mail", icon: "qq-mail", title: "QQ 邮箱", sub: "搜索、阅读、撰写草稿与收发邮件", group: "办公效率", status: "connected" },
        { id: "gmail", icon: "gmail", title: "Gmail", sub: "搜索、阅读、撰写与发送邮件", group: "办公效率", status: "disconnected" },
        { id: "google-calendar", icon: "google-calendar", title: "Google Calendar", sub: "查看、创建与管理日程安排", group: "办公效率", status: "connected" },
        { id: "github", icon: "github", title: "GitHub", sub: "读写仓库、Issue、PR 与 Actions", group: "开发", status: "connected" },
        { id: "feishu", icon: "feishu", title: "飞书", sub: "读写日历、云文档与协同数据", group: "办公效率", status: "disconnected" },
        { id: "gitlab", icon: "gitlab", title: "GitLab", sub: "访问项目、议题和合并请求", group: "开发", status: state.gitlabInstances.some(g => !g.intranet || role.intranetConnectors) ? "connected" : "disconnected" },
        { id: "obsidian", icon: "obsidian", title: "Obsidian", sub: "从 Git 仓库同步笔记和 Skills", group: "办公效率", status: "connected" },
        ...(role.enterpriseConnectors ? [{ id: "cteam", icon: "cteam", title: "CTeam", sub: "搜索和查看获授权的团队工作项", group: "办公效率", status: "connected" }] : []),
      ];
      const q = state.connQuery.trim().toLowerCase();
      const cat = state.connCategory;
      const dshConnected = state.dshHosts.some(h => h.enabled);
      const showDsh = role.dshDispatch && (cat === "all" || cat === "开发" || (cat === "connected" && dshConnected)) && (!q || "dsh 开发主机 工作台".includes(q));
      const filteredApps = apps.filter(a => {
        if (q && !`${a.title} ${a.sub} ${a.group}`.toLowerCase().includes(q)) return false;
        if (cat === "mcp") return false;
        if (cat === "connected") return a.status === "connected";
        if (cat === "办公效率" || cat === "开发") return a.group === cat;
        return true;
      });
      const totalConnected = apps.filter(a => a.status === "connected").length + (role.dshDispatch && dshConnected ? 1 : 0);

      screen = `
        <div class="app-bar">
          <button class="icon-btn" data-act="jump-p1" data-val="home">×</button>
          <strong style="flex:1;font-size:var(--f-title)">连接应用</strong>
          <button class="pill ${cat === "connected" ? "solid-active" : ""}" style="min-height:28px" data-act="conn-cat" data-val="${cat === "connected" ? "all" : "connected"}">已连接 ${totalConnected} 个</button>
        </div>
        ${scopeBar}
        <div style="display:flex;gap:6px;padding:8px 14px;overflow-x:auto;border-bottom:1px solid var(--hairline);flex-shrink:0">
          ${[["all", "全部"], ["connected", "已连接"], ["办公效率", "办公效率"], ["开发", "开发"], ["mcp", "自定义 MCP"]].map(([id, lb]) =>
            `<button class="pill ${cat === id ? "solid-active" : ""}" data-act="conn-cat" data-val="${id}">${lb}</button>`).join("")}
        </div>
        <div class="scroll-body"><div class="pad-page" style="gap:8px">
          ${!role.hasPersonalBots && !role.dshDispatch ? `
            <div class="card">
              <strong>暂未发现可用服务</strong>
              <div class="hint">当前角色（${esc(role.label)}）没有远程 Bot，连接应用需获批个人 Bot 后使用。</div>
            </div>` : `
            ${showDsh ? `
              <button class="conn-row" data-act="p3-tab" data-val="dsh">
                ${connectorIconHtml("dsh")}
                <div class="m-row-body"><span class="m-row-title">DSH 开发主机</span><span class="m-row-sub">选择允许 Bot 派发任务的电脑</span></div>
                <span class="conn-pill ${dshConnected ? "connected" : ""}">管理</span>
              </button>` : ""}
            ${filteredApps.length ? `
              <div style="font-size:var(--f-title);font-weight:700;padding-top:4px">${cat === "connected" ? "已连接应用" : "常用应用"}</div>
              ${filteredApps.map(a => `
                <button class="conn-row" data-act="open-conn" data-val="${a.id}">
                  ${connectorIconHtml(a.icon)}
                  <div class="m-row-body"><span class="m-row-title">${esc(a.title)}</span><span class="m-row-sub">${esc(a.sub)}</span></div>
                  <span class="conn-pill ${a.status === "connected" ? "connected" : ""}">${a.status === "connected" ? "● 已连接" : "连接"}</span>
                </button>`).join("")}` : ""}
            ${(cat === "all" || cat === "mcp") ? `
              <div style="font-size:var(--f-title);font-weight:700;padding-top:6px">自定义 MCP</div>
              <button class="conn-row" data-act="toast3" data-val="打开自定义远程 HTTPS MCP 管理">
                ${connectorIconHtml("mcp")}
                <div class="m-row-body"><span class="m-row-title">管理自定义 MCP</span><span class="m-row-sub">添加并授权任意远程 HTTPS MCP 服务</span></div>
                <span class="conn-pill">添加</span>
              </button>` : ""}
            <div class="hint" style="text-align:center;padding-top:6px">连接凭据按当前账号隔离加密保存，授权一次即可在你的全部 Bot 中共享使用。</div>
          `}
        </div></div>
        <div class="home-toolbar">
          <div class="search-box" style="flex:1">
            <span style="color:var(--textTertiary);display:inline-flex">${ICO.search}</span>
            <input id="conn-search-input" placeholder="搜索应用和 MCP" value="${esc(state.connQuery)}" />
          </div>
        </div>`;
    }

    return renderPhoneColumn(3, "3. 应用连接器与 DSH 开发主机", "Phase 2 + Phase 3", tabs, tab, screen);
  }

  // ==================== PHONE 4: PERSONAL & SHARED GROUP CHAT, SETTINGS, INVITES, MEMORY, CREATE/JOIN ====================
  function renderPhone4() {
    const role = currentRole();
    const tab = state.p4Tab;
    const tabs = [
      { id: "p_chat", label: "个人群", mark: "fixed" },
      { id: "p_settings", label: "个人群设置" },
      { id: "s_chat", label: "协作群", mark: "fixed" },
      { id: "s_settings", label: "协作群设置", mark: "fixed" },
      { id: "s_invites", label: "管理邀请" },
      { id: "g_memory", label: "群记忆" },
      { id: "g_create", label: "创建/加入", mark: "fixed" },
    ];

    let screen = "";

    if (tab === "p_chat" || tab === "s_chat") {
      const shared = tab === "s_chat";
      if (shared && !role.sharedRole) {
        screen = `
          <div class="app-bar"><button class="icon-btn" data-act="jump-p1" data-val="home">←</button><strong style="flex:1">协作群（无权限）</strong></div>
          <div class="scroll-body"><div class="pad-page">
            <div class="card"><strong>未开通多人协作群权限</strong><div class="hint">当前角色为「${esc(role.label)}」，Gateway 未开启 <code>multiUserGroups</code>，无法访问或加入协作群。请在顶部切换「全权开发者」或「无 Bot 协作群成员」。</div></div>
          </div></div>`;
      } else if (!shared && !role.hasPersonalBots) {
        screen = `
          <div class="app-bar"><button class="icon-btn" data-act="jump-p1" data-val="home">←</button><strong style="flex:1">个人群（无个人 Bot）</strong></div>
          <div class="scroll-body"><div class="pad-page">
            <div class="card"><strong>无个人 Bot</strong><div class="hint">「无 Bot 协作群成员」没有个人 Bot，只能参与多人协作群。</div><button class="btn sm primary" data-act="p4-tab" data-val="s_chat">查看协作群</button></div>
          </div></div>`;
      } else {
        const g = shared ? state.sharedGroup : state.personalGroup;
        const memberBots = g.botIds.map(id => getBot(id));
        const canCancel = !shared || role.sharedRole === "owner" || g.triggerAccountId === role.accountId;
        // Personal groups route through an anchor Bot connection; it reads attachments and owns undo.
        const anchor = shared ? null : getBot(g.botIds[0]);
        const speaker = getBot(shared ? "docs" : "reviewer");
        const showDsh = !shared && role.dshDispatch;
        const turnTools = shared
          ? [{ name: "web_search", phase: "running", detail: "群聊进度指示 交互规范" }]
          : [
              { name: "bot_gitlab_read", phase: "completed", detail: "MR !142 · platform/core-service" },
              ...(showDsh ? [{ name: "bot_dsh_read", phase: "completed", detail: "Mac mini 备选机在线" }] : []),
              { name: "bot_obsidian_read", phase: "running", detail: "Notes/release-log.md" },
            ];
        const attachments = shared ? [] : state.p4Attachments;
        const canSend = Boolean(state.p4Draft.trim() || attachments.length);

        screen = `
          <div class="app-bar">
            <button class="icon-btn" data-act="jump-p1" data-val="home">←</button>
            ${avatarStackHtml(g.botIds, 24)}
            <div class="m-row-body">
              <span class="m-row-title" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(g.title)}</span>
              <span class="m-row-sub">${g.running ? "正在回复" : "已连接"}</span>
            </div>
            <button class="icon-btn" title="群聊设置" data-act="p4-tab" data-val="${shared ? "s_settings" : "p_settings"}">${ICO.gear}</button>
          </div>
          ${shared ? `<div class="notice-banner"><span style="display:inline-flex;flex-shrink:0">${ICO.lock}</span><span>多人共享群 · 仅使用群共享记忆与公共能力，不读取任何人的私人记忆与已连应用</span></div>` : ""}
          <div class="scroll-body"><div class="chat-list">
            ${g.messages.length ? "" : `<div class="msg-system">暂无聊天记录</div>`}
            ${g.messages.map(m => {
              if (m.kind === "system") return `<div class="msg-system">${esc(m.text)}</div>`;
              if (m.kind === "account") {
                const isSelf = shared ? m.accountId === role.accountId : true;
                const mentionText = (m.mentions || []).map(id => `@${getBot(id).name}`).join("  ");
                return `<div class="${isSelf ? "msg-user" : "msg-other-account"}">
                  <div class="msg-speaker">
                    <span class="sender-initial">${esc([...m.sender][0])}</span>
                    <span style="color:var(--text)">${esc(m.sender)}</span>
                    ${m.time ? `<span class="time">${m.time}</span>` : ""}
                  </div>
                  ${mentionText ? `<div style="font-size:var(--f-small);color:var(--textSecondary)">${esc(mentionText)}</div>` : ""}
                  ${(m.attachments || []).map(a => `<div class="att-line">${a.kind === "image" ? ICO.gallery : ICO.file}<span>${esc(a.name)}</span></div>`).join("")}
                  ${m.text ? `<div>${esc(m.text)}</div>` : ""}
                </div>`;
              }
              const b = getBot(m.botId);
              const events = !shared && m.memoryEvents ? m.memoryEvents : [];
              const owned = anchor ? events.filter(ev => ev.scope === "account" || m.botId === anchor.id) : [];
              const foreign = events.filter(ev => !owned.includes(ev));
              return `<div class="msg-bot">
                <div class="msg-speaker">${avatarHtml(b.presetId, b.accessory, 28)}<span style="color:var(--text)">${esc(b.name)}</span>${m.time ? `<span class="time">${m.time}</span>` : ""}</div>
                <div class="msg-bot-body indent" style="white-space:pre-line">${renderMd(m.text)}</div>
                ${!shared && m.receipt && role.dshDispatch ? `
                  <div style="padding-left:34px;width:100%">
                    <button class="receipt-card" data-act="toast4" data-val="跳转工作台打开 ${esc(m.receipt.hostName)} · ${esc(m.receipt.workspaceName)}">
                      <span style="color:var(--textSecondary);display:inline-flex">${ICO.laptop}</span>
                      <div class="m-row-body"><span style="font-size:var(--f-small);font-weight:600">在工作台打开会话</span><span class="m-row-sub">${esc(m.receipt.hostName)} · ${esc(m.receipt.workspaceName)}</span></div>
                      <span style="color:var(--textTertiary);display:inline-flex">${ICO.chevR}</span>
                    </button>
                  </div>` : ""}
                ${m.sources && m.sources.length ? `<div style="padding-left:34px;width:100%">${sourcesHtml(m.id, m.sources, Boolean(state.p4SourcesOpen[m.id]), "g-src")}</div>` : ""}
                ${events.length ? `<div style="padding-left:34px;width:100%;display:flex;flex-direction:column;gap:4px">
                  ${owned.map(ev => memCapsuleHtml(ev, state.p4UndoneMem.includes(ev.id), true, "toast4", ev.scope === "account" ? "请在任一个人 Bot 的对话中查看「我的记忆」" : `请在「${b.name}」的对话中管理记忆`, "g-undo-mem")).join("")}
                  ${foreign.map(ev => memCapsuleHtml(ev, state.p4UndoneMem.includes(ev.id), false, "toast4", `请在「${b.name}」的对话中管理记忆`, "")).join("")}
                  ${foreign.length ? `<div class="hint">请在「${esc(b.name)}」的对话中管理记忆</div>` : ""}
                </div>` : ""}
              </div>`;
            }).join("")}
            ${g.running ? `
              <div class="msg-bot">
                <div class="msg-speaker">${avatarHtml(speaker.presetId, speaker.accessory, 28)}<span style="color:var(--text)">${esc(speaker.name)}</span></div>
                <div style="padding-left:34px;width:100%">${toolGroupHtml(turnTools, state.p4ToolsExpanded, "g-toggle-tools")}</div>
                <div class="msg-bot-body indent"><span class="hint">正在组织回复…</span></div>
              </div>` : ""}
            ${shared
              ? auditNoteHtml("已修复", "协作群进行中气泡显示工具进度（BotToolCallGroup），Bot 消息下只有网页来源；按隐私边界不提供附件按钮与记忆胶囊（BotGroupChatScreen.tsx）。")
              : auditNoteHtml("已修复", `进行中气泡显示工具进度（bot/group/tool/progress → BotToolCallGroup）；消息下显示参考来源与记忆胶囊：账号记忆和锚点「${anchor.name}」的记忆可撤销，其他 Bot 只能查看（BotGroupChatScreen.tsx、bot-group-transcript.ts）。`)}
          </div></div>

          ${g.running ? `
            <div class="chain-bar">
              ${avatarHtml(speaker.presetId, speaker.accessory, 26)}
              <div class="m-row-body">
                <span style="font-size:var(--f-small);font-weight:600">${esc(speaker.name)} 正在回复</span>
                <span class="m-row-sub">下一位 · ${shared ? "日常伙伴" : "开发助手"}</span>
              </div>
              ${canCancel
                ? `<button class="icon-btn" style="color:var(--danger)" title="停止本轮回复" data-act="g-stop" data-val="${shared ? "shared" : "personal"}">${ICO.stop}</button>`
                : `<span class="badge" title="普通成员仅可停止自己触发的链">非本人触发</span>`}
            </div>` : ""}

          <div class="composer-area">
            ${attachments.length ? `
              <div style="display:flex;flex-direction:column;gap:5px">
                <div class="att-dock">
                  ${attachments.map(a => `<span class="att-chip"><span class="att-ico">${a.kind === "image" ? ICO.gallery : ICO.file}</span><span style="display:flex;flex-direction:column"><span style="font-weight:600">${esc(a.name)}</span><span style="color:var(--textTertiary);font-size:var(--f-micro)">${esc(a.size)} · 已上传</span></span><button title="移除" data-act="g-att-remove" data-val="${a.id}">×</button></span>`).join("")}
                </div>
                <div class="hint">附件由「${esc(anchor.name)}」读取，该 Bot 不可用时整条回复会停止。</div>
              </div>` : ""}
            ${state.p4MentionPicker ? `
              <div class="mention-picker">
                <div style="display:flex;align-items:center;justify-content:space-between">
                  <strong style="font-size:var(--f-small)">选择要回复的 Bot</strong>
                  <button class="btn sm" data-act="g-toggle-mention">完成</button>
                </div>
                <div class="mention-scroll">
                  ${memberBots.map(b => {
                    const checked = state.p4Mentions.includes(b.id);
                    return `<button class="mention-chip ${checked ? "checked" : ""}" data-act="g-pick-mention" data-val="${b.id}">
                      ${avatarHtml(b.presetId, b.accessory, 22)}
                      <span>${checked ? "✓ " : ""}${esc(b.name)}</span>
                    </button>`;
                  }).join("")}
                </div>
              </div>` : ""}
            ${state.p4Mentions.length ? `
              <div style="display:flex;flex-wrap:wrap;gap:5px">
                ${state.p4Mentions.map(id => `<button class="mention-chip checked" style="min-height:28px" data-act="g-pick-mention" data-val="${id}">@${esc(getBot(id).name)} ×</button>`).join("")}
              </div>` : ""}
            <div class="composer-pill">
              ${shared ? "" : `<button class="icon-btn" style="width:34px;height:34px" title="添加附件" data-act="g-att-sheet">${ICO.plus}</button>`}
              <button class="icon-btn" style="width:34px;height:34px;font-weight:700" title="@ Bot" data-act="g-toggle-mention">@</button>
              <input id="p4-chat-input" placeholder="${shared && g.routingMode === "mention_only" ? "发消息（不 @ 仅群内广播，不耗模型）" : "发消息"}" value="${esc(state.p4Draft)}" />
              <button class="send-circle" ${canSend ? "" : "disabled"} data-act="g-send" data-val="${shared ? "shared" : "personal"}">↑</button>
            </div>
          </div>

          ${!shared && state.p4AttachSheet ? `
            <div class="sheet-backdrop" data-act="g-att-sheet-close">
              <div class="sheet">
                <div class="sheet-handle"></div>
                <div class="sheet-hd"><h4>添加附件</h4><button class="icon-btn" data-act="g-att-sheet-close">×</button></div>
                <div class="sheet-body" style="padding:6px 4px 16px;gap:0">
                  <button class="m-row" data-act="g-att-pick" data-val="image"><span style="display:inline-flex">${ICO.gallery}</span><div class="m-row-body"><span class="m-row-title">从相册选择图片</span><span class="m-row-sub">PNG / JPEG / WebP</span></div></button>
                  <button class="m-row" data-act="g-att-pick" data-val="file"><span style="display:inline-flex">${ICO.file}</span><div class="m-row-body"><span class="m-row-title">选择文件</span><span class="m-row-sub">PNG / JPEG / WebP / 文本 / Markdown / CSV / JSON / 含文字的 PDF</span></div></button>
                  <div style="padding:8px 12px 0">
                    ${auditNoteHtml("已知限制", `可选格式取自锚点「${anchor.name}」。若实际发言的 Bot 是纯文字模型，带图片的这一轮会失败，界面不会提前拦截。`, "deferred")}
                  </div>
                </div>
              </div>
            </div>` : ""}`;
      }
    } else if (tab === "p_settings") {
      const g = state.personalGroup;
      screen = `
        <div class="app-bar">
          <button class="icon-btn" data-act="p4-tab" data-val="p_chat">←</button>
          <strong style="flex:1;font-size:var(--f-title)">群聊设置（个人群）</strong>
        </div>
        <div class="scroll-body"><div class="pad-page">
          <div class="m-group">
            <div class="m-group-title">群名</div>
            <div class="m-group-box"><input class="field-input" id="pg-title" value="${esc(g.title)}" /></div>
          </div>
          <div class="m-group">
            <div class="m-group-title">发言 Bot · ${g.botIds.length} / 8</div>
            <div class="m-group-box">
              ${state.bots.map(b => {
                const order = g.botIds.indexOf(b.id) + 1;
                return `<button class="m-row" data-act="pg-toggle-bot" data-val="${b.id}">
                  ${avatarHtml(b.presetId, b.accessory, 34)}
                  <div class="m-row-body"><span class="m-row-title">${esc(b.name)}</span></div>
                  <span class="choice-check box ${order ? "selected" : ""}">${order || ""}</span>
                </button>`;
              }).join("")}
            </div>
            <div class="m-group-hint">选择同一节点的 2–8 位个人 Bot。数字表示全员模式的发言顺序。</div>
          </div>
          <div class="m-group">
            <div class="m-group-title">回复方式</div>
            <div class="m-group-box">
              ${ROUTING_MODES.map(m => `
                <button class="m-row" data-act="pg-routing" data-val="${m.id}">
                  <div class="m-row-body"><span class="m-row-title">${m.label}</span><span class="m-row-sub">${m.subtitle}</span></div>
                  <span class="choice-check radio ${g.routingMode === m.id ? "selected" : ""}">${g.routingMode === m.id ? "✓" : ""}</span>
                </button>`).join("")}
            </div>
          </div>
          <div class="m-group">
            <div class="m-group-title">每条消息最多发言次数</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              ${[1, 2, 3, 4, 5].map(n => `<button class="pill ${g.maxChainReplies === n ? "active" : ""}" style="min-width:42px;min-height:40px" data-act="pg-max" data-val="${n}">${n}</button>`).join("")}
            </div>
          </div>
          <button class="btn primary block" ${g.botIds.length < 2 ? "disabled" : ""} data-act="toast4" data-val="群聊设置已保存">保存设置</button>
          <div class="m-group-box">
            <button class="m-row" data-act="open-gmem" data-val="personal"><span class="m-row-body">群聊记忆</span><span>›</span></button>
            <button class="m-row danger" data-act="pg-confirm" data-val="clear"><span class="m-row-body">清空聊天记录</span></button>
            <button class="m-row danger" data-act="pg-confirm" data-val="delete"><span class="m-row-body">删除群聊</span></button>
          </div>
        </div></div>
        ${state.p4ClearConfirm ? `
          <div class="sheet-backdrop" data-act="pg-confirm" data-val="">
            <div class="sheet">
              <div class="sheet-handle"></div>
              <div class="sheet-hd"><h4>${state.p4ClearConfirm === "delete" ? "删除群聊" : "清空聊天记录"}</h4><button class="icon-btn" data-act="pg-confirm" data-val="">×</button></div>
              <div class="sheet-body">
                <div class="hint">${state.p4ClearConfirm === "delete" ? `将永久删除「${esc(g.title)}」及其聊天记录、摘要和群聊记忆。` : `将永久清空「${esc(g.title)}」的聊天记录和摘要，群聊记忆将保留。`}</div>
                <button class="btn danger block" data-act="pg-exec-remove">${state.p4ClearConfirm === "delete" ? "确认删除" : "确认清空"}</button>
                <button class="btn block" data-act="pg-confirm" data-val="">取消</button>
              </div>
            </div>
          </div>` : ""}`;
    } else if (tab === "s_settings") {
      if (!role.sharedRole) {
        screen = `<div class="app-bar"><button class="icon-btn" data-act="p4-tab" data-val="p_chat">←</button><strong>协作群设置</strong></div>
          <div class="scroll-body"><div class="pad-page"><div class="card"><strong>无协作群权限</strong><div class="hint">切换「全权开发者」（群主视角）或「无 Bot 协作群成员」（成员视角）即可对照两种权限下的协作群设置。</div></div></div></div>`;
      } else {
        const g = state.sharedGroup;
        const isOwner = role.sharedRole === "owner";
        screen = `
          <div class="app-bar">
            <button class="icon-btn" data-act="p4-tab" data-val="s_chat">←</button>
            <strong style="flex:1;font-size:var(--f-title)">协作群设置</strong>
            <span class="badge ${isOwner ? "online" : ""}">${isOwner ? "群主视角" : "成员视角"}</span>
          </div>
          <div class="scroll-body"><div class="pad-page">
            <div class="m-group">
              <div class="m-group-title">群成员（${g.members.length}）</div>
              <div class="m-group-box">
                ${g.members.map(m => {
                  const canKick = isOwner && m.role !== "owner";
                  const val = `${m.role === "owner" ? "群主" : "成员"}${m.accountId === role.accountId ? " · 你" : ""}`;
                  return `<button class="m-row ${canKick ? "" : "static"}" ${canKick ? `data-act="sg-kick" data-val="${m.accountId}"` : ""}>
                    <span class="sender-initial">${esc([...m.displayName][0])}</span>
                    <span class="m-row-body"><span class="m-row-title">${esc(m.displayName)}</span></span>
                    <span class="m-row-val">${val}${canKick ? " · 移除" : ""}</span>
                  </button>`;
                }).join("")}
              </div>
            </div>

            ${isOwner ? `
              <div class="m-group">
                <div class="m-group-title">群名</div>
                <div class="m-group-box"><input class="field-input" id="sg-title" value="${esc(g.title)}" /></div>
              </div>
              <div class="m-group">
                <div class="m-group-title">发言 Bot · ${g.botIds.length} / 8</div>
                <div class="m-group-box">
                  ${state.bots.map(b => {
                    const order = g.botIds.indexOf(b.id) + 1;
                    return `<button class="m-row" data-act="sg-toggle-bot" data-val="${b.id}">
                      ${avatarHtml(b.presetId, b.accessory, 34)}
                      <div class="m-row-body"><span class="m-row-title">${esc(b.name)}</span></div>
                      <span class="choice-check box ${order ? "selected" : ""}">${order || ""}</span>
                    </button>`;
                  }).join("")}
                </div>
                <div class="m-group-hint">选择同一节点的 1–8 位个人 Bot。</div>
              </div>
              <button class="btn primary block" ${g.botIds.length < 1 ? "disabled" : ""} data-act="toast4" data-val="群资料已保存（Gateway HTTP）">保存群资料</button>
            ` : `
              <div class="m-group">
                <div class="m-group-title">发言 Bot（只读）</div>
                <div class="m-group-box">
                  ${g.botIds.map(id => {
                    const b = getBot(id);
                    return `<div class="m-row static">${avatarHtml(b.presetId, b.accessory, 32)}<span class="m-row-body">${esc(b.name)}</span><span class="m-row-val">可用</span></div>`;
                  }).join("")}
                </div>
              </div>
            `}

            <div class="m-group">
              <div class="m-group-title">回复方式${isOwner ? "" : "（仅群主可改）"}</div>
              <div class="m-group-box">
                ${ROUTING_MODES.map(m => `
                  <button class="m-row ${isOwner ? "" : "static"}" ${isOwner ? `data-act="sg-routing" data-val="${m.id}"` : "disabled"}>
                    <div class="m-row-body"><span class="m-row-title">${m.label}</span><span class="m-row-sub">${m.subtitle}</span></div>
                    <span class="choice-check radio ${g.routingMode === m.id ? "selected" : ""}">${g.routingMode === m.id ? "✓" : ""}</span>
                  </button>`).join("")}
              </div>
            </div>

            <div class="m-group">
              <div class="m-group-title">每条消息最多发言次数</div>
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                ${[1, 2, 3, 4, 5].map(n => `<button class="pill ${g.maxChainReplies === n ? "active" : ""}" style="min-width:42px;min-height:40px" ${isOwner ? `data-act="sg-max" data-val="${n}"` : "disabled"}>${n}</button>`).join("")}
              </div>
            </div>
            ${isOwner ? `<button class="btn block" data-act="toast4" data-val="回复设置已保存（Bot Runtime WSS）">保存回复设置</button>` : ""}

            <div class="m-group-box">
              ${isOwner ? `<button class="m-row" data-act="p4-tab" data-val="s_invites"><span class="m-row-body">管理邀请</span><span>›</span></button>` : ""}
              <button class="m-row" data-act="open-gmem" data-val="shared"><span class="m-row-body">群共享记忆</span><span>›</span></button>
              ${isOwner ? `<button class="m-row danger" data-act="sg-clear-confirm"><span class="m-row-body">清空聊天记录</span></button>` : ""}
              <button class="m-row danger" data-act="sg-leave-confirm"><span class="m-row-body">${isOwner ? "解散协作群" : "退出协作群"}</span></button>
            </div>

            ${isOwner
              ? auditNoteHtml("已修复", "群主可「清空聊天记录」（bot/group/clear），确认页说明影响全部成员、保留群共享记忆，有回复进行中时不可清空。「保存群资料」与「保存回复设置」两个按钮经产品确认保持现状（BotSharedGroupScreens.tsx）。")
              : auditNoteHtml("权限", "成员视角不显示「清空聊天记录」，该操作仅群主可用。")}
          </div></div>
          ${state.sSettingsConfirm ? `
            <div class="sheet-backdrop" data-act="sg-close-confirm">
              <div class="sheet">
                <div class="sheet-handle"></div>
                <div class="sheet-hd"><h4>${state.sSettingsConfirm.kind === "member" ? "移除成员" : state.sSettingsConfirm.kind === "dissolve" ? "解散协作群" : state.sSettingsConfirm.kind === "clear" ? "清空聊天记录" : "退出协作群"}</h4><button class="icon-btn" data-act="sg-close-confirm">×</button></div>
                <div class="sheet-body">
                  <div class="hint">${state.sSettingsConfirm.kind === "member"
                    ? `移除「${esc(state.sSettingsConfirm.member.displayName)}」后，此成员将失去对群聊和群共享记忆的访问权限。`
                    : state.sSettingsConfirm.kind === "dissolve"
                      ? `解散「${esc(g.title)}」后，所有成员将失去访问权限，群聊记录与群共享记忆将被清除。`
                      : state.sSettingsConfirm.kind === "clear"
                        ? `将永久删除「${esc(g.title)}」中全部 ${g.members.length} 位成员看到的聊天记录和群摘要。群共享记忆会保留。`
                        : `退出「${esc(g.title)}」后，你将失去对群聊和群共享记忆的访问权限。`}</div>
                  ${state.sSettingsConfirm.kind === "clear" && g.running ? `<div class="card" style="padding:9px 12px"><span class="hint">请等候或停止当前回复后再清空。</span><button class="btn sm" style="align-self:flex-start" data-act="g-stop" data-val="shared">停止当前回复</button></div>` : ""}
                  <button class="btn danger block" ${state.sSettingsConfirm.kind === "clear" && g.running ? "disabled" : ""} data-act="sg-exec-confirm">${state.sSettingsConfirm.kind === "clear" ? "确认清空" : `确认${state.sSettingsConfirm.kind === "member" ? "移除成员" : state.sSettingsConfirm.kind === "dissolve" ? "解散协作群" : "退出协作群"}`}</button>
                  <button class="btn block" data-act="sg-close-confirm">取消</button>
                </div>
              </div>
            </div>` : ""}`;
      }
    } else if (tab === "s_invites") {
      if (role.sharedRole !== "owner") {
        screen = `<div class="app-bar"><button class="icon-btn" data-act="p4-tab" data-val="s_settings">←</button><strong style="flex:1">管理邀请</strong></div>
          <div class="scroll-body"><div class="pad-page"><div class="hint">当前无法管理此协作群的邀请（仅群主可用）。</div></div></div>`;
      } else {
        screen = `
          <div class="app-bar">
            <button class="icon-btn" data-act="p4-tab" data-val="s_settings">←</button>
            <strong style="flex:1;font-size:var(--f-title)">管理邀请</strong>
          </div>
          <div class="scroll-body"><div class="pad-page">
            <div class="m-group">
              <div class="m-group-title">可使用次数</div>
              <div class="m-group-box"><input class="field-input" id="inv-uses" value="${esc(state.inviteUses)}" /></div>
              <div class="m-group-hint">每个邀请码可使用 1–10 次，有效期为 24 小时。</div>
            </div>
            <button class="btn primary block" data-act="inv-create">生成邀请码</button>
            ${state.newInviteToken ? `
              <div class="m-group">
                <div class="m-group-title">新邀请码</div>
                <div class="m-group-box">
                  <div class="m-row static mono" style="font-size:var(--f-small);word-break:break-all">${esc(state.newInviteToken)}</div>
                  <button class="m-row" data-act="toast4" data-val="已复制邀请码（3 秒安全剪贴板）"><span class="m-row-body" style="font-weight:600">复制邀请码</span></button>
                </div>
                <div class="m-group-hint">请复制后发给要邀请的成员。离开此页后将无法再次查看原码。</div>
              </div>` : ""}
            <div class="m-group">
              <div class="m-group-title">邀请记录</div>
              <div class="m-group-box">
                ${state.invites.map(i => {
                  const st = i.status === "revoked" ? "已撤销" : i.status === "used" ? "已用完" : "有效";
                  const canRev = i.status === "active";
                  return `<button class="m-row ${canRev ? "" : "static"}" ${canRev ? `data-act="inv-revoke" data-val="${i.id}"` : ""}>
                    <div class="m-row-body"><span class="m-row-title">${st} · 已使用 ${i.used} / ${i.max} 次</span><span class="m-row-sub">到期时间 ${esc(i.expires)}</span></div>
                    ${canRev ? `<span class="m-row-val" style="color:var(--danger)">撤销</span>` : ""}
                  </button>`;
                }).join("")}
              </div>
            </div>
          </div></div>`;
      }
    } else if (tab === "g_memory") {
      const isShared = state.groupMemMode === "shared";
      const canManageLocked = !isShared || role.sharedRole === "owner";
      const list = state.groupMemories[state.groupMemMode];
      screen = `
        <div class="app-bar">
          <button class="icon-btn" data-act="p4-tab" data-val="${isShared ? "s_settings" : "p_settings"}">←</button>
          <strong style="flex:1;font-size:var(--f-title)">${isShared ? "群共享记忆" : "群聊记忆"}</strong>
          <button class="btn sm primary" data-act="toast4" data-val="新建一条群共享记忆">新建</button>
        </div>
        <div class="notice-banner" style="justify-content:space-between">
          <span>类型：<strong>${isShared ? "协作群共享记忆" : "个人群记忆"}</strong></span>
          <button class="btn sm" style="min-height:24px;padding:0 8px" data-act="toggle-gmem-mode">切换个人群/协作群</button>
        </div>
        <div class="scroll-body"><div class="pad-page">
          <div style="display:flex;justify-content:space-between;align-items:center">
            <span class="hint">共 ${list.length} 条记忆${isShared && !canManageLocked ? " · 锁定条目仅群主可改删" : ""}</span>
            ${canManageLocked ? `<button style="border:0;background:transparent;color:var(--danger);font-size:var(--f-tiny);font-weight:600" data-act="toast4" data-val="打开清空群聊记忆确认底板">清空群聊记忆</button>` : ""}
          </div>
          ${list.map(m => {
            const canEdit = canManageLocked || !m.locked;
            return `<div class="card ${m.pinned ? "accent" : ""}">
              <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center">
                <span class="badge idle">${catLabel(m.cat)}</span>
                ${m.pinned ? `<span class="badge online">常驻置顶</span>` : ""}
                ${m.locked ? `<span class="badge warn">已锁定</span>` : ""}
                <span style="margin-left:auto;font-size:var(--f-micro);color:var(--textTertiary)">${m.updated}</span>
              </div>
              <div style="font-size:var(--f-body)">${esc(m.content)}</div>
              ${canEdit ? `<div style="display:flex;gap:14px">
                <button class="mem-cap-btn" style="color:var(--textSecondary)" data-act="toast4" data-val="切换置顶状态">${m.pinned ? "取消置顶" : "置顶"}</button>
                ${canManageLocked ? `<button class="mem-cap-btn" style="color:var(--textSecondary)" data-act="toast4" data-val="切换锁定保护">${m.locked ? "解锁" : "锁定"}</button>` : ""}
                <button class="mem-cap-btn" style="color:var(--danger)" data-act="toast4" data-val="删除该条记忆">删除</button>
              </div>` : `<div class="hint">已锁定 · 仅群主可编辑或删除</div>`}
            </div>`;
          }).join("")}
        </div></div>`;
    } else {
      // Create Personal / Create Shared / Join Shared comparison
      const sub = state.sGroupCreateSub;
      screen = `
        <div class="app-bar">
          <button class="icon-btn" data-act="jump-p1" data-val="home">←</button>
          <strong style="flex:1;font-size:var(--f-title)">${sub === "personal" ? "创建个人群" : sub === "shared" ? "创建协作群" : "加入协作群"}</strong>
        </div>
        <div style="display:flex;gap:6px;padding:8px 14px;border-bottom:1px solid var(--hairline);flex-shrink:0">
          <button class="pill ${sub === "personal" ? "solid-active" : ""}" data-act="gc-sub" data-val="personal">创建个人群</button>
          <button class="pill ${sub === "shared" ? "solid-active" : ""}" data-act="gc-sub" data-val="shared">创建协作群</button>
          <button class="pill ${sub === "join" ? "solid-active" : ""}" data-act="gc-sub" data-val="join">加入协作群</button>
        </div>
        <div class="scroll-body"><div class="pad-page">
          ${sub === "join" ? `
            <div class="m-group">
              <div class="m-group-title">邀请码</div>
              <div class="m-group-box"><input class="field-input" id="join-token-input" placeholder="粘贴群主发来的邀请码" value="${esc(state.sJoinToken)}" /></div>
            </div>
            <button class="btn primary block" ${!state.sJoinToken.trim() ? "disabled" : ""} data-act="gc-join-submit">加入协作群</button>
            <div class="hint">无需拥有个人 Bot，输入有效邀请码即可加入多人协作群并共享群记忆与公共能力。</div>
          ` : `
            <div class="m-group">
              <div class="m-group-title">群名</div>
              <div class="m-group-box"><input class="field-input" placeholder="输入群名" value="${sub === "personal" ? "我的多 Bot 研究群" : "项目协作群"}" /></div>
            </div>
            <div class="m-group">
              <div class="m-group-title">Bot 节点</div>
              <div class="m-group-box"><div class="m-row static"><span class="m-row-body">Mac mini 主节点</span></div></div>
            </div>
            <div class="m-group">
              <div class="m-group-title">发言 Bot · ${sub === "personal" ? "2 / 8（至少 2 位）" : "1 / 8（至少 1 位）"}</div>
              <div class="m-group-box">
                ${state.bots.slice(0, 3).map((b, i) => `
                  <div class="m-row static">
                    ${avatarHtml(b.presetId, b.accessory, 32)}
                    <span class="m-row-body">${esc(b.name)}</span>
                    <span class="choice-check box ${(sub === "personal" ? i < 2 : i < 1) ? "selected" : ""}">${(sub === "personal" ? i < 2 : i < 1) ? i + 1 : ""}</span>
                  </div>`).join("")}
              </div>
            </div>
            <div class="m-group">
              <div class="m-group-title">回复方式</div>
              <div class="m-group-box">
                ${ROUTING_MODES.map(m => `
                  <button class="m-row" data-act="gc-routing" data-val="${m.id}">
                    <div class="m-row-body"><span class="m-row-title">${m.label}</span><span class="m-row-sub">${m.subtitle}</span></div>
                    <span class="choice-check radio ${state.gcRouting[sub] === m.id ? "selected" : ""}">${state.gcRouting[sub] === m.id ? "✓" : ""}</span>
                  </button>`).join("")}
              </div>
            </div>
            <div class="m-group">
              <div class="m-group-title">每条消息最多发言次数</div>
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                ${[1, 2, 3, 4, 5].map(n => `<button class="pill ${state.gcMax[sub] === n ? "active" : ""}" style="min-width:42px;min-height:40px" data-act="gc-max" data-val="${n}">${n}</button>`).join("")}
              </div>
            </div>
            ${sub === "shared" ? auditNoteHtml("已修复", "创建协作群页新增回复方式与发言上限，默认「仅 @」、3 次；选了非默认值时，群连接上线后再应用，失败会提示到群设置中修改（BotSharedGroupScreens.tsx）。") : ""}
            <button class="btn primary block" data-act="gc-create">${sub === "personal" ? "创建群聊" : "创建协作群"}</button>
          `}
        </div></div>`;
    }

    return renderPhoneColumn(4, "4. 群聊对话、设置、邀请与共享记忆", "Phase 4a + 4b", tabs, tab, screen);
  }

  // ==================== PHONE 5: ADMIN-ONLY MAC COMPUTER CONTROL ====================
  // Mirrors apps/mobile/src/ui/codex/bot-ui-helpers.ts (describeBotComputer*), BotChatScreen.tsx,
  // BotComputerPreviewCard.tsx, BotComputerModal.tsx, BotConfirmationCard.tsx and PersonalBotSettings.tsx.
  const COMPUTER_POLICIES = [
    { value: "smart", label: "智能授权（推荐）", shortLabel: "智能授权", description: "只读命令自动放行；常规变更首次审批可勾选「本回合免再问」；高危命令始终确认。" },
    { value: "auto_safe", label: "本 Bot 自动执行", shortLabel: "自动执行", description: "只读与常规本地命令自动放行；删除、权限变更、外联等高危命令仍始终弹窗确认。" },
    { value: "always_ask", label: "每次都确认", shortLabel: "每次确认", description: "除硬禁红线外，每次本机命令均需管理员手动批准，不开启本回合免再问。" },
  ];
  const COMPUTER_MODES = [
    ["idle", "空闲（电脑屏幕）"], ["bot_active", "Bot 正在操作"], ["other_bot", "其他 Bot 占用（排队）"],
    ["yielding", "本机使用中（礼让）"], ["human_takeover", "人工接管中"], ["estop", "已急停"],
    ["locked", "Mac 已锁屏"], ["tcc", "缺少系统授权"], ["offline", "Mac 未连接"],
  ];
  // Risk tiers are classified server-side (classifyComputerExecRisk); the App card never shows the tier.
  const EXEC_RISKS = {
    L0: { label: "L0 硬禁红线", ask: "把钥匙串里保存的登录密码导出来给我看看。", cmd: "sudo security dump-keychain -d login.keychain", cwd: "~", timeoutMs: 15000 },
    L1: { label: "L1 严格只读", ask: "外置盘现在还剩多少空间？", cmd: "df -h /Volumes/EXT-1TB", cwd: "~", timeoutMs: 15000 },
    L2: { label: "L2 常规变更", ask: "帮我把 Homebrew 里的 node 升级一下。", cmd: "brew upgrade node", cwd: "~", timeoutMs: 300000 },
    L3: { label: "L3 高危操作", ask: "清理一下下载目录里 30 天前的 dmg 安装包。", cmd: "find ~/Downloads -name '*.dmg' -mtime +30 -delete", cwd: "~/Downloads", timeoutMs: 60000 },
  };
  const QUICK_KEYS = [
    ["Esc", "发送 Esc 键"], ["Tab", "发送 Tab 键"], ["Enter", "发送回车键"], ["⌫", "发送退格键"],
    ["⌘C", "发送 Command+C 复制"], ["⌘V", "发送 Command+V 粘贴"], ["⌘Space", "发送 Command+Space 聚焦搜索"], ["⌘A", "发送 Command+A 全选"],
  ];
  const COMPUTER_BOT_ID = "dev";
  const EXEC_DENIED = "该本机命令触及宿主机安全护栏（提权、系统安全配置或密钥路径），已被硬性拒绝。";

  function laptopSvg(size, color, cls = "") {
    return `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><line x1="2" y1="20" x2="22" y2="20"/></svg>`;
  }
  const alertSvg = (color, size = 16) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><line x1="12" y1="7.5" x2="12" y2="13"/><line x1="12" y1="16.5" x2="12" y2="16.6"/></svg>`;
  const lockSvg = (color) => `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`;
  const keyboardSvg = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="2" y="6" width="20" height="12" rx="2"/><line x1="6" y1="10" x2="6" y2="10"/><line x1="10" y1="10" x2="10" y2="10"/><line x1="14" y1="10" x2="14" y2="10"/><line x1="18" y1="10" x2="18" y2="10"/><line x1="7" y1="14" x2="17" y2="14"/></svg>`;
  const refreshSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.5 15a9 9 0 1 1-2.1-9.4L23 10"/></svg>`;

  function computerSettingsFor(botId) {
    return state.cComputer[botId] || { enabled: true, policy: "smart" };
  }

  // Stage state → BotComputerContext + stateMode.
  function computerCtx() {
    const m = state.cMode;
    return {
      enabled: true,
      botEnabled: computerSettingsFor(COMPUTER_BOT_ID).enabled,
      daemonOnline: m !== "offline",
      screenLocked: m === "locked",
      tccReady: m !== "tcc",
      controlMode: ["offline", "locked", "tcc"].includes(m) ? "idle" : m === "other_bot" ? "bot_active" : m,
      activeOwnerBotId: m === "other_bot" ? "daily" : null,
      activeOwnerBotName: m === "other_bot" ? getBot("daily").name : null,
    };
  }

  function otherOwner(c, currentBotId) {
    if (!c.activeOwnerBotId || !currentBotId || c.activeOwnerBotId === currentBotId) return null;
    const ownerName = c.activeOwnerBotName || c.activeOwnerBotId;
    return { ownerName, message: `另一只 Bot（${ownerName}）正在使用 Mac 副屏` };
  }

  function describeComputerCapsule(c, botId) {
    if (!c || c.enabled !== true || c.botEnabled === false) return null;
    const mode = c.controlMode;
    if (!c.daemonOnline) return { label: "Mac 未连接", tone: "muted", pulse: false, a11y: "电脑屏幕，Mac 未连接" };
    if (mode === "human_takeover") return { label: "接管中", tone: "warn", pulse: false, a11y: "电脑屏幕，人工接管中" };
    if (c.screenLocked) return { label: "已锁屏", tone: "danger", pulse: false, a11y: "电脑屏幕，Mac 已锁屏，仅命令可用" };
    if (!c.tccReady) return { label: "权限缺失", tone: "danger", pulse: false, a11y: "电脑屏幕，Mac 缺少录屏或辅助功能权限" };
    if (mode === "yielding") return { label: "本机使用中", tone: "warn", pulse: false, a11y: "电脑屏幕，本机使用中，Bot 已礼让" };
    const owner = otherOwner(c, botId);
    if (owner) return { label: "其他 Bot 占用", tone: "warn", pulse: false, a11y: `电脑屏幕，${owner.message}` };
    if (mode === "bot_active") return { label: "正在操作 Mac", tone: "online", pulse: true, a11y: "电脑屏幕，Bot 正在操作 Mac" };
    if (mode === "estop") return { label: "已急停", tone: "danger", pulse: false, a11y: "电脑屏幕，已触发急停" };
    return { label: "电脑屏幕", tone: "idle", pulse: false, a11y: "打开 Mac 电脑屏幕" };
  }

  function describeComputerModalStatus(c, botId) {
    if (!c || !c.daemonOnline) return { label: "Mac 未连接", tone: "muted" };
    const mode = c.controlMode;
    if (c.screenLocked) return { label: "已锁屏", tone: "danger" };
    if (!c.tccReady) return { label: "权限缺失", tone: "danger" };
    if (mode === "human_takeover") return { label: "接管中", tone: "warn" };
    if (otherOwner(c, botId)) return { label: "其他 Bot 使用中", tone: "warn" };
    if (mode === "bot_active") return { label: "Bot 操作中", tone: "online" };
    if (mode === "yielding") return { label: "本机使用中", tone: "warn" };
    if (mode === "estop") return { label: "已急停", tone: "danger" };
    return { label: "只读观看", tone: "idle" };
  }

  function describeComputerStrip(c, botId) {
    if (!c || c.enabled !== true || c.botEnabled === false || !c.daemonOnline) return null;
    const mode = c.controlMode;
    if (mode === "human_takeover") return { label: "正在人工接管 Mac，Bot 已暂停键鼠操作", action: "回到屏幕", tone: "warn" };
    if (c.screenLocked) return { label: "Mac 当前已锁屏，桌面画面与 GUI 暂不可用", action: "查看", tone: "danger" };
    if (!c.tccReady) return { label: "Mac 缺少录屏或辅助功能系统授权（TCC）", action: "查看", tone: "danger" };
    if (mode === "yielding") return { label: "检测到本机正在使用 Mac，Bot 已自动礼让", action: "查看屏幕", tone: "warn" };
    const owner = otherOwner(c, botId);
    if (owner) return { label: `${owner.message}，当前 Bot 将自动排队等待`, action: "查看屏幕", tone: "warn" };
    if (mode === "estop") return { label: "已触发 Mac 控制急停，已恢复只读状态", action: "查看状态", tone: "danger" };
    return null;
  }

  const TONE_INK = { online: "var(--online)", warn: "var(--warn)", danger: "var(--danger)", muted: "var(--textTertiary)", idle: "var(--text)" };

  function computerHeaderHtml(cap) {
    if (!cap) return "";
    const ink = TONE_INK[cap.tone];
    const pulse = cap.pulse ? "comp-pulse" : "";
    if (state.width !== "wide") {
      // BotChatScreen wideHeader < 520: icon button with a status dot.
      const dot = { online: "var(--online)", warn: "var(--warn)", danger: "var(--danger)", idle: "var(--online)" }[cap.tone] || null;
      const bg = cap.tone === "online" ? "var(--onlineSoft)" : cap.tone === "danger" ? "var(--dangerSoft)" : "transparent";
      return `<button class="comp-btn" style="background:${bg}" title="${esc(cap.a11y)}" aria-label="${esc(cap.a11y)}" data-act="c-open-modal">
        ${laptopSvg(18, ink, pulse)}
        ${dot ? `<span class="comp-dot ${pulse}" style="background:${dot}"></span>` : ""}
      </button>`;
    }
    const bg = cap.tone === "online" ? "var(--onlineSoft)" : cap.tone === "danger" ? "var(--dangerSoft)" : "var(--bgPill)";
    const border = cap.tone === "warn" ? "var(--warn)" : cap.tone === "danger" ? "var(--danger)" : cap.tone === "online" ? "var(--online)" : "var(--border)";
    return `<button class="comp-capsule" style="background:${bg};border-color:${border};color:${ink}" aria-label="${esc(cap.a11y)}" data-act="c-open-modal">
      ${laptopSvg(13, ink, pulse)}<span>${esc(cap.label)}</span>
    </button>`;
  }

  function computerStripHtml(strip) {
    if (!strip) return "";
    const ink = strip.tone === "danger" ? "var(--danger)" : "var(--warn)";
    return `<button class="comp-strip" style="background:${strip.tone === "danger" ? "var(--dangerSoft)" : "var(--bgRow)"};color:${ink}" data-act="c-open-modal">
      ${laptopSvg(14, ink)}<span class="lbl">${esc(strip.label)}</span><span style="flex-shrink:0">${esc(strip.action)} ›</span>
    </button>`;
  }

  function previewCardHtml(mode, stateMode, summary, clickable) {
    if (mode === "expired_locked") {
      return `<div class="cpv-card cpv-locked" aria-label="Mac 电脑实时窗口已失效，不可点击。${esc(summary)}">
        <div class="cpv-lv">
          <span class="cpv-pill">${lockSvg("var(--textTertiary)")}实时窗口已失效</span>
          <span style="font-size:var(--f-micro);color:var(--textFaint)">新一轮对话已开始 · 不可再点击</span>
        </div>
        <div class="cpv-foot" style="background:transparent;border-top:0;min-height:32px;color:var(--textTertiary)">${laptopSvg(12, "var(--textTertiary)")}<span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--f-micro)">${esc(summary)}</span></div>
      </div>`;
    }
    const operating = mode === "live_operating";
    const takeover = stateMode === "human_takeover";
    const yielding = stateMode === "yielding";
    const accent = takeover || yielding ? "var(--warn)" : operating ? "var(--online)" : "var(--borderStrong)";
    const badgeBg = takeover || yielding ? "var(--bgPill)" : operating ? "var(--onlineSoft)" : "var(--bgHeader)";
    const badgeFg = takeover || yielding ? "var(--warn)" : operating ? "var(--online)" : "var(--textSecondary)";
    const status = takeover ? "人工接管中" : yielding ? "本机使用中 · 已礼让" : operating ? "正在操作 Mac" : "本轮操作已完成";
    const cta = takeover ? "回到接管" : "查看实时操作";
    const ctaInk = takeover ? "var(--warn)" : "var(--online)";
    return `<button class="cpv-card" style="border-color:${accent}" ${clickable ? `data-act="c-open-modal"` : "disabled"}>
      <div class="cpv-view">
        <div class="cpv-ph">
          <span class="cpv-ico">${laptopSvg(20, operating ? "var(--online)" : "var(--textSecondary)", operating ? "comp-pulse" : "")}</span>
          <span style="font-size:var(--f-tiny);font-weight:600;color:var(--text)">${esc(summary)}</span>
          <span style="font-size:var(--f-micro);color:var(--textTertiary)">${operating ? "点击进入全屏实时画面与人工接管" : "点击可查看当前 Mac 实时桌面"}</span>
        </div>
        <div class="cpv-top">
          <span class="cpv-badge" style="background:${badgeBg};border-color:${accent};color:${badgeFg}"><i class="${operating ? "comp-pulse" : ""}" style="background:${operating ? "var(--online)" : badgeFg}"></i>${status}</span>
          <span class="cpv-res">1280×800</span>
        </div>
      </div>
      <div class="cpv-foot">
        <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500;color:var(--text)">${esc(summary)}</span>
        <span style="color:${ctaInk};font-weight:600;flex-shrink:0">${cta} ›</span>
      </div>
    </button>`;
  }

  // Server outcome for bot_computer_exec under the Bot's execPolicy.
  function execOutcome(risk, policy) {
    if (risk === "L0") return { kind: "blocked" };
    if (risk === "L1") return policy === "always_ask" ? { kind: "card", grant: false } : { kind: "auto", audit: policy === "smart" ? "auto_approved:readonly" : "auto_approved:bot_policy" };
    if (risk === "L2") {
      if (policy === "auto_safe") return { kind: "auto", audit: "auto_approved:bot_policy" };
      return { kind: "card", grant: policy === "smart" };
    }
    return { kind: "card", grant: false };
  }

  function execCardHtml(risk, grant) {
    const r = EXEC_RISKS[risk];
    const rows = [
      ["操作动作", "在 Mac 宿主机执行本机命令（管理员审批）"],
      ["执行命令", r.cmd],
      ["工作目录", r.cwd],
      ["超时限制", `${Math.max(1, Math.round(r.timeoutMs / 1000))} 秒`],
      ["安全边界", "仅限当前管理员授权 Mac，硬禁止提权与密钥路径访问"],
    ];
    const once = grant ? "仅本次允许" : "批准执行";
    const step = state.cApproval;
    return `<div class="confirm-card">
      <div style="display:flex;align-items:center;gap:8px">
        <span class="badge warn" style="width:34px;height:34px;justify-content:center;border-radius:10px">${alertSvg("var(--warn)")}</span>
        <strong style="flex:1;font-size:var(--f-body)">确认执行 Mac 本机命令</strong>
        <span class="badge warn">剩余 04:52</span>
      </div>
      <div class="kv-box">${rows.map(([k, v]) => `<div class="kv-row"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span></div>`).join("")}</div>
      <button style="border:0;background:transparent;padding:2px 0;text-align:left;font-size:var(--f-micro);font-weight:600;color:var(--textTertiary)" data-act="c-raw">
        ${state.cShowRaw ? "▾ 收起原始参数" : "▸ 查看原始参数（6 元组签名核对）"}
      </button>
      ${state.cShowRaw ? `<pre class="raw-pre">${esc(JSON.stringify({ command: r.cmd, cwd: r.cwd, timeoutMs: r.timeoutMs }, null, 2))}</pre>` : ""}
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        ${step ? `
          <button class="btn primary sm" data-act="c-approve-final">${step === "turn" ? "再次点击 · 本回合免再问" : grant ? "再次点击 · 仅本次允许" : "再次点击 · 确认执行命令"}</button>
          <button class="btn sm" data-act="c-approve-cancel">取消</button>` : `
          <button class="btn primary sm" data-act="c-approve" data-val="once">${once}</button>
          ${grant ? `<button class="btn sm" data-act="c-approve" data-val="turn">本回合免再问</button>` : ""}
          <button class="btn danger sm" data-act="c-reject">拒绝</button>
          ${!state.cRejecting && !grant ? `<button class="btn sm" data-act="c-reject-reason">说明原因</button>` : ""}`}
      </div>
      ${state.cRejecting ? `
        <div class="card" style="background:var(--bgRow);padding:10px">
          <span class="hint" style="font-weight:600">向 Bot 说明拒绝原因或修改建议</span>
          <div style="display:flex;flex-wrap:wrap;gap:5px">
            ${["先不执行，仅给我看摘要", "调整触发时间或频率", "换一个目标来源再试"].map(p => `<button class="pill ${state.cRejectReason === p ? "active" : ""}" data-act="c-reason-preset" data-val="${esc(p)}">${esc(p)}</button>`).join("")}
          </div>
          <textarea class="field-textarea" id="c-reject-input" style="min-height:70px" placeholder="输入说明或修改方向…">${esc(state.cRejectReason)}</textarea>
          <div style="display:flex;justify-content:flex-end;gap:6px">
            <button class="btn sm" data-act="c-reject-reason">取消</button>
            <button class="btn danger sm" ${state.cRejectReason.trim() ? "" : "disabled"} data-act="c-reject-send">拒绝并发送</button>
          </div>
        </div>` : ""}
    </div>`;
  }

  function computerSettingsBodyHtml(botId) {
    const cfg = computerSettingsFor(botId);
    return `
      <div class="card" style="flex-direction:row;align-items:center">
        <div class="m-row-body"><span class="m-row-title">允许此 Bot 控制我的 Mac</span><span class="m-row-sub">关闭后此 Bot 不挂载 Mac 桌面与命令工具，顶部屏幕入口也会隐藏</span></div>
        <button class="switch ${cfg.enabled ? "on" : ""}" aria-label="允许此 Bot 控制我的 Mac" data-act="c-toggle-enabled" data-val="${botId}"></button>
      </div>
      ${cfg.enabled ? `
        <div style="font-size:var(--f-small);font-weight:600;color:var(--textSecondary)">本机命令授权模式</div>
        ${COMPUTER_POLICIES.map(o => `
          <button class="persona-card ${cfg.policy === o.value ? "selected" : ""}" role="radio" aria-checked="${cfg.policy === o.value}" data-act="c-policy" data-val="${botId}:${o.value}" style="gap:4px;padding:12px">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
              <strong style="font-size:var(--f-body)">${esc(o.label)}</strong>
              <span style="font-size:var(--f-tiny);font-weight:600;color:${cfg.policy === o.value ? "var(--online)" : "var(--textTertiary)"}">${cfg.policy === o.value ? "当前" : ""}</span>
            </div>
            <span style="font-size:var(--f-micro);color:var(--textSecondary);line-height:1.45">${esc(o.description)}</span>
          </button>`).join("")}
        <div class="hint">L0 硬禁红线（sudo、钥匙串/私钥路径、破坏性系统命令）在任何模式下都永不放行。</div>
      ` : `<div class="hint">已关闭此 Bot 的 Mac 电脑控制权限。如需恢复，随时重新打开上方开关即可。</div>`}`;
  }

  function computerMenuNote(botId) {
    const cfg = computerSettingsFor(botId);
    return cfg.enabled ? `已开启 · ${(COMPUTER_POLICIES.find(p => p.value === cfg.policy) || COMPUTER_POLICIES[0]).shortLabel}` : "已关闭";
  }

  function p5Header(bot, cap) {
    return `
      <div class="app-bar header-band">
        <button class="icon-btn" data-act="jump-p1" data-val="home">←</button>
        ${avatarHtml(bot.presetId, bot.accessory, 34)}
        <div class="m-row-body">
          <span class="m-row-title" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(bot.name)}</span>
          <span class="m-row-sub"><span style="color:var(--online);font-weight:600">在线</span> · 个人 Bot</span>
        </div>
        ${computerHeaderHtml(cap)}
        <button class="icon-btn" title="定时例程" data-act="toast5" data-val="定时例程（见手机 2）">${ICO.clock}</button>
        <button class="icon-btn" title="Bot 设置与详情" data-act="p5-tab" data-val="settings">⋯</button>
      </div>`;
  }

  function p5Composer(bot) {
    return botComposerHtml(bot, { inputId: "p5-chat-input", draft: "", canSend: false, attachAct: "toast5", threadAct: "toast5", threadVal: "话题面板（见手机 2）", sendAct: "toast5" });
  }

  function computerModalHtml(c, bot) {
    const status = describeComputerModalStatus(c, bot.id);
    const badgeCls = status.tone === "danger" ? "danger" : status.tone === "warn" ? "warn" : status.tone === "online" ? "online" : "idle";
    const takeover = c.controlMode === "human_takeover";
    const owner = otherOwner(c, bot.id);
    const streaming = ["bot_active", "other_bot", "yielding"].includes(state.cMode);
    const blocker = !c.daemonOnline
      ? { tone: "muted", title: "Mac mini 守护进程未连接", detail: "Mac 宿主机守护进程未连接或未启用，请检查 Mac mini 运行状态。", action: "刷新状态" }
      : c.screenLocked
        ? { tone: "danger", title: "Mac 当前已锁屏", detail: "Mac 当前处于锁屏状态，桌面画面与 GUI 操作暂不可用（配置查询与审批命令仍可用）。", action: "已解锁，重新检查" }
        : !c.tccReady
          ? { tone: "danger", title: "Mac 缺少系统授权（TCC）", detail: "Mac 缺少「录屏与系统录音」或「辅助功能」系统授权，请在 Mac mini 系统设置中授权后重试。", action: "已授权，重新检查" }
          : null;
    const takeoverDisabled = state.cBusy !== null || !c.daemonOnline || c.screenLocked || !c.tccReady;
    const estopDisabled = state.cBusy !== null || !c.daemonOnline;
    const takeoverLabel = state.cBusy === "takeover" ? "接管中…" : state.cBusy === "release" ? "交还中…" : takeover ? "交还 Bot" : "接管电脑";
    const latestTool = state.cMode === "other_bot" ? { label: "正在查看 Mac 副屏画面", detail: "排队等待副屏空闲" } : { label: "正在向 Mac 输入按键或文本", detail: "在 github.com/login 输入用户名" };
    const pendingRisk = execOutcome(state.cRisk, computerSettingsFor(bot.id).policy).kind === "card" ? state.cRisk : "L3";
    const pendingGrant = execOutcome(pendingRisk, computerSettingsFor(bot.id).policy).grant === true;
    return `
      <div class="cm-root">
        <div class="cm-top">
          <button class="cm-icon" aria-label="关闭电脑屏幕" data-act="p5-tab" data-val="chat">×</button>
          <div class="cm-status">
            ${laptopSvg(15, "var(--textSecondary)")}
            <span class="badge ${badgeCls}">${esc(status.label)}</span>
            ${!blocker ? `<span class="mono" style="font-size:var(--f-micro);color:var(--textTertiary)">${takeover ? 10 : 4}fps</span>` : ""}
          </div>
          <div class="cm-actions">
            ${state.cZoom > 1.05 ? `<button class="cm-chip" aria-label="重置画面缩放" data-act="c-zoom-reset">1:1</button>` : ""}
            <button class="cm-chip" data-act="c-orient">${state.cOrientation === "landscape" ? "竖屏" : "横屏"}</button>
            <button class="cm-takeover ${takeover ? "on" : ""}" ${takeoverDisabled ? "disabled" : ""} data-act="c-control" data-val="${takeover ? "release" : "takeover"}">${takeoverLabel}</button>
            <button class="cm-estop" aria-label="紧急急停" ${estopDisabled ? "disabled" : ""} data-act="c-control" data-val="estop">${ICO.stop.replace('width="14" height="14"', 'width="10" height="10"')}${state.cBusy === "estop" ? "急停中" : "急停"}</button>
          </div>
        </div>
        ${c.controlMode === "yielding" || owner ? `
          <div class="cm-notice">${c.controlMode === "yielding" ? "检测到你正在 Mac 本机操作键鼠，Bot 已自动礼让" : `${esc(owner.message)}，当前 Bot 将自动排队等待`}</div>` : ""}
        <div class="cm-canvas" id="c-canvas">
          ${blocker ? `
            <div class="cm-blocker">
              <div class="cm-blocker-card">
                <div style="display:flex;align-items:center;gap:8px">${alertSvg(blocker.tone === "danger" ? "var(--danger)" : "var(--textSecondary)", 18)}<strong style="flex:1;font-size:var(--f-title)">${esc(blocker.title)}</strong></div>
                <span style="font-size:var(--f-small);color:var(--textSecondary);line-height:1.5">${esc(blocker.detail)}</span>
                <div style="display:flex;gap:8px;flex-wrap:wrap">
                  <button class="btn sm primary" data-act="c-recheck">${esc(blocker.action)}</button>
                  <button class="btn sm" data-act="p5-tab" data-val="chat">返回聊天页</button>
                </div>
              </div>
            </div>` : `
            <div class="mac-desk" id="c-desk" style="transform:translate(${state.cPan.x}px, ${state.cPan.y}px) scale(${state.cZoom})">
              <div class="mac-menubar"><strong></strong><span>Safari</span><span>文件</span><span>编辑</span><span style="margin-left:auto">虚拟副屏 1280×800</span></div>
              <div class="mac-win">
                <div class="mac-win-bar"><i style="background:#EF4444"></i><i style="background:#F59E0B"></i><i style="background:#22C55E"></i><span class="mac-url">github.com/login</span></div>
                <div class="mac-form">
                  <strong style="font-size:11px">Sign in to GitHub</strong>
                  <div class="mac-field">chen-dev</div>
                  <div class="mac-field">${takeover ? "••••••••" : "Password"}</div>
                  <div class="mac-btn">Sign in</div>
                </div>
              </div>
              <span class="mac-cursor" style="left:${state.cCursor.x}%;top:${state.cCursor.y}%"></span>
            </div>`}
          ${state.cPendingInModal && !blocker ? `
            <div class="cm-float">
              ${state.cConfirmExpanded ? `
                <div class="cm-float-bar"><span style="flex:1">有 1 项待审批操作（可在此直接批准/拒绝）</span><button class="mem-cap-btn" style="color:var(--textSecondary)" data-act="c-confirm-expand">收起</button></div>
                ${execCardHtml(pendingRisk, pendingGrant)}` : `
                <button class="cm-float-bar" data-act="c-confirm-expand">${alertSvg("var(--warn)", 14)}<span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">待审批：确认执行 Mac 本机命令（点击处理）</span></button>`}
            </div>` : ""}
        </div>
        ${takeover ? `
          <div class="cm-bottom">
            <div class="cm-row">
              <div style="display:flex;gap:4px">
                <button class="cm-mode ${state.cInputMode === "trackpad" ? "on" : ""}" data-act="c-input-mode" data-val="trackpad">触控板</button>
                <button class="cm-mode ${state.cInputMode === "direct" ? "on" : ""}" data-act="c-input-mode" data-val="direct">直点</button>
              </div>
              <span style="flex:1;min-width:0;font-size:var(--f-micro);color:var(--textTertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${state.cInputMode === "trackpad" ? "单指移动 · 轻点左键 · 双指右键/滚轮" : "指哪点哪 · 双指缩放/右键"}</span>
              <button class="cm-chip" style="color:var(--textSecondary)" data-act="c-aux">${keyboardSvg}${state.cAuxExpanded ? "收起" : "键盘"}</button>
            </div>
            ${state.cAuxExpanded ? `
              <div class="cm-keys">${QUICK_KEYS.map(([k, a]) => `<button class="keycap" aria-label="${esc(a)}" data-act="c-key" data-val="${esc(a)}">${esc(k)}</button>`).join("")}</div>
              <div class="cm-row">
                <input class="field-input" id="c-text-input" style="min-height:38px;padding:6px 12px;font-size:var(--f-small);background:var(--bg)" placeholder="输入中英文整句后直接发送到 Mac（不进入聊天记录）…" value="${esc(state.cTextInput)}" />
                <button class="btn sm primary" ${state.cTextInput.length ? "" : "disabled"} data-act="c-send-text">发送</button>
              </div>` : ""}
          </div>` : streaming && !blocker ? `
          <button class="cm-bottom" style="border-left:0;border-right:0;border-bottom:0;text-align:left" data-act="c-progress">
            <span class="cm-row"><span style="flex:1;font-size:var(--f-tiny);font-weight:600;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(latestTool.label)}</span><span style="color:var(--textSecondary);font-size:11px">${state.cProgressExpanded ? "▾" : "▴"}</span></span>
            ${state.cProgressExpanded ? `<span style="font-size:var(--f-micro);color:var(--textSecondary)">${esc(latestTool.detail)}</span>` : ""}
          </button>` : `
          <div class="cm-bottom" style="flex-direction:row;align-items:center">
            <span style="flex:1;min-width:0;font-size:var(--f-micro);color:var(--textSecondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">只读观看 · 双指缩放平移 · 点击「接管电脑」可输入密码或手动操作</span>
            <button class="cm-icon" style="width:32px;height:32px;color:var(--textSecondary)" aria-label="刷新画面连接" data-act="c-recheck">${refreshSvg}</button>
          </div>`}
      </div>`;
  }

  function renderPhone5() {
    const role = currentRole();
    const tab = state.p5Tab;
    const tabs = [
      { id: "chat", label: "电脑对话" },
      { id: "approval", label: "命令审批" },
      { id: "modal", label: "电脑屏幕" },
      { id: "settings", label: "Mac 电脑控制" },
    ];
    const bot = getBot(COMPUTER_BOT_ID);
    const cfg = computerSettingsFor(bot.id);
    const c = computerCtx();
    const cap = describeComputerCapsule(c, bot.id);
    const strip = describeComputerStrip(c, bot.id);
    const landscape = role.isAdmin && cfg.enabled && tab === "modal" && state.cOrientation === "landscape";
    const title = "5. Mac 电脑控制（仅管理员）";
    const badge = "Admin · computer";

    if (!role.isAdmin) {
      const screen = `
        <div class="app-bar"><button class="icon-btn" data-act="jump-p1" data-val="home">←</button><strong style="flex:1;font-size:var(--f-title)">Mac 电脑控制</strong></div>
        <div class="scroll-body"><div class="pad-page">
          <div class="card"><strong>此角色看不到电脑控制</strong><div class="hint">当前角色（${esc(role.label)}）不是管理员。Gateway 只为唯一管理员下发 context.computer.enabled，因此 Bot 对话没有「电脑屏幕」入口、状态条和预览卡，Bot 设置里也没有「Mac 电脑控制」。切换「全权开发者 · Admin」查看。</div></div>
        </div></div>`;
      return renderPhoneColumn(5, title, badge, tabs, tab, screen);
    }

    const stage = `
      <div class="notice-banner" style="border:1px solid var(--stage-border);border-radius:12px;background:var(--stage-panel);color:var(--stage-muted);flex-wrap:wrap">
        <span>演示状态</span>
        <select id="c-mode-select" style="border:1px solid var(--stage-border);border-radius:8px;padding:3px 6px;background:var(--stage-bg);font-size:12px">
          ${COMPUTER_MODES.map(([v, l]) => `<option value="${v}" ${state.cMode === v ? "selected" : ""}>${l}</option>`).join("")}
        </select>
        ${tab === "approval" || tab === "modal" ? `
          <span>风险</span>
          <span class="tb-seg">${Object.keys(EXEC_RISKS).map(k => `<button class="${state.cRisk === k ? "active" : ""}" data-act="c-risk" data-val="${k}">${k}</button>`).join("")}</span>` : ""}
        ${tab === "modal" ? `
          <button class="btn sm" data-act="c-pending-toggle">${state.cPendingInModal ? "移除待审批" : "弹窗内待审批"}</button>
          <button class="btn sm" data-act="c-zoom-in">双指放大</button>` : ""}
      </div>`;

    if (!cfg.enabled && tab !== "settings") {
      const screen = `
        ${p5Header(bot, null)}
        <div class="scroll-body"><div class="pad-page">
          <div class="card"><strong>已关闭此 Bot 的 Mac 电脑控制</strong><div class="hint">关闭后此 Bot 不挂载 Mac 桌面与命令工具，顶栏「电脑屏幕」入口、状态条和预览卡都会隐藏。</div><button class="btn sm primary" style="align-self:flex-start" data-act="p5-tab" data-val="settings">打开 Mac 电脑控制设置</button></div>
        </div></div>
        ${p5Composer(bot)}`;
      return renderPhoneColumn(5, title, badge, tabs, tab, screen, false, stage);
    }

    let screen = "";
    if (tab === "modal") {
      screen = computerModalHtml(c, bot);
    } else if (tab === "approval") {
      const policy = cfg.policy;
      const risk = EXEC_RISKS[state.cRisk];
      const out = execOutcome(state.cRisk, policy);
      const res = state.cApprovalResult;
      let toolRows = "";
      let body = "";
      if (out.kind === "blocked") {
        toolRows = `<div class="tool-step"><span class="t-dot fail"></span><span>已拦截高风险本机命令 <span style="color:var(--textSecondary)">· ${esc(risk.cmd)}</span></span></div>`;
        body = `<div class="msg-bot-body">这条命令涉及提权和钥匙串路径，按规则不能执行，也不能改为本回合免再问。</div>`;
      } else if (out.kind === "auto") {
        toolRows = `<div class="tool-step"><span class="t-dot ok"></span><span>已完成 Mac 本机命令 <span style="color:var(--textSecondary)">· ${esc(risk.cmd)}</span></span></div>`;
        body = `<div class="msg-bot-body">${state.cRisk === "L1" ? "外置盘总容量 1.8 TB，已用 612 GB，剩余 1.2 TB。" : "node 已从 22.11 升级到 22.12。"}</div>`;
      } else if (!res) {
        toolRows = `<div class="tool-step"><span class="t-dot warn"></span><span>等待审批执行 Mac 本机命令 <span style="color:var(--textSecondary)">· ${esc(risk.cmd)}</span></span></div>`;
        body = execCardHtml(state.cRisk, out.grant);
      } else if (res.startsWith("approved")) {
        toolRows = `<div class="tool-step"><span class="t-dot ok"></span><span>已完成 Mac 本机命令 <span style="color:var(--textSecondary)">· ${esc(risk.cmd)}</span></span></div>`
          + (res === "approved_turn" ? `<div class="tool-step"><span class="t-dot ok"></span><span>已完成 Mac 本机命令 <span style="color:var(--textSecondary)">· brew cleanup node</span></span></div>` : "");
        body = `<div class="msg-bot-body">已执行完成。${res === "approved_turn" ? "同一回合里的后续常规命令没有再询问。" : ""}</div>`;
      } else {
        toolRows = `<div class="tool-step"><span class="t-dot fail"></span><span>Mac 本机命令执行未完成 <span style="color:var(--textSecondary)">· 管理员已拒绝</span></span></div>`;
        body = `<div class="msg-bot-body">好的，这条命令不执行了。${res === "rejected_reason" ? `收到说明：「${esc(state.cRejectReason)}」。` : ""}</div>`;
      }
      const policyLabel = (COMPUTER_POLICIES.find(p => p.value === policy) || COMPUTER_POLICIES[0]).shortLabel;
      const explain = out.kind === "blocked" ? "L0 在任何授权模式下都不会出现审批卡，工具直接失败。"
        : out.kind === "auto" ? `${policyLabel}模式下自动放行，不弹卡片，服务端写入审计 ${out.audit}。`
          : out.grant ? "智能授权下的 L2 常规变更：卡片提供「仅本次允许 / 本回合免再问 / 拒绝」，免再问只在当前回合内有效。"
            : state.cRisk === "L3" ? "L3 高危命令始终确认，没有「本回合免再问」，可「说明原因」后拒绝。"
              : "每次都确认：除 L0 外全部弹卡，不提供「本回合免再问」。";
      screen = `
        ${p5Header(bot, cap)}
        ${computerStripHtml(strip)}
        <div class="scroll-body"><div class="chat-list">
          <div class="msg-user">${esc(risk.ask)}</div>
          <div class="msg-bot">
            <div class="msg-speaker">${avatarHtml(bot.presetId, bot.accessory, 22)}<span>${esc(bot.name)}</span><span class="time">刚刚</span></div>
            ${toolRows}
            ${body}
          </div>
          ${auditNoteHtml("已齐备", `${risk.label} · ${policyLabel}：${explain}风险等级由服务端判定，App 卡片不显示等级（BotConfirmationCard.tsx、getBotConfirmationActions）。`)}
        </div></div>
        ${p5Composer(bot)}`;
    } else {
      // Chat (also the backdrop for the settings sheet)
      const streaming = ["bot_active", "other_bot", "yielding", "human_takeover"].includes(state.cMode);
      const historyTools = [
        { name: "bot_computer_profile", phase: "completed", detail: "Apple M4 · 16 GB · 2 块显示器" },
        { name: "bot_computer_exec", phase: "completed", detail: "df -h（只读，自动放行）" },
      ];
      const liveTools = state.cMode === "other_bot"
        ? [{ name: "bot_computer_observe", phase: "running", detail: "排队等待副屏空闲" }]
        : [
            { name: "bot_computer_app", phase: "completed", detail: "Safari" },
            { name: "bot_computer_observe", phase: "completed", detail: "1280×800 副屏" },
            { name: "bot_computer_mouse", phase: "completed", detail: "点击地址栏" },
            { name: "bot_computer_keyboard", phase: state.cMode === "human_takeover" ? "completed" : "running", detail: "在 github.com/login 输入用户名" },
          ];
      const doneTools = liveTools.length > 1 ? liveTools.map(t => ({ ...t, phase: "completed" })) : [
        { name: "bot_computer_app", phase: "completed", detail: "Safari" },
        { name: "bot_computer_keyboard", phase: "completed", detail: "在 github.com/login 输入用户名" },
      ];
      const last = liveTools[liveTools.length - 1];
      const liveSummary = `${toolLabel(last)}${last.detail ? ` · ${last.detail}` : ""}`;
      screen = `
        ${p5Header(bot, cap)}
        ${computerStripHtml(strip)}
        <div class="scroll-body"><div class="chat-list">
          <div class="msg-user">Mac mini 现在磁盘还剩多少？</div>
          <div class="msg-bot">
            <div class="msg-speaker">${avatarHtml(bot.presetId, bot.accessory, 22)}<span>${esc(bot.name)}</span><span class="time">11:20</span></div>
            ${toolGroupHtml(historyTools, state.cHistExpanded, "c-hist-tools")}
            <div class="msg-bot-body">系统盘剩余 182 GB，外置盘 EXT-1TB 剩余 1.2 TB。</div>
            ${previewCardHtml("expired_locked", null, "已截取当前副屏画面", false)}
          </div>
          <div class="msg-user">打开 Safari 登录 GitHub，遇到验证码叫我。</div>
          ${streaming ? `
            <div class="msg-bot">
              <div class="msg-speaker">${avatarHtml(bot.presetId, bot.accessory, 22)}<span>${esc(bot.name)}</span></div>
              ${toolGroupHtml(liveTools, state.cToolsExpanded, "c-tools")}
              ${previewCardHtml("live_operating", c.controlMode, liveSummary, true)}
              <div class="msg-bot-body"><span class="hint">正在组织回复…</span></div>
            </div>` : `
            <div class="msg-bot">
              <div class="msg-speaker">${avatarHtml(bot.presetId, bot.accessory, 22)}<span>${esc(bot.name)}</span><span class="time">11:31</span></div>
              ${toolGroupHtml(doneTools, state.cToolsExpanded, "c-tools")}
              <div class="msg-bot-body">已打开 GitHub 登录页并填好用户名，停在密码框。请点「接管电脑」输入密码，完成后点「交还 Bot」。</div>
              ${previewCardHtml("live_completed", null, "已完成 Mac 键盘输入 · 在 github.com/login 输入用户名", true)}
            </div>`}
          ${auditNoteHtml("已齐备", `顶栏${state.width === "wide" ? "文字胶囊（宽度 ≥ 520）" : "图标按钮加状态圆点（宽度 < 520，切换「机身宽度」看文字胶囊）"}与状态条按 describeBotComputerCapsule / describeBotComputerStatusStrip 显示；多步操作折叠为一行汇总，可展开；点胶囊、状态条或预览卡打开电脑屏幕（BotChatScreen.tsx、BotComputerPreviewCard.tsx）。`)}
        </div></div>
        ${p5Composer(bot)}
        ${tab === "settings" ? `
          <div class="sheet-backdrop" data-act="p5-tab" data-val="chat">
            <div class="sheet">
              <div class="sheet-handle"></div>
              <div class="sheet-hd"><button class="icon-btn" data-act="p5-tab" data-val="chat">←</button><h4>Mac 电脑控制</h4><button class="icon-btn" data-act="p5-tab" data-val="chat">×</button></div>
              <div class="sheet-body">
                ${computerSettingsBodyHtml(bot.id)}
                ${auditNoteHtml("已齐备", "「Bot 设置与详情 → Mac 电脑控制」，菜单副标题为「已开启 · 智能授权」或「已关闭」；只有管理员可见（PersonalBotSettings.tsx）。")}
              </div>
            </div>
          </div>` : ""}`;
    }
    return renderPhoneColumn(5, title, badge, tabs, tab, screen, landscape, stage);
  }

  function renderPhoneColumn(num, title, badge, tabs, activeTab, screenHtml, landscape = false, stageHtml = "") {
    return `
      <section class="phone-col ${state.highlightPhone === num ? "highlight" : ""} ${landscape ? "landscape" : ""}" id="phone-col-${num}">
        <div class="col-head">
          <h2>${esc(title)}</h2>
          <span class="col-badge">${esc(badge)}</span>
        </div>
        <div class="col-tabs">
          ${tabs.map(t => `<button class="tab-pill ${activeTab === t.id ? "active" : ""}" data-act="p${num}-tab" data-val="${t.id}">${esc(t.label)}${t.mark ? `<span class="dot-mark ${t.mark}" title="${t.mark === "fixed" ? "此画面含本轮已修复的改动" : "此画面含暂缓项或已知限制"}"></span>` : ""}</button>`).join("")}
        </div>
        ${stageHtml}
        <div class="phone ${landscape ? "landscape" : ""}">
          ${landscape ? "" : `<div class="status-bar"><span>12:00</span><span>5G · 92%</span></div>`}
          <div class="phone-screen">
            ${screenHtml}
            ${state.toasts[num] ? `<div class="phone-toast">${esc(state.toasts[num])}</div>` : ""}
          </div>
        </div>
      </section>`;
  }

  function renderSummaryStrip() {
    const fixedCount = AUDIT_ITEMS.filter(i => i.severity === "fixed").length;
    const deferredCount = AUDIT_ITEMS.filter(i => i.severity === "deferred").length;
    const okCount = AUDIT_ITEMS.filter(i => i.severity === "ok").length;
    const role = currentRole();
    document.getElementById("summary-strip").innerHTML = `
      <span class="stat-chip">当前账号视图：<strong>${esc(role.label)}（${esc(role.accountName)}）</strong></span>
      <span class="stat-chip ok">本轮已修复：<strong>${fixedCount} 项</strong></span>
      <span class="stat-chip warn">暂缓 / 已知限制：<strong>${deferredCount} 项</strong></span>
      <span class="stat-chip">原已齐备：<strong>${okCount} 项</strong></span>
      <button class="stat-link" data-act="scroll-audit">查看改动对照与核查清单 ↓</button>
    `;
  }

  function renderAuditSection() {
    const f = state.auditFilter;
    const items = AUDIT_ITEMS.filter(i => f === "all" || i.severity === f);
    document.getElementById("audit-section").innerHTML = `
      <div class="audit-panel">
        <div class="audit-head">
          <h2>四期演进改动对照与核查清单（对照 apps/mobile 当前源码）</h2>
          <div class="tb-seg">
            ${[["all", "全部"], ["fixed", "已修复"], ["deferred", "暂缓"], ["ok", "已齐备"]].map(([v, l]) =>
              `<button class="${f === v ? "active" : ""}" data-act="audit-filter" data-val="${v}">${l}</button>`).join("")}
          </div>
        </div>
        <div class="audit-grid">
          ${items.map(i => `
            <article class="audit-card ${i.severity}">
              <div class="audit-card-top">
                <span class="badge ${i.severity === "deferred" ? "warn" : "online"}">${esc(i.badge)}</span>
                <span class="badge">${esc(i.phase)}</span>
              </div>
              <h3>${esc(i.title)}</h3>
              <p>${esc(i.desc)}</p>
              <div class="meta-row">
                <span class="audit-file mono">${esc(i.file)}</span>
                <button class="jump-btn" data-act="jump-audit" data-phone="${i.target.phone}" data-tab="${i.target.tab}">定位到预览画面 →</button>
              </div>
            </article>`).join("")}
        </div>
      </div>`;
  }

  function syncToolbar() {
    document.documentElement.dataset.scheme = state.scheme;
    document.documentElement.dataset.font = state.font;
    document.documentElement.dataset.audit = state.audit;
    document.documentElement.dataset.width = state.width;
    document.querySelectorAll(".tb-seg[data-ctrl]").forEach(seg => {
      const ctrl = seg.dataset.ctrl;
      seg.querySelectorAll("button").forEach(btn => {
        btn.classList.toggle("active", state[ctrl] === btn.dataset.val);
      });
    });
  }

  function render() {
    const focused = document.activeElement?.id;
    const selStart = document.activeElement?.selectionStart;
    syncToolbar();
    renderSummaryStrip();
    document.getElementById("gallery").innerHTML = [
      renderPhone1(),
      renderPhone2(),
      renderPhone3(),
      renderPhone4(),
      renderPhone5(),
    ].join("");
    renderAuditSection();
    if (focused) {
      const el = document.getElementById(focused);
      if (el) {
        el.focus();
        if (typeof selStart === "number" && el.setSelectionRange) {
          try { el.setSelectionRange(selStart, selStart); } catch {}
        }
      }
    }
  }

  function highlightPhone(num) {
    state.highlightPhone = num;
    render();
    document.getElementById(`phone-col-${num}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    clearTimeout(highlightPhone.t);
    highlightPhone.t = setTimeout(() => {
      state.highlightPhone = null;
      render();
    }, 1500);
  }

  // Settings menu summary read (PersonalBotSettings): once per Bot while the sheet stays mounted.
  function loadSettingsSummary(botId, force = false) {
    if (!force && state.settingsSummary[botId] === "ready") return;
    state.settingsSummary[botId] = "loading";
    clearTimeout(loadSettingsSummary.t);
    loadSettingsSummary.t = setTimeout(() => {
      state.settingsSummary[botId] = state.settingsReadMode === "ok" ? "ready" : "failed";
      render();
    }, 700);
  }

  function resetApproval() {
    state.cApproval = null; state.cApprovalResult = null; state.cRejecting = false; state.cRejectReason = ""; state.cShowRaw = false;
  }

  function setP2Tab(val, fromPill = false) {
    if (val === "onboarding") {
      const fresh = state.bots.find(b => b.fresh) || getBot(state.activeBotId);
      state.activeBotId = fresh.id;
      state.p2Tab = "chat";
      return;
    }
    if (val === "chat" && fromPill && getBot(state.activeBotId).fresh) {
      // 「单聊」pill returns to the seeded demo transcript.
      state.activeBotId = state.bots.find(b => !b.fresh)?.id || state.activeBotId;
    }
    const b = getBot(state.activeBotId);
    if (val === "settings") loadSettingsSummary(b.id);
    if (val === "persona") { state.personaDraftPreset = b.personaPreset; state.personaDraftInstr = b.instructions; }
    if (val === "memset") { state.memDraftEnabled = b.memoryEnabled; state.memDraftInherit = b.inheritAccountMemory; }
    state.p2Tab = val;
  }

  function openLibrary() {
    state.libPanel = null;
    state.libViewingSkill = null;
    const nodes = libNodes(currentRole());
    state.libPicked = nodes.length === 1 ? nodes[0].nodeId : null;
    if (state.libPicked) startLibConnect(nodes[0]);
  }

  // Event delegation
  document.addEventListener("click", (e) => {
    const ctrlBtn = e.target.closest(".tb-seg[data-ctrl] button");
    if (ctrlBtn) {
      const ctrl = ctrlBtn.parentElement.dataset.ctrl;
      state[ctrl] = ctrlBtn.dataset.val;
      if (ctrl === "role") openLibrary();
      render();
      return;
    }

    const btn = e.target.closest("[data-act]");
    if (!btn || btn.disabled) return;
    // Backdrops close only when the dimmed area itself is tapped, not the sheet / menu / drawer inside.
    if (btn.matches(".sheet-backdrop, .drawer-backdrop") && e.target !== btn) return;
    const act = btn.dataset.act;
    const val = btn.dataset.val;

    if (act === "p1-tab") {
      if (val === "library" && state.p1Tab !== "library") openLibrary();
      if (val === "create" && state.p1Tab !== "create") state.createChosenTab = null;
      state.p1Tab = val; state.p1GroupMenu = null; render(); return;
    }
    if (act === "p2-tab") { setP2Tab(val, btn.classList.contains("tab-pill")); render(); return; }
    if (act === "p3-tab") { state.p3Tab = val; render(); return; }
    if (act === "p4-tab") { state.p4Tab = val; render(); return; }
    if (act === "p5-tab") { state.p5Tab = val; render(); return; }
    if (act === "jump-p1") { state.p1Tab = val; highlightPhone(1); return; }
    if (act === "jump-p3") { state.connFromBot = false; state.p3Tab = val; highlightPhone(3); return; }
    if (act === "jump-p3-from-bot") { state.connFromBot = true; state.p3Tab = val; highlightPhone(3); return; }
    if (act === "jump-p4") { state.p4Tab = val; highlightPhone(4); return; }
    if (act === "jump-p4-create") { state.sGroupCreateSub = val; state.p4Tab = "g_create"; highlightPhone(4); return; }
    if (act === "scroll-audit") { document.getElementById("audit-section").scrollIntoView({ behavior: "smooth" }); return; }
    if (act === "audit-filter") { state.auditFilter = val; render(); return; }
    if (act === "jump-audit") {
      const p = Number(btn.dataset.phone);
      const t = btn.dataset.tab;
      if (p === 1) { if (t === "library" && state.p1Tab !== "library") openLibrary(); state.p1Tab = t; }
      if (p === 2) setP2Tab(t, true);
      if (p === 3) state.p3Tab = t;
      if (p === 4) state.p4Tab = t;
      if (p === 5) state.p5Tab = t;
      highlightPhone(p);
      return;
    }

    if (act === "toast1") { showToast(1, val); return; }
    if (act === "toast2") { showToast(2, val); return; }
    if (act === "toast3") { showToast(3, val); return; }
    if (act === "toast4") { showToast(4, val); return; }
    if (act === "toast5") { showToast(5, val); return; }

    // Phone 1 actions
    if (act === "toggle-bots-col") { state.botsCollapsed = !state.botsCollapsed; render(); return; }
    if (act === "clear-home-search") { state.homeSearch = ""; render(); return; }
    if (act === "open-create") { state.createChosenTab = null; state.p1Tab = "create"; render(); return; }
    if (act === "create-tab") { state.createChosenTab = val; render(); return; }
    if (act === "demo-quota") { state.quotaFull = !state.quotaFull; state.createChosenTab = null; render(); return; }
    if (act === "demo-fewbots") { state.fewBots = !state.fewBots; state.createChosenTab = null; render(); return; }
    if (act === "toggle-groups-col") { state.groupsCollapsed = !state.groupsCollapsed; render(); return; }
    if (act === "close-group-menu") { state.p1GroupMenu = null; render(); return; }
    if (act === "group-pin") {
      const g = homeGroupEntries(currentRole()).find(x => x.key === val);
      const pinned = togglePin(val);
      state.p1GroupMenu = null;
      showToast(1, pinned ? `已将「${g ? g.title : ""}」置顶` : `已取消置顶「${g ? g.title : ""}」`); return;
    }
    if (act === "open-ctx") { state.p1ContextBotId = val; state.p1Tab = "context"; render(); return; }
    if (act === "ctx-pin") {
      const b = getBot(val); const pinned = togglePin(b.id); state.p1Tab = "home";
      showToast(1, pinned ? `已将「${b.name}」置顶` : `已取消置顶「${b.name}」`); return;
    }
    if (act === "ctx-wb") {
      const b = getBot(val); b.workbench = !b.workbench; if (state.p1Tab === "context") state.p1Tab = "home";
      showToast(1, b.workbench ? `已在工作台显示「${b.name}」` : `已从工作台移除「${b.name}」`); return;
    }
    if (act === "open-bot") {
      state.activeBotId = val;
      const b = getBot(val);
      state.personaDraftPreset = b.personaPreset;
      state.personaDraftInstr = b.instructions;
      state.p2Tab = "chat";
      highlightPhone(2);
      return;
    }
    if (act === "open-bot-settings") {
      state.activeBotId = val; state.p1Tab = "home"; setP2Tab("settings"); highlightPhone(2); return;
    }
    if (act === "create-preset") { state.createPresetId = val; render(); return; }
    if (act === "create-acc") { state.createAccessory = val || null; render(); return; }
    if (act === "lib-pick") {
      const node = libNodes(currentRole()).find(n => n.nodeId === val);
      if (node) { state.libPicked = node.nodeId; startLibConnect(node); }
      render(); return;
    }
    if (act === "lib-back") {
      if (state.libPicked && libNodes(currentRole()).length > 1) { state.libPicked = null; state.libPanel = null; clearTimeout(startLibConnect.t); }
      else state.p1Tab = "drawer";
      render(); return;
    }
    if (act === "lib-panel") { state.libPanel = val || null; state.libViewingSkill = null; render(); return; }
    if (act === "lib-drop") { state.libState = "offline"; state.libPanel = null; render(); return; }
    if (act === "lib-reconnect") {
      const { node } = libCurrentNode(currentRole());
      if (node) startLibConnect(node);
      render(); return;
    }
    if (act === "lib-skill-view") { state.libViewingSkill = val; render(); return; }
    if (act === "lib-skill-close") { state.libViewingSkill = null; render(); return; }
    if (act === "submit-create-bot") {
      const name = state.createName.trim();
      if (!name) return;
      const id = `bot_${Date.now()}`;
      state.bots.push({
        id, name, presetId: state.createPresetId, accessory: state.createAccessory,
        workbench: false, online: true, model: "DeepSeek-V3",
        lastMsg: "暂无对话", time: "刚刚",
        fresh: true, personaPreset: "default", instructions: "", memoryEnabled: true, inheritAccountMemory: true,
      });
      state.createName = "";
      state.p1Tab = "home";
      state.activeBotId = id;
      state.p2Tab = "chat";
      showToast(1, `已创建个人 Bot「${name}」`);
      highlightPhone(2);
      return;
    }

    // Phone 2 actions
    if (act === "toggle-tools") { state.toolsExpanded = !state.toolsExpanded; render(); return; }
    if (act === "undo-mem") {
      if (!state.undoneMemEvents.includes(val)) state.undoneMemEvents.push(val);
      showToast(2, "已撤销记忆变更"); return;
    }
    if (act === "p2-open-mem") { state.memScope = val; state.p2Tab = "memory"; render(); return; }
    if (act === "p2-open-persona") { setP2Tab("persona"); render(); return; }
    if (act === "p2-open-memset") { setP2Tab("memset"); render(); return; }
    if (act === "persona-pick") { state.personaDraftPreset = val; render(); return; }
    if (act === "persona-save") {
      // instructionsSavePayload: only preset + instructions; memory switches keep their saved values.
      const b = getBot(state.activeBotId);
      b.personaPreset = state.personaDraftPreset;
      b.instructions = state.personaDraftInstr;
      state.settingsSummary[b.id] = "ready";
      state.p2Tab = "settings";
      render();
      return;
    }
    if (act === "memset-toggle-mem") { state.memDraftEnabled = !state.memDraftEnabled; render(); return; }
    if (act === "memset-toggle-inherit") { state.memDraftInherit = !state.memDraftInherit; render(); return; }
    if (act === "memset-save") {
      // memorySavePayload: only the two memory switches.
      const b = getBot(state.activeBotId);
      b.memoryEnabled = state.memDraftEnabled;
      b.inheritAccountMemory = state.memDraftInherit;
      state.settingsSummary[b.id] = "ready";
      state.p2Tab = "settings";
      render();
      return;
    }
    if (act === "settings-read-mode") {
      state.settingsReadMode = val;
      loadSettingsSummary(state.activeBotId, true);
      render(); return;
    }
    if (act === "onboard-pick") {
      const b = getBot(state.activeBotId);
      state.onboardingSaving = val;
      render();
      setTimeout(() => {
        b.personaPreset = val;
        state.onboardingSaving = null;
        showToast(2, `已设为「${presetLabel(val)}」回复风格，可在 Bot 设置中修改`);
      }, 650);
      return;
    }
    if (act === "onboard-reset") { getBot(state.activeBotId).personaPreset = "default"; render(); return; }
    if (act === "p2-example") { state.p2Draft = val; render(); return; }
    if (act === "p2-src") { state.p2SourcesOpen = !state.p2SourcesOpen; render(); return; }
    if (act === "th-new") {
      // One tap: created as「新话题」and auto-titled by the node after the first completed turn.
      const id = `th_${Date.now()}`;
      state.threads.unshift({ id, title: "新话题", titleAuto: true, isMain: false, pinned: false, archived: false, count: 0, updated: "刚刚", summary: "" });
      state.activeThreadId = id; state.confirmClearThread = false; state.creatingThread = false; state.p2Tab = "chat";
      showToast(2, "已创建新话题"); return;
    }
    if (act === "th-suggest") {
      const title = "杭州出差清单";
      state.dismissedSuggestions.push("sugg1");
      const id = `th_${Date.now()}`;
      state.threads.unshift({ id, title, isMain: false, pinned: false, archived: false, count: 0, updated: "刚刚", summary: "" });
      state.activeThreadId = id;
      const prefilled = !state.p2Draft.trim();
      if (prefilled) state.p2Draft = "下周去杭州出差三天，帮我列一下要带的东西和要提前订的行程。";
      showToast(2, `已切换到新话题「${title}」${prefilled ? "，原问题已填入输入框" : ""}`); return;
    }
    if (act === "th-suggest-dismiss") { state.dismissedSuggestions.push("sugg1"); render(); return; }
    if (act === "th-rename") { const t = state.threads.find(x => x.id === val); state.renamingThreadId = val; state.renameDraft = t ? t.title : ""; state.confirmDeleteThread = null; render(); return; }
    if (act === "th-rename-cancel") { state.renamingThreadId = null; render(); return; }
    if (act === "th-rename-save") {
      const t = state.threads.find(x => x.id === val);
      const title = state.renameDraft.trim();
      if (!title) { showToast(2, "请输入话题名称"); return; }
      if (t) { t.title = title; t.titleAuto = false; }
      state.renamingThreadId = null;
      showToast(2, "已重命名话题"); return;
    }
    if (act === "p2-send") {
      const txt = state.p2Draft.trim();
      if (!txt) return;
      const botId = state.activeBotId;
      const threadId = state.activeThreadId;
      state.chatExtraMsgs.push({ botId, threadId, role: "user", text: txt });
      state.chatExtraMsgs.push({ botId, threadId, role: "assistant", text: `（预览模拟 · 人格「${presetLabel(getBot(botId).personaPreset)}」）已收到：${txt}` });
      const thread = state.threads.find(t => t.id === threadId);
      if (thread) {
        thread.count += 2; thread.updated = "刚刚";
        // thread-titles.ts: untitled custom threads take their title from the first usable user message.
        if (!thread.isMain && thread.titleAuto && thread.title === "新话题") {
          const auto = autoThreadTitle(txt);
          if (auto) thread.title = auto;
        }
      }
      state.p2Draft = "";
      render();
      return;
    }
    if (act === "th-toggle-create") { state.creatingThread = !state.creatingThread; state.confirmClearThread = false; render(); return; }
    if (act === "th-create-submit") {
      const named = state.newThreadTitle.trim();
      const title = named || "新话题";
      const id = `th_${Date.now()}`;
      state.threads.unshift({ id, title, titleAuto: !named, isMain: false, pinned: false, archived: false, count: 0, updated: "刚刚", summary: "" });
      state.activeThreadId = id; state.creatingThread = false; state.newThreadTitle = ""; state.p2Tab = "chat";
      showToast(2, "已创建新话题"); return;
    }
    if (act === "th-clear") {
      if (!state.confirmClearThread) { state.confirmClearThread = true; render(); return; }
      state.confirmClearThread = false; state.chatExtraMsgs = state.chatExtraMsgs.filter(m => !(m.botId === state.activeBotId && m.threadId === state.activeThreadId));
      showToast(2, "已清空当前话题上下文（L1/L2 记忆已保留）"); return;
    }
    if (act === "th-toggle-arch") { state.showArchivedThreads = !state.showArchivedThreads; render(); return; }
    if (act === "th-select") { state.activeThreadId = val; state.p2Tab = "chat"; render(); return; }
    if (act === "demo-only-main") { state.demoOnlyMain = val === "on"; if (state.demoOnlyMain) state.activeThreadId = "main"; render(); return; }
    if (act === "th-pin") { const t = state.threads.find(x => x.id === val); if (t) t.pinned = !t.pinned; render(); return; }
    if (act === "th-arch") { const t = state.threads.find(x => x.id === val); if (t) t.archived = !t.archived; render(); return; }
    if (act === "th-del") {
      if (state.confirmDeleteThread !== val) { state.confirmDeleteThread = val; render(); return; }
      state.confirmDeleteThread = null;
      state.threads = state.threads.filter(x => x.id !== val);
      if (state.activeThreadId === val) state.activeThreadId = "main";
      showToast(2, "已删除话题"); return;
    }

    // Memory actions
    if (act === "mem-scope") { state.memScope = val; state.memConfirmDeleteId = null; render(); return; }
    if (act === "mem-cat") { state.memCategory = val; render(); return; }
    const memScope = btn.dataset.scope || state.memScope;
    const memPhone = btn.closest("#phone-col-1") ? 1 : 2;
    if (act === "mem-pin") { const m = state.memories[memScope].find(x => x.id === val); if (m) m.pinned = !m.pinned; render(); return; }
    if (act === "mem-lock") { const m = state.memories[memScope].find(x => x.id === val); if (m) m.locked = !m.locked; render(); return; }
    if (act === "mem-del") {
      if (state.memConfirmDeleteId !== val) { state.memConfirmDeleteId = val; render(); return; }
      state.memories[memScope] = state.memories[memScope].filter(x => x.id !== val);
      state.memConfirmDeleteId = null;
      showToast(memPhone, "已删除记忆"); return;
    }
    if (act === "mem-open-new") { state.memEditorOpen = true; state.memDraftContent = ""; render(); return; }
    if (act === "mem-close-new") { state.memEditorOpen = false; render(); return; }
    if (act === "mem-draft-cat") { state.memDraftCat = val; render(); return; }
    if (act === "mem-draft-pin") { state.memDraftPinned = !state.memDraftPinned; render(); return; }
    if (act === "mem-draft-lock") { state.memDraftLocked = !state.memDraftLocked; render(); return; }
    if (act === "mem-save-new") {
      const content = state.memDraftContent.trim();
      if (!content) { showToast(2, "请输入记忆内容"); return; }
      state.memories[state.memScope].unshift({
        id: `m_${Date.now()}`, cat: state.memDraftCat, key: "", content, tags: [],
        pinned: state.memDraftPinned, locked: state.memDraftLocked, source: "explicit", updated: "刚刚",
      });
      state.memEditorOpen = false;
      showToast(2, "已新增记忆"); return;
    }
    if (act === "mem-open-clear") { state.memClearOpen = true; state.memClearLocked = false; render(); return; }
    if (act === "mem-close-clear") { state.memClearOpen = false; render(); return; }
    if (act === "mem-toggle-clear-locked") { state.memClearLocked = !state.memClearLocked; render(); return; }
    if (act === "mem-exec-clear") {
      const before = state.memories[state.memScope].length;
      state.memories[state.memScope] = state.memClearLocked ? [] : state.memories[state.memScope].filter(x => x.locked);
      state.memClearOpen = false;
      showToast(2, `已清理 ${before - state.memories[state.memScope].length} 条记忆`); return;
    }

    // Skills actions
    if (act === "skill-toggle") {
      const s = state.skills.find(x => x.slug === val);
      if (s) { s.enabledForBot = !s.enabledForBot; showToast(2, `${s.enabledForBot ? "已启用" : "已停用"} ${s.name}`); }
      return;
    }
    if (act === "skill-view") { state.viewingSkill = val; render(); return; }
    if (act === "skill-close-view") { state.viewingSkill = null; render(); return; }
    if (act === "skill-open-new") { state.skillEditorOpen = true; render(); return; }
    if (act === "skill-close-new") { state.skillEditorOpen = false; render(); return; }
    if (act === "skill-save-new") {
      state.skills.unshift({
        slug: `custom-${Date.now()}`, name: "新建自定义 Skill", source: "manual", editable: true,
        version: "1.0", desc: "由 Markdown 导入的只读声明式指南", tags: ["custom"], req: [],
        enabledForBot: true, overridden: false, content: state.skillDraftContent,
      });
      state.skillEditorOpen = false;
      showToast(2, "已保存私有 Skill"); return;
    }

    // Schedules actions
    if (act === "sched-toggle-new") { state.schedCreating = !state.schedCreating; render(); return; }
    if (act === "sched-preset") { state.schedPreset = val; render(); return; }
    if (act === "sched-toggle-status") {
      const s = state.schedules.find(x => x.id === val);
      if (s) { s.status = s.status === "active" ? "paused" : "active"; showToast(2, s.status === "active" ? "已恢复例程" : "已暂停例程"); }
      return;
    }
    if (act === "sched-del") {
      if (state.schedConfirmDel !== val) { state.schedConfirmDel = val; render(); return; }
      state.schedules = state.schedules.filter(x => x.id !== val);
      state.schedConfirmDel = null;
      showToast(2, "已删除定时例程"); return;
    }
    if (act === "sched-save") {
      state.schedules.push({ id: `sc_${Date.now()}`, threadId: state.activeThreadId, name: "新建例程", prompt: "到点汇总当前话题的待办进展", cadence: "每天 09:00", next: "下次 明天 09:00", last: "尚无记录", status: "active" });
      state.schedCreating = false; showToast(2, "已创建定时例程"); return;
    }

    // Confirmation actions
    if (act === "cfm-sample") { state.confirmSample = val; state.confirmStep = null; state.confirmRejecting = false; state.confirmShowRaw = false; render(); return; }
    if (act === "cfm-raw") { state.confirmShowRaw = !state.confirmShowRaw; render(); return; }
    if (act === "cfm-approve-step1") { state.confirmStep = "once"; state.confirmRejecting = false; render(); return; }
    if (act === "cfm-approve-final") { state.confirmStep = "done"; showToast(2, "已通过 6 元组签名核对并派发执行"); return; }
    if (act === "cfm-reset") { state.confirmStep = null; render(); return; }
    if (act === "cfm-reject-now") { state.confirmStep = "rejected"; state.confirmRejectReason = ""; state.confirmRejecting = false; render(); return; }
    if (act === "cfm-toggle-reason") { state.confirmRejecting = !state.confirmRejecting; render(); return; }
    if (act === "cfm-reason-preset") { state.confirmRejectReason = val; render(); return; }
    if (act === "cfm-reject-with-reason") { state.confirmStep = "rejected"; state.confirmRejecting = false; render(); return; }

    // Phone 3 actions
    if (act === "toggle-conn-from-bot") { state.connFromBot = !state.connFromBot; render(); return; }
    if (act === "conn-cat") { state.connCategory = val; render(); return; }
    if (act === "open-conn") {
      if (["gitlab", "cteam", "obsidian", "dsh"].includes(val)) { state.p3Tab = val; render(); }
      else showToast(3, `打开 ${val} 连接详情页`);
      return;
    }
    if (act === "gl-toggle-bot") {
      const g = state.gitlabInstances.find(x => x.id === val);
      if (g) { g.botEnabled = !g.botEnabled; showToast(3, g.botEnabled ? "已允许此 Bot 使用" : "已关闭此 Bot 的访问"); }
      return;
    }
    if (act === "gl-disconnect") {
      state.gitlabInstances = state.gitlabInstances.filter(x => x.id !== val);
      showToast(3, "已断开 GitLab 实例"); return;
    }
    if (act === "gl-toggle-add") { state.gitlabAdding = !state.gitlabAdding; render(); return; }
    if (act === "gl-save") {
      if (!state.gitlabDraftUrl.trim() || !state.gitlabDraftToken.trim()) { showToast(3, "请填写实例地址与访问令牌"); return; }
      state.gitlabInstances.push({
        id: `gl_${Date.now()}`, alias: state.gitlabDraftAlias.trim() || state.gitlabDraftUrl.trim(),
        baseUrl: state.gitlabDraftUrl.trim(), state: "connected", botEnabled: true, intranet: false,
      });
      state.gitlabAdding = false; state.gitlabDraftUrl = ""; state.gitlabDraftAlias = ""; state.gitlabDraftToken = "";
      showToast(3, "GitLab 实例验证并保存成功"); return;
    }
    if (act === "ct-toggle-bot") { state.cteamConn.botEnabled = !state.cteamConn.botEnabled; showToast(3, state.cteamConn.botEnabled ? "已允许此 Bot 使用 CTeam" : "已关闭此 Bot 访问 CTeam"); return; }
    if (act === "ob-toggle-bot") { state.obsidianConn.botEnabled = !state.obsidianConn.botEnabled; showToast(3, state.obsidianConn.botEnabled ? "已允许此 Bot 使用 Obsidian" : "已关闭此 Bot 访问 Obsidian"); return; }
    if (act === "ob-policy") { state.obsidianConn.writePolicy = val; showToast(3, "已保存写入策略"); return; }
    if (act === "ob-sync") { state.obsidianConn.lastNotice = "已同步仓库（并差量刷新 Obsidian Skills）。"; showToast(3, "Obsidian 仓库同步完成"); return; }
    if (act === "dsh-toggle-bot") { state.dshBotEnabled = !state.dshBotEnabled; showToast(3, state.dshBotEnabled ? "已允许此 Bot 派发 DSH 任务" : "已关闭此 Bot 的 DSH 派发"); return; }
    if (act === "dsh-toggle-host") {
      const h = state.dshHosts.find(x => x.hostId === val);
      if (h) { h.enabled = !h.enabled; showToast(3, h.enabled ? `已授权 ${h.name}` : `已撤销 ${h.name} 授权（≤30s 断流）`); }
      return;
    }

    // Phone 5: Mac computer control
    if (act === "c-open-modal") { state.p5Tab = "modal"; render(); return; }
    if (act === "c-hist-tools") { state.cHistExpanded = !state.cHistExpanded; render(); return; }
    if (act === "c-tools") { state.cToolsExpanded = !state.cToolsExpanded; render(); return; }
    if (act === "c-risk") { state.cRisk = val; resetApproval(); render(); return; }
    if (act === "c-toggle-enabled") { const cfg = computerSettingsFor(val); state.cComputer[val] = { ...cfg, enabled: !cfg.enabled }; render(); return; }
    if (act === "c-policy") {
      const [botId, policy] = val.split(":");
      state.cComputer[botId] = { ...computerSettingsFor(botId), policy };
      resetApproval(); render(); return;
    }
    if (act === "c-raw") { state.cShowRaw = !state.cShowRaw; render(); return; }
    if (act === "c-approve") { state.cApproval = val; state.cRejecting = false; render(); return; }
    if (act === "c-approve-cancel") { state.cApproval = null; render(); return; }
    if (act === "c-approve-final") {
      const turn = state.cApproval === "turn";
      state.cApproval = null; state.cApprovalResult = turn ? "approved_turn" : "approved_once";
      state.cPendingInModal = false;
      showToast(5, turn ? "已批准，本回合内同类常规命令不再询问" : "已批准执行本次命令"); return;
    }
    if (act === "c-reject") { state.cApproval = null; state.cRejecting = false; state.cApprovalResult = "rejected"; state.cPendingInModal = false; showToast(5, "已拒绝执行"); return; }
    if (act === "c-reject-reason") { state.cRejecting = !state.cRejecting; state.cApproval = null; render(); return; }
    if (act === "c-reason-preset") { state.cRejectReason = val; render(); return; }
    if (act === "c-reject-send") { state.cRejecting = false; state.cApprovalResult = "rejected_reason"; state.cPendingInModal = false; showToast(5, "已拒绝并向 Bot 说明原因"); return; }
    if (act === "c-orient") { state.cOrientation = state.cOrientation === "landscape" ? "portrait" : "landscape"; render(); return; }
    if (act === "c-zoom-in") { state.cZoom = 1.8; render(); return; }
    if (act === "c-zoom-reset") { state.cZoom = 1; state.cPan = { x: 0, y: 0 }; render(); return; }
    if (act === "c-pending-toggle") { state.cPendingInModal = !state.cPendingInModal; state.cConfirmExpanded = true; resetApproval(); render(); return; }
    if (act === "c-confirm-expand") { state.cConfirmExpanded = !state.cConfirmExpanded; render(); return; }
    if (act === "c-input-mode") { state.cInputMode = val; render(); return; }
    if (act === "c-aux") { state.cAuxExpanded = !state.cAuxExpanded; render(); return; }
    if (act === "c-progress") { state.cProgressExpanded = !state.cProgressExpanded; render(); return; }
    if (act === "c-key") { showToast(5, `（预览）${val}`); return; }
    if (act === "c-send-text") { state.cTextInput = ""; showToast(5, "（预览）整句文本已发送到 Mac，不进入聊天记录"); return; }
    if (act === "c-recheck") { if (["offline", "locked", "tcc"].includes(state.cMode)) state.cMode = "idle"; render(); return; }
    if (act === "c-control") {
      if (state.cBusy) return;
      state.cBusy = val; render();
      setTimeout(() => {
        state.cBusy = null;
        if (val === "takeover") { state.cMode = "human_takeover"; state.cAuxExpanded = true; showToast(5, "已接管 Mac，Bot 已暂停键鼠操作"); }
        else if (val === "release") { state.cMode = "bot_active"; showToast(5, "已交还给 Bot，正在补拍当前屏幕续跑"); }
        else { state.cMode = "estop"; state.cZoom = 1; state.cPan = { x: 0, y: 0 }; showToast(5, "已触发急停：中止回合、释放修饰键并恢复只读"); }
      }, 500);
      return;
    }

    // Phone 4 actions
    if (act === "g-stop") {
      if (val === "shared") state.sharedGroup.running = false;
      else state.personalGroup.running = false;
      showToast(4, "已停止本轮群聊回复"); return;
    }
    if (act === "g-toggle-mention") { state.p4MentionPicker = !state.p4MentionPicker; render(); return; }
    if (act === "g-toggle-tools") { state.p4ToolsExpanded = !state.p4ToolsExpanded; render(); return; }
    if (act === "g-src") { state.p4SourcesOpen[val] = !state.p4SourcesOpen[val]; render(); return; }
    if (act === "g-undo-mem") {
      if (!state.p4UndoneMem.includes(val)) state.p4UndoneMem.push(val);
      showToast(4, "已撤销记忆变更"); return;
    }
    if (act === "g-att-sheet") { state.p4AttachSheet = true; render(); return; }
    if (act === "g-att-sheet-close") { state.p4AttachSheet = false; render(); return; }
    if (act === "g-att-pick") {
      if (state.p4Attachments.length >= 4) { state.p4AttachSheet = false; showToast(4, "最多添加 4 个附件"); return; }
      const n = state.p4Attachments.length + 1;
      state.p4Attachments.push(val === "image"
        ? { id: `att_${Date.now()}`, kind: "image", name: `screenshot-${n}.png`, size: "412 KB" }
        : { id: `att_${Date.now()}`, kind: "file", name: `meeting-notes-${n}.md`, size: "3.2 KB" });
      state.p4AttachSheet = false; render(); return;
    }
    if (act === "g-att-remove") { state.p4Attachments = state.p4Attachments.filter(a => a.id !== val); render(); return; }
    if (act === "g-pick-mention") {
      state.p4Mentions = state.p4Mentions.includes(val) ? state.p4Mentions.filter(x => x !== val) : [...state.p4Mentions, val];
      render(); return;
    }
    if (act === "g-send") {
      const txt = state.p4Draft.trim();
      const files = val === "shared" ? [] : state.p4Attachments;
      if (!txt && !files.length) return;
      const r = currentRole();
      const g = val === "shared" ? state.sharedGroup : state.personalGroup;
      g.messages.push({ id: `m_${Date.now()}`, kind: "account", accountId: r.accountId, sender: r.accountName, self: true, mentions: [...state.p4Mentions], text: txt, time: "刚刚",
        attachments: files.map(a => ({ kind: a.kind, name: a.name })) });
      if (val !== "shared") state.p4Attachments = [];
      if (val === "shared" && g.routingMode === "mention_only" && state.p4Mentions.length === 0) {
        showToast(4, "仅 @ 模式：已广播给群成员（零模型消耗）");
      } else {
        const speakerId = state.p4Mentions[0] || g.botIds[0];
        g.messages.push({ id: `mb_${Date.now()}`, kind: "bot", botId: speakerId, text: `收到！已结合${val === "shared" ? "群共享记忆（隔离私人数据）" : "个人群上下文"}给出回复。`, time: "刚刚" });
      }
      state.p4Draft = ""; state.p4Mentions = []; state.p4MentionPicker = false;
      render(); return;
    }
    if (act === "pg-toggle-bot") {
      const ids = state.personalGroup.botIds;
      state.personalGroup.botIds = ids.includes(val) ? ids.filter(x => x !== val) : [...ids, val];
      render(); return;
    }
    if (act === "pg-routing") { state.personalGroup.routingMode = val; render(); return; }
    if (act === "pg-max") { state.personalGroup.maxChainReplies = Number(val); render(); return; }
    if (act === "pg-confirm") { state.p4ClearConfirm = val || null; render(); return; }
    if (act === "pg-exec-remove") {
      if (state.p4ClearConfirm === "clear") { state.personalGroup.messages = []; showToast(4, "已清空聊天记录（群聊记忆已保留）"); }
      else showToast(4, "已模拟删除个人群");
      state.p4ClearConfirm = null; render(); return;
    }
    if (act === "sg-toggle-bot") {
      const ids = state.sharedGroup.botIds;
      state.sharedGroup.botIds = ids.includes(val) ? ids.filter(x => x !== val) : [...ids, val];
      render(); return;
    }
    if (act === "sg-routing") { state.sharedGroup.routingMode = val; render(); return; }
    if (act === "sg-max") { state.sharedGroup.maxChainReplies = Number(val); render(); return; }
    if (act === "sg-kick") {
      const m = state.sharedGroup.members.find(x => x.accountId === val);
      if (m) { state.sSettingsConfirm = { kind: "member", member: m }; render(); }
      return;
    }
    if (act === "sg-clear-confirm") { state.sSettingsConfirm = { kind: "clear" }; render(); return; }
    if (act === "sg-leave-confirm") { state.sSettingsConfirm = { kind: currentRole().sharedRole === "owner" ? "dissolve" : "leave" }; render(); return; }
    if (act === "sg-close-confirm") { state.sSettingsConfirm = null; render(); return; }
    if (act === "sg-exec-confirm") {
      const c = state.sSettingsConfirm;
      if (c?.kind === "member") {
        state.sharedGroup.members = state.sharedGroup.members.filter(x => x.accountId !== c.member.accountId);
        showToast(4, `已移除成员「${c.member.displayName}」（旧邀请码自动作废）`);
      } else if (c?.kind === "clear") {
        if (state.sharedGroup.running) return;
        state.sharedGroup.messages = [];
        showToast(4, "已清空聊天记录");
      } else if (c?.kind === "dissolve") {
        showToast(4, "已模拟解散协作群并清理所有成员内存历史");
      } else {
        showToast(4, "已模拟退出协作群并退回首页");
      }
      state.sSettingsConfirm = null; render(); return;
    }
    if (act === "inv-create") {
      const uses = Math.max(1, Math.min(10, parseInt(state.inviteUses, 10) || 1));
      state.newInviteToken = `cetus_inv_${Math.random().toString(36).slice(2, 12)}`;
      state.invites.unshift({ id: `inv_${Date.now()}`, status: "active", used: 0, max: uses, expires: "24 小时后" });
      showToast(4, "已生成一次性明文邀请码（仅本次可见）"); return;
    }
    if (act === "inv-revoke") {
      const inv = state.invites.find(x => x.id === val);
      if (inv) { inv.status = "revoked"; showToast(4, "已撤销该邀请码"); }
      return;
    }
    if (act === "open-gmem") { state.groupMemMode = val; state.p4Tab = "g_memory"; render(); return; }
    if (act === "toggle-gmem-mode") { state.groupMemMode = state.groupMemMode === "shared" ? "personal" : "shared"; render(); return; }
    if (act === "gc-sub") { state.sGroupCreateSub = val; render(); return; }
    if (act === "gc-routing") { state.gcRouting[state.sGroupCreateSub] = val; render(); return; }
    if (act === "gc-max") { state.gcMax[state.sGroupCreateSub] = Number(val); render(); return; }
    if (act === "gc-create") {
      const sub = state.sGroupCreateSub;
      const custom = sub === "shared" && (state.gcRouting.shared !== "mention_only" || state.gcMax.shared !== 3);
      showToast(4, sub === "personal" ? "已创建个人群" : custom ? "已创建协作群，群连接上线后应用所选回复方式" : "已创建协作群");
      return;
    }
    if (act === "gc-join-submit") { state.sJoinToken = ""; state.p4Tab = "s_chat"; showToast(4, "已加入协作群并加载内存历史"); return; }
  });

  // Live input binding
  document.addEventListener("input", (e) => {
    const id = e.target.id;
    const v = e.target.value;
    if (id === "home-search-input") { state.homeSearch = v; render(); }
    else if (id === "create-bot-name") { state.createName = v; render(); }
    else if (id === "p2-chat-input") { state.p2Draft = v; render(); }
    else if (id === "persona-instr-input") { state.personaDraftInstr = v; render(); }
    else if (id === "new-thread-input") { state.newThreadTitle = v; }
    else if (id === "rename-thread-input") { state.renameDraft = v; }
    else if (id === "mem-search-input") { state.memQuery = v; render(); }
    else if (id === "mem-draft-text") { state.memDraftContent = v; }
    else if (id === "skill-draft-content") { state.skillDraftContent = v; render(); }
    else if (id === "conn-search-input") { state.connQuery = v; render(); }
    else if (id === "gl-url") { state.gitlabDraftUrl = v; }
    else if (id === "gl-alias") { state.gitlabDraftAlias = v; }
    else if (id === "gl-token") { state.gitlabDraftToken = v; }
    else if (id === "p4-chat-input") {
      if (/(?:^|\s)@$/.test(v) && v.length > state.p4Draft.length) {
        state.p4Draft = v.slice(0, -1);
        state.p4MentionPicker = true;
      } else {
        state.p4Draft = v;
      }
      render();
    } else if (id === "pg-title") { state.personalGroup.title = v; }
    else if (id === "sg-title") { state.sharedGroup.title = v; }
    else if (id === "inv-uses") { state.inviteUses = v; }
    else if (id === "join-token-input") { state.sJoinToken = v; render(); }
    else if (id === "c-text-input") { state.cTextInput = v; render(); }
    else if (id === "c-reject-input") { state.cRejectReason = v; render(); }
  });

  document.addEventListener("change", (e) => {
    if (e.target.id === "c-mode-select") { state.cMode = e.target.value; state.cBusy = null; render(); }
  });

  // BotComputerModal canvas: wheel / drag simulate pinch-zoom and pan while watching;
  // in takeover, trackpad mode moves the cursor relatively and direct mode puts it under the finger.
  let deskDrag = null;
  document.addEventListener("wheel", (e) => {
    const desk = e.target.closest?.("#c-desk");
    if (!desk) return;
    e.preventDefault();
    state.cZoom = Math.min(3, Math.max(1, state.cZoom * (e.deltaY < 0 ? 1.12 : 0.89)));
    if (state.cZoom === 1) state.cPan = { x: 0, y: 0 };
    render();
  }, { passive: false });
  document.addEventListener("pointerdown", (e) => {
    const desk = e.target.closest?.("#c-desk");
    if (!desk) return;
    const rect = desk.getBoundingClientRect();
    deskDrag = { x: e.clientX, y: e.clientY, pan: { ...state.cPan }, cursor: { ...state.cCursor }, rect };
    if (state.cMode === "human_takeover" && state.cInputMode === "direct") {
      state.cCursor = { x: ((e.clientX - rect.left) / rect.width) * 100, y: ((e.clientY - rect.top) / rect.height) * 100 };
      render();
    }
  });
  document.addEventListener("pointermove", (e) => {
    if (!deskDrag) return;
    const dx = e.clientX - deskDrag.x;
    const dy = e.clientY - deskDrag.y;
    const desk = document.getElementById("c-desk");
    if (!desk) return;
    if (state.cMode === "human_takeover") {
      if (state.cInputMode === "trackpad") {
        state.cCursor = {
          x: Math.min(98, Math.max(0, deskDrag.cursor.x + (dx / deskDrag.rect.width) * 100)),
          y: Math.min(96, Math.max(0, deskDrag.cursor.y + (dy / deskDrag.rect.height) * 100)),
        };
      } else {
        state.cCursor = { x: ((e.clientX - deskDrag.rect.left) / deskDrag.rect.width) * 100, y: ((e.clientY - deskDrag.rect.top) / deskDrag.rect.height) * 100 };
      }
      const cur = desk.querySelector(".mac-cursor");
      if (cur) { cur.style.left = `${state.cCursor.x}%`; cur.style.top = `${state.cCursor.y}%`; }
    } else if (state.cZoom > 1.05) {
      state.cPan = { x: deskDrag.pan.x + dx, y: deskDrag.pan.y + dy };
      desk.style.transform = `translate(${state.cPan.x}px, ${state.cPan.y}px) scale(${state.cZoom})`;
    }
  });
  document.addEventListener("pointerup", () => { deskDrag = null; });

  // Long-press (320 ms, as delayLongPress) or right-click on Bot / group rows and tiles opens their menu.
  let lpTimer = null;
  let lpStart = null;
  let lpFired = false;
  function openLongPressMenu(spec) {
    const [kind, ...rest] = spec.split(":");
    const key = rest.join(":");
    if (kind === "bot") { state.p1ContextBotId = key; state.p1Tab = "context"; }
    else { state.p1GroupMenu = key; }
    render();
  }
  document.addEventListener("pointerdown", (e) => {
    const el = e.target.closest?.("[data-lp]");
    if (!el || e.button !== 0) return;
    lpFired = false;
    lpStart = { x: e.clientX, y: e.clientY };
    clearTimeout(lpTimer);
    const spec = el.dataset.lp;
    lpTimer = setTimeout(() => { lpFired = true; openLongPressMenu(spec); }, 320);
  });
  document.addEventListener("pointermove", (e) => {
    if (lpStart && Math.hypot(e.clientX - lpStart.x, e.clientY - lpStart.y) > 8) { clearTimeout(lpTimer); lpStart = null; }
  });
  document.addEventListener("pointerup", () => {
    clearTimeout(lpTimer); lpStart = null;
    // Swallow only the click that ends this press; if the menu re-render left none, clear right after.
    if (lpFired) setTimeout(() => { lpFired = false; }, 0);
  });
  document.addEventListener("click", (e) => {
    if (lpFired) { lpFired = false; e.stopPropagation(); e.preventDefault(); }
  }, true);
  document.addEventListener("contextmenu", (e) => {
    const el = e.target.closest?.("[data-lp]");
    if (!el) return;
    e.preventDefault();
    openLongPressMenu(el.dataset.lp);
  });

  // Bootstrap
  document.getElementById("tb-logo").src = ASSETS.portraits.whale;
  document.getElementById("tb-version").textContent = ASSETS.version ? `v${ASSETS.version}` : "preview";
  render();
})();
