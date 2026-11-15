# 移动端控制界面视觉规范（ChatGPT / Codex 风格）

> 文档状态：当前维护的 UI 基线。源码路径相对 apps/mobile；日期标明的调整保留设计依据。导航、队列和手机授权现状同时参见[使用说明](usage.md)与[手机控制](device-control.md)。

> 参考：OpenAI ChatGPT 手机版主界面（用户提供的 1200x2670 截图）。
> 目标：以「手机控制电脑」为首页主线，显示电脑在线状态、待处理审批/提问、
> 会话列表与新建任务输入；点击会话后进入已有的聊天详情页继续任务。
> 2026-10-20 用户明确选择 ChatGPT 的 Codex 远程控制页作为逻辑与风格参考；
> 移除此前新增的彩色工作台口号、统计卡片、会话图标底块和装饰性投影。
> 旧的新拟物（Neumorphism）皮肤见[历史视觉设计](../archive/design/mobile-ui-style.md)，已弃用。

## 1. 结构对照（截图 -> 实现）

| 截图元素 | 实现位置 |
|---|---|
| 顶栏 菜单 / 鲸鱼娘头像（纯图标）/ 搜索 | src/ui/codex/AppBar.tsx -> CodexAppBar（`avatar`）+ src/ui/brand/WhaleAvatar.tsx（`variant="plain"`） |
| 搜索输入条 | CodexSearchBar（同一文件） |
| 横向设备胶囊：全部 / 圆点+电脑名 / 添加电脑 | CodexChipRail + src/ui/codex/view-model.ts#buildDeviceChips |
| 灰色说明句「连接到你的电脑，以加载最近的对话串。」 | CodexControlScreen 离线分区 |
| 「无法连接 · NOMIT / DAISY」列表行 | CodexControlScreen 离线分区（ListRow） |
| 顶栏下的工作区横条（点击开选择弹层） | src/ui/codex/WorkspaceRail.tsx（`WorkspaceStrip`） |
| 会话分组标题行：`[▾/▸] [工作区 · N] [路径]` | src/ui/codex/SessionGroupHeader.tsx（`SessionGroupHeader`） |
| 会话卡片左侧 6 点手柄（点击菜单 / 长按拖拽） | src/ui/codex/SessionRow.tsx（`GripIcon` + `PanResponder`） |
| 「会话 · N」标题行的归档筛选按钮 | SessionRow 上方的 `CodexControlScreen` trailing + src/ui/codex/SessionSheets.tsx（`ArchivedFilterSheet`） |
| 底部悬浮胶囊：+ / 输入框 / 独立操作 / 常驻发送箭头 | src/ui/codex/Composer.tsx |
| 滑出侧栏（左上菜单） | src/ui/codex/Sheet.tsx -> Drawer（`brand` 槽位放锁标） |
| 底部弹层（快速操作、快捷控制） | CodexSheet + SheetRow |
| 助手回复署名（头像 + 产品名 + 实时状态） | src/ui/brand/WhaleAvatar.tsx -> ReplySignature |

参考截图的产品名是 OpenAI 的 "Codex"，而本 App 控制的是 DeepSeek Harness。
所有出现产品名的位置都换成 DSH 自己的品牌资产，规则见 §6。

## 2. 颜色与形状

颜色只有一套**中性灰阶 + 单色墨**，没有强调色填充（在线点用绿色，危险用红色）：

- 画布 #000000（深色）/ #ffffff（浅色）；卡片 #121214 / #ffffff
- 分隔线 #18181b（深色）/ #f0f0f1（浅色），1px
- 胶囊：未选中 #121214 + #27272a 边框，选中 #27272a + #3f3f46 边框
- 主按钮 = 白底黑字（浅色主题下反转为黑底白字）
- 圆角：胶囊 18 / 卡片 16 / 弹层 24 / 输入胶囊 28
- **禁止**：渐变、双层投影、描边发光、大面积强调色块

数值与文字色统一在 src/ui/codex/palette.ts（纯数据，Node 与 RN 共用）；
运行时通过 useCodexColors()（src/ui/codex/tokens.ts）取当前主题调色板。

### 2.1 会话页三层表面（必须肉眼可分）

会话详情页纵向叠了三层同色系表面。早先三层都用 `bg`/`bgElevated`，结果顶部
「会话信息条 + 会话活动条」与消息列表糊成一片，用户反馈「辨识度过低」。现在
三层各自有独立 token，**深色由深到浅、浅色由浅到深，层层后退**：

