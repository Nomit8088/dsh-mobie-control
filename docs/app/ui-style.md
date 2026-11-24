# App 视觉与交互规范

状态：当前维护。适用托管版 Android 界面。具体操作见[使用说明](usage.md)及[手机控制](device-control.md)。

## 界面结构

| 页面 | 布局与交互 |
| --- | --- |
| [登录](../../apps/mobile/src/screens/PlatformLoginScreen.tsx)与[手机接入](../../apps/mobile/src/ui/PlatformAdmission.tsx) | 复用鲸鱼标识、主题和表单样式。登录和手机接入分别展示当前操作，错误和审核状态就地更新。 |
| [首页](../../apps/mobile/src/screens/PlatformHomeScreen.tsx) | 鲸鱼顶栏提供菜单和会话搜索。侧栏顶部从账号显示名进入账号管理，下方依次提供本机助手、电脑管理和设置。横向电脑栏用来切换实例，右侧入口打开电脑管理和任务概览。 |
| [会话列表](../../apps/mobile/src/ui/codex/PlatformBusinessPanel.tsx) | 在线与缓存共用工作区选择器和会话行。`FlatList` 虚拟化展示会话，标题下方显示相对时间及可用的状态徽章。会话区标题旁按能力提供归档筛选、定时计划（含[计划详情与历史面板](../../apps/mobile/src/ui/codex/ScheduleDetailSheet.tsx)）、刷新图标和「新建」按钮。普通会话左侧的六点把手用于同工作区、同归档状态拖拽，当前行浮起，邻近行让位。开启「减少动画」时行直接移位。置顶会话按宿主顺序在前并显示图钉徽章。行尾省略号打开管理面板，分叉先确认，复制 Session ID 后给出反馈。缓存状态与同步进度显示在会话区标题旁，「全部工作区」默认只显示各组标题和缓存数量。 |
| [会话窗口](../../apps/mobile/src/screens/PlatformChatScreen.tsx) | 顶栏显示标题、电脑、工作区和鲸鱼娘状态环，待处理文字可跳到会话卡片；顶栏下方展示可折叠[任务进度条](../../apps/mobile/src/ui/codex/SessionProgressStrip.tsx)。右上角详情与二级面板使用[弹窗卡片分组](../../apps/mobile/src/ui/codex/Sheet.tsx)并支持多级返回导航，按能力提供[权限与预设选择器](../../apps/mobile/src/ui/codex/SessionPermissionPicker.tsx)（含高风险完全权限二次确认）与[子代理/后台任务详情视图](../../apps/mobile/src/ui/codex/ActivityDetailViews.tsx)，交付物、导出预览与历史图片附件使用[全屏预览弹窗](../../apps/mobile/src/ui/codex/DeliverablePreview.tsx)。消息下方显示时间与复制/引用操作，跨日期分隔，审批与提问卡片支持原因/差异折叠与统一问答交互，工具、命令与可预览图片卡片在时间线内显示。输入区随键盘调整，返回首页时保留筛选和列表位置。 |
| [设备控制](../../apps/mobile/src/screens/DeviceControlScreen.tsx) | 总览显示能力、来源、待授权与任务入口。来源内按资源分类，列表保持紧凑并可搜索，授权、撤销和系统权限在详情处理。 |
| [账号管理](../../apps/mobile/src/screens/PlatformAccountScreen.tsx) | 顶部展示账号摘要，分组展示账号资料和本机接入，提供平台诊断及退出登录。 |
| [电脑管理](../../apps/mobile/src/screens/PlatformComputersScreen.tsx) | 列表展示每台电脑的图标、显示名、系统及连接或授权状态。详情分为显示、连接、通知三组。前台连接状态、后台开关与实际状态分别呈现，提醒类型和可选推送在通知组设置。显示名和图标在底部面板编辑。 |
| [设置](../../apps/mobile/src/screens/SettingsScreen.tsx) | 「通用」含通知与后台、手机能力与授权、外观与显示，「应用」含关于与更新。通知页分别显示权限、通道、后台服务、电脑计数和独立推送状态。外观页使用分段选项与减少动画开关。 |

