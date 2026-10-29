# 移动端交互预览

状态：当前维护。按当前 App 的页面、配色和品牌资源重画的独立 HTML，数据与操作均为模拟。可直接离线打开；不是 Android 原生截图，不连接电脑，不访问真实手机资源。

## 生成与打开

从仓库根目录运行，使用 Node.js 24+：

```powershell
node tools/ui-preview/render.mjs connected dark
node tools/ui-preview/verify.mjs
```

第一条生成 22 张页面与 `out/preview-manifest.json`；第二条用本机 Edge/Chrome 临时无头实例执行 DOM 交互并生成 PNG 截图及 `out/verification.json`。无需启动服务器，不影响当前 DSH GUI。找不到浏览器时设置 `UI_PREVIEW_BROWSER` 为可执行文件路径。

`out/` 是忽略的生成目录，修改源模块后需重新生成。下表路径相对本目录，运行后才存在，不是仓库随附文件。

| 页面 | 初始展示 |
| --- | --- |
| `out/preview.html` | 当前首页，深浅色对照，可切换在线、认证中、离线和首次配对 |
| `out/preview-chat.html` | 新任务卡、会话活动、队列入口、Markdown、compact 和工具组 |
| `out/preview-tasks.html` | 与参考图一致的两项已完成清单，默认收起，可展开 |
| `out/preview-goal.html` | 独立目标栏、任务清单及目标管理详情，支持目标状态场景切换 |
| `out/preview-queue.html` | 待发送队列弹层，两条消息及取消排队、立即发送 |
| `out/preview-device-control.html` | 手机能力与授权总览，可进入来源、分类资源、详情和待授权 |
| `out/preview-local-assistant.html` | 本机助手初始页、模型来源示意及手机授权入口 |
| `out/preview-settings.html` | 电脑管理、手机授权、新会话预设及外观设置 |
| `out/preview-attachments.html` | 附件菜单、示例图片与 PDF 草稿 |
| `out/preview-activity.html` | 子代理与后台任务活动面板 |

另有 `control-{connected,handshaking,offline,empty}-{dark,light}.html` 八张单主题页面，以及四个深色旧链接别名。手机画布 390×844；验证截图默认 1200×1150，并检查 320px 窄屏。

## 当前页面交互

### 任务与待发送队列

- 任务卡展示状态数量，未完成时自动展开、全部完成后默认收起；用户手动展开或收起后保持选择。活动与队列入口共用一条紧凑横条。
- 队列卡始终保留「取消排队 / 立即发送」，右上铅笔可编辑已确认的纯文本消息；多行草稿原位保存或取消，成功保留原消息标识，失败保留草稿。含附件、待确认、缺能力、离线或操作中禁用编辑；空白及超过 32000 字符禁用保存。关闭或切换会话清理草稿。取消删除原消息；立即发送把同一消息移到 next-step，并保持可取消。
- 模拟操作有短暂处理状态，锁定队列按钮，完成后更新计数；两个主题状态隔离。
- 页面外可切换运行中、空闲、待确认、含附件、仅可查看、状态未知、不支持投影、请求失败、空队列和断线，也可模拟任务从进行中到完成。这些按钮是预览控制。
- 空闲禁用立即发送；待确认项不能操作；缺操作能力保留禁用按钮并提示更新。未知和不支持不显示虚假的零条。
- 运行中的模拟会话输入文字后进入待确认队列，再模拟电脑确认；新会话输入直接展示模拟消息。附件场景继续使用示例草稿。

### 命令与技能

- 会话空闲且输入为空时点输入区斜线打开「命令与技能」，默认「命令」。顶部两页签显示各类未筛选总数，加载中隐藏计数；搜索仅匹配当前类名称或说明，切换页签保留 query，重新打开恢复默认命令与空搜索。
- 命令说明为「直接执行当前会话操作」；技能说明为「插入输入框，发送后调用」。筛选输入随当前类显示「筛选命令 / 筛选技能」。当前类的无匹配、空目录、请求失败与不支持独立展示，不遮挡另一类。
- 无参数命令直接模拟执行；有参数命令先填写并确认，返回保留分类与搜索。技能仅插入 `/name` 手势，保留已有草稿及去重规则，发送后才产生模拟消息。带附件命令、同名冲突技能保持禁用，「仅手动调用」技能仍可选。
- 会话页面外新增目录场景按钮，覆盖完整长目录、加载、两类分别为空/失败/不支持。这些是预览控制，不属于 App 用户操作；两个主题的分类、query 和插入状态隔离。
- 预览专用 CSS 直接写在 [render.mjs](render.mjs)：页签、44px 点击区域、300px 列表滚动与长文字换行，复用现有主题 token，适配 320px 手机画布。