| 层 | Token | 深色 | 浅色 | 用在哪 |
|---|---|---|---|---|
| 标题栏 | `bgHeader` | `#101013` | `#F1F1F3` | `ChatScreen` 顶栏（返回 / 标题 / 上下文信息） |
| 会话卡片 | `bgSection` | `#24242B` | `#E4E4E9` | 任务进度、会话活动入口（1px `border` 描边 + 圆角） |
| 会话画布 | `bg` | `#000000` | `#FFFFFF` | 消息列表；输入胶囊区也用 `bg` 填充 |

对比度（WCAG 相对亮度比，越小越接近；卡片 vs 画布是「能不能看出是张卡」的关键）：

| 对照 | 深色 | 浅色 |
|---|---|---|
| 会话卡片 vs 画布 | **1.36** | **1.27** |
| 标题栏 vs 画布 | 1.11 | 1.13 |
| 标题栏 vs 会话卡片 | 1.23 | 1.12 |

标题栏刻意只比画布亮一点：它是「回家路径」的背景，不该和内容卡片抢注意力；
真正要跳出来的是卡片。初版把卡片定成 `#1B1B20`（比值 1.22），实机上仍偏糊，
按上表抬高到 `#24242B` / `#E4E4E9`。

三条约束（改配色时按这个顺序检查）：

1. 卡片底色**不能**等于画布底色，也不能只靠分隔线区分——辨识度必须来自面
   本身的色差 + 圆角 + 描边。卡片 vs 画布比值低于约 1.25 时，实机上会重新糊掉。
2. 卡片是**内缩**的：横向 `SECTION_CARD_INSET`（12）的外边距，纵向
   `SECTION_CARD_GAP`（6）的间距，两个值都从 `palette.ts` 导出，多个卡片对齐。
3. 输入胶囊的容器必须是**不透明** `bg`。它绝对定位悬浮在列表之上，透明时消息
   会从胶囊与附件条之间的缝隙里透出来，看起来像回答「突破了问答窗口」。

## 3. 交互

- 用户消息附件独立放在正文气泡上方，保持原始附件顺序；仅附件消息不留空白正文气泡。图片展示有比例约束的圆角缩略图，加载占位、失败重试与缺能力提示分别表达；点击已加载图片进入全屏 contain 大图，关闭按钮和 Android 返回退出，切换会话/电脑/绑定/连接关闭旧预览。
- 文件卡片使用类型图形和扩展名徽标，文件名最多两行、元数据包含类型及已知大小；区分 PDF、文档、表格、演示、代码、文本、压缩与音视频，无扩展名使用通用图标。浅深主题复用现有墨色和卡片表面，窄屏保持边界；静态文件卡不伪装成可打开按钮。

- 任何一行列表点按：整行 bgRow 轻微提亮，不做位移/缩放。
- 会话行：标题 + 运行中/当前/已置顶徽标 + **只有相对时间**（卡片上不再显示项目地址，
  但 `filterSessions` 仍可用工作目录搜索），右侧细箭头。
- 会话行的左侧 6 点手柄（44×44 命中区）：
  - **点击** → 会话菜单弹层，行序固定为 置顶/取消置顶（宿主支持时）、重命名、分叉会话、
    归档/取消归档（宿主支持时）；**不提供**「复制 Session ID」（RN 0.88 无 Clipboard，不引入原生模块）。
  - **长按 ≈250ms** → 进入同工作区非置顶会话的拖拽排序：拖拽行浮起（`elevation` + 背景 + 阴影），
    邻行按被拖行的实际高度让位，容忍按住时的小幅抖动；长按前已明显移动视为滚动，取消后不误开菜单。
    拖拽期间关闭原生列表手势滚动及下拉刷新，手指停在列表上下边缘时自动滚动；落点包含滚动偏移和松手时的最终坐标。
    松手后先显示落点顺序与“正在保存顺序”，禁止重复拖动，失败撤销预览；使用目标下一行作为 `beforeSessionId`。
    当前分页尚未加载完时，先加载下一条同组非置顶锚点，取不到则取消保存；只有确认整个容器末尾才省略参数。
    用 RN 核心 `PanResponder` + `Animated` 实现，不引入 gesture-handler / reanimated。
  - 拖拽的 `targetIndex` 是移动后的最终下标：`sessionDropTarget` 根据实测行中心的边界给出槽位，
    `dropBeforeSessionId` 在移除被拖行后的数组里取该槽位的下一行；长标题换行不会用固定高度误算。
    手势开始后固定会话、起始位置和列表范围；切换电脑、绑定、工作区、筛选或列表顺序时取消，卸载时清理计时器。
  - 手柄始终可见，短按菜单继续可用；置顶行固定在前，取消置顶后可参与普通排序。搜索态、缺少 `session/reorder` 或保存期间禁拖，并显示原因。
  - 保存成功后同时失效本地页缓存及客户端在途列表请求，重新加载时保留此前已加载的数量；旧电脑或旧筛选的迟到结果不能改当前顺序。
  - 搜索结果保持上游相关度顺序，不做排序投影。未归属（未分组）会话同样可拖，容器由桥接负责。
