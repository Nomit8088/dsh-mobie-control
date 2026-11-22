# App 视觉与交互规范

状态：当前维护。适用托管版 Android 界面。具体操作见[使用说明](usage.md)及[手机控制](device-control.md)。

## 界面结构

| 页面 | 布局与交互 |
| --- | --- |
| [登录](../../apps/mobile/src/screens/PlatformLoginScreen.tsx)与[手机接入](../../apps/mobile/src/ui/PlatformAdmission.tsx) | 复用鲸鱼标识、主题和表单样式。登录和手机接入分别展示当前操作，错误和审核状态就地更新。 |
| [首页](../../apps/mobile/src/screens/PlatformHomeScreen.tsx) | 鲸鱼顶栏提供菜单和会话搜索，横向电脑栏用来切换实例，右侧入口打开电脑管理和任务概览。 |
| [会话列表](../../apps/mobile/src/ui/codex/PlatformBusinessPanel.tsx) | 全宽工作区卡片显示当前筛选和数量，会话标题旁按能力展示定时计划、刷新和新建。会话行标注置顶和归档。 |
| [会话窗口](../../apps/mobile/src/screens/PlatformChatScreen.tsx) | 顶栏显示标题和连接状态，运行统计放在右上角详情。消息下方显示时间，跨日期分隔，工具活动在时间线内展开。输入区随键盘调整，返回首页时保留筛选和列表位置。 |
| [设备控制](../../apps/mobile/src/screens/DeviceControlScreen.tsx) | 总览显示能力、来源、待授权与任务入口。来源内按资源分类，列表保持紧凑并可搜索，授权、撤销和系统权限在详情处理。 |
| [设置](../../apps/mobile/src/screens/SettingsScreen.tsx) | 依次提供账号、手机能力、外观与关于。外观设置含跟随系统、深浅色、字号和简化渲染。 |

## 主题与状态

- 颜色以[调色板](../../apps/mobile/src/ui/codex/palette.ts)为准。通过[主题 token](../../apps/mobile/src/ui/codex/tokens.ts)获取深浅色与字号。画布、卡片、分隔线和按钮使用中性灰阶，警告与危险用语义色。
- [通用组件](../../apps/mobile/src/ui/codex/Primitives.tsx)提供按钮、列表行与卡片。统一文本颜色、按压反馈与禁用态，未知、等待、失败和已完成以标签或状态文本表达。
- 对话使用[聊天行](../../apps/mobile/src/ui/codex/ChatRows.tsx)渲染消息、工具与待处理卡。添加的附件在输入区单独显示上传状态，失败与正在上传分别提示。语音识别填入草稿，由用户决定是否发送。
- 设置和设备管理保留中文操作标签、表单可访问名称及 Android 返回层级。图标按钮标注用途，触摸目标按 44dp 设计，窄屏与放大字号时保留换行空间。[文字颜色测试](../../apps/mobile/test/ui.codex-text-color.test.mjs)覆盖显式文字颜色约定。

## 开屏与品牌

Android 原生启动页只显示浅色或深色背景。JS 层完成布局并加载主题后，由[启动入口](../../apps/mobile/App.tsx)播放一次 [Cetus 开屏动画](../../apps/mobile/src/ui/brand/SplashAnimation.tsx)。正常启动的最短播放时间为 650 毫秒，退出淡出 140 毫秒。需要等待手机接入时，开屏显示查询登记、连接托管网络或确认节点的进度，持续等待最多 5 秒后让出手机接入页。初始化失败时立即显示重试入口。系统减少动态效果开启时，等待期间使用静态画面，就绪后直接进入目标页面。位图和品牌几何数据见[品牌资源](../../apps/mobile/assets/brand)与[品牌组件](../../apps/mobile/src/ui/brand)。

## 界面验证

从仓库根目录运行以下命令，在 Android 模拟器或开发包查看实际页面。原生能力调整后用 `-Install` 重建并安装，平台环境按[开发与构建](development.md)配置。

```powershell
pwsh -File tools/android-env/dev-ui.ps1
```

[浏览器开屏预览](../../tools/ui-preview/README.md)可查看开屏时间线、主题和减少动态效果。托管登录、接入、实例导航、系统返回和字体度量在 Android 上验证。