## 主题与状态

- 颜色以[调色板](../../apps/mobile/src/ui/codex/palette.ts)为准。通过[主题 token](../../apps/mobile/src/ui/codex/tokens.ts)全局获取深浅色与按设置缩放的字号（`useCodexFonts()` / `useCodexFontScale()`），[系统栏边距](../../apps/mobile/src/ui/hooks/useScreenInsets.ts)统一顶底安全间距。画布、卡片、分隔线和按钮使用中性灰阶，警告与危险用语义色，轻提示统一经[提示条](../../apps/mobile/src/ui/components/ToastHost.tsx)在主要页面底部显示。
- [通用组件](../../apps/mobile/src/ui/codex/Primitives.tsx)提供按钮、列表行与卡片。统一文本颜色、按压反馈与禁用态，未知、等待、失败和已完成以标签或状态文本表达。
- 对话与[本机助手](../../apps/mobile/src/screens/LocalAssistantScreen.tsx)使用[聊天行](../../apps/mobile/src/ui/codex/ChatRows.tsx)和 Markdown 布局渲染消息、工具与命令结果。助手署名使用静态小头像。顶栏头像外圈和文字同步，连接状态优先于待处理、运行和回合结算。灰色表示空闲，灰蓝虚线表示同步或断线，靛蓝表示检索，紫色表示思考，蓝色表示处理，琥珀表示待审批，青色表示待回答，绿色表示完成，红色表示失败。系统偏好或设置中的「减少动画」开启时，运行态外圈与呼吸动画静止。[头像状态](../../apps/mobile/src/ui/brand/session-avatar-status.ts)
- [输入区](../../apps/mobile/src/ui/codex/Composer.tsx)常驻附件、命令与技能、模型摘要、语音和发送，按宿主能力提供权限预设快捷按钮。发送默认排队，正在实时更新的回合可另选介入。窄屏及放大字体时模型摘要可单独占一行。附件进度、重试和移除就地显示，选中的技能可从草稿移除。语音识别填入草稿，由用户决定是否发送。
- 设置、账号和电脑管理共用[管理页组件](../../apps/mobile/src/ui/codex/ManagementPage.tsx)。顶栏、卡片行、状态值及提示使用现有配色。中文操作标签、TalkBack 名称和 Android 返回遵循页面层级。图标按钮标注用途，触摸目标按 44dp 设计，窄屏与放大字号时右侧状态可移至下一行。[文字颜色测试](../../apps/mobile/test/ui.codex-text-color.test.mjs)覆盖显式文字颜色约定。

## 开屏与品牌

Android 原生启动页只显示浅色或深色背景。JS 层完成布局并加载主题后，由[启动入口](../../apps/mobile/App.tsx)播放一次 [Cetus 开屏动画](../../apps/mobile/src/ui/brand/SplashAnimation.tsx)。正常启动的最短播放时间为 650 毫秒，退出淡出 140 毫秒。需要等待手机接入时，开屏显示查询登记、连接托管网络或确认节点的进度，持续等待最多 5 秒后让出手机接入页。初始化失败时立即显示重试入口。系统减少动态效果开启时，等待期间使用静态画面，就绪后直接进入目标页面。位图和品牌几何数据见[品牌资源](../../apps/mobile/assets/brand)与[品牌组件](../../apps/mobile/src/ui/brand)。

## 界面验证

从仓库根目录运行以下命令，在 Android 模拟器或开发包查看实际页面。原生能力调整后用 `-Install` 重建并安装，平台环境按[开发与构建](development.md)配置。

```powershell
pwsh -File tools/android-env/dev-ui.ps1
```

[浏览器开屏预览](../../tools/ui-preview/README.md)可查看开屏时间线、主题和减少动态效果。托管登录、接入、实例导航、系统返回和字体度量在 Android 上验证。