- 归档会话的可见性由「会话 · N」标题行的筛选按钮控制：隐藏已归档（默认）/
  全部对话（显示已归档）/ 仅显示已归档。非默认模式时按钮上有一个强调色圆点。
  归档行的降级样式（`textTertiary` 标题 + 「已归档」徽标）只看 `session.archived === true`，
  **与当前筛选模式无关**：切换筛选失败时上一模式取回的归档行仍会被正确标注，不会冒充普通会话。
  宿主没有归档集合（无 `workspace/list`）时不显示该按钮。
- 会话列表上方会在刷新失败时显示一条内联错误横幅（`sessionsError` + 「重试」按钮调
  `refreshSessions`），与「正在连接电脑」横幅同风格——失败时列表保留的是旧数据，必须让用户知道。
- 工作区切换是**顶栏下方的一条横条**（`WorkspaceStrip`，src/ui/codex/WorkspaceRail.tsx），
  与「会话活动」横条完全同款：同样的内缩卡片、44dp 高、`bgSection` 底 + 1px 描边，
  结构为 `[工作区标记] 工作区  <当前工作区名>  <N 个工作区 · M 个会话>  ›`。
  点整条打开底部弹层选择工作区（含搜索、路径、会话数、刷新、当前项打勾）。
  - 刻意**不用**一排可选卡片：那会和会话列表抢注意力、把第一条会话往下推，还得另配一个
    「管理」入口才能看路径；一条横条 + 一个弹层，与这一屏其它次级入口的交互一致。
  - 弹层里空的工作区必须可选，否则无法在其中创建第一个会话（handoff 2026-10-19 §4 决策 3）；
    「未分组」只在真的有未分组会话或正被选中时出现，常驻一行「未分组 · 0」只是噪音。
  - 分组标题行因此只剩 `[▾/▸] [工作区 · N] [路径]` —— 纯展开/折叠，不再有「当前」/
    「设为当前」两种长相不同的按钮重复出现。
  - 工作区归属在创建时定死，**不提供**「移动到工作区」。
- 归档一个 `running` 会话会先停止当前回合与后台任务，因此先弹确认再以
  `stopActivity: true` 提交；未运行的会话直接归档。
