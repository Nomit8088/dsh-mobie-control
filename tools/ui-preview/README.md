# 移动端交互预览

这是按当前 App 配色、尺寸和品牌资源重画的独立 HTML，所有数据与操作均为模拟。可以直接离线打开；它不是 Android 原生截图，也不连接电脑或访问真实设备数据。

## 生成与打开

在仓库根目录执行：

```powershell
node tools/ui-preview/render.mjs connected dark
```

生成 `out/` 下的十七张页面，无需启动服务器。`out/` 是忽略的生成目录；修改源模块后需要重新生成。

| 页面 | 初始展示 |
|---|---|
| [总预览](./out/preview.html) | 深浅色控制页，可切换在线、认证中、离线、首次配对 |
| [会话](./out/preview-chat.html) | Markdown 回答、默认折叠的 compact 与工具组、会话指标和活动入口 |
| [附件选择](./out/preview-attachments.html) | 深浅色会话，附件菜单展开，已选示例图片与 PDF |
| [会话活动](./out/preview-activity.html) | 深浅色会话活动面板直接展开 |
| [设置](./out/preview-settings.html) | 设置与新会话 Agent 预设偏好 |

另有 `control-{connected,handshaking,offline,empty}-{dark,light}.html` 八张单主题页面，以及四个对应的深色旧链接别名。

## 可以操作的场景

- 回答使用 App 的 Markdown 解析结果重绘标题、粗斜体、列表、引用、表格与代码。表格在卡片内横滚，代码区限高 220px。
- compact 默认一行；点击展开完整 Markdown 摘要和主机统计，再次点击收起。正文限高 360px，可独立滚动。
- 连续工具调用合并为一个默认折叠的工具组，显示执行中、完成或失败数量。展开保留调用顺序，点击单条查看参数与输出。
- 模型选择遵循「模型 → 思考强度 → 一次应用」，返回或关闭不提交。新会话可跟随电脑默认，已有会话不提供该覆盖选项。配置按电脑与会话区分。
- 权限面板复用 App 中文标签、说明和确认文案。示例电脑声明四个权限选项，包括带 EXP 标识的自动审查；不会修改实际权限。
- 左侧＋展开「拍照 / 相册 / 文件」，添加、移除示例附件，最多六项。顺序为输入胶囊 → 已选附件 → 三个选择入口；收起后保留草稿。
- 无文字也可发送示例附件。首页发送会创建新模拟会话；切换会话或电脑会清理附件草稿。
- 会话活动支持子代理状态、只读消息、历史分页、工具详情，以及后台任务输出和确认停止。停止需刷新后才显示完成。
- 深浅主题分别持有交互状态，工作区、会话筛选、归档、置顶、拖动排序和设置预设继续可用。

## 验证与截图

```powershell
node tools/ui-preview/verify.mjs
```

使用本机 Edge/Chrome 的临时无头实例执行真实 DOM 点击并导出截图。默认自动寻找浏览器，也可设置 `UI_PREVIEW_BROWSER`。结束后关闭临时浏览器，不修改当前 DSH GUI 服务。

验证包括所有生成页面的脚本语法、折叠展开、工具详情、模型选择的提交时机、附件及活动交互、320px 窄屏溢出和浏览器异常。结果见 [verification.json](./out/verification.json)。

| 截图 | 内容 |
|---|---|
| [会话默认状态](./out/preview-chat.png) | 深浅色对照，compact 和工具组均折叠 |
| [compact 展开](./out/preview-chat-compact-expanded.png) | 独立滚动的历史摘要 |
| [工具组展开](./out/preview-chat-tools-expanded.png) | 连续调用列表与状态 |
| [工具详情](./out/preview-chat-tool-detail.png) | 参数和输出底部面板 |
| [Markdown](./out/preview-chat-markdown.png) | 标题、表格、列表、引用与代码 |
| [模型](./out/preview-chat-models.png) / [思考强度](./out/preview-chat-thinking.png) / [权限](./out/preview-chat-permissions.png) | 当前 App 的配置选择流程 |
| [首页](./out/preview-home.png) / [显示归档](./out/preview-home-archived.png) / [排序后](./out/preview-home-reordered.png) | 会话列表交互 |
| [附件](./out/preview-attachments.png) / [会话活动](./out/preview-activity.png) / [设置](./out/preview-settings.png) | 其余主要页面 |

同时更新 `shot-connected-dark.png`、`shot-connected-light.png`、`shot-offline-dark.png`、`shot-empty-dark.png`、`shot-handshaking-dark.png` 单主题截图。

## 开屏动效预览

```powershell
node tools/ui-preview/splash.mjs
node tools/ui-preview/verify-splash.mjs
```

使用 Node 24+。第一条生成可离线打开的 [开屏交互预览](./out/splash-preview.html)，支持播放、暂停、重播、拖动时间轴和减少动态效果；第二条使用本机 Edge/Chromium 验证过渡、窄屏、横屏和无障碍状态，并生成 [四阶段分镜图](./out/splash-storyboard.png)。两者复用 App 头像原始 PNG 和歌词插值表；HTML 是效果重绘，原生启动交接与自动退出由 App 生命周期测试和 Android 模拟器另行验证。生成目录保持 gitignore。

## 源码职责

- [render.mjs](./render.mjs)：生成页面，整体布局、配置和导航交互。
- [chat.mjs](./chat.mjs)：复用原生 Markdown 解析及统计摘要，绘制会话和折叠状态。
- [attachments.mjs](./attachments.mjs)：附件输入区和模拟草稿。
- [activity.mjs](./activity.mjs)：会话活动、任务详情和模拟状态变化。
- [verify.mjs](./verify.mjs)：浏览器交互检查与截图。

运行时 factory 会以 `toString()` 嵌入 HTML；所需依赖必须在函数内定义或显式传入，不能捕获模块级变量。生成器导入原生纯解析模块生成 Markdown AST，浏览器端只按 AST 绘制，避免维护第二套解析规则。