### 目标管理

- 目标栏位于会话标题下、任务卡前；目标与 Todo 清单独立，包含状态、单行摘要、详情入口和独立暂停/恢复按钮。已完成目标仍可查看、编辑和清除。
- 使用真实嵌套持久投影 `{ goal: { id, revision, objective, phase, maxGoalRounds }, roundsStarted, createdAt, updatedAt }`，实时 `activation` 单独模拟。active+armed 可暂停；active+disarmed、paused 和 blocked 在预算剩余时可恢复；未知执行状态不猜测按钮。
- 详情显示完整内容、状态、已开始轮数和上限、受阻原因；编辑多行内容与正整数上限，保存不改变原 phase/activation。上限可以小于已开始轮数，此时恢复保持禁用。
- 草稿固定原目标 id/revision。版本冲突保留草稿、停止提交，刷新后仍须取消旧草稿再重新编辑，不自动重试。缺能力、旧投影与断线只读；读取失败不冒充无目标。
- 清除先确认「清除目标后将停止自动继续，当前回合与会话记录保留。」；仅移除目标，保留聊天、任务和当前执行状态。
- 页面外按钮覆盖自动继续、待恢复、暂停、受阻、预算耗尽、完成、执行状态未知、旧投影、只读、断线、版本冲突、读写失败及无目标。全部为模拟数据。

### 手机能力与授权

- 总览有待授权请求时，顶部展示最多两条来源、资源及操作摘要；点摘要直达详情，点卡片标题查看全部。无请求时不展示空的重复入口。
- 设置或本机助手可进入总览；按本机助手、在线电脑、离线电脑分别管理来源。
- 来源详情进入应用、文件与目录、相册、日历四类资源；支持搜索、详情范围回填、保存和撤销。返回列表保留搜索，未保存的开关不产生授权。
- 系统权限与来源授权分别展示；模拟系统权限变化不会自动授予来源访问。长期授权、仅当前任务和未授权有独立摘要。
- 待授权流程核对申请目标与实际资源，选择存在差异时需要确认，批准仅对原任务有效；停止任务清理对应临时授权。
- 暂停全部访问、来源停用、最终提交前确认及访问记录均使用模拟状态，不调用系统设置、资源选择器或真实权限接口。

### 首页、会话与设置

- 电脑标签使用与会话/工作区相同的稳定身份；已选在线电脑进入电脑管理，认证中不重复连接，离线显示当前电脑的连接入口。
- 抽屉包含本机助手、设置、刷新和仅在线可用的断开。发送箭头始终位于输入区最右侧，空内容或断线时置灰，输入文字或添加附件后启用，清空后仍保留。空输入时箭头左侧独立显示操作：首页滑杆打开快捷控制，聊天运行时为停止方块、空闲为命令 slash；有输入且运行时显示发送模式入口，普通发送默认排队，面板提供排队发送与立即发送。
- 会话支持 Markdown、默认折叠的 compact 和连续工具组，单条工具可查看参数与输出；表格横滚，代码限高 220px，compact 正文限高 360px。
- 模型与权限合并为无边框紧凑行：模型文字与箭头占剩余宽度，权限用盾牌、短标签及箭头，均保留 44px 命中范围。模型遵循「模型 → 思考强度 → 一次应用」，取消不提交；权限预设保留后果确认；Agent 预设偏好按电脑保存，只用于新会话。
- 附件菜单支持拍照、相册、文件示例，最多六项；工作区、会话筛选、归档、置顶及长按拖动排序保留。
- 设置显示电脑管理、手机授权、跟随系统/深浅主题、字号、简化渲染及源码版本。字号演示覆盖任务卡与列表；本机助手的登录、凭据及发送仅展示入口，不执行真实请求。

## 验证与截图

验证器按生成清单检查当前 22 张页面，避免旧输出目录中的历史文件干扰验证；导航确认目标 URL 加载完成，截图统一回到网页顶部。浏览器结束后关闭临时实例。

覆盖脚本语法、命令/技能分类及总数、保留搜索的分类切换、当前类空态/失败/不支持、加载隐藏计数、无参数/带参数命令与技能插入后发送、任务自动/手动折叠、同横条入口、紧凑配置与发送模式、队列取消/插话/原位编辑与失败草稿、待授权摘要与直达、来源授权隔离、搜索与范围回填、任务资源差异确认、模型提交时机、附件、活动、首页排序、320px 窄屏与浏览器异常。HTML 验证不代表 Android 原生布局、系统授权或设备联调通过。