- 会话目标使用任务卡之前的独立紧凑栏：靶心图标、阶段短标签、单行目标摘要、详情箭头及独立 44dp 暂停/恢复按钮。完成目标仍可进入详情清理；没有目标时隐藏。active 的自动继续状态未知时不猜测，旧投影仅可查看。
- 目标详情显示完整正文、已开始轮数/总上限及受阻原因；编辑内容和轮数使用键盘避让，多端 revision 变化时保留草稿但禁保存，取消后按最新值重新编辑。清除位于详情底部并确认，明确保留当前回合与历史，不与停止按钮混用。
- 任务清单保留独立圆角卡片：列表图标、任务标题、状态数量和右侧展开箭头；未完成时默认展开，全部完成后默认收起。用户手动展开或收起优先于后续状态更新，切换电脑或会话重置。已完成用绿色圆点、进行中用主题警示色圆点、待处理用空心圆点，正文正常字重、不加删除线并允许换行；长清单在卡片内滚动，上限 160dp。
- 会话活动与待发送队列共用一条 44dp 内缩状态卡，各占一半独立点击；摘要为活动运行数和队列数量，未知、离线、失败分别表达，详细信息进入对应弹层。
- 待发送队列弹层沿用 `bgSheet`，消息独立放入 `bgRow` 圆角描边卡片，依次展示序号、短状态、正文和「取消排队 / 立即发送」。右上铅笔按钮编辑已确认的纯文本消息，多行编辑时切换为保存/取消编辑，失败保留草稿；混合附件与待确认消息禁止编辑。编辑弹层随键盘避让。操作最小触摸范围 44dp，窄屏或大字号允许按钮换行，删除重复原理说明。
- 输入区模型/权限为无框紧凑行，模型占剩余宽度，权限保留图标和文字；视觉行高 36dp，按钮上下各扩 4dp 命中范围。配置弹层、风险确认和独立选择行为保持。
- 输入框最右侧常驻发送箭头，无文字/附件、断线或发送中禁用；输入后启用，清空后仍保留原位。空输入时箭头左侧另有独立操作：首页滑杆打开快捷控制，聊天运行时为停止方块、空闲为命令斜线；有内容且运行时该位置显示发送模式滑杆，可选择排队或立即发送，长按可用的发送箭头也可选择。图标均保留中文无障碍标签，按钮命中范围至少 44dp。
- 命令与技能弹层使用顶部等宽页签，显示各自已载入总数；选中项以底色与字重区分，并提供 tab/selected 无障碍语义。页签与搜索框固定在列表上方，列表只显示当前分类；切换保留搜索词并回到列表顶部。命令提示直接执行，技能提示插入输入框后发送调用；空态与错误按分类显示，按钮触摸范围至少 44dp。
- 队列按钮固定展示；等待确认、断线、宿主缺少能力及请求处理中以禁用态表达，缺少能力给出简短更新提示。取消与立即发送分别显示各自处理状态，错误就地显示。忙态包含流式响应和运行中的工具，切换会话关闭弹层并清理临时状态。
- 待处理卡：审批只有「允许一次 / 拒绝」两种答案；提交中不等于成功（协议 7.5）。
- 首页输入始终先创建并打开一个新会话，再发送 `queue` 指令；不会自动选最近会话并打断它。
- 新建失败、订阅失败或创建过程中切换电脑时，不发送指令；已有会话从列表进入，在聊天详情页继续。
- 设备胶囊与侧边栏电脑行只负责切换连接或重连；再次选择当前在线电脑留在首页。详情从“设置 → 电脑管理”或侧边栏的“电脑管理”进入。
- 电脑管理保留全部配对行：左侧六点手柄长按排序，行主体打开详情，右侧独立“显示”开关；操作开关不触发行点击。首页与侧边栏按保存顺序过滤隐藏项，管理页仍显示隐藏电脑。
- 隐藏当前电脑保留会话和连接，首页单独标明当前电脑名称与状态；全部隐藏时显示管理入口。显示偏好不控制通知、后台连接或资源授权。
- 当前协议主连接一次订阅一台电脑，会话与输入明确归属于当前连接的电脑，不宣称跨电脑汇总。

### 3.1 会话页顶栏与语音入口

顶栏只有返回、可收缩的标题/状态区和一个会话菜单。标题区使用 `flex: 1` 与 `minWidth: 0`，标题与状态各限一行；生成状态合入状态行。导出、插件和完整指标放入菜单，避免多个固定宽度按钮压掉标题。

- 右侧 `SessionContextChip`（src/ui/codex/SessionInfo.tsx）为 44dp 高的单一目标、最大宽度 112dp：18dp 上下文环、百分比与「⋯」。轮数、步数及速率在弹层展示。
- 环使用 40 根径向短刻度，取 `textSecondary` 与 `bgPill`；占用未知时画空环并显示 `—`，不编造 0%。
- 点击打开 `SessionInfoSheet`：顶部依次为导出对话、插件交互（仅电脑支持时）、重命名；下方是完整会话指标、占用比例、启发式组成和口径说明。
- 输入区的麦克风为模型/权限行右侧独立的 44dp 目标，展开后才显示语音面板。面板提前披露系统识别可能联网、仅填草稿，点击“开始说话”启动；聆听时显示“完成”，右上关闭立即取消。
- 识别状态和错误在语音面板内展示；没有识别服务时提供“打开语音输入设置”，永久拒绝权限时提供麦克风设置入口。关闭面板后隐藏披露和状态，保留紧凑配置行与输入框。
- 离开底部时不使用居中浮层。右侧 28dp 轮次条只画短横线，最新在下，点按或拖动跳转；阅读位置恢复提示留在左上，不盖住正文。
- 文件预览顶栏是单行：返回、可伸缩标题和 44dp 图标/短文字操作，不再横排大胶囊按钮。
- 数据未知时显示 `—`（速率未知时省略 `·`，轮数未知时只写步数）；上下文环只在分子与上限都存在时填充（见 §3.2）。

### 3.2 上下文指标的口径

与 DSH 自己的 ContextMeter（`dsh-client-ui-conversation` 的 `contextOccupancy`）
保持一致，实现在 `src/ui/codex/session-info.ts`（纯函数，Node 可测）：

| 展示 | 来源与口径 |
|---|---|
| 上下文 `P%` | `contextPressure.projectedTokens ?? pressureTokens` ÷ `contextWindow`，四舍五入到整数，仅显示时钳到 100 |
| 分段条 | 用 `contextBreakdown` 三桶比例**缩放**到上行的 P%，不是第二个总数 |
| 组成 `~2.2K / ~153K / ~74.2K` | `contextBreakdown` 的启发式估算，标注 `~`；三者之和与占用总数不相等属正常 |
| 步数 / 速率 | 同 §指标口径（见 docs/archive/design/mobile-dsh-controls.md） |


## 4. 可访问性

### 手机授权中心的分层列表

- 总览只放能力状态、来源、待授权和任务等入口或摘要；应用和文件资源不直接平铺成大按钮。
- 来源详情按应用、文件与目录、相册、日历分类。资源页使用可搜索的紧凑列表，整行可点，显示名称、必要身份与当前来源的授权摘要。
- 选择一项进入资源详情，显示当前来源和可授予范围；保存与撤销在本详情完成。返回列表保留搜索与浏览位置，Android 返回键逐级返回。
- 系统权限与来源授权分别显示。相册、日历申请或进入系统设置后，以返回 App 时读取的实际状态为准；单项处理中不禁用全页，也不阻止停止任务。
- 待授权使用列表及请求详情，资源差异确认和仅当前任务的批准范围保持明确。

- 所有图标按钮都有中文 accessibilityLabel。
- 触摸目标 >= 44dp；芯片高 36dp 但带 hitSlop。
- 文本对比度：正文 #ffffff/黑底 或 #0d0d0d/白底；次要文本仍达 WCAG AA。
- 图标是 View 现画的线性图标（不引入图标字体依赖）。

## 5. 设计预览（无模拟器时）

### 5.1 静态预览（秒级，不需要 Android 环境）

    node tools/ui-preview/render.mjs offline dark     # 截图里的离线态
    node tools/ui-preview/render.mjs connected dark   # 在线控制态
    node tools/ui-preview/render.mjs empty dark       # 未配对空态
    node tools/ui-preview/render.mjs offline light    # 浅色

输出 `tools/ui-preview/out/` 下的控制页及会话、任务、队列、手机授权、设置等交互场景（已加入 .gitignore）。生成器直接复用 `palette.ts`；手机视口为 390×844，默认深浅色对照，浏览器验证使用 1200×1150 画布，并单独检查 320px 窄屏。入口及产物详见[预览工具](../../tools/ui-preview/README.md)。

首页布局另有真实浏览器验收：

    node tools/ui-preview/render.mjs connected dark
    node tools/ui-preview/verify.mjs

`verify.mjs` 会断言首页的既有约束（顶部只有一行 chip 药丸、没有「已连接」整行、
顶栏下方有一条可点的工作区横条（点击开选择弹层）、分组标题行只剩展开/折叠、卡片有手柄且 meta 只有相对时间、
归档筛选三种模式的可见性切换、手柄菜单不含「复制 Session ID」），并用真实 pointer 事件跑一次
**向下拖拽一格**的回归（T5-F1：曾经的 off-by-one 会让行回跳）与**搜索态手柄仍可达**
（T5-F3），产出 `out/preview-home.png`、`out/preview-home-archived.png` 与
`out/preview-home-reordered.png` 三张截图供人工核对。它同时禁用浏览器缓存，
避免重新生成后仍验到旧页面。

需要 PNG（贴 PR / 对比截图）时用本机 Edge 无头截图，不必装 puppeteer：

```powershell
$edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
& $edge --headless=new --disable-gpu --hide-scrollbars --no-first-run `
  --user-data-dir="$env:TEMP\dsh-edge-shot" --window-size=1200,2670 `
  --screenshot="tools/ui-preview/out/shot-offline-dark.png" `
  "file:///D:/dev/agentPrograms/dsh_mobie/tools/ui-preview/out/control-offline-dark.html"