| 截图 | 内容 |
| --- | --- |
| `out/preview-palette-commands.png`、`out/preview-palette-skills.png` | 命令、技能长列表的深浅主题对照 |
| `out/preview-palette-switch.png`、`out/preview-palette-search.png`、`out/preview-palette-empty.png` | 独立分类切换、保留搜索词、当前类无匹配 |
| `out/preview-palette-loading.png`、`out/preview-palette-commands-error.png`、`out/preview-palette-skills-error.png` | 加载隐藏计数、分类错误隔离 |
| `out/preview-palette-320.png`、`out/preview-palette-args.png`、`out/preview-palette-inserted.png` | 320px、命令参数确认、技能仅插入 |
| `out/preview-chat.png`、`out/preview-tasks.png` | 当前会话与任务卡，深浅色对照 |
| `out/preview-tasks-collapsed.png` | 任务收起后的数量摘要 |
| `out/preview-goal.png`、`out/preview-goal-detail.png`、`out/preview-goal-edit.png` | 独立目标栏、目标详情和多行编辑 |
| `out/preview-goal-blocked.png`、`out/preview-goal-conflict.png`、`out/preview-goal-read-only.png`、`out/preview-goal-clear-confirm.png` | 受阻、CAS 草稿保留、只读及清除确认 |
| `out/preview-queue.png`、`out/preview-queue-steered.png` | 队列卡与已提交插话状态 |
| `out/preview-queue-edit.png`、`out/preview-queue-edited.png`、`out/preview-queue-edit-failed.png` | 多行编辑、原位保存与失败草稿 |
| `out/preview-send-empty.png` | 空输入保留灰色发送箭头，与停止按钮分开 |
| `out/preview-send-mode.png` | 可见发送模式入口及排队/立即发送选择 |
| `out/preview-queue-read-only.png` | 缺队列操作能力的禁用提示 |
| `out/preview-device-control.png`、`out/preview-phone-sources.png` | 手机授权总览与来源 |
| `out/preview-phone-resources.png`、`out/preview-phone-resource-detail.png` | 搜索结果、来源长期范围和系统权限 |
| `out/preview-phone-request.png` | 核对实际资源差异与任务批准 |
| `out/preview-local-assistant.png`、`out/preview-settings.png` | 本机助手与设置 |
| `out/preview-chat-compact-expanded.png`、`out/preview-chat-tools-expanded.png`、`out/preview-chat-tool-detail.png` | compact、工具组及详情 |
| `out/preview-chat-markdown.png`、`out/preview-chat-models.png`、`out/preview-chat-thinking.png`、`out/preview-chat-permissions.png` | 回答排版及配置流程 |
| `out/preview-home.png`、`out/preview-home-archived.png`、`out/preview-home-reordered.png` | 首页、归档筛选及排序 |
| `out/preview-attachments.png`、`out/preview-activity.png` | 附件与活动 |

同时生成在线深浅色、离线、首次配对及认证中的单主题 `shot-*.png`。

## 开屏动效预览

```powershell
node tools/ui-preview/splash.mjs
node tools/ui-preview/verify-splash.mjs
```

复用 App 品牌 PNG 和歌词插值表，生成 `out/splash-preview.html` 与 `out/splash-storyboard.png`；播放、暂停、拖动时间轴及减少动态效果可交互。原生启动交接另由 Android 验证。

## 源码职责

- [render.mjs](render.mjs)：生成清单、布局、导航、首页及设置。
- [session.mjs](session.mjs)：当前任务卡、队列场景与模拟操作状态。
- [goal.mjs](goal.mjs)、[verify-goal.mjs](verify-goal.mjs)：独立目标栏、详情管理、模拟 CAS 与状态回归。
- [device-control.mjs](device-control.mjs)：分层手机授权、资源范围及任务请求。
- [chat.mjs](chat.mjs)：复用原生 Markdown 解析及统计摘要，重画聊天内容。
- [attachments.mjs](attachments.mjs)、[activity.mjs](activity.mjs)：附件草稿及会话活动。
- [verify.mjs](verify.mjs)、[verify-current.mjs](verify-current.mjs)：浏览器交互、当前页面回归与截图。

运行时 factory 以 `toString()` 嵌入 HTML，依赖须在函数内定义或显式传入，不捕获模块变量。新增页面同时更新生成清单与验证。