```

### 5.2 静态预览的盲区（必须用模拟器兜底）

静态预览是**重画**的 HTML，不是 RN 渲染，因此它证明不了：

| 证明不了的事 | 例子（2026-10-19 实际踩到） |
|---|---|
| RN 默认样式兜底 | `text()` 未显式给 `color` 时 RN 用默认黑色，黑底上文字隐形；静态预览里颜色被 CSS 写死，看不出问题 |
| 布局引擎差异 | flex 计算、`numberOfLines` 截断、字体度量、`StatusBar.currentHeight` 内边距 |
| 原生模块依赖 | 启动即走 `DshMobileNative`（pinned TLS/Ed25519），浏览器跑不了 |
| 交互与手势 | 抽屉、底部弹层、`hitSlop`、Android 返回键 |

### 5.3 模拟器预览（真实 RN 渲染，仍不需要真机）

模拟器已装好（`tools/android-env/`），调试 APK **不内嵌 JS bundle**（`assets/` 里没有
`index.android.bundle`），界面完全由 Metro 提供。**改代码会热更新到已运行的 App**，
不需要重新编译、也不需要重启。

一条命令搞定（推荐）：

```powershell
pwsh -File tools/android-env/dev-ui.ps1     # 有窗口的模拟器 + 自动起 App + Metro
```

**默认是「有窗口」模式**：模拟器会像普通程序一样在你的桌面上出现一个窗口，
你在电脑上就能直接看到并操作 App。如果窗口没冒到最前面，去任务栏找
「Android Emulator - dsh_p2」；它不是浏览器页面，是真正的 Android 屏幕。

脚本依次处理：删掉会导致 expo 启动失败的 `CI`/`NO_COLOR` → 杀掉占用端口的旧 Metro →
`adb reverse` → **先等 Metro 就绪** → 再拉起 App（顺序反了会红屏 `Unable to load script`）。

常用变体：

```powershell
pwsh -File tools/android-env/dev-ui.ps1 -SkipEmulator   # 模拟器已开，只起 Metro + App
pwsh -File tools/android-env/dev-ui.ps1 -Install        # 首次/改了原生模块，先编译安装
pwsh -File tools/android-env/dev-ui.ps1 -Screenshot     # 顺便截图到 .tmp/android-env/shots/ui.png
pwsh -File tools/android-env/dev-ui.ps1 -Headless       # 不开窗口，只为截图/CI
pwsh -File tools/android-env/dev-ui.ps1 -Stop           # 关模拟器 + Metro
```

> 之前默认无窗口（`-no-window`），所以你只能靠截图看效果。想在电脑上看，
> 必须用有窗口模式；已经以无头模式跑着的话，`-Stop` 后重新运行即可。

手动等价步骤（想自己控制终端时）：

```powershell
pwsh -File tools/android-env/start-emulator.ps1 -Windowed   # 注意 -Windowed
pwsh -File tools/android-env/build-android.ps1 -Install     # 首次或原生模块变更后
adb reverse tcp:8081 tcp:8081
pnpm --filter @dsh-mobile/mobile exec expo start --dev-client --port 8081
adb shell am start -n dev.dshmobile.app/.MainActivity
```

**热更新验证（2026-10-19 实测）**：改 `src/ui/codex/view-model.ts` 里的一句文案，
保存后约 1 秒内模拟器上的文字就变了，Metro 日志出现 `Android Bundled ... (1 module)`；
再改回去同样立刻生效。全程没有重新编译。

失效时的排查顺序（都实测过）：

| 现象 | 原因 | 处理 |
|---|---|---|
| 打印 `Emulator already running.` 但接着 `adb.exe: device 'emulator-5554' not found` | 旧版脚本用 `get-state` 输出匹配 `device`，而错误文本 `error: device '...' not found` 也含 `device` | **已修**：改用 `adb devices` 精确匹配 `<serial>  device` |
| 打印 `STOP: ... is not installed` 并退出 | 模拟器里没装 App，Metro 空转无意义 | 跑一次 `dev-ui.ps1 -Install` |
| expo 秒退，`GetEnv.NoBoolean: is not a boolean` | `CI`/`NO_COLOR` 被设成空字符串 | **删除**变量（不是置空），`dev-ui.ps1` 已内置 |
| 界面是旧代码 | Metro 没连上 / bundle 没更新 | 确认 `adb reverse tcp:8081 tcp:8081` 成功 |
| 改了原生代码（`modules/*`、`app.json` plugins）没反应 | JS 热更新只覆盖 JS | 重新 `build-android.ps1 -Install` |
| 首启后弹 “System UI isn't responding” | 模拟器冷启动时 SystemUI 卡顿 | 点 Wait，或 `adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS` |
| Metro 报 `TreeFS: Failed to make parent directory entry for node_modules\.ignored_*` 并退出 | pnpm 在 Windows 留下的 `.ignored*` junction 树被 Metro 文件图当成普通目录 | **已修**：`metro.config.js` 把它们加入 `resolver.blockList`；如仍有残留，删掉 `node_modules/.ignored*` 与 `apps/mobile/node_modules/.ignored*` |
| 界面是旧版本、且 APK 里带 `assets/index.android.bundle` | 装的是 **release** 包（内嵌 Hermes bundle），它不会从 Metro 取 JS | 用 `build-android.ps1 -Install` 重装 **debug** 包（debug 包不带 `index.android.bundle`） |
| 想看某一屏 | — | `adb shell input tap <x> <y>` / `input keyevent 4`（返回），再 `adb exec-out screencap -p` |

> Metro 打印的二维码和 `dshmobile://?__expo_url=...` 是给**物理手机**用的；
> 模拟器走 `adb reverse`，忽略它即可。

> 屏幕坐标按 1080x2400 取；`screencap` 前建议先 `force-stop` 再 `am start`，
> 保证截到的是干净的首屏。

### 5.4 三者怎么选

- **只调颜色/间距/文案** → 5.1 静态预览足够快；
- **调布局、字体、RN 默认样式、手势** → 5.3 模拟器（真机才需要的只剩相机扫码、Doze/Wi-Fi 真实网络、卸载清除凭据）。

## 5.5 防止「文字隐形」回归

`text()` 的 `color` 现在是**必填**（`TextOptions.color: string`），漏写直接 `tsc` 报错。
裸 `<Text style={{...}}>` 绕过了这个 helper，所以另有
`apps/mobile/test/ui.codex-text-color.test.mjs` 扫描源码兜底（已纳入 `pnpm test:mobile`）。
两条防线都做过「故意写错 → 确认报错」的验证。

## 6. 品牌资产（DSH 鲸鱼标记 / 锁标 / 鲸鱼娘）

参考截图的顶栏、侧栏标题和助手署名原样叫 "Codex"，在 DSH 上会造成"这是另一个
产品"的割裂感。三处已按 DSH 品牌替换：

| 位置 | 替换为 | 组件 |
|---|---|---|
| 首页顶栏标题（原 "Codex"） | 鲸鱼娘头像**纯图标**（无状态环/徽标/文字） | `WhaleAvatar variant="plain"` + `CodexAppBar avatar` |
| 侧栏（抽屉）标题（原 "Codex"） | `deepseek` `HARNESS` 官方锁标 | `BrandLockup` + `Drawer brand` |
| 助手回复署名（原 "Codex" 文字） | 鲸鱼娘头像（带状态环）+ DeepSeek Harness + 实时状态 | `ReplySignature` |
| 输入框占位「问问 Codex」 | 直接**去掉**，不换成任何提示语 | `viewModel#composerPlaceholder` |

顶栏是**纯图标**：只有一个角色头像，没有状态环、没有徽标、没有产品名文字，也没有下拉箭头——
`CodexAppBar` 在有 `avatar` 时直接不渲染标题文字。头像是**静态展示**，不可点击：
切换电脑由下方设备胶囊承担（`全部` / 各电脑），顶栏再放一个入口只是重复，而且去掉箭头后
会变成"看不见的可点击区域"（点头像莫名弹出面板），所以整个 `onTitlePress` 与对应弹层都已移除。

头像有两种变体，按位置选择：

| 变体 | 外观 | 用在哪 |
|---|---|---|
| `plain`（默认） | 透明背景的纯角色图 | 顶栏——角色本身就是产品标记 |
| `disc` | 透明图 + 强调色圆环 + 状态徽标 | 聊天页顶栏、回复署名——这些位置要说明 agent 在干什么 |

判据是"这个位置要不要表达状态"：顶栏问的是"这是什么 App"，所以纯图标；
聊天里问的是"它现在在干嘛"，所以带环。头像 PNG 本身四角全透明，`plain` 直接用
`resizeMode="contain"` 铺满，不会出现底色方块。

首页无"当前会话"，顶栏头像按整机汇总：离线 > 任一代办待处理 > 任一 `session.running`；
`running` 来自电脑端投影，不在这屏根据事件猜。

官方鲸鱼标记（`BrandMark` 单体版）在顶栏改头像后已无使用，随该组件一并移除；
矢量数据仍保留在 `dsh-brand-geometry.ts` 里供锁标和预览使用。

### 资产来源与再生成

`tools/brand-assets/build.mjs` 从**已安装的 DSH Web GUI 包**里提取官方矢量
（`FISH_LOGO_PATH` 与 `BrandWordmark` 组件的 SVG path），而不是手抄或截图裁切：

- `apps/mobile/src/ui/brand/dsh-brand-geometry.ts`：精确矢量数据（生成文件，勿手改）
- `apps/mobile/assets/brand/brand-mark{,-invert}.png`：只为 `<Image>` 用的位图
- `apps/mobile/assets/brand/brand-lockup{,-invert}.png`：同上
- `apps/mobile/assets/brand/whale-maid.png`：来自 `coucou/design/avatars/bundle/png/whale-maid-256.png`

```sh
node tools/brand-assets/build.mjs            # 重新提取 + 重新栅格化
node tools/brand-assets/inspect-source.mjs   # 查看上游组件结构（排查用）
```

注意点（踩过的坑）：

- 截图必须传 `--default-background-color=00000000`，否则 Chrome 会把透明背景
  合成成白底，深色主题下露出一块白方块；`trim()` 会拒绝全不透明的产物。
- 鲸鱼标记在锁标里是**平移**进 `23.16 × 17.04` 的槽位，不是缩放。
- HARNESS 徽章是"填充药丸 + 反色字形 + clipPath"三层，只画字形会得到白底白字。
- `j_="M…"` 的正则必须停在 `";`：停在 `",` 会把后面的组件源码一起吞进路径。

### 鲸鱼娘状态（动作设计）

参考 `coucou/desktop/src/mochi/engine.ts` 的 `BOT_STATES`：桌宠用「眼睛形状 +
染色 + 徽标 + 运动」表达 agent 状态。手机只有一个位图，所以保留颜色/徽标/运动三样，
眼睛形状放弃。映射在 `apps/mobile/src/ui/brand/avatar-state.ts`：

| 状态 | 触发条件 | 强调色 | 徽标 | 动作 | 周期 | 幅度 |
|---|---|---|---|---|---|---|
| 电脑未连接 | `phase !== ready` | 灰蓝 | 无 | 呼吸（最慢） | 6000ms | 3% |
| 等待你确认 | 有 approval | 琥珀 | `!` | 弹跳（最急） | 1400ms | 7% |
| 有提问待回答 | 有 question | 青 | `?` | 左右歪头 | 2800ms | ±5° |
| 出错了 | 回合失败 | 红 | 圆点 | 颤抖 | 1600ms | 3% |
| 正在检索 | 工具在读/搜 | 靛蓝 | `···` | 左右扫视 | 2600ms | 5% |
| 正在思考 | 只有 reasoning | 紫 | `···` | 呼吸 | 3200ms | 2.5% |
| 正在处理 | 有正文输出 | 蓝 | `···` | 呼吸（偏快） | 2400ms | 3.5% |
| 已完成 | 上一回合成功结束 | 绿 | 圆点 | 弹一下 | 1200ms | 9% |
| 空闲 | 其它 | 灰 | 无 | 呼吸 | 3600ms | 1.5% |

**每个状态都在动**——静止的头像会让人以为渲染坏了。但幅度都压在 10% 以内（歪头 ≤8°），
因为这些头像会在会话列表里反复出现；桌宠那种大动作属于刘海区，不适合滚动列表。

**节奏本身就带语义**：周期越短越急。`等待确认(1400) < 完成(1200~) < 出错(1600) < 处理(2400)`
`< 检索(2600) < 思考(3200) < 空闲(3600) < 睡着(6000)`。空闲比睡着快，因为"在等"是醒着的、
"离线"才是睡着了——这条由测试守着，防止有人把两个周期写反。

动作定义只有一份，在 `AVATAR_MOTION`（`apps/mobile/src/ui/brand/avatar-state.ts`）。
App 用 `Animated` 播放，预览页把它当数据读进来生成 `--dur` / `--amp` 与 `motion-*` 类，
CSS 的 `@keyframes` 只负责形状。改一处，两边同步。

优先级写死在 `AVATAR_RULES` 列表里：**离线 > 待用户处理 > 正在进行 > 上次结果 > 空闲**。
HTML 预览不能 import 这个模块（它是被序列化进页面的），所以预览拿到的也是这份
规则列表并同样遍历；`ui.brand-avatar.test.mjs` 穷举 8 个布尔信号的全部 256 种组合，
断言"App 的推导"与"预览的推导"结果一致，并校验动作字段能完整穿过 JSON 序列化。


## 7. 与旧皮肤的差异（为什么删掉这些文件）

- 删除 screens/HostsScreen.tsx / screens/SessionsScreen.tsx：
  两个页面合并为单一 CodexControlScreen（对应截图只有一屏 + 侧栏/弹层）。
- 删除 screens/ChatScreen.tsx、ui/neu/NeuBubble.tsx、ui/components/ToolCard.tsx：
  产品范围改为「手机控制」，不再在手机上阅读/输入长对话。
- theme/neumorphism.ts 的 Neu* 命名保留（组件与测试仍引用），但色板换成
  中性灰阶，surfaceStyle() 改为「纯色 + 1px 描边」，不再产生阴影。
- NeuSheet / NeuInput / NeuSegmented / NeuSwitch 同步去掉立体感，
  供设置、配对、审批中心复用。
