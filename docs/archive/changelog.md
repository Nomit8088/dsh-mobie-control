# 变更记录（追加式）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../README.md)，功能状态见[现状表](../shared/feature-matrix.md)。

> 规则：每个可运行里程碑追加一条，不覆盖历史。日期用 Asia/Shanghai；commit 为代码/文档实际提交。
> 行为变更写「改了什么能力/语义」，不是文件清单；文档同步写清「改了哪个结论、依据是什么」；
> 与既有文档冲突时先按 DSH 源码/实测修正文档，再在此记录，禁止静默偏离。

---

## 2026-10-27 · App UI 三项优化：多行输入、返回首页、繁忙发送与消息队列（本地构建，未发布）

- 触发：用户反馈三条界面缺陷——① 会话输入框输入超过一行就锁死在一行，长消息没法看和改；
  ② 会话过程中回不到首页，要求排查逻辑原因；③ 不支持「繁忙时的发送行为」，消息队列界面从未实现。
- **① 输入框多行自适应（`Composer.tsx` + 新 `composer-layout.ts`）**：
  根因是 `multiline={false}` 配 `returnKeyType="send"` 与固定 `minHeight: 44`——换行在渲染层被禁用，
  长文本只能横向滚成一行。改为多行、按 `onContentSizeChange` 自适应从 1 行长到上限
  （6 行 = 148dp，且不超过视口 28%，短屏自动降为约 4 行），到上限后**框内滚动**。
  回车恢复为换行（`submitBehavior="newline"`，已对 RN 0.88 Android 源码核实其确实抑制 submit），
  发送只经右侧按钮；长按发送仍开「打断并引导」。
  高度经原 `onLayout → onHeightChange` 上报，两个屏幕的列表避让无需改动即跟随。
- **② 会话中无法返回首页（四条独立根因，详见[交接](./handoff/2026-10-27-chat-back-navigation.md)）**：
  - `leaveChat()` 原先要求**栈顶正好是 chat**，而会话页会压入子路由（交付物预览），
    此时返回是**静默 no-op** → 改为「离开整个会话区」，弹到 chat 的父路由并始终释放订阅；
  - `AppNavigator` 的硬件返回键在 `leaveChat()` 无效时**仍返回 `true` 消费按键**，
    与卡死无法区分 → 改为仅在路由确实变化时消费，否则交还系统；
  - 发送/设置在途时 `sending`/`controlsSaving` 会跨会话残留，回首页后撰写栏仍被禁用、
    发指令只弹「忙」→ `closeSession()` 统一归零这些标志；
  - `control/catalog`、`workspace/list` 只 cast 不深校验，非字符串标签会让
    `buildSessionInfoRows` 在 **ChatScreen 渲染期抛错**，根 `ErrorBoundary` 随即整屏替换导航树
    （页面里再无返回按钮）→ 新增 `labelOr()` 使标签渲染对任意输入不抛。
  顶栏返回命中区同时从约 19dp 的裸 chevron 改为 44dp 标准按钮。
- **③ 繁忙时发送行为与消息队列（全栈，协议 §5.13）**：
  手机**早已每 5 秒收到含 `inbox` 的投影，只是从没有代码读它**——这就是「队列界面没实现」的直接原因。
  新增 `session/queue/update`（`edit|remove|steer`）+ 能力位 `session/queue` + 错误码
  `session/queue-item-not-found` / `session/steer-unavailable`；bridge 委托上游 `updateQueue`，
  能力位按「宿主确实有该动词」实时判定，老宿主不广告、手机自动隐藏改写入口（只读队列仍可用）。
  手机解析 `inbox → {"next-turn","next-step"}` 为三态判别联合
  `{unsupported} | {unknown(absent|malformed)} | {ready, items}`，**绝不把「拿不到」当成「0 条」**：
  仅在两数组都存在且为空时才显示「队列为空」，其余显示「无法获取队列」。
  UI 沿用「会话活动」横条的视觉语汇（strip + Sheet），支持移除与对 running 回合的「立即打断并发送」；
  繁忙发送默认排队、乐观行按 `rpcId` 与权威行对账，空闲发送与 steer 不产生队列行。
- 验证：mobile **1083/1083**、协议 **55/55**、bridge **332/332**、网关 **85/85**，全部 0 失败；
  根与 mobile `tsc` 均 **0 error**；`lib/` 已重建并核对新符号。
  新增测试：composer 35、导航 13、队列 20+18+3+8、标签健壮性 1。
- 未做：真机/模拟器手工验收（本机无 adb 设备与 Android SDK 模拟器）；未发布在线更新通道。
  需人工确认：到上限后框内滚动**没有可见滚动条**（RN 0.88 的 `TextInput` 不支持
  `showsVerticalScrollIndicator`）、生成中返回手感、以及 `inbox` 在真实宿主上的可用窗口。

---

## 2026-10-27 · 开屏尺寸、眨眼图层与 App 深浅主题（本地构建，未发布）

- 修复闭眼图层按原始尺寸溢出到右下角：开眼/闭眼改用同尺寸设计母版，各层均显式指定相同显示宽高。
- 开屏人物缩至屏幕短边 18%（最大 88dp），原生启动图调整为 72dp；歌词保留可读宽度。
- 原生启动窗口与 JS 动画接入 App 的 light/dark/system 外观，背景、气泡与状态栏同步；启动等待设置读取后播放，失败时仍可显示重试入口。
- 开屏专项 57/57、离线浏览器预览 122/122 与 mobile 类型检查通过；全量 mobile 910/912，两项为此前记录的聊天折叠测试旧问题。
- Android Release 构建成功；API36 模拟器冷启动验证通过：App深色/系统浅色、App浅色/系统深色，以及跟随系统切换深浅色。
- 详情：[本轮交接](./handoff/2026-10-27-splash-appearance.md)。版本仍为 0.5.2/vc7，未发布在线更新。

---

## 2026-10-26 · 工作区活动：跨工作区显示「运行中 / 待审批」（本地构建，未发布）

- 触发：用户反馈切换工作区后看不到别处正在跑的会话——「运行中」只在当前活跃工作区里提示，
  选工作区的弹窗里所有其他工作区都像是空闲的。
- **根因（源码确认）**：手机只加载**当前工作区**的会话页（§5.8.5），`SessionSummary.running`
  因此只描述当前作用域；`workspace/list` 只有 `sessionCount`，没有任何活动字段。所以这不是
  UI 遗漏，而是**数据从未跨工作区下发**。
- **协议**：`WorkspaceSummary` 新增可选 `runningCount`（§5.8.1）。它由 `workspace/list` 在
  产出 `sessionCount` 的**同一次扫描**里算出（同过滤、同口径），不引入第二次上游读取；
  空闲工作区返回 `0`，老 bridge 缺省该字段时手机**不显示**运行数（不假装 0）。
- **手机**：`store/workspaces.ts` 新增 `workspaceActivity()`——运行数取宿主计数，待审批数由
  手机自算（`pending/list` + 推送帧，每张卡都带 `workspaceId`，本来就跨工作区且精确）。
  首页工作区横条显示整机「N 运行中 / N 待审批」，选择工作区弹窗逐行显示各自的徽标；
  撰写栏的工作区选择器共用同一份计算与同一个徽标组件，三个界面不会各说一套。
- **不显示「失败」**：DSH 的 `session/list` 只提供 `running`，失败只存在于每条会话日志的
  `turn/end` 事件里，按工作区统计需逐条读日志（本机实测 ~1000 条会话约 2.8 秒），会让弹窗
  每次打开都变慢。经确认本轮只做运行中 + 待审批，不引入这个延迟。
- 验证：根/mobile `tsc` = 0；bridge 304/304、mobile 890/892（2 项为本轮之前已记录的既存失败）；
  新增真实进程 e2e `workspace-activity`（真实 `dsh` + 真实 bridge：8 个工作区全部带
  `runningCount`、新建的空闲会话不误报运行、`runningCount ≤ sessionCount`）。`bridge lib` 已重建。
- 需同步升级手机与电脑 bridge 并重启对应 DSH；未发布公网更新通道。

---

## 2026-10-26 · Cetus 0.5.2 / vc7：官网账号登录与审批回答修复（本地构建，未发布）

- 本机助手授权初始化默认携带 Android OkHttp User-Agent，被官方服务返回 429 HTML，旧界面误报网络错误且无法打开浏览器。现在使用真实 Cetus 产品标识并声明 JSON；真实 Android 模拟器从 429 恢复到 200，原生回调监听和系统浏览器可正常进入官方手机号验证码登录页。
- 登录按钮明确前往官网，显示初始化、浏览器授权、兑换与保存进度；服务拦截、限流、服务故障和浏览器打开失败分别提示。手机号验证码、微信等登录方式交给官方页面，凭证仍只存本机。
- 修复桥接插件重载时旧 Bridge 未销毁：改为等待启动并返回 Cordis 管理的异步 disposer，完整关闭 owner 请求/socket、会话订阅与定时器，避免 inactive context。
- 修复回答首次发送异常后本地已标记 submitted、第二次命中 duplicate 假成功：失败恢复可重试，同答并发共享真实发送结果，异答冲突，撤销/卸载仍优先。
- 账户回归 95/95、bridge 全量 302/302、根/mobile 类型检查与 bridge build 通过；真实 Cordis 重载和真实 DSH r3/r4 审批送达/多端仲裁通过。移动端全量仍有此前已记录的两个聊天折叠测试失败；真人账号短信/微信登录及推理未验收。
- 详情：[本轮交接](./handoff/2026-10-26-login-and-answer-bugfix.md)。需同步升级手机与电脑 bridge 并重启对应 DSH；未发布公网更新通道。

---

## 2026-10-26 · 工作区/会话加载优化：按工作区分页 + 重连归档同步 + 冷会话标题恢复

- 触发：用户反馈「工作区多的电脑 App 加载慢」与「很多已归档会话显示为未命名会话」。
- **列表改为按工作区分页**：新增可选能力 `session/list/page`，参数 `{archived?, workspaceId?,
  query?, cursor?, limit?}`，返回 `{items,total,hasMore,nextCursor?,titlesPending?}`；
  `limit` 默认 50 / 上限 100，游标绑定作用域且 60s 过期，失效返回 `details.restart:true`。
  旧 `session/list` 完全保持兼容，手机在新宿主上自动使用分页。
- **不再为拿工作区数量重复扫描全部会话**：`workspace/list` 与会话列表共享同一次上游读取
  （在途合并 + 1 秒缓存 + epoch 失效）；归档/置顶判定由数组 `includes()` 改为 `Set`。
- **修复重连后归档会话残留（本次用户可见缺陷）**：store 在 ready 时不再因「已有行」跳过同步，
  而是先读工作区、再按当前工作域重读列表；工作区返回的权威归档集合会立即重投影已加载行。
  用真实 `AppClient` 联调反向验证：修复前残留、修复后移除。
- **新增冷会话标题恢复**：历史会话没有投影缓存时（本机实测 331/572 个归档会话），bridge 只读
  `sessionPersistence` 扫描日志末尾取最新标题，并发 2、200ms 等待预算、结果持久化到
  `session-summaries.json`；绝不激活 Agent，也不影响列表可用性。
- **搜索与计数修正**：搜索改为主机侧检索（不再只搜已加载页）；工作区计数改用主机 `sessionCount`，
  不再由分页行数推算；列表计数改为「已显示 N / 总数」。
- 验证：`tsc`（根 + mobile）= 0；bridge 284/284、protocol 29/29、gateway 70/70；
  会话列表相关 mobile 113/113；移动端全量仅 2 项既存失败（与本轮无关，已隔离证明）。
  真机与 bridge `lib/` 重建 ⏳。详见 `docs/archive/handoff/2026-10-26-session-list-scaling.md`。

---

## 2026-10-26 · 发布 Cetus 0.5.1（versionCode 6）

- 版本：`0.5.1` / **versionCode 6**（上一版 0.5.0 / vc5）。清单按「**严格更高** versionCode 判定，
  必须递增。
- 内容：本次提交两条 ——
  - `perf(sessions)`：会话列表按工作区分页 + 重连归档同步修复 + 冷会话标题恢复
    （详见上一条）；
  - `feat(mobile)`：交付物卡片视觉对齐 DSH Web（折叠角类型徽标）+ 预览 `this` 绑定修复。
- 构建：`:app:assembleRelease`；版本号来自 `app.json`（`0.5.1` / vc6），
  `expo prebuild` 重新生成 `android/` 后由 `build.gradle` 派生，**不手改** `build.gradle`。
- 签名：沿用同一把 release key（`dsh-mobile-release.keystore`），支持原地覆盖升级，
  无需卸载重装、不需重新配对。
- 发布：`tools/release/publish.mjs`（`aapt2` 读真实 versionCode + sha256 + 离线签名）→
  `tools/release/upload.mjs` 走网关 loopback 管理面 `stage` → `activate`。
- 手机操作：设置 → 应用更新 → 检查更新 → 下载 → 系统安装器确认 → 覆盖安装。

---


## 2026-10-26 · 移动端交付物卡片视觉对齐 DSH Web 端与预览 this 绑定修复

- **卡片布局与类型徽标（Web 视觉对齐）**：
  - 修复 `DeliverableCard` 原 `alignSelf: "flex-start"` 导致的 Yoga 测量塌陷（宽度被压缩至约 70dp 且文件名完全不可见的问题），改为 `alignSelf: "stretch"` 并为文本容器补充 `minWidth: 0`。
  - 新增 `DeliverableTypeBadge` 徽标组件：对齐 DSH Web 交付物卡片设计，呈现带右上角折角造型的彩色文件类型小卡片，居中大写展示扩展名（如 Markdown 显示为蓝色 `MD` 徽标），文件名加粗，副标题展示描述或文件类型。
- **修复预览 `requireConnection` 异常**：
  - 修复 `FilePreviewScreen` 中解构 `client.fileStat` / `client.fileRead` 导致的 `this` 丢失（运行时抛出 `Cannot read property 'requireConnection' of undefined`），改为直接调用实例方法保证 RPC 连通。

---

## 2026-10-26 · 开屏头像唱歌动效与原生启动交接

- 头像在黑色舞台上轻弹入场，保留呼吸、眨眼，并增加 4dp 悬浮与 ±2.5° 歪头；复用现有头像素材。
- 头顶灰色圆角对话框依次显示 `let me go 🎶` / `let me write 🎶`，使用两个持续挂载的图层，在 380ms 内向上交接、交叉淡入淡出。
- 修复原生启动屏遮住 JS 入场、依赖就绪切换重播及头像绝对定位的问题。JS 覆盖层布局后交还原生窗口，可见阶段为 3500ms，随后 260ms 淡出并卸载；初始化错误及时露出重试入口，系统减少动态效果时使用静态帧。
- 修正呼吸动画把真实 scale 再次当作 0–1 进度映射的问题，恢复 1 → 1.018 → 1 的幅度；短横屏为气泡保留顶部空间。
- 验证：移动端全量 622/622、移动端 TypeScript 检查、Android x86_64 debug 构建通过；模拟器观察到真实歌词气泡与开屏退出；离线 HTML 预览 29 项 Edge 检查通过。
- 预览：`node tools/ui-preview/verify-splash.mjs` 可重新生成离线交互 HTML 与四阶段 PNG 分镜图；生成物在 `tools/ui-preview/out/`，继续忽略构建产物。

## 2026-10-25 · 发布 Cetus 0.5.0（versionCode 5）：会话可读性 + 网关绑定同步修复

- 触发：用户「完成后提交并 push（按作用拆分 commit），并且打一个新的 apk 包推送上去网关」。
- **版本**：`0.5.0` / **versionCode 5**（上一版 0.4.0 / vc4）。清单按「**严格更高** versionCode 判定」，
  故必须递增。
- **内容**（本轮两个提交 + 上一轮一个提交）：
  - `feat(mobile)`：回答按 Markdown 渲染；连续工具调用合并为可折叠「工具组」；compact 标记默认一行
    可展开（详见上一条）。
  - `fix(bridge)`：握手后新配对的手机连不上公网中继（`unknown-binding`）——电脑侧在配对/吊销后
    主动推送绑定快照（详见下一条）。
  - `fix(mobile)`：设置页设备工具授权「点了没反应」——补齐被丢弃的 toast 渲染（更早一条）。
- **构建（✅实测）**：`:app:assembleRelease` **BUILD SUCCESSFUL（5m16s）** → **89.3 MB**
  （93,630,979 B，`sha256 32f99875…`）；`aapt2 dump badging` 实测
  `versionCode='5' versionName='0.5.0'`，`REQUEST_INSTALL_PACKAGES` 已打进包；
  `apksigner` 实测签名证书 `SHA-256 8b57bfda…` —— 与 0.2.0/0.3.0/0.4.0 **同一把 release key**，
  故支持**原地覆盖升级**（无需卸载重装、不需重新配对）。
- **prebuild 事实修正（对 0.4.0 那条的补充）**：0.4.0 记录说「`app.json` 与生成的
  `apps/mobile/android/app/build.gradle` 两处都要改」。本次实测**不必手改 build.gradle**：
  `android/` 是 gitignore 的生成目录，`npx expo prebuild --platform android` 会 **Clearing android →
  重新生成**，`versionCode`/`versionName` 直接从 `app.json` 生成（本次生成结果即 `5` / `0.5.0`）。
  只有当**跳过 prebuild、复用已存在的 `android/`** 时，才需要手改那两行——0.4.0 的写法在那种路径下成立。
- **发布（✅离线验签 + 独立复验实测）**：`publish.mjs` 用 `aapt2` 从 APK 读真实 versionCode →
  `sha256 32f99875…`、清单 **535 B**（`sha256 d4f4365c…`）、自验通过。随后**独立复验 11 项全过**
  （复用 App 编译进去的同一份 `verifyApkUpdate` 与同一把 pin 公钥）：
  签名 `{ok:true}`；vc4 手机 `{ok:true}`（会提示更新）；vc5 手机 `not-newer`（不会重复提示）；
  篡改 `fileUrl` → `signature`（通道确实被认证）；落盘 APK 的 `sizeBytes`/`sha256` 与清单一致。
- **产物**：`dist/updates/{dsh-mobile-5.apk, manifest}`（`dist/` 已 gitignore）；交付副本
  `D:\dev\agent_dev\dsh-mobile-release\dsh-mobile-0.5.0-vc5.apk`。
- **上传到网关（✅已上传并公网端到端实测；本条初稿曾记为 ⏳，已按实测更正）**：生产机
  `114.132.184.78` 的发布目录是 `/opt/dsh-gateway/data/updates/`，管理面只在 loopback
  `127.0.0.1:8444`，所以跨机发布必须能登到那台机器。**第一次尝试时确实缺凭据**：本机 `~/.ssh` 只有
  `known_hosts`、没有私钥也没有 agent，端口 22 可达但 `Permission denied (publickey,password)`，
  也没有 `DSH_GATEWAY_ADMIN_TOKEN`。**随后 `git fetch` 发现远端多了一条
  `3a690d7 chore(tools): track remote-ops scripts, credentials read from the environment`**
  —— 它把运维脚本（含 `tools/remote.mjs` 的 SSH 通道）纳入版本控制，凭据改为从环境读取（该提交明确
  记录了「私钥库私有、保留回退值是有意决定」及其历史不可撤除的后果）。rebase 到该提交后即可登录，
  上传按**管理面两步序列**完成（不是 `scp`，因此受全部校验）：
  - `stage`（body = APK 原始字节）→ `{"artifact":"dsh-mobile-5.apk","sha256":"32f99875…",
    "sizeBytes":93630979,"alreadyPresent":false}`；上传后先在服务器 `sha256sum` 对账，字节一致。
  - `activate`（body = 清单原始字节）→ `{"ok":true,"versionCode":5,"versionName":"0.5.0",
    "previousVersionCode":4,…}`；`/admin/updates` 读回 `live` 为 vc5 / `dsh-mobile-5.apk` / 同一 sha256。
  - 服务器上的 `/tmp` 暂存副本已删除；无需重启 Gateway（manifest 每次请求现读）。
- **公网端到端验证（✅实测，从发布机走 `https://114.132.184.78:8443`，与手机同路径）**：
  清单 200，且与本地签名件**逐字节相同**（`sha256 d4f4365c…`）；用**编进 App 的公钥**复验
  vc4 → `{ok:true}`、vc5 → `not-newer`；APK 下载 200 / **93,630,979 B** /
  `content-type: application/vnd.android.package-archive`，**sha256 与清单一致**（89.3 MB，155 s）；
  不存在的文件名 → 404。**唯一剩余 ⏳**：真机安装验收（见下）。
- **回归**：全量 mobile 614、bridge 248、protocol 29、gateway 70、release 39，全部 **0 fail**；
  `tsc -p apps/mobile/tsconfig.json` 与根 `tsc -p tsconfig.base.json` 均 **0**。
- **手机操作**：设置 → 应用更新 → 检查更新 → 下载 → 系统安装器确认 → 覆盖安装。
  **本轮未做真机安装验收**（与上一条相同的 ⏳ 项）。

---

## 2026-10-25 · 会话页可读性：回答按 Markdown 渲染，工具调用与 compact 默认折叠

- 现象：会话里回答的 Markdown 是**原样文字**（标题、列表、表格、粗斜体都不成形）；一个长回合里几十条
  工具调用各占一行把正文冲散；上下文压缩（compact）标记只显示一行摘要，想核对细节无处可看。
- 改了什么能力：
  - **回答走真正的 Markdown 解析**。新增 `ui/codex/markdownParse.ts`（纯函数，无 RN 依赖）与
    `MarkdownContent.tsx`（RN 渲染）：标题、段落、粗/斜体/删除线、行内代码、链接、引用、有序/无序/
    任务列表、GFM 表格、围栏代码。围栏**未闭合时按代码继续渲染**，所以流式输出不会在结尾反复闪回纯文本。
    代码区限高 220px 且可双向滚动，表格在卡片内横向滚动；正文按块渲染，仍可选中复制。
    链接走白名单（`http`/`https`/`mailto`/`tel`，且拒绝带用户名密码或控制字符的 URL），
    相对路径与 `javascript:`/`intent:` 之类一律降级为纯文本。
    旧的 `parseMarkdownBlocks`（只分文本/代码块）保留为兼容入口；回答气泡与流式气泡都改用新渲染器，
    两者共用同一份解析结果。
  - **连续工具调用合并为「工具组」**。reducer 新增 `tool-group` 行：相邻的工具调用合成一行，组头显示
    条数与「执行中/完成/失败」计数，**失败与执行中的工作始终在组头可见**，不会被折叠藏起来；
    展开后按原始顺序列出每条调用（点单条仍打开原有详情 sheet）。组的 key 锚在**最早**一条调用上，
    因此后续追加调用或结果**不会**把展开状态重置掉。单个调用仍按普通卡片渲染，通知/交付物会打断分组。
  - **compact 默认一行**。`compaction/summary` 的 `recordCount`/`tokenCount` 现在是**可选**字段
    （主机没给就不编造数字）；标记默认只显示一行标签，点开才渲染完整 Markdown 摘要与主机统计，
    正文限高 360px 独立滚动。
  - 展开状态放在列表渲染之外（`expandedRows`），并按「电脑 + 会话」作用域隔离，避免虚拟化行回收或
    切换会话后串状态。
- 验证：`ui.markdown.test.mjs` 由 5 例扩到 **15 例**，新增 `ui.markdown-content.test.mjs`（4）、
  `ui.chat-collapse.test.mjs`（5）、`ui.chat-collapse-content.test.mjs`（3）——四个文件共 **27 例**（净增 22）。
  覆盖解析边界（CRLF、转义、未闭合围栏、表格对齐与转义管道、URL 白名单、流式未完成的行内片段），
  分组顺序与 key 稳定性（**追加调用/结果后展开态不丢**），以及折叠控件的真实渲染（默认折叠、展开后
  回到原始调用、compact 未展开时不挂摘要、每个文本节点都取到主题色）。
  全量：mobile 614、bridge 248、protocol 29、gateway 70、release 39，全部 **0 fail**；
  `tsc -p apps/mobile/tsconfig.json` 与根 `tsc -p tsconfig.base.json` 均 **0**。
- 交互预览同步：`tools/ui-preview/` 新增会话页 `chat.mjs`，**复用 App 自己的 `parseMarkdown` 与
  `chat-presentation` 助手**（不另写一套解析，否则预览会和 App 漂移），生成页数 14 → 17，
  README 的页面清单与口径一并更新。
- **未验证（须真机）**：真机字体下表格/代码的横向滚动手感，以及超长回答（数百块 Markdown）的渲染耗时。

---

## 2026-10-25 · 修复：uplink 握手之后新配对的手机连不上公网中继（`unknown-binding`）

- 现象（用户报告）：电脑侧 `gateway.connected=true, authSynced=true`、网关 `/health` 显示 `uplinks=2`，
  但手机切蜂窝走中继报 `transport/closed: unknown-binding`；在局域网内重新扫码配对出新绑定时必现。
- 根因（源码确认）：网关只在 uplink 握手成功后**发一次** `auth/sync req`
  （`packages/gateway/src/uplink.ts:149`），电脑回一次**当时**的绑定快照并置 `authSynced`，
  之后新产生的 binding 不再上报。手机连中继时网关按 `bindingId` 查库
  （`packages/gateway/src/connect.ts:108-112`），查不到即 `4003 unknown-binding`。
  因此「在握手之后完成的配对」必须等 uplink 重连才可能连上。
- 修复（A 方案：电脑侧主动推送）：`gateway-uplink.ts` 抽出 `buildSyncFrame()` / `sendSync()`，
  并新增公开 `notifyBindingsChanged()`，仅在 `connected && authSynced` 时推送，否则交给下一次握手的
  全量同步；网关的 `auth/sync res` 处理本身是幂等 upsert/revoke，不要求先收到 `req`
  （`packages/gateway/src/uplink.ts:153-181`）。`bridge.ts` 在**非重复**配对 claim 之后、
  以及 admin 吊销产生变更之后调用它。
- 验证：新增 `packages/dsh-mobile-bridge/test/gateway-uplink-sync-push.test.mjs`
  （推送内容、每次推送重新取快照、未同步/断线/关闭中为 no-op、吊销列表随帧上报）；
  另加 `packages/dsh-mobile-bridge/test/bridge-gateway-sync-hooks.test.mjs`，用最小 `Bridge` 桩驱动
  `handlePairClaim` / `adminRevoke` 真实入口，保证两处调用点被删除时测试会失败
  （只覆盖 client 方法时，删掉调用点整套测试仍然全绿——独立验证时实测过）。
  `npm run test:unit` 238/238、`npm run typecheck` 0 error、`pnpm --filter @dsh-mobile/bridge build` 通过。
- 追加（独立验证发现的三个残留，同一根因的收尾）：
  - 新增 `packages/dsh-mobile-bridge/src/sync-bindings.ts`（纯函数 `buildSyncBindings`）承载"网关绑定快照"
    的投影；device 记录缺失的 binding 依然被排除（没有设备公钥就无法验签），但**改为显式告警**，
    不再静默丢弃。
  - 推送改由显式 `bindingsChanged` 标志驱动：重复吊销同一 binding 不再重复 `authEpoch += 1`、不再重复推送
    （该 binding 仍列在帧与返回值里，保证网关幂等收敛）；另外 `auth/sync` 只承载绑定集合，
    所以"仅吊销 device 行、无任何绑定变化"时没有可传播内容，不再发无意义推送。
  - 测试：新增 `test/sync-bindings.test.mjs`（投影规则：正常 / 空 store / device 缺失或为 `null` 被排除并上报 /
    已吊销保留），并补三条 hook 行为测试（重复吊销只推一次、无活动绑定的 device 吊销不推、
    device 缺失时确实写入 warn 日志），使"删掉推送调用点、短路条件或告警"都会让测试变红。
    `npm run test:unit` 248/248。
  - 最后一层：把 `start()` 里内联的 uplink 构造抽成 `createGatewayUplink()`，测试可直接驱动
    `client.options.getSyncBindings()`；这样"调用点被改回内联投影、把 warning 丢掉"同样会让测试变红
    （此前只有 seam 方法本身被测，调用点连线没有）。
  - 独立验证追加发现并已修：device 记录为 `null`（手改/损坏的 store，`BridgeStore.load` 只校验 version）
    必须与"缺失"同等处理。旧内联实现是真值判断，新投影一度只判 `undefined` 会抛 TypeError，已改回
    `if (!device)`；调用点抽成具名 `gatewaySyncBindings()` 以便测试断言 warn 日志。
- 生效条件：profile 无热加载，需**重启 DSH** 才会加载新的 `lib/`。
- 现场处置（救急，非正常流程）：修复生效前用 `ss -K` 踢掉 8443 上已建立的 uplink 连接，
  电脑自动重连并重新全量同步，网关随即拿到两个 binding；不写进部署流程。

---

## 2026-10-24 · 修复：设备工具授权「点了没反应」——toast 写进 store 却没人画

- 现象（用户报告）：设置页 设备工具授权 里点 授权，四个授权按钮加下面两个文件夹按钮会**一起灰一下**，
  然后没有任何反应；添加文件夹也看不见效果。
- 根因 A（主因）：`showToast`（`src/store/store.ts`）只写 `state.toast`，真正画它的是
  `<ToastHost />`（3.6s 后自己 dismiss）。原先只有 `CodexControlScreen` 和走 `ScreenScaffold` 的
  页面有 host；`SettingsScreen` **自绘 chrome、没有 host**，`AppNavigator` 又直接返回它，上层也没有 ⇒
  授权成功/失败/取消/已添加这 8 条反馈**全部写完即过期，永远不可见**。
  「六个按钮一起灰」恰好证明点击是生效的：每个 handler 先 `setBusy(true)`，六个 `ActionButton` 都是
  `disabled={busy}`，disabled 样式 `opacity: 0.45`。
- 根因 B：`授权` 与 `添加文件夹` 这两条路**真的会抛错**，被 A 吞掉。截图那句「当前电脑的 bridge 未提供
  设备工具能力」说明 `deviceCapability === false`；`grant()` → `deviceGrant` → `requireConnection()`
  在未就绪时抛 `protocol/not-ready`（`src/protocol/app-client.ts`），`catch` 里只有 `showToast` ⇒ 无感。
- 根因 C（顺序 bug）：`pickFolder` 里 `saf.pick()` **本地已经写完授权**（`takePersistableUriPermission` +
  L2 策略行），紧接着需要网络的 `api.grant()` 抛错 ⇒ 成功提示和 `reload()`（都在 try 内）一起被跳过 ⇒
  **文件夹其实加上了，列表却不刷新**，看起来像失败。
- 修正：
  - `SettingsScreen` / `ChatScreen`（同一类缺陷，也是自绘 chrome + 8 处直接 toast）根 `View`
    末尾挂 `<ToastHost />`：绝对定位 + `pointerEvents="box-none"`，不拦滚动也不拦点击。
  - `DeviceToolsCard.pickFolder` 把**本机已授权**与**未同步到电脑**拆成两条独立反馈：先报本机成功
    （并立刻 `reload()` 出新行），网络失败降级为 warn 且写明下一步「连接电脑后再点一次 授权」；
    四个 grant/revoke 与 releaseFolder 一律把 `reload()` 移到 `finally`，失败也刷新真实状态。
  - 4 处 `error instanceof Error ? error.message : String(error)` 换成仓库既有的脱敏 helper
    `describeError`（`src/store/logic.ts`，会 redact 配对码）。
- 为什么之前没被发现：单测断言的是 `store.getState().toast`（状态层），**从来没有任何一条测试检查这一屏
  到底有没有渲染者**；类型系统也只能保证 `showToast` 被调用。
- 验证：新增 `apps/mobile/test/ui.toast-host.test.mjs` **3 例**——按屏扫描「调用 `showToast` 却既不渲染
  `ToastHost` 也不用 `ScreenScaffold`」，并把本次回归**直接钉在 Settings 屏**上（该屏没有字面
  `showToast`，通用扫描看不到这层配对，故单独断言它仍挂 `DeviceToolsCard`、仍不走 scaffold、且必须有 host），
  外加自校验（含「扫描器确实能识别违例」与「卡片不得自带 host，host 归屏」的边界）。
  已用 `git show HEAD:` 证实该守卫**在修复前会失败**（HEAD 的 SettingsScreen 无 host），不是恒真。
  全量 `apps/mobile/test/*.test.mjs` 逐文件 **614 / 614 / 0 fail**（50 文件）；
  `tsc -p apps/mobile/tsconfig.json` 与根 `tsc -p tsconfig.base.json` 均 **0**。
- **未验证（须真机）**：toast 在设置屏底部与 `bottom: 88` 避让、以及系统权限弹窗回来后状态标签刷新。
  新增的是「有没有人画」这一层静态保证，画得对不对仍要真机看。
- **已知遗留（未在本条修）**：`HostSettingsScreen`、`HostDetailScreen`、`LocalAssistantScreen`、
  `FilePreviewScreen` 同样没有 host（它们只经 store action 间接触发 toast，本扫描器看不见）；
  更彻底的做法是在 `ThemedShell` 挂全局 host，但那会和 `CodexControlScreen` 底部 composer 抢
  `bottom: 88`，需另行决策。另外「添加文件夹只能单选」不是 bug：原生没加
  `EXTRA_ALLOW_MULTIPLE`、只读 `data` 单个 uri，多选的 `ClipData` 没取（`FilePolicyEngine` 本身支持任意多条）。

---

## 2026-10-24 · 修复：电脑拖拽排序在真机上完全无效（`Pressable` 吞掉了 responder）

- 现象：需求「设置页拖拽排序电脑、首页顺序同步」在 **0.4.0（versionCode 4）** 里能装、能看、但**点不动** ——
  已配对电脑页每行左侧的 6 点手柄画得出来，长按 250ms 不进入拖拽，松手只是打开详情页。用户据此反馈
  「UI 上没有这个功能」。已用**已发布 APK 的 Hermes bundle** 反查确认代码确实在包内
  （`长按左侧手柄可排序` 以 UTF-16LE 存在于 `assets/index.android.bundle`），所以不是版本问题。
- **根因（RN 安装源码层面，非猜测）**：手柄此前写成 `<Pressable {...panHandlers} onPress=…>`。`Pressable`
  渲染的是 `<View {...restPropsWithDefaults} {...eventHandlers} />`
  （`Libraries/Components/Pressable/Pressable.js`），而 `eventHandlers` 来自
  `Pressability.getEventHandlers()`，它**无条件**展开自己的 `responderEventHandlers`；后者与
  `PanResponder.panHandlers` 的键名**重名 6 个**：`onStartShouldSetResponder`、`onResponderGrant`、
  `onResponderMove`、`onResponderRelease`、`onResponderTerminate`、`onResponderTerminationRequest`。
  后写的 spread 覆盖先写的，`panHandlers` 被逐个丢弃 ⇒ `onPanResponderGrant` 从未执行 ⇒
  **长按计时器从未启动**。同一写法也用在会话列表 `SessionRow`，所以首页会话拖拽同样只是「单测通过」。
- 为什么没被发现：原先的验证只有纯函数单测（顺序数学、落点、像素↔槽换算）与手写的 HTML 预览 ——
  **没有任何一条测试会去驱动 responder 回调**；而 HTML 预览是仿真页面，本来就没有这一屏，从预览验收
  必然得出「没有」。更直接的原因：本轮之前 `docs/archive/changelog.md` 与 `docs/handoff/` **完全没有提到过
  电脑排序**，该功能上一次提交时没有留下任何真机验收结论（会话拖拽的真机手势也一直记为 ⏳）。
- 修正：
  - 手柄改为**纯 `View`**（`View` 不覆盖 responder prop）。`useLongPressDrag` 改为返回 `gripProps`
    （responder bag + `accessibilityRole`/`accessibilityActions`/`onAccessibilityAction`）；点击由
    `onPanResponderRelease` 在「未进入拖拽」时触发 `onTap`，因此不再需要 `didDrag()` 那种
    「拖后吞掉一次点击」的补丁；拖拽进行中 `onPanResponderTerminationRequest` 返回 `false`，
    防止 ScrollView 中途夺走手势（闲时仍让出，列表照常滚动）。
  - 导出 `PRESSABLE_RESERVED_KEYS`（= 上述 6 个键的重名集合）作为该事实的单一出处。
  - `SessionRow` 同步改用同一 `gripProps`（同一个 bug，同一修法）。
  - 可发现性：列表副标题抽为 `hostsHint()`，**单台电脑时也说明**排序方式（原文案只有「共 1 台电脑」，
    功能在 UI 上等于不存在）。
- 验证：新增 `apps/mobile/test/ui.grip-gesture.test.mjs` **16 例**，用复刻的 hook 运行时驱动真实
  `onPanResponder*` 回调（长按进入、位移取消、松手取**最后一次**位移而非最远点、被夺走回原位、
  闲时让出/拖拽中不放、`draggable:false` 仍可点、TalkBack activate），并**读取 RN 安装源码**断言
  `PRESSABLE_RESERVED_KEYS` 恰为两者交集、`Pressable` 的 spread 顺序、两个列表都不再把裸
  `panHandlers` 展开到 `Pressable`；该守卫已用变异字符串证明**会失败**（不是恒真）。
  另：`ui.host-organization` 增至 20 例（新增副标题两例）。
  全量 `apps/mobile/test/*.test.mjs` 逐文件 **611 / 611 / 0 fail**（49 文件）；
  `tsc -p apps/mobile/tsconfig.json` 与根 `tsc -p tsconfig.base.json` 均 **0**。
- **未验证（须真机）**：触摸手感与边缘自动滚动、浅色主题下手柄对比度。上面的测试驱动的是回调契约，
  不是 Android 触摸系统本身 —— 这类缺陷正是「只有真机能证伪」的那一类。

---

## 2026-10-24 · 修正 `APP_VERSION_FALLBACK` 与 `app.json` 漂移（0.4.0 发布时漏改）

- 现象：`apps/mobile/src/version.ts` 的 `APP_VERSION_FALLBACK` 仍是 `"0.3.0"`，而 `app.json` 已随 **0.4.0
  发布**改为 `"0.4.0"`。该常量决定「平台报不出 `versionName` 时 UI 显示什么」（关于页、抽屉页脚），所以这类
  设备会把 0.4.0 显示成 v0.3.0 —— 正是这个文件注释里写明「不能再悄悄漂移」的那件事。
- 为什么没被发现：`apps/mobile/test/*.test.mjs` 本就有一条 `the fallback version matches app.json, so the
  two cannot drift apart` 专门盯这个漂移；0.4.0 那次只改了 `app.json`，之后**没有重跑 mobile 套件**，
  于是它一直红着。本轮跑全量套件时暴露。
- 修正：常量改为 `"0.4.0"`，以 `app.json`（也就是已发布 APK 的 `versionName`）为准。
- 验证：`node --test apps/mobile/test/*.test.mjs` → **571 / 571 / 0 fail**（修正前 570 / 571 / 1 fail）。

---

## 2026-10-24 · Gateway APK 上传/管理面：发布不再是「scp 两个文件，顺序别错」

- 触发：APK 在线更新（2026-10-22）做完后，**发布侧**仍然只有 `scp` —— 顺序要对，且**没有任何一处校验
  清单与 APK 是否自洽**。那条路上的每类错误都是「发布者无感、用户可见」：清单先到/漏传 ⇒ 所有手机 404；
  清单 `sha256`/`sizeBytes` 与实际 APK 不符 ⇒ 用户下完几十 MB 才被丢弃；`versionCode` 没递增 ⇒ 更新对
  已升级的手机不可见；清单过期或签名不对 ⇒ 所有手机拒绝更新。
- **新增能力**：loopback 管理面 `/admin/updates*`（`127.0.0.1:8444` + 强制 Bearer；公网 8443 **不提供**
  `/admin/*`）：`GET /admin/updates`（库存/live/激活账本）、`GET /admin/updates/artifact`（按需完整哈希）、
  `POST stage`（body = APK 原始字节）、`POST activate`（body = 清单原始字节）、`POST deactivate`（撤回，幂等）、
  `POST remove`（删除未被 live 引用的产物）。跨机发布用**人工** `ssh -L` 隧道（代码里**没有**内置隧道实现）。
- **为什么可信（信任模型未变）**：网关依然**不是**更新真伪的权威。服务端校验复用**与 App 同一份**
  `verifyApkUpdate` 与**同一把** pin 公钥，所以「网关接受」≈「手机会接受」；这是**纵深防御 / 操作安全**，
  **不是信任锚**：服务器上**没有任何私钥**，网关被攻陷只能「让人收不到更新」或「重放同一份已签名更新」，
  不能伪造。校验公钥不可用时 activate **fail-closed**（409 `verification-unavailable`），stage 仍可用。
- **工程要点**：清单**逐字节**存储与分发（签名覆盖精确字节，绝不重新序列化）；产物先写隐藏 `.tmp-*`、
  `fsync` 后原子 `rename`（公开路由的名字规则不允许前导点，半成品不可能被按名下载）；变更路径用进程内
  promise 链串行化；同名同 `sha256` 的重复 stage 是**幂等 no-op**，不是冲突。
- **版本策略与补救**：默认要求 `versionCode` **严格大于** live；`allowDowngrade=1` 才放开为 `<=`
  （给落后手机发上一版，或清单过期后用同版本续期）。**不能靠「发一份更低的清单」回滚**：Android 不允许
  低版本覆盖安装、App 也判 `not-newer`，所以对**已经装上更高版本**的手机**无法回退**；唯一补救是
  `deactivate` 撤回，或发一个 `versionCode` 更高的新构建。
- **审计**：`update-staged` / `update-activated` / `update-deactivated` / `update-removed`；所有拒绝路径统一为
  `update-rejected`（`subject` 是错误码）。`GET /admin/audit` 或 CLI `audit` 可见。
- **验证（✅实测）**：`pnpm typecheck` → **0 error（exit 0）**；
  `node --test packages/gateway/test/*.test.mjs` → **70 例 / pass 69 / fail 0 / skip 1（exit 0）**。
  唯一 skip 是「指向发布目录外的软链不被服务」——本机是 Windows，测试环境**无法创建软链**（`EPERM`），
  用例自报跳过，**不是通过**。分文件：`update-admin.test.mjs` 49/49、`updates.test.mjs` 15（+1 skip）、
  `gateway.test.mjs` 4/4、`relay-e2e.test.mjs` 1/1。Kotlin/App 侧本轮未跑（未改）。
- **未验证**：生产机尚未部署该路由（需本地 build 后上传 `lib/`）；真机「经管理面发布 → 手机收到并安装」
  整链路未跑；`ssh -L` 隧道发布未实测；上传**不支持断点续传**（中断即重传整个文件）。
- **文档**：`deploy/README.md`（推荐发布路径 + `scp` 应急路径 + 管理面端点/错误码表 + 撤回与补救）、
  `docs/archive/design/security-v1-draft.md`（信任表加一行 + 残余风险 16/17）、`docs/archive/design/feature-matrix.md`（新增 **E13**）、
  `docs/shared/protocol.md` §15.4、本记录与 [handoff](./handoff/2026-10-24-gateway-apk-upload.md)。

---

## 2026-10-24 · 发布 Cetus 0.4.0（versionCode 4）：设备能力 + 交付物预览上线

- 触发：用户「完成后 app 发一个新版，我要在手机 app 端动态更新」。
- **版本**：`0.4.0` / **versionCode 4**（上一版 0.3.0 / vc3）。更新清单按「**严格更高** versionCode
  判定」，故必须递增；`app.json`（prebuild 源头）与生成的 `apps/mobile/android/app/build.gradle`
  **两处都要改** —— 后者的 `versionCode/versionName` 是生成时的硬编码值，不是构建时读 `app.json`。
- **内容**：交付物预览（S16/D5）、设备工具通道 D1、手机文件读写分离 D2、本机助手 D3（T0+T2），
  外加验收打回的 7 条阻塞缺陷修复（工具注册 schema 方言、bridge lib 陈旧、pre-execute 钩子、
  Kotlin 三处编译阻塞、预览隐私门 fail-open、`tool_calls` 丢 id、roots 不失效且写工具默认注册）。
- **构建（✅实测）**：`:app:assembleRelease` BUILD SUCCESSFUL（7m21s）→ **89.3 MB**
  （93,602,003 B）；`aapt2 dump badging` 实测 `versionCode='4' versionName='0.4.0'`；
  `apksigner` 实测 `CN=DSH Mobile, OU=release`、`SHA-256 8b57bfda…` —— 与 0.2.0/0.3.0
  **同一把 release key**，故支持**原地覆盖升级**（无需卸载重装、不需重新配对）。
- **发布（✅离线验签实测）**：`publish.mjs` 从 APK 读真实 versionCode → `sha256 f997fb04…`，
  清单自验通过；再用**编进 App 的公钥**独立复验：vc3 手机 `{ok:true}`、vc4 手机 `not-newer`、
  篡改 `fileUrl`/`sha256` → `signature`、过期 → `expired`；落盘 APK 的 sha256 与清单一致。
- **产物**：`dist/updates/{dsh-mobile-4.apk, manifest}`（`dist/` 已 gitignore，不随仓库分发）；
  交付副本 `D:\dev\agent_dev\dsh-mobile-release\dsh-mobile-0.4.0-vc4.apk`。
- **上传并公网端到端验证（✅实测）**：按「**先 APK 后 manifest**」上传到生产机
  `/opt/dsh-gateway/data/updates/`（该目录属主是 `ubuntu`，免 sudo 可写；生产目录以此为准，
  见 `deploy/README.md` §3.1 —— `publish.mjs` 提示语里的 `/var/lib/dsh-gateway/updates` 是手册前半
  部分的 systemd 形态，**不是**现网形态）。验证：服务端 `sha256sum dsh-mobile-4.apk` = `f997fb04…`
  且与清单一致；公网 `GET /v1/updates/apk/manifest` → 200 / 547 B，与本地清单**字节相同**；
  公网下载 APK → 200 / **93,602,003 B** / `content-type: application/vnd.android.package-archive`，
  下载件 sha256 与清单一致（89.3 MB 用时 155 s）。manifest 每次请求现读，**无需重启 Gateway**。
- **手机操作**：设置 → 应用更新 → 检查更新 → 下载 → 系统安装器弹窗确认 → 覆盖安装。
  与 vc3 同一把 release key，**无需卸载重装、无需重新配对**；`versionCode` 严格更高，故会正常
  提示更新（而不是「已是最新」）。

---

## 2026-10-24 · 验收打回后的阻塞缺陷修复（P0×7 + P1/P2）

- 触发：`bda2c90` 验收结论「打回」——7 条阻塞缺陷：工具注册用错 schema 方言、bridge lib 陈旧、
  `tools/pre-execute` 钩子写法错误、Kotlin 用了 SDK58 不存在的 Expo API、预览隐私门 fail-open、
  云端档 `tool_calls` 丢 `id`、roots 不失效且只读阶段注册了写工具。
- **P0-1 工具注册**：`ctx.tools.register()` 只接受 `defineTool` **编译后**的 raw JSON Schema；原先
  传入的 author DSL 形态（属性内 `required:true`、`type:"json"`）被 `assertSupportedJsonSchema`
  拒绝。已改为逐字对齐编译产物（`parameters` 使用对象级 `required`；`output.schema` 的 json 节点
  编译为空注解 `{}`），并加注册前自检。变异验证：临时改回旧形态 → 13/17 用例失败。
- **P0-2 构建产物**：重建并提交 `packages/dsh-mobile-bridge/lib`（新增 `files.js` / `device-tools.js`）。
- **P0-3 pre-execute**：适配器改为 `(exec, next)`，非 `device_fs_write` 必须 `return next()`（否则
  会以 `undefined` 否决 cordis waterfall 并让宿主所有工具调用 TypeError）；`DeviceToolChannel`
  构造失败改为 try/catch 降级，不再拖死 transport/GUI/pairing。
- **P0-4 原生（首次真实编译定论）**：SAF 改用 Expo58 `ModuleDefinition.OnActivityResult`
  （`ActivityResultListener` 与 `appContext.registerForActivityResult` 在 `expo-modules-core@58.0.22`
  中**不存在**）；另修 `UriPermission.persistedFlags`（该成员不存在）与两处 `private` 局部函数
  （在 `ModuleDefinition{}` lambda 内非法）。这三类错在静态审阅下都看不出来 —— 该 Kotlin 自加入起
  **从未编译过**。现在 `gradlew :dsh-mobile-native:compileReleaseKotlin --offline` →
  **BUILD SUCCESSFUL**。`safPickTree` 返回结果 Intent 的**真实 flags**，只读根绝不保留 WRITE 位。
- **P0-5 预览隐私门**：改为 `inWorkspace !== true` 即确认（fail-closed）——字段缺失（主机算不出
  包含关系）不再被当成"工作区内"。
- **P0-6 云端档**：`tool_calls` 保留模型 `id` 与 `type:"function"`，出站渲染为 OpenAI 形状
  `{id,type:"function",function:{name,arguments}}`，`tool` 消息的 `tool_call_id` 用真实 id。
- **P0-7 设备内核**：roots 改为可注入 TTL 的重读（不再进程内只读一次）；`fs.write` 补 roots 校验；
  **写工具默认不注册**（新配置 `deviceWriteEnabled`，fail-closed），与 §5.12 文档口径一致。
- **P1/P2**：每次写都弹手机确认（WriteTicket 只做策略层授权，不再免除人工确认）；新增 L2 读策略闸
  `readGate`（`resolveRead` 不再是死代码）；bridge 派发前做 `fs.write` 载荷预检（超限报
  `device/too-large`，不再触发致命的 `transport/frame-too-large` 关连接）；`acceptedById` 在
  settle/断连/dispose 三处清理；结果与受理帧绑定来源连接；`file/list` 分页耗尽也报 `truncated`；
  `WindowSemaphore` 排队者被唤醒而非永久挂起；媒体查询纳入视频；删除 3 个未接线的 SAF 函数；
  删除 2 个**无发射点**的错误码（`file/outside-workspace`、`file/revoked`）——故本文件较早条目中的
  「9 个 `file/*` 错误码」现为 **6 个**；180 KiB 预算提升为协议常量 `DEVICE_TOOL_RESULT_MAX_BYTES`
  （**raw 字节**口径，两端共用，消除"base64 后"的歧义与两处重复魔数）；深链 scheme 白名单；
  短信确认卡展示正文；缓存新增 `clearAll()` 并在「忘记电脑」时调用。
- 验证：`pnpm typecheck`（root）与 `pnpm typecheck:mobile` 零错；JS 全绿 **protocol 29 / bridge 227 /
  mobile 571**（本轮新增 51 例：protocol +14、bridge +21、mobile +16）；Kotlin 真实编译 BUILD SUCCESSFUL。
- 仍未核实（需真机/联网）：DocumentsUI 实授 flags 与 `takePersistableUriPermission` 是否抛
  `SecurityException`、`File.preview()` 实际可预览率、merged manifest；以及真实 DeepSeek API 对
  修复后 `tool_calls` 形状的响应。

---

## 2026-10-24 · D5 交付物预览全链路（S16）：`file/*` 协议 + 卡片 + 预览页 + LRU 缓存

- 触发：用户评审通过设备能力/交付物预览需求包（评审结论「有条件通过」），要求按建议修复后分阶段开发直至完成。
- **协议（§5.11 新增）**：`file/list|stat|read|read/abort` 四个只读幂等方法 + 能力位 `"file"` +
  限额（chunk 256 KiB / 单文件 64 MiB / 预览 8 MiB / 在途 4 / list 64）+ 9 个 `file/*` 错误码
  （不进 FATAL_CODES）。授权模型为**声明即能力 + 坐标寻址**：手机只发 `{sessionId, seq, index}`，
  路径由主机从自己的持久事件解析。
- **bridge**：新模块 `files.ts`（`FileSystemLike` 结构化接口，不 import `@deepseek-ai/*`）；
  坐标→`deliverables/presented` 声明解析（按 seq 精确页读）；NUL 采样 kind 判定（不用扩展名）；
  超限拒绝不截断；`expectedVersion`→`file/conflict`；每连接窗口信号量（整个读体含采样都在内）；
  协作 abort；`inWorkspace` 上报。接线 `bridge.ts` switch + 条件能力位 + 连接释放钩子。
- **App**：`deliverables/presented` 移出静默表 → reducer 具名 case → 交付物卡片（>4 折叠、
  大写扩展名副标题与 Web 对齐）→ `file_preview` 路由 → 预览页（stat→确认→窗口下载→缓存→
  文本围栏降级渲染 / 二进制 `File.canPreview()/File.preview()` 交系统）。**威胁模型闸**：
  `inWorkspace:false` 时弹显式确认展示完整主机路径。缓存键 `sha256(hostId+sessionId+seq+index+version)`，
  256 MiB LRU，`.part` 未过三重弱校验（size+version+eof）不得转正。
- **评审修复落档**：`file/stale`→`file/conflict`、`mediaTypeHint` 移除、64 MiB/20 MiB 双预算澄清、
  host 调研 errors.ts 包路径更正（唯一实现于 `packages/mobile-protocol/src/errors.ts`）、
  relay 帧上限（Gateway `MAX_WS_PAYLOAD=1 MiB`，评审核实）、U1/U4/U11 关闭。
- 验证：typecheck（root+mobile）零错；bridge 206 例（+16 `files.test.mjs`）、App 520 例
  （+15 `deliverables.test.mjs`）全绿。真机验收（V3 卡片/V7 抓帧/V11 离线/V13 能力门）待跑。

---

## 2026-10-24 · D1 设备工具通道（§5.12）：DSH 首次能操作手机（只读集）

- 触发：同上（阶段 2/4）。
- **协议（§5.12 新增）**：`device` 能力位；手机→bridge 的 `device/capabilities|tools/list|grant|revoke`
  与 **首个 bridge→手机反向 req**（`device/tool/call|cancel`，受理走对称 `res`，终值走
  `device/tool/result` push，可选 `progress`）；scope 语法 `<class>.<verb>:<target>` 含读写分离
  与路径前缀判定；14 个 `device/*` 错误码。
- **bridge**：新模块 `device-tools.ts`——在 Host `tools` 运行时注册 4 个只读 DSH 工具
  （`device_fs_list/fs_read/media_recent/calendar_upcoming`，结构化定义不 import `@deepseek-ai/*`）；
  `StoredDeviceGrant` 持久授权（含 authEpoch 失效）；派发前重跑逐请求鉴权；deadline/cancel/
  offline 语义；结果帧 180 KiB 预算。transport 新增 res/result/progress 路由。
- **手机**：连接层处理反向 req 并回 res/result；`DeviceExecutor`（根包含二次校验、参数钳制、
  每 callId 恰一条结果、协作取消）+ 原生内核（应用目录文件读写窗口、MediaStore 相册元数据、
  CalendarContract 日程；`READ_CALENDAR/READ_MEDIA_*` 权限入模块 Manifest）；连接即自动上报
  capabilities；设置页新增「设备工具授权」卡片（D1 唯一授权入口：系统权限弹窗 + `device/grant` +
  重报）。
- 验证：typecheck 全绿；新增 `device-channel.test.mjs` 10 例（根包含/scope 前缀/幂等冲突/取消/
  帧解析），全套 530+206+15 通过。真机验收（工具经 DSH 实调、权限弹窗、吊销即时性）待跑。

---

## 2026-10-24 · D2 读写分离落地 + D3 本机助手（需求①③收口）

- **D2 写路径（需求①）**：
  - App 侧 `FilePolicyEngine`（`src/device/file-policy.ts`）：两级模型——OS 授权（SAF 树/应用目录）是能力来源，策略引擎是使用许可；最长前缀 + **最严者胜**（同深度 ro 压 rw）；写操作必须持短时 `WriteTicket`（10 分钟 / 50 次上限，`needs-confirm → approve → consume` 状态机）；吊销连带作废票据；审计只记 decision/字节/目标，永不记内容。9 例单测。
  - bridge 新增 `device_fs_write` 工具（fs.write scope）+ `tools/pre-execute {kind:'ask'}` DSH 审批挂点——**双层确认**：DSH 审批（结构化 reason）→ 手机本机 Alert（展示完整路径+字节数）。
  - Kotlin SAF 内核：`safPickTree`（ACTION_OPEN_DOCUMENT_TREE）、`safPersistTree`（**只读授权在持久化时裁掉 WRITE 位**——读写分离的 OS 级落点）、`safReleaseTree/List/Read/Write`（DocumentsContract 直查，无新增依赖）、`deviceFsWrite`。
  - 设置页授权卡扩展：文件夹授权（添加只读/可写/移除），授权即同步 bridge `device/grant` + 重报 capabilities。
- **D3 本机助手（需求③）**：
  - T0 确定性技能层（`src/agent/skills.ts`）：新建日程（ACTION_INSERT 零权限）、短信草稿（ACTION_SENDTO 零权限）、打开深链、找最近照片（复用 D1 内核）——**全部离线可用**，零 LLM；离线路由（关键词+宽松时间解析「18:30/明天 9 点」，失败不猜）。
  - T2 云端直连（`src/agent/loop.ts` + `deepseek.ts`）：DeepSeek API tool-calling 循环——工具参数**必须过 schema 校验**（官方明示参数可能是非法 JSON），非法即回喂不执行；`external/write-local` 技能强制结构化确认卡；调用数与轮数有上限；thinking 关闭 + `tool_choice:auto`（规避 400 限制）；密钥仅存 secure store。模型调用注入式——11 例单测全部离线跑。
  - `LocalAssistantScreen`（设置页入口）：T0 命中即执行 → 未命中回落云端（未配密钥则明示离线边界）；`ondevice-agent-runtime` 的「离线不假装能完成任务」落为 UI 三态。
- 验证：typecheck（root+mobile）零错；mobile 555 例（+50）、bridge 206 例（+16）全绿。真机验收清单见 feature-matrix D 系列。

---

## 2026-10-23 · Cetus 品牌改版、whale-maid 启动动画与「单状态卡」连接改版（0.3.0 / versionCode 3）

- 触发：用户「帮我提交当前代码，并且同步合并远端未同步代码，解决冲突后推送到远端，app 打一个新的版本」。
- **同步合并**：`origin/master` 领先本地 **7 个提交**（更新路由、workspace rail、归档过滤、
  bridge/gateway 诊断等），本地改动尚未提交。3 个文件冲突，其余全部自动合并：
  - `apps/mobile/app.json`：保留本地 Cetus 改名（`name`/`slug`），版本号取远端的 0.2.0。
    其余两项互不冲突地自动合并——`versionCode` 与 `withReleaseSigning` 插件来自远端，
    `expo-splash-screen` 插件与「去掉 adaptive-icon `backgroundImage`」来自本地。
  - `apps/mobile/src/ui/codex/SessionGroupHeader.tsx`：**取远端改版**。远端把每组
    「当前」/「设为当前」开关整体移除、改由 `WorkspaceRail` 统一承载，并删掉了调用方
    已不再传的 `current`/`onOpenPicker`/`onSelect`；本地对该文件的改动只有一行注释，
    且描述的是**旧**的「顶部 chip rail」，已被远端重写。
  - `apps/mobile/src/screens/CodexControlScreen.tsx`：三处冲突**均取本地**。本地「单状态卡」
    改版（`hostConnectionCard`）已同时取代「列表内连接横幅」和「逐机离线列表」这两处远端
    只做了润色的旧结构；该卡已覆盖 connecting / handshaking / reconnecting / fatal /
    offline / revoked，因此没有任何连接状态丢失提示。远端自动合并进来的新增全部保留：
    `WorkspaceStrip` + `railOptions`、`applyArchivedFilter`/`archivedSessions`、
    `workspacesLoading`/`workspacesError`。顺手删掉随之变成死代码的
    `AuthenticatingPhaseView` 及其 `Easing`/`ConnectionPhase` 导入。
- **改了什么能力/语义**：
  1. app 显示名与 slug 改为 **Cetus**（Android 包名 `dev.dshmobile.app` 不变，因此仍是
     同一个 app 的升级，自更新链路不受影响）。
  2. 启动画面改为「登场 + 呼吸 + 眨眼」三段式 whale-maid 动画：配置从旧的 `splash` 键
     迁到 `expo-splash-screen` 插件；眨眼用**两张成品帧**做交叉淡入（不是缩放眼睛裁剪），
     所以闭眼帧天然对齐，所有曲线在 React 之外算好并导出，循环与定时器在卸载时全部拆除。
  3. 新增模型选择的应用守卫（最后一次点击时重查实时状态，含延迟的权限确认），以及
     `KeyboardViewport` 键盘视口钩子（只收缩内层容器，不重复计算原生窗口 resize）。
- **版本**：**0.3.0 / versionCode 3**。上一版为 0.2.0 / versionCode 2；更新清单按
  「**严格更高** versionCode」判定，因此 versionCode 必须递增。发布仍走
  `node tools/release/publish.mjs --apk <file.apk>`，清单中的 versionCode 由 **APK 内真实值**
  经 aapt2 读出（该工具明确拒绝猜测）。发布前请确认服务器 `/opt/dsh-gateway/data/updates`
  上已发布的最高 versionCode 仍低于 3。
- **验证（实测）**：`pnpm typecheck`、`pnpm typecheck:mobile` 通过；
  `test:mobile` 451/451、`test:unit` 190/190、`test:protocol` 15/15、
  `test:gateway` 14 通过 + 1 skip（**0 失败**）。

---

## 2026-10-22 · 部署 gateway 更新路由 + 发布首个可更新 APK（0.2.0 / versionCode 2）

- 触发：用户「帮我部署新代码，同时打一个新 apk 给我」。
- **部署（✅服务器实测）**：
  - 目标机 `114.132.184.78`，服务 `dsh-gateway`，真实部署形态与 `deploy/README.md` 旧描述**不同**：
    跑的是**编译后的 `/opt/dsh-gateway/lib/*.js`**（不是 `src/*.ts`），数据在 `/opt/dsh-gateway/data`，
    `node_modules/@dsh-mobile/protocol` 是指向 `/opt/dsh-gateway/protocol` 的**软链**。
    本次按该真实结构部署，并已把差异补进部署手册。
  - 先备份：`lib.bak-20261022-183209` / `protocol/lib.bak-20261022-183209`（回滚用）。
  - 上传 gateway `lib/`（含新增 `updates.js`）与 protocol `lib/`，`install -d /opt/dsh-gateway/data/updates`，
    `systemctl restart dsh-gateway` → `active`。
  - 重启后验证：`/v1/updates/apk/manifest` 返回 **404 `not-published`**（路由存在、尚无发布）、
    路径穿越 **400 `invalid-artifact-name`**、`/health` 200、`/admin/status` 200、
    **`uplinks: 2`（两台电脑自动重连，重启未影响现有连接）**。
  - ⚠️ 重启会**重新生成 `admin.token`**；使用旧 token 的本地脚本需重新读取。
- **发布 APK（✅公网端到端实测）**：
  - `app.json` version `0.1.0 → 0.2.0`、`android.versionCode 1 → 2`（必须递增，否则手机判 `not-newer`）。
  - 构建：`:app:createBundleReleaseJsAndAssets` + `:app:assembleRelease` BUILD SUCCESSFUL → **88.9 MB**；
    `aapt2` 实测 `versionCode='2' versionName='0.2.0'`，`apksigner` 实测
    `CN=DSH Mobile, OU=release`（`8b57bfda…`），`REQUEST_INSTALL_PACKAGES` 已打进包。
  - 发布：`publish.mjs` → `sha256 a77923375bd0d463…`，**先传 APK 后传 manifest**，服务器端 `sha256sum` 一致。
  - **公网验证**（从本机走 `https://114.132.184.78:8443`，与手机同路径）：
    清单 200/481B；`verifyApkUpdate` 对 v1 手机 `{ok:true}`、对 v2 手机 `not-newer`；
    APK 下载 **93,218,938 字节**、`content-type: application/vnd.android.package-archive`、
    **sha256 与清单一致**。
- 交付：`D:\dev\agent_dev\dsh-mobile-release\dsh-mobile-0.2.0-vc2.apk`（88.9 MB）。
- 迁移提醒：老包是 debug 签名，**必须卸载重装一次**（会清除 Keystore 设备密钥 ⇒ 需重新扫码配对）；
  此后原地升级可行。`keystore.properties` 指向仓库外密钥，丢失即永久只能卸载重装。

---

## 2026-10-22 · App 在线更新（APK 层）

- 触发：用户需求「帮我实现 app 在线更新功能」；确认范围为本轮**只做 APK 层**（JS 热更另议），
  更新分发复用现有自建 gateway（不依赖 EAS/境外服务），签名 key 由本会话生成并交由用户确认保管。
- 核心安全立场：**更新通道 = 远程代码执行通道**。因此清单必须**离线 Ed25519 签名**、公钥**编译进 App**，
  网关只负责分发、不参与信任判定 —— 被攻破的网关只能「不下发/重放」，不能伪造更新。
  签名口径完全沿用既有 `cert.ts`（固定字段序 canonical JSON + 冻结上下文串 + 验签先于任何字段信任）。
- 实现（4 层）：
  1. **`packages/mobile-protocol/src/update.ts`**：`dshmobile/update-apk/v1` 清单（versionCode/
     versionName/fileUrl/sha256/sizeBytes/issuedAt/expiresAt/notes），`signApkUpdate` /
     `verifyApkUpdate`（校验签名 → 时间窗（含 5 分钟时钟宽容，与 cert 一致）→ 严格更高 versionCode），
     `fileUrl` 强制为路径（拒绝绝对 URL / `//host`，因为 App 只 pin 了网关这一个源）。
     `UPDATE_SIGNING_PUBLIC_KEY` 编进 App。**只保留 APK 通道**：不做未演练的 JS 分支。
  2. **`packages/gateway/src/updates.ts`**：匿名只读 `GET /v1/updates/apk/manifest` 与 `/…/<file>`。
     manifest **字节直出**（重新序列化会改掉被签名的字节）、文件名白名单（单段、无分隔符 → 目录穿越
     结构上不可能）、`lstat` 拒绝符号链接、独立限速桶、缺失时明确 404。
  3. **`tools/release/publish.mjs`**：`aapt2 dump badging` **从 APK 里读真实 versionCode**（清单与 APK
     不一致会导致每台手机反复提示更新），流式算 sha256，签名，写盘后**用公钥自验**再报告成功。
  4. **App**：原生 `ApkUpdater.kt`（pin 住的 OkHttp 流式下载 → 边下边算 sha256 → 大小/摘要不符即丢弃
     `.part` → FileProvider 交给系统安装器）；`contracts/update.ts` + `update/logic.ts`（纯决策层，
     可单测）+ store `checkForUpdate` / `downloadAndInstallUpdate` + 设置页「应用更新」行。
- **过程中被自己验证抓到的两个真 bug**（都已修 + 加回归）：
  1. **签名倒置**：`build.gradle` 模板里 debug/release **都**写着 `signingConfigs.debug`，我最初的正则先命中了
     `debug` 块，把 debug 改成 release、却让 release 继续用 debug —— 打出来的「release」APK 实际是
     **debug 签名**（`apksigner` 实测 `CN=Android Debug`）。改为按块重写并在插件里**断言最终结果**，
     重打后实测 `CN=DSH Mobile, OU=release` / `8b57bfda…`。**这正是换 key 后老版本无法覆盖安装的那类故障。**
  2. **符号链接逃逸**：路由原本用 `stat()`（跟随软链）+ `isFile()`，publish 目录里一个指向外部的软链会被当作
     合法 artifact 读取。改用 `lstat()`；测试先真实复现了 `OUTSIDE-PAYLOAD` 泄漏，修复后转为 404。
- 端到端实测（非 mock）：真实 release APK **88.9 MB**（`CN=DSH Mobile`，V2 签名）→ `publish.mjs`
  （aapt2 读出 `versionCode=1`）→ 产出 manifest → 用**编进 App 的公钥**验证：
  - 旧版本手机（versionCode 0）→ `{ok:true}`；
  - 同版本手机（versionCode 1）→ `not-newer`（UI 显示「已是最新」，不是报错）；
  - 篡改 `fileUrl` → `signature` 拒绝。
- 验证：根 `pnpm typecheck` 0 error、`pnpm typecheck:mobile` 0 error；**mobile 406/406**（新增 21 条）、
  **protocol 15/15**（新增 10）、**gateway 15/15**（新增 10）、**release 工具 13/13**、bridge 190/190 无回归；
  `:dsh-mobile-native:compileDebugKotlin` 与 `:app:assembleRelease` 均 BUILD SUCCESSFUL；
  prebuild 产物已核对：`REQUEST_INSTALL_PACKAGES`、`FileProvider(dev.dshmobile.app.updatefiles)`、
  `res/xml/dsh_update_paths.xml`、release 签名配置三者都在。
- 兼容 / 迁移（**必须告知用户**）：
  - 既有安装包是 **debug key** 签的；换成本次生成的 release key 后，**必须卸载重装一次**
    （卸载会清掉 Keystore 包装的设备密钥 ⇒ 需重新扫码配对）。此后原地升级永久可行。
  - 密钥材料在**仓库外** `D:\dev\agent_dev\dsh-mobile-secrets\`（keystore / 口令 / 清单私钥），
    `apps/mobile/keystore.properties` 指向它且已 `.gitignore`。**丢失 keystore = 今后只能卸载重装**。
- 未做 / 下一步：JS 热更（本轮明确不做）；更新包体积优化（88.9 MB 每次全量，后续可考虑 R8/资源裁剪）；
  真机走一遍「下载 → 系统安装器 → 覆盖安装」；gateway 上尚未部署新路由（需重新部署）。

---

## 2026-10-22 · 冷启动不再白等：记住上次成功的连接通道（「每次都要认证」的真因）

- 触发：用户问「为什么每次打开 App 都要认证，这一步可以跳过吗」。
- 先给结论：**设备认证不是瓶颈，也跳不得**。实测本机运行中 bridge 的
  `relay link opened` → `phone authenticated` 间隔只有 **63 / 82 / 83 / 88 / 152 / 258 ms**
  （✅已运行验证，7 次采样）。真正的等待来自**冷启动先拨一个公网不可达的 LAN 地址**。
- 根因（✅源码确认）：
  1. `chooseTransport()` 的「上次用 relay」判断只在 `mode === "reconnect"` 生效；
  2. `lastTransportByHost` 是**内存 Map**，App 一退出就空；
  ⇒ 每次冷启动（`mode === "initial"`）都落到 `return "lan"`，去拨 `wss://10.10.41.210:3780`
  （RFC1918 私有地址，蜂窝下 SYN 无去处），只能干等 `CONNECT_TIMEOUT_SECONDS = 10`
  （`PinnedTls.kt`）才回退 relay，而 relay 本身 ~80ms 就能通。
  3. 放大器：`setPhase({kind:"handshaking"})` 在**拨号之前**就设了（`app-client.ts`），
  于是这段死等被 UI 显示成「正在进行设备认证…」—— 用户看到的"认证"其实是超时等待。
  4. 会话列表以 `online = phase.kind === "ready"` 为硬门禁，等待期间整块不渲染，界面是空的。
- 改了什么能力/语义：
  1. **持久化上次成功的通道**（`app-client.ts`）：拨号成功后写
     `client/<hostId>/lastTransport`；`beginConnect` 在选路前读一次（每进程每 host 只读一次，
     失败/脏值静默降级为原来的 LAN 优先）。冷启动因此在蜂窝下**直接拨 relay**。
     - 定位是**纯性能提示，永不参与授权**（对齐 [security.md](design/security-v1-draft.md) 「KV 不得用于安全判定」）：
       可能陈旧（走回公司 LAN 又通了 → 下次 LAN 成功会覆盖它），也绝不会因此获得任何访问权。
     - 与既有 `client/<hostId>/lastSeenAt` 同一 store、同样不做删除清理：忘记电脑后残留无害。
  2. **回退改为按来源区分**（`beginConnect`）：
     - LAN 失败 → 试 relay（原有行为不变）；
     - **记忆**选出的 relay 失败 → 回退试 LAN。不加这一条会把用户**锁死在刚失败的通道上**
       （网关重启期间连不上局域网），比修复前更糟；
     - **显式**「优先网关中继」失败 → **不回退**，快速失败。那是用户在设置里的决定，
       不该再花一个 connect timeout 去撞他明确拒绝的 LAN 地址。
  3. `chooseTransport()` 去掉已无意义的 `mode` 参数（两条路径现在都尊重记忆）。
- 未改动：设备认证流程本身、TLS pin、Ed25519 挑战-响应、session token 仍**只放内存不落盘**
  （刻意不做「持久化 token 省一次往返」——那是安全降级）。
- 验证：
  - **类型检查按仓库惯例跑两条**：`pnpm typecheck`（根 `tsconfig.base.json`，`include` 只有
    `packages/*/src`、`tools/*`，**不含 `apps/mobile`**）+ `pnpm typecheck:mobile`
    （App 工程，更严，带 `noUncheckedIndexedAccess`）。两者均 0 error；
  - mobile **391/391**（新增 8 条：冷启动走记忆 / 无记忆仍 LAN 优先 /
    成功拨号被持久化 / 失败拨号不写记忆 / 显式偏好覆盖记忆 / 每进程只读一次且脏值忽略 /
    记忆 relay 失败可回退 LAN / 显式 relay 失败不回退）；bridge 190/190、protocol 5/5、gateway 5/5。
  - 全部**反向验证**：还原成旧 `mode === "reconnect"` 门控 → 3 条变红；改成「永远回退」→
    显式偏好那条变红。
- 待办 / 风险：
  - **「等约 10 秒」是从源码推导**（`CONNECT_TIMEOUT_SECONDS = 10` + 私有地址不可路由），
    ⏳尚未真机蜂窝实测确认；下一次真机回归应记录打开到列表可见的实际耗时。
  - 用户若希望彻底不等，仍需在设置里把「优先连接方式」设为**网关中继**（`HostDetailScreen`）；
    本次修复让「不设置」也能有正确行为。
  - 网络侧断连根因（运营商/NAT 空闲回收）不在本次范围，见上一条里程碑与
    [handoff 2026-10-22](handoff/2026-10-22-public-relay-diagnosis.md) §6。

---

## 2026-10-22 · 性能与体验修复：公网卡顿/断连 + 首页「隐藏已归档」失效

- 触发：用户两条反馈 ——（1）手机 App 公网连接时网络卡顿严重、经常断连，点开会话要卡一两秒；
  （2）首页归档筛选选了「隐藏已归档」，界面上仍以「未命名会话」形式显示已归档会话。
- 证据（**实测自本机运行中的 bridge 日志**，非推断）：

  ```
  06:00:52 warn session snapshot window trimmed to 247/264 records (994836B, budget 996147B)
  06:00:54 warn session snapshot window trimmed to 247/264 records (994836B, budget 996147B)
  06:08:17 warn session snapshot window trimmed to 250/262 records (969542B, budget 996147B)
  06:08:18 warn session snapshot window trimmed to 250/262 records (969542B, budget 996147B)
  06:08:20 warn session snapshot window trimmed to 250/262 records (969542B, budget 996147B)
  ```

  即：**每次点开会话都要传约 1 MiB 首屏快照**，且同一会话在 1–3 秒内被重复订阅 2–3 次。
  另核对了 `~/.dsh/storages/workspace.json`（归档 553 条 / 记账 557 条）与 `session_projcache.json`
  （263 条）：**所有「无标题」行都是 `blank=true` 的会话，且这 4 条 blank 会话全部已在归档集合内**，
  说明「未命名会话」与「已归档仍显示」是同一个泄漏的两种表现。

- 改了什么能力/语义：
  1. **`refreshSessions()` 不再因「已有刷新在途」而丢弃新刷新**（`apps/mobile/src/store/store.ts`）。
     旧实现 `if (scope === null || get().sessionsLoading) return;` 会让「切换筛选模式」那次刷新被正在飞的
     刷新吞掉，列表继续描述**上一个模式**。现在只按 `sessionsRequest` 取最新响应，重叠读只会替换旧读。
  2. **渲染层兜底 `applyArchivedFilter()`**（`ui/codex/session-organization.ts` + `CodexControlScreen.tsx`）。
     bridge 已按 `archived` 三态过滤（§5.8.2），成功读取时此函数不删任何行；它存在的理由是
     **刷新失败时 store 会保留旧行**（公网抖动下必然发生），此时已归档行会滞留在「隐藏已归档」视图里。
     该函数只依据 host 自己下发的 `archived` 标记重投影，不会臆造或清除该标记。
  3. **新增 `snapshotMaxBytes`（默认 192 KiB）**（`sessions.ts` / `config.ts` / `types.ts` /
     `mobile-protocol/constants.ts` 的 `DEFAULT_SNAPSHOT_MAX_BYTES`）：首屏快照预算与
     `outboundMaxBytes`（帧上限 1 MiB）解耦。帧上限只说明「一帧能多重」，而点开会话是交互动作。
     被裁掉的旧记录仍由 `session/history` 分页取回（手机向上滚动时已在调用）。
  4. **`session/history` 继续用帧预算**（`frameBudgetBytes`）而非首屏预算：翻页是用户显式「加载更多」，
     压小它只会让同一次回滚需要更多往返。
  5. **`openSession()` 在途合并**（`app-client.ts`）：并发打开同一会话共享一次 `session/subscribe`；
     连接拆除/状态重置时清空在途表，失败结果不缓存（下次重试会重新订阅）。
  6. **TCP_NODELAY + keepAlive**：bridge 的 `/mobile/v1` 升级与 gateway 的 `/v1/uplink`、`/v1/connect`
     升级处设置（`transport.ts` / `gateway/src/server.ts`）。mobile/v1 是小 JSON 帧的请求/响应 + 流式协议，
     Nagle 会把小帧压到上一个段被 ACK 之后，在蜂窝或中继上直接表现为「每次点击慢一拍」。
     （Android 侧 OkHttp 默认已开 `TCP_NODELAY`，原生模块无需改动。）
- 量化效果（同一份日志形态复现：264 条记录 ≈ 995 KB）：
  旧预算 0.95 MiB → **993 600 B / 262 条**；新预算 192 KiB → **193 592 B / 51 条**（**-81%**），
  尾部仍连续且 `hasMore=true`（可翻页）。
- 验证：
  - **类型检查按仓库惯例必须跑两条**：`pnpm typecheck`（根 `tsconfig.base.json`，`include` 只覆盖
    `packages/*/src`、`tools/*`，**不含 `apps/mobile`**）+ `pnpm typecheck:mobile`
    （App 工程，更严：带 `noUncheckedIndexedAccess`）。两者均 0 error；
  - **bridge 190/190、mobile 383/383、protocol 5/5、gateway 5/5**；
  - 新增回归用例均可**在旧代码上失败**（已逐一反向验证）：
    `store.organization`「a refresh is not dropped…」、`ui.session-organization` 的 `applyArchivedFilter` 两条、
    `snapshot-budget` 的 `snapshotMaxBytes` 三条、`protocol.app-client` 的并发合并且失败不缓存两条；
  - 用**真实** `workspace.json` 跑 `SessionService.list()`：上游 564 行 → `hide` 99 行
    （**archived 泄漏 0、subagent 泄漏 0、blank 泄漏 0**）、`show` 563 行（标记 464）、`only` 464 行（全部标记），
    三者自洽。
- 待办 / 风险：
  - 首屏预算调小意味着**同一屏能直接看到的更早消息变少**，需要向上翻页；这是刻意的取舍，
    可在 DSH 插件配置页用 `snapshotMaxBytes` 调回（配置为 `.volatile()`，改后需重启 DSH 生效）。
  - 断连的**网络侧根因**（运营商/NAT 空闲回收）不在本次范围；本次只降低单次传输量与重复传输，
    并给两端套接字加 keepAlive。手机蜂窝复现仍按
    [handoff 2026-10-22](handoff/2026-10-22-public-relay-diagnosis.md) §6 执行。

---

## 2026-10-22 · 公网中继排查 + bridge 诊断增强（Gateway 本身健康）

- 触发：用户报告「公网连接好像还是不可用，手机 App 只有局域网能用，切流量连不上」，并要求更新 DSH 插件。
- 排查结论（服务器/电脑侧均健康；详见 [handoff](handoff/2026-10-22-public-relay-diagnosis.md)）：
  - Gateway 自 10-20 18:03 起持续运行，`0.0.0.0:8443` + `127.0.0.1:8444`，UFW 已放行 8443；
  - 启动打印的 SPKI pin 与 `gatewayPin` 一致、worker credential 与配置一致；公网 TCP 从 HK/SG/JP/Iran 均可连，
    WSS `/v1/connect` 返回 `relay/challenge`（pin MATCH）；
  - Gateway 库中 host/device/binding 齐全且未吊销；最新两条 `device_sessions` 在 **11:47:44**，
    与 bridge 的 `phone authenticated: …` 时间吻合；11:48:20 发生 1006 断线后未再到达 bridge；
  - Bridge uplink 自 10:03:58 起 `connected` + `synchronized 1 bindings`，之后一直在线（`uplinks=1`）。
  - 因此不是「Gateway 没起/端口没开/未登记/host 不在线」，也不是「插件没编译」；剩余故障域是手机蜂窝路径或
    App 的 LAN→relay 回退。
- 代码改动（只增加可观测性，不改协议语义）：
  1. `gateway-uplink.ts` 新增 `status()`（url/connected/authSynced/reconnectAttempt/lastError/connectedAt/lastCloseAt/activeLinks），
     并记录连接时间与最近错误；
  2. `link/open` 增加 `relay link opened: linkId=… device=… binding=… role=…` 日志；此前 LAN 与 relay 只能看到同一条
     `phone authenticated`，无法区分；
  3. `bridge.ts` 的 `phone authenticated` 追加 `transport=lan|relay`；`adminInfo()` / `adminDebug()` 增加 `gateway`
     状态块，未配置时列出缺失字段（避免再次把「缺 worker credential」表现成无限重连）；
  4. 新增 `test/gateway-uplink-status.test.mjs`。
- 证据：根 `tsc` 0 error；bridge 单测 **187/187**、protocol **5/5**；`node -e import(lib/index.js)` 通过。
- 待办：重启 DSH web 让新诊断生效（profile 无 HMR），再按 handoff §6 做一次手机蜂窝复现；
  **不把 11:47 那次连接宣称为 4G 成功**（新日志上线前无法区分 LAN/relay）。

---

## 2026-10-22 · UI 细化：工作区横条 + 会话信息控件改为环状读数

- 触发：用户两条观感反馈 ——（1）首页「设为当前 / 当前」按钮太丑，希望把工作区筛选做成
  顶栏下的一条横条，点开弹窗选择（**明确要求做成「会话活动」那种横条形式**）；
  （2）会话右上角的会话信息展示不好看，希望改成参考图那种「环 + 轮/步/tok/s + 百分比」。
- 改了什么能力/语义（纯展示层，协议/store 语义未变）：
  1. **新增 `WorkspaceStrip`**（`apps/mobile/src/ui/codex/WorkspaceRail.tsx`）：位于设备胶囊下方，
     与 `SessionActivityStrip` **完全同款**——同样的内缩卡片、44dp 高、`bgSection` 底 + 1px 描边，
     结构为 `[标记] 工作区  <当前工作区名>  <N 个工作区 · M 个会话>  ›`。
     点整条打开底部弹层选择工作区（搜索、路径、会话数、当前项打勾、刷新工作区）。
     **不再**是一排可选卡片：卡片会和会话列表抢注意力、把第一条会话往下推，还要另配「管理」入口。
  2. **`SessionGroupHeader` 去掉「当前 / 设为当前」**：分组头只剩 `[▾/▸] [工作区 · N] [路径]`，
     切换入口唯一化，避免同一状态在一屏里出现 N 次两种样式的按钮。
  3. **`workspaceStripOptions()`**（`apps/mobile/src/store/workspaces.ts`，纯函数）：列出全部
     已注册工作区（**空工作区也列出**，否则无法在其中创建第一个会话），「未分组」仅在确有
     未分组会话或正被选中时出现。
  4. **`SessionContextChip` 重排**（`apps/mobile/src/ui/codex/SessionInfo.tsx`）：左侧 18dp
     环状仪表（40 段径向弧拼成连续圆环，无 SVG 依赖），右侧两行读数
     `2 轮 130 步 · 226 tok/s` / `21%`；点击仍打开 `SessionInfoSheet`
     （占用头部、组成估算、全部指标、重命名）。
  5. **读数口径调整**（`apps/mobile/src/ui/codex/session-info.ts`）：`headline` 由 `步 N · R tok/s`
     改为 `轮 T 步 S · R tok/s`，`contextLabel` 由 `上下文 P%` 改为 `P%`；未知项整段省略
     （轮数未知就只写步数，速率为空则不出现悬空 `·`），仍然不猜数。
- 证据：
  - `pnpm typecheck:mobile` 0 error；`pnpm test:mobile` **378/378** 通过
    （新增 3 例：选择器包含空工作区、未分组按需出现、读数按上报项逐段省略；
    并更新 2 处旧文案断言）；
  - `tools/ui-preview` 同步：`.workspace-strip` 横条 + SVG 环的 `context-chip` 重绘，
    `verify.mjs` 新增「顶栏下只有一条工作区横条且能打开选择弹层」「分组头不再有切换按钮」，
    浏览器校验 **38/38 PASS**（含原有拖拽、归档筛选、搜索态手柄回归）；
  - **Android 模拟器实测**（新构建 debug APK，JS 由 Metro 提供）：首页横条显示
    「工作区 default-workspace · 2 个工作区 · 9 个会话 ›」；点开后弹层列出
    `default-workspace`（带路径、打勾）与「未分组」；选「未分组」后横条变为「未分组」、
    `会话 · 7`、分组头 `未分组 · 7` 同步切换；会话页顶栏右上为「环 + `轮 0 步 0` / `—`」，
    点开正常弹出会话信息弹层。
    实机截图：`.tmp/ui-shots/` 下的 `2026-10-22-workspace-strip-device.png`（横条）、
    `2026-10-22-workspace-picker-device.png`（选择弹层）、`2026-10-22-workspace-switch-device.png`（切到未分组）、
    `2026-10-22-session-chip-device.png`（会话控件）；预览截图 `tools/ui-preview/out/preview-home.png`、
    `preview-chat.png` 为生成物。按仓库约定 `.tmp/` 与 `tools/ui-preview/out/` 均不入 git。
- 兼容/风险：只动展示与纯函数；`selectWorkspace` / `workspaceFilter` / `createWorkspaceId` 的
  语义与持久化未变，旧版 bridge 无 `workspace/list` 时横条显示「电脑默认工作区 · 0 个工作区」，
  弹层给出「电脑未提供工作区列表」的说明。
- 顺带修掉的开发环境问题（不改产品行为）：
  - `apps/mobile/metro.config.js` 把 pnpm 在 Windows 留下的 `node_modules/.ignored*` junction 树
    加入 `resolver.blockList`。此前这些目录一变动，Metro 就抛
    `TreeFS: Failed to make parent directory entry …` 并退出，热更新会随机中断；
  - `docs/app/ui-style.md` 补两条排障：装成 **release** 包（内嵌
    `assets/index.android.bundle`）时不会从 Metro 取新代码；以及上面的 TreeFS 症状与处理。

---

## 2026-10-22 · GUI 内扫码入口 + 启动可见提示（修「启用插件后不知道去哪扫码」）

- 触发：用户报告「当前项目的插件是不是没有设置里可以打开的页面？启用了插件都不知道怎么扫码」。
  核实结论：**有配置页，但确实没有任何可点的扫码入口**，而且比表面更深——本机 3080 那个 profile 里
  根本没装这个插件（`dsh.profile.bundles` 无 `@dsh-mobile/bridge`，`~/.dsh` 下也没有 `admin.token`）；
  3780/3781/3999 属于一次 bridge-probe 残留进程（`result.json` 里 `cleanup.skipped: true`）。
- 改了什么能力/语义：
  1. **新增 DSH Web 内的页面路由**（`src/web-pages.ts`，新文件）：把配对页/设备页注册到 **DSH Web 自己的
     origin** 的 `/mobile-bridge` 前缀下。`GET /mobile-bridge` → 302 `/mobile-bridge/pair`；
     `/pair`、`/pair/new`、`/bindings`、`/revoke`、`/info` 与 `/admin/*` 同形（`?format=json` 同样可用）。
     **鉴权改为 DSH 浏览器会话**（`connection.isAuthenticated` / `authorizeIndex`），页面文档里
     **不渲染任何 token**；loopback admin 监听器完全保留，供 headless/脚本使用。
  2. **`authorizeIndex` 的真实约束**（实测得出，写进注释与文档）：它只在 pathname 恰好为 `/` 时才用
     `?token=` 铸造 cookie，**子路径只能校验、不能换取**。因此未持 cookie 的 HTML 导航被 303 到
     `/?next=<目标>`，非 HTML 请求返回与 DSH 同文案的 401；`admit()` 不再假设"守卫一定会写响应"，
     否则会挂住 socket（这是第一版测试实际踩到的）。
  3. **配置页新增真实入口**：顶部「➜ 打开扫码配对页」是指向 `/mobile-bridge/pair` 的 `<a>`
     （同源相对路径，可穿透代理前缀，不带凭据）；原先那行假 token 占位符降级为兜底文字，
     并补上 token 文件位置说明。契约测试保证该链接排在 admin 提示之前。
  4. **启动时可见**：`ctx.logger.info` 在 DSH 0.2.1-rc.2 里没有可见出口（cordis 只缓冲、app-boot
     只把 warn/error 收进启动报告），所以改用 `console.log` 打印两行，与 `dsh web:` 同一通道：
     `[mobile-bridge] mobile-bridge admin (loopback only): http://127.0.0.1:<adminPort>/admin/bindings?format=html&token=…`
     `[mobile-bridge] pairing QR in the DSH Web UI: <origin>/mobile-bridge/pair`
  5. **两个会让入口整体消失的故障一并修掉**：
     - `admin.start()` 失败（典型：`adminPort` 被另一个 DSH/残留进程占用）原本会让整个 `start()` 抛出，
       于是 GUI 路由和配对码一起消失且无可见报错；现在只记录 error 并继续注册 GUI 路由；
     - 把 `webServer.register` / `connection.authorizeIndex` 取出来塞进 `{ register }` 包装对象调用会丢
       `this`，抛 `Cannot read properties of undefined (reading 'has')`，被 catch 后静默——现在传入
       **真实 service 对象**，并加了「必须绑定调用」的回归测试（用真正依赖 `this` 的假类，鸭子类型桩抓不到）。
  6. 抽出 `src/admin-shared.ts`：`reply/replyHtml/readBody/wantsHtml/projectBindings/assertRevokeConfirmation`
     由两个面共用，避免"confirm 必须匹配目标设备"这类规则在两处漂移；`admin-html.ts` 的链接表改为
     `AdminPageLinks` 注入（`loopbackLinks()` 保持旧 URL 逐字节不变），token 变为可选，缺失时构造即抛错
     而不是渲染死链。
- 证据：
  - `packages/dsh-mobile-bridge/test/web-pages.test.mjs`（新，17 例）：真实 `node:http` 请求驱动真实路由，
    覆盖 302 入口、鉴权门、cookie 复用（不重复 authorize）、拒绝必产生响应、Secure 跟随监听器、
    QR/一次性码/IP 列表、无凭据泄漏、链接前缀相对、二次确认、404、dispose 释放前缀、绑定调用回归；
  - `client-bundle.test.mjs` 增 2 例守卫"必须是真链接、必须排在 admin 提示之前、同源且无凭据"；
  - 全量：bridge **186/186**、`tsc`（build 配置）0 error、`lib/` 重建后 0 处 `.ts` 残留；
  - 既有 `tools/bridge-probe/admin-api-check.mjs` **35/35**（loopback 面无回归）；
  - 隔离 `DSH_HOME`（`%TEMP%\mb-gui-accept`）真实 `dsh plugin --profile web add` → bundles 自动含该包 →
    真实 `dsh web` 启动打印上述两行 → 用 launch token 换 cookie 后 `/mobile-bridge/pair` 200（32 KB，
    一次性码 `DJBX-KKVN`、二维码库内联、IP 选择器在、无 token 泄漏）、`/bindings` 200、
    `?format=json` 200、无 cookie 时 401；
  - headless Edge（CDP）实测：二维码真实生成为 `220x220` canvas、倒计时走动、IP 显示
    「192.168.1.6 (推荐)」、设备页空态与二次确认 DOM 齐全；GUI 页面内同源 fetch
    `/mobile-bridge/pair` 与 `/bindings` 均 200（即侧边栏「插件」里的链接可以直接跳）；
  - 截图：`%TEMP%\mb-gui-accept\{pair-page,bindings-page,gui-home}.png`；验收后进程与端口已清理，
    用户自己的 3080 未被触碰。

---

## 2026-10-21 · 首页会话组织改造（药丸精简 / 工作区切换器 / 归档筛选 / 会话手柄菜单与拖拽）

- 触发：用户对 App 首页提出 5 点调整——(1) 顶部药丸太多，保留（全部/我的电脑/添加电脑），
  把「工作区 · xxx」药丸改成别的 UI；(2) 删掉「电脑 · 已连接」卡片，连接设置去设置页、
  或在已选中的电脑卡片上再点一次；(3) 缺少归档会话筛选，已归档会话会以「未命名会话」混在列表里；
  (4) 会话卡片左侧要有排序按钮——长按拖拽排序、点击弹菜单（置顶/重命名/分叉/归档）；
  (5) 删掉会话卡片上的项目地址。设计取舍见 `docs/archive/handoff/2026-10-21-session-organization.md`。
- 改了什么能力/语义：
  1. **协议新增会话组织面**（`packages/mobile-protocol`，additive 且 capability 门控）：
     `session/list|search` 增 `archived?: "hide"|"show"|"only"`（缺省 `hide`，保持 v1 行为）；
     新增 `session/archive|unarchive|pin|unpin|reorder`；`SessionSummary` 增 `archived`/`pinned`；
     `workspace/list` 增可选 `pinnedSessionIds`；新增 5 个 cap 与 7 个错误码
     （含 `session/active`、`session/*-failed`）。`lib/**` 是被跟踪的运行期产物，已随之重建。
  2. **桥接**：归档三态过滤与 `archived`/`pinned` 标记；`workspace/list` 输出置顶集合；
     5 个组织动词（上游 `workspace/session-active` → `session/active`，置顶已归档 →
     `session/pin-failed`）；cap 仅在 registry 与 5 个 controller 方法齐备时广告。
  3. **顺序语义（含一次设计修正）**：原计划把列表按 DSH registry `sessionIds` 投影，
     核查 DSH 源码与本机 `workspace.json` 后**否决**——该数组是 membership，基线是「创建时间倒序」，
     而 DSH 桌面默认按 `updatedAt` 排序、其「手动排序」状态在浏览器本地，`insertSessionBefore`
     只改 registry 数组且默认视图看不到。照原方案会让手机列表从「最近更新在前」退化成
     「按创建时间」，属明显回归。最终：列表基线**保持上游顺序**，置顶按 `pinnedSessionIds` 前置；
     用户拖动后的顺序由**桥接自持**并持久化在 `bridge-state.json` 的 `manualOrders`
     （容器为 workspaceId 或未归属哨兵 `__ungrouped__`），accounted 会话另做 best-effort
     的 registry 镜像写入。**已知边界**：DSH 桌面默认排序不显示该顺序——手机与桥接一致，
     不与桌面显示顺序一致（当前 DSH 没有跨端可达的手动顺序通道），已在 §5.8.4 写明。
  4. **首页 UI**：顶部只留一行药丸；删除「已连接」行，改为「再次点击已选中的在线电脑 chip」
     进入连接设置（设置页入口保留）；工作区切换下沉到会话分组标题行
     （当前组显示「当前」徽标、点击打开选择弹层以保证空工作区可选；其他组显示「设为当前」）；
     `会话 · N` 行新增归档筛选按钮（三态弹层，非默认模式带状态点；归档行标题降级并标「已归档」）；
     会话卡片左侧新增 6 点手柄（点击弹菜单、长按 250ms 拖拽排序，使用 RN 核心
     `PanResponder`+`Animated`，未引入新依赖），卡片 meta 只保留相对时间。
     按用户确认**不做**「复制 Session ID」（RN 0.88 无核心剪贴板，不为此引入依赖或原生模块）。
- 验证：`pnpm typecheck`、`test:protocol` 5、`test:unit` 167、`test:mobile` 373、`test:gateway` 5 全绿；
  `node tools/ui-preview/render.mjs connected dark` + `verify.mjs` 33 checks 通过，
  首页产物 `tools/ui-preview/out/preview-home.png`、`preview-home-archived.png`（生成物，不提交）。
  真机手势（拖拽/长按）与拖拽边缘自动滚动仍是盲区，需模拟器手工确认。

---

## 2026-10-21 · App 数据层：归档筛选模式与归档/置顶/排序/分叉

- 触发：首页会话组织改造（`docs/archive/handoff/2026-10-21-session-organization.md` §3），
  界面侧由 UI 任务并行落地；本条只记数据层能力与语义。
- 改了什么能力/语义：
  1. **归档行可见性由桥接决定，App 不再本地二次过滤**：`listSessions` /
     `refreshSessions` 接受 `{ archived?: "hide" | "show" | "only" }`；缺省即 v1 行为
     （归档行不可见）。store 的 `refreshSessions()` 每次都带上当前 `archivedFilter`，
     否则筛选模式会在任何一次刷新/重连后被静默重置回默认；`"hide"` 作为桥接自身的缺省
     以「省略该字段」发出，所以未筛选时的线上报文与 v1 完全一致。
  2. **归档/置顶集合是权威值，不做本地增量补丁**：`session/archive|unarchive|pin|unpin`
     返回主机**变更后的完整集合**，App 用它整体替换 `state.workspaces.archivedSessionIds` /
     `pinnedSessionIds`；`workspace/list` 的 `pinnedSessionIds` 缺省时保持 `undefined`
     （旧宿主没有置顶集合），**不伪造空数组**——否则会谎称「没有任何会话被置顶」。
  3. **`session/reorder` 的容器对 App 不透明**：App 只传 `sessionId` +
     可选 `beforeSessionId`（`workspaceId` 由桥接从归属推导）；返回的 `workspaceId` 允许是
     未归属哨兵 `"__ungrouped__"`，App 不校验、不展示，也不按 `session.workspaceId`
     做前置拦截——未归属会话同样可排序。排序结果由桥接**自持的手动顺序**投影给出
     （无手动顺序时与上游顺序完全一致，不被重排），因此成功后重新 `session/list`，
     而不是本地重排数组。
  4. **`session/fork`**：`forkSession(sessionId)` 返回新会话 id，成功后刷新列表并 toast。
  5. **能力门控**：新增 `archiveCapability` / `pinCapability` / `reorderCapability`，
     只在 ready 且 `hello_ok.caps` 含对应 cap 时为 true；断线按「能力未知」处理（false），
     未广告时相应动作直接拒绝并提示，不会去调用死方法。
  6. **失败语义**：这 6 个变更动作都按协议 §4.4 **不自动重试**；失败 toast 并返回
     false/undefined。`session/active`（会话运行中拒绝归档）的文案明确要求「先停止其中的
     回合与后台任务」；`session/not-grouped` 不再作为 App 的前置判断。
- 验证：`pnpm typecheck` 通过；`pnpm test:mobile` 373/373（新增
  `apps/mobile/test/store.organization.test.mjs` 21 项、
  `apps/mobile/test/protocol.organization.test.mjs` 12 项，覆盖三种筛选模式传参、
  变更成功/失败路径、`session/active` 文案、`session/reorder` 哨兵容器、fork、
  能力门控与断线降级）。

---

## 2026-10-21 · 会话详情页信息层级调整（顶栏上下文信息 / 卡片分层 / 回答不越界）

- 触发：用户反馈会话详情页三处问题——(1) 顶部「会话信息条 + 会话活动条」与下方消息列表
  没有颜色区分、辨识度低，顶栏右侧的圆圈与「⋯」意义不明；(2) 希望参考 DSH Web 会话底部
  的做法，默认只显示步数/速率与上下文占比，点击再看详细会话信息；(3) 底部输入区之上的
  会话内容会挡住模型回答，回答看起来「突破了问答窗口」。
- 改了什么语义：
  1. **顶栏右侧换成上下文信息控件**（`SessionContextChip`，新文件
     `apps/mobile/src/ui/codex/SessionInfo.tsx`）。原「刷新圆圈」与「⋯」删除：圆圈在手机上
     读作「重载页面」，实际只分页更早历史，而列表底部已有同一入口；「⋯」单独只做重命名。
     现在两行显示 `步 N · R tok/s` 与迷你轨道 + `上下文 P%`，点击打开 `SessionInfoSheet`：
     占用头部（百分比 + `~已用 / 上限` + 分段条）、启发式组成（系统提示词 / 工具定义 /
     对话消息）、全部权威指标，以及**重命名入口**——能力没有丢，只是从顶栏移进弹层。
  2. **口径与 DSH 对齐**：占用 = `contextPressure.projectedTokens ?? pressureTokens` ÷
     `contextWindow`（与 `dsh-client-ui-conversation` 的 `contextOccupancy` 相同），
     `contextBreakdown` 三桶按比例**缩放**到该百分比上，只作为组成展示，不当作第二个总数。
     未知项显示 `—`，速率未知时不输出悬空分隔符，分子或上限缺失时不画轨道。
     纯函数在 `apps/mobile/src/ui/codex/session-info.ts`，10 个单测覆盖。
  3. **会话页三层表面**：新增 `bgHeader`（标题栏）与 `bgSection`（会话卡片）两个 palette
     token，与画布 `bg` 构成「标题栏 / 会话卡片 / 会话画布」三色同系分层。任务进度卡与
     会话活动条由整行分隔线样式改为**内缩圆角卡片**（`SECTION_CARD_INSET` /
     `SECTION_CARD_GAP` 从 palette 导出），不再与消息列表糊在一起。
  4. **回答不再越界**：`FlatList inverted` 的 `contentContainerStyle` 把
     `composerHeight` 从 `paddingBottom` 移到 `paddingTop`——inverted 会翻转容器，原写法把
     留白加在了屏幕顶部，最新消息因此压在悬浮输入胶囊之下；同时输入胶囊容器改为不透明
     `bg` 填充，消息不再从胶囊与附件条之间的缝隙透出。
- 顺带修复：`apps/mobile` 的四个附件用 expo 原生模块（document-picker / file-system /
  image-manipulator / image-picker）只有 lockfile 条目、没链接进 `node_modules`，导致
  `tsc` 报 4 个 TS2307 且设备上一启动就 `Cannot find native module 'ExpoDocumentPicker'`。
  `pnpm install` 补齐链接后 `pnpm typecheck:mobile` 干净通过。
- 验证：
  - 单测：新增 `apps/mobile/test/ui.session-info.test.mjs` 10 项（占用需分子+上限、组成三桶
    缺一即未知、分段条按占用百分比缩放而非求和、`—` 占位、速率不带千分位、`<100%` 缓存
    边界），本次相关 5 个测试文件 35/35；合并并行工作后整包 373/373。
  - 预览：`node tools/ui-preview/verify.mjs` **21/21 PASS**（预览已同步成新顶栏 + 卡片分层）。
  - **模拟器实机**（Pixel 7 / API 36，x86_64 debug APK）：会话页顶栏为 `bgHeader`、活动条为
    `bgSection` 内缩卡片、消息区为画布黑，三层肉眼可分；顶栏显示 `步 26 · 225000 tok/s` +
    迷你轨道 + `上下文 14%`；点击弹层显示 `上下文已用 14%`、`~139K / 1M`、分段条、组成
    `~2.2K / ~153K / ~74.2K`、全部权威指标与「重命名会话」；无投影时全部显示 `—` 且给出
    「电脑未提供组成估算」说明；最新消息不再被输入胶囊遮挡。
  - 实机截图：`.tmp/ui-shots/app-metrics-5.png`（顶栏 + 卡片）、`app-sheet-data.png`（有数据弹层）、
    `app-chat-sheet.png`（无数据弹层）。`.tmp/` 不入 git。
- 本机构建的两个已知阻塞（本次已绕过，未改仓库脚本）：① `expo-modules-core@58.0.22` 的
  `buildCMakeDebug` 在 CMake 3.22.1 + 本机环境下稳定触发
  `ninja: error: manifest 'build.ninja' still dirty after 100 tries`（已确认与 `.cxx` 缓存、
  系统时间、短路径、`unpackExpoModulesV2Cpp` 均无关，是该包 v2 C++ 子系统的配置-重生成循环）；
  ② `androidx` 若干 AAR 偶发 `Remote host terminated the handshake`。本次实机验证采用
  `-PreactNativeArchitectures=x86_64` + 代理 JVM 参数 + **临时** `-DEXPO_MODULES_V2_CPP_DIR=`
  （仅本地，验证后已还原为上游值）完成构建。后续若要固化本机可复现构建，需要单独排查该
  第三方循环，或升级/锁定 CMake 与 expo-modules-core 版本。
- 文档同步：`docs/app/ui-style.md` 新增 §2.1（三层表面与三条约束）、§3.1
  （顶栏控件语义）、§3.2（上下文指标口径）；`docs/archive/design/mobile-dsh-controls.md` 的「指标口径」
  改为控件 + 弹层结构并补 `contextBreakdown` 一行。

## 2026-10-21 · 会话返回导航修复（从会话页返回后卡在空会话页）

- 触发：用户反馈「点进会话后再点返回，会返回一个空的会话页面，此时再点返回也不能返回，会一直卡在这个页面」。
- 根因（源码确认）：`store.openSession()` 无论当前栈顶是什么都用 `replaceTop()`，而初始栈只有
  `[{name:"hosts"}]`，于是进入会话后整个栈变成 `[{name:"chat"}]`。`back()` 在 `routes.length <= 1` 时直接
  return，`AppNavigator` 的 Android 返回键也在 `routes.length <= 1` 时返回 false，所以会话页成了没有
  上级、也无法退出的死胡同；`ChatScreen.handleBack()` 又先 `closeSession()` 再 `back()`，会话数据被清空，
  页面就渲染成「标题在、内容为空」的会话壳。
- 修复（`apps/mobile/src/store/store.ts`、`screens/ChatScreen.tsx`、`screens/AppNavigator.tsx`）：
  1. `openSession` 只在**栈顶已经是 chat** 时 `replaceTop`（会话间切换不堆栈），从控制页进入改为 `navigate` push，
     保证会话页下面永远有一层可返回的列表。
  2. 新增 `leaveChat()`：统一「退出会话页」语义——弹栈（若 chat 竟是根路由则兜底回 `sessions`）并释放订阅；
     `ChatScreen` 顶栏返回、`openPendingSession` 等入口复用。
  3. `back()` 增加兜底：根路由若是残留的 `chat`，重置为 `sessions` 并关闭会话；普通弹栈遇到 chat 也释放订阅。
  4. `navigate()` 禁止叠加两个 chat；`AppNavigator` 的系统返回键在 chat 上永远走 `leaveChat()`，不再受 `routes.length` 限制。
  5. `ChatScreen` 在 `activeSessionId` 已释放（仅 `closeSession`/换电脑触发，重同步瞬间不算）时自动 `leaveChat()`，不再渲染幽灵会话页。
- 验证：新增 4 个单测（从控制页进入必须 push、残留单 chat 栈可退出、`back()` 释放订阅且不越界、切换会话不堆栈）
  覆盖原缺陷路径。`node --test apps/mobile/test/store.app.test.mjs` 25/25、完整移动端套件 318/318、
  `pnpm typecheck:mobile` 与根 `pnpm typecheck` 全部通过；模拟器/真机手工复验 ⏳。

## 2026-10-21 · 会话活动：子代理与后台任务查看（S19/S20）

- 会话页新增紧凑活动入口和底部双栏面板：子代理目录/只读消息/历史分页；后台任务列表/输出续读/二次确认停止。复用 ChatGPT 手机版中性灰风格；本次不修改首页与设置 UI。
- 协议新增 `session/activity`、`session/activity/history`、`session/job/output`、`session/job/kill`，按 capability 降级；精确校验会话归属，输出使用非消费式 `readAt`，详情不替换主会话订阅。
- App 的 host/session/generation 变更与详情关闭会丢弃过期响应；子代理分页和刷新重放压缩语义，后台输出有界累积。inactive 不显示成功，停止请求受理不显示已停止。
- 验证：移动端 315/315，桥接+协议 138/138，根/移动端类型检查与桥接构建通过；模拟器真实 RN 组件测试数据验证深浅色面板、子代理详情、输出和停止确认。未声称真实 DSH 全链路或真机验收。
- 运行边界：需更新电脑端 bridge 和 App；本轮未生成 release APK。详情见 [交接记录](./handoff/2026-10-21-session-activity.md)。

## 2026-10-21 · 附件发送（拍照 / 相册 / 文件）——「+」不再只是设置入口

- 日期：2026-10-21（Asia/Shanghai）
- 范围：`packages/mobile-protocol`、`packages/dsh-mobile-bridge`、`apps/mobile`（picker/protocol/store/UI/chat）、`tools/mobile-e2e`、docs
- 触发：手机端底部输入区左侧 `+` 打开的是「快速操作/发送模式」等设置类弹层；参考 DeepSeek 手机版，
  期望 `+` 展开为「拍照 / 相册 / 文件」卡片，选中后真正随消息发到电脑端 DSH。

### 改了什么能力/语义

1. **mobile/v1 新增附件上传原语**（`docs/shared/protocol.md` §5.10，**协议扩展**；原 S14/S15 属 P4，现提前）：
   `attachment/begin|chunk|commit|abort`。手机生成 `uploadId`，begin 幂等可续传；chunk 是标准 base64
   分片（原始字节上限 96 KiB / 片，base64 后约 128 KiB，仍低于 256 KiB 入站帧上限）；commit 返回
   bridge 生成的 `attachmentId`。`session/send` 的 content part 新增
   `{type:'image'|'file', attachmentId}`，**不再把大 base64 塞进 send**。
   `hello_ok.limits` 新增 `attachmentMaxBytes=20 MiB` / `attachmentChunkBytes=96 KiB` /
   `attachmentMaxCount=6` / `attachmentTtlMs=30min`；caps 新增 `"attachment"`。
2. **Bridge 新增 `AttachmentService`**（`packages/dsh-mobile-bridge/src/attachments.ts`）：
   按 device+binding（prompt 再校验 session）暂存字节；图片 commit 后保留 canonical base64，
   `session/send` 时解析成 DSH `{type:'image',mediaType,data,name?}`；文件 commit 时调用 Host
   `fileUploads.uploadStream` 并只保留 `receiptId`，prompt 用 `{type:'file',receiptId}`。
   TTL/并发/总内存上限、跨设备/跨会话隔离、请求哈希不含 base64。
3. **手机端**：
   - 新增 `expo-image-picker`（拍照/相册）、`expo-file-system`（读字节）、`expo-document-picker`
     （文件选择：返回 provider 的真实显示名；`File.pickFileAsync` 的 SAF name 是 `image:393493`
     这类内容 URI 片段，不能直接当文件名）、`expo-image-manipulator`（JPEG 长边 2048 + 质量阶梯）。
   - `AppClient.uploadAttachment`（begin 续传 → chunk → commit，断线可重试）与 `sendContent`；
     store 的 `sendChatMessage(text, mode, attachments?)` 负责先上传再发送，`attachmentUploads`
     暴露逐附件进度/失败；`retryLastSend` 复用已提交 `attachmentId` 与同一 requestId。
   - UI：`+` 点击展开/收起，展开时按钮变圆圈 ×，输入区上方出现 3 张卡片「拍照 / 相册 / 文件」；
     选中项显示 64px 预览（图片缩略图/文件图标）、移除 ×、上传进度；支持纯附件发送；
     聊天会话页「发送模式（Steer）」改为长按发送，不再被附件入口挤掉。
   - 会话消息：durable `user/message` 的 image/file 引用会显示为附件元数据卡片，纯附件消息不再空白
     （字节预览留给 S16）。

### 设计/事实依据

- DSH `PromptContentPart` 支持 text/image(base64)/file(receiptId)；`ctx.fileUploads.uploadStream`
  返回 receipt，见 `docs/shared/implementation-facts.md` §N（含源码行号与实测）。
- 入站 WS 帧仍 256 KiB（`docs/shared/protocol.md` §2.4），因此附件必须分片；不允许把 base64 直接塞进
  `session/send`。
- 图片是否可用由 prompt 准入时的模型 `inputModalities` 决定；不支持时映射
  `session/attachment-invalid`（`MODEL_DOES_NOT_SUPPORT_IMAGES`），bridge 不吞错。
- 文件在模型侧不是原始字节，而是「已上传只读路径」句柄（`dsh-llm` 的 `fileHandleText`）。

### 验证

- `pnpm typecheck`：通过（0 error）。
- `pnpm test:protocol`：5/5；`pnpm test:unit`（bridge）：133/133；`node --test apps/mobile/test/*.test.mjs`：315/315
  （当前工作树全量；其中附件新增 bridge 21 + mobile 27 + 聊天附件 2 个用例）。
- **真实进程 e2e**：`node tools/mobile-e2e/run.mjs --only attachments ...` → **PASS**（13 个断言步骤）：
  caps/limits、idempotent begin 续传、乱序分片拒绝、245,760 B 文件 3 分片 commit、重复 commit 同 id、
  第二台设备无法 commit 别人的 uploadId、text+file prompt 被接受且 durable `user/message` 带文件引用、
  同 requestId 重复发送 duplicate、70 B PNG commit、image prompt 准入通过。
- **Android 模拟器（API 36）真实 UI 实测**：深链配对临时 bridge 后，`+` 展开
  「拍照/相册/文件」三卡片；相册选图显示缩略图/移除/`附件 1/6`，发送后聊天页 durable 消息显示
  `18.jpg · 图片 · 1024×1024` 附件卡片；文件选择发现 `File.pickFileAsync` 的 SAF name 是
  `image:393493` 这类 URI 片段，已改用 `expo-document-picker`（真实显示名），复测 tile 显示
  `dsh-...png`。截图 `.tmp/emu-dock.png`、`.tmp/emu-attached.png`、`.tmp/emu-sent2.png`、`.tmp/emu-file-fixed.png`。
- Android：`expo prebuild` 重新生成原生工程（插件含 expo-image-picker，`microphonePermission:false`），
  `assembleDebug` **BUILD SUCCESSFUL（8m 1s）**；`assembleRelease` **BUILD SUCCESSFUL（10m）**，
  含内嵌 JS 的可安装包 `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`（88 MB 级，debug keystore 签名）；
  真机相机/相册/SAF 权限 ⏳。
- 未覆盖：S16 图片/文件字节预览与下载；真机 Doze/大文件弱网；多附件并发上传 UI 细节。

### 兼容/风险

- 协议是**新增**能力：旧 bridge 不广告 `"attachment"`，新 App 会禁用附件入口（不会报错）；新 bridge +
  旧 App 不受影响（只发 text）。
- 附件暂存在 bridge 内存，bridge/DSH 重启即失效；手机端对已提交但过期的 `attachmentId` 会收到
  `attachment/not-found`，需要移除后重新选择（不会静默重发）。
- 图片保留 base64 的实际内存约为原始字节的 1.33×；bridge 的全局暂存上限按原始字节计，已在
  `docs/shared/protocol.md` §5.10 记录。

---

## 2026-10-21 · 把界面里的 "Codex" 换成 DSH 自己的品牌（鲸鱼标记 / 锁标 / 鲸鱼娘）

- 日期：2026-10-21（Asia/Shanghai）
- 范围：`apps/mobile/src/ui/brand/`（新增）、`AppBar`、`Sheet`、`ChatScreen`、`ChatMessageViews`、`tools/ui-preview/render.mjs`
- 触发：界面照 ChatGPT 的 Codex 页面做，但产品名、顶栏标题、抽屉标题、回复署名都还是 "Codex"，
  而本 App 控制的是 DeepSeek Harness，出现"这是另一个产品"的割裂感

### 改了什么

1. **三处产品名替换**（对应参考截图的三个位置）：
   - 首页顶栏：`Codex` → 鲸鱼娘头像**纯图标**（无状态环、无徽标、无文字、无下拉箭头；
     `CodexAppBar` 新增 `avatar`，有头像时不再渲染标题文字）。顶栏头像为静态展示、不可点击，
     切换电脑只保留下方设备胶囊这一个入口，原「选择控制对象」弹层与 `onTitlePress` 一并移除。
   - 抽屉标题：`Codex` → `deepseek` `HARNESS` 官方锁标（`Drawer` 新增 `brand` 槽位）
   - 助手回复署名：`Codex` 纯文字 → 鲸鱼娘头像 + `DeepSeek Harness` + 实时状态
   - 输入框占位：`问问 Codex` → **直接去掉**（连线时为空，不换成别的提示语）。
     离线时保留「连接电脑后可发送指令」，因为那是在解释"为什么打不了字"，不是装饰。
2. **品牌资产从上游提取，不手抄**：`tools/brand-assets/build.mjs` 从已安装的 DSH Web GUI 包里
   取出 `FISH_LOGO_PATH` 与 `BrandWordmark` 的 SVG path，生成
   `dsh-brand-geometry.ts`（矢量，预览内联用）与 4 张透明 PNG（`<Image>` 用）。
   鲸鱼娘位图取自 `coucou/design/avatars/bundle/png/whale-maid-256.png`。
3. **鲸鱼娘"动作"移植**：参考桌宠 `mochi/engine.ts` 的 `BOT_STATES`（眼睛形状 + 染色 + 徽标 +
   运动），手机端保留颜色/徽标/运动三项，映射成 9 个状态（离线/待确认/提问/出错/检索/思考/
   处理/完成/空闲）。优先级固化为 `AVATAR_RULES` 列表：离线 > 待用户处理 > 正在进行 > 上次结果 > 空闲。
   首页顶栏与聊天页顶栏、回复署名都用这一个头像来表达状态；首页无"当前会话"，按整机汇总
   （离线 > 任一代办 > 任一会话 `running`）。
   头像分两种变体：`plain`（透明纯图，顶栏用——角色即产品标记）、`disc`（加状态环与徽标，
   聊天页顶栏与回复署名用）。
   `BrandMark`（官方鲸鱼单体）在顶栏改用头像后已无引用，随组件一并删除；矢量数据仍保留。
4. **每个状态都有动作，且动作只有一份定义**：动作表 `AVATAR_MOTION` 给出 9 种状态各自的
   动作类型（呼吸/弹跳/扫视/歪头/颤抖/弹一下）、周期与幅度，App 用 `Animated` 播放，
   预览页把它当数据生成 `--dur` / `--amp` / `motion-*` 类。此前只有三个布尔开关、
   5 个状态完全静止，且预览只给 `disc` 变体加了写死的呼吸动画——顶栏的 `plain` 头像
   在预览里居然不动。现在两边同源。节奏本身带语义（越急周期越短），并有测试守着
   "空闲比睡着快""待确认最急"这类顺序，防止把周期写反。
5. **HTML 预览同源**：预览页被序列化进 HTML，无法 import 模块，因此它收到的是同一份
   `AVATAR_RULES` 与 `AVATAR_MOTION` 数据并遍历同一规则；测试穷举 256 种信号组合断言
   两侧推导一致，并校验动作字段能完整穿过 JSON 序列化。

### 修掉的两个坑（都会静默出错）

- Chrome 截图默认把透明背景合成成**白底**，深色主题下品牌图会露出白方块；现在显式传
  `--default-background-color=00000000`，且 `trim()` 拒绝全不透明产物。
- 提取鲸鱼路径的正则停在 `",` 会把后续组件源码一起吞进 `d`，而 SVG 解析器遇到非法字符就停，
  所以渲染看起来正常、数据其实已经污染。正则改停在 `";`，并校验每条路径以 `Z` 结尾。

### 验证

- `pnpm --filter @dsh-mobile/mobile typecheck` 通过
- `node --test apps/mobile/test/*.test.mjs`：268 项全过（新增 13 项：avatar 状态 8 项 + 几何守卫 5 项）
- 预览页逐屏截图核对：顶栏、抽屉、会话署名均已是 DSH 品牌

---

## 2026-10-20 · 修复「relay uplink 4003 malformed-hello」：缺凭证被静默降级

- 日期：2026-10-20（Asia/Shanghai）
- 范围：`packages/dsh-mobile-bridge`（uplink 启动前置校验与诊断）
- 触发：bridge 日志持续 `[gateway-uplink] uplink closed (4003 malformed-hello)`，公网 relay 通道不可用

### 根因

不是凭证错误，是**凭证缺失**：

1. 当时的 profile patch 配置了 `gatewayUrl` / `gatewayPin` / `gatewayEnabled`，
   但**漏了 `gatewayWorkerCredential`**（线上 `cordis.patch.yml.bak-20261020-191828` 可证）。
2. bridge 的启动条件只校验前三者（`bridge.ts`），因此 uplink **照常启动**。
3. `gateway-uplink.ts` 把缺失的凭证写成 `workerCredential: this.options.workerCredential ?? ""`，
   hello 帧里带的是空字符串。
4. gateway 的字段存在性检查（`gateway/src/uplink.ts:81`）**先于**凭证比对执行，
   空 `workerCredential` 直接命中 `4003 malformed-hello`。
5. 4003 属于可重连类，客户端按指数退避无限重试——但重试永远不会凭空产生凭证。

结果是：**一行配置遗漏，表现为一个协议错误**，并伴随无限重连噪声。

### 能力变化

1. **uplink 前置校验**：`GatewayUplinkClient.start()` 在无凭证时**拒绝连接**并输出一条可执行错误
   （点名 `gatewayWorkerCredential`、说明它本会导致 `4003 malformed-hello`、指出重启 DSH 才生效）。不再进入重连循环。
2. **bridge 层诊断**：`gatewayEnabled=true` 时统一列出**所有**缺失字段（`gatewayUrl` / `gatewayPin` /
   `gatewayWorkerCredential`），而不是让 uplink 静默闲置。此前 url/pin 缺失是完全无声的。

### 验证

- 复现：用 `Config()` + `plainBridgeConfig()` 灌入「有三项、缺凭证」的真实配置，
  得到 `gatewayWorkerCredential = undefined` → `hello.workerCredential = ""` → 判定 `malformed-hello`。
  注入凭证后同一路径判定为「通过」。两端行为因此得到实证。
- 运行时：修复后当前 boot 的 `malformed-hello` 计数为 **0**，`synchronized 1 bindings` 正常。
- 新增 2 例单测（缺凭证必须报错且不发起连接；有凭证时不误报）。全量 **294 例通过**，`tsc --noEmit` 干净。

### 仍未做

- gateway 侧 `4003` 细分：`malformed-hello` 目前合并了「字段缺失」与「字段格式非法」，
  运维无法从关闭码区分。理想做法是拆成 `missing-field` 带 `details.field`。
- 未做凭证轮换（`worker.credential` 变更后需手工同步两端并重启）。

---

## 2026-10-20 · 修复「点进会话即断开」：快照/历史超出帧上限

- 日期：2026-10-20（Asia/Shanghai）
- 范围：`packages/dsh-mobile-bridge`（会话投递语义）、`packages/mobile-protocol`（记录级截断标记）、`apps/mobile`（错误文案）
- 触发：真机稳定复现——会话列表正常，点进会话提示 `打开会话失败：transport/backpressure: transport/backpressure`

### 根因

`session/subscribe` 的 `res` 帧内嵌整个 snapshot。DSH 的 `maxMessages=50` 计的是**消息**，
而一条 assistant 消息会连带 `turn/start`、`step/*`、`tool/call`、`tool/result`、`request/header`
等一串 durable 事件；本机实测 279 个会话中，按 50 条消息取窗口有 **148 个超过 1 MiB**，
最重的两个（`…/GoPrograms/bkunifylogbeat`）达 **11.52 MiB**。

超限帧无法投递，`transport.send()` 直接 `closeWithError`。而该错误复用了
`transport/backpressure`，手机侧把它归为 `retryable`，于是重连 → §6.6 恢复流程再次订阅同一会话
→ 再次超限，形成稳定死循环。bridge 日志在 20 分钟内记录 7 次
`outbound frame exceeds maxFrameBytes` 与 7 次 `code=4006`。

### 能力变化

1. **快照按字节预算降级**（`fitSnapshotToBudget`）：先按 §6.2 截断长叶子；仍超限则从**最旧**记录整体丢弃并置 `hasMore:true`，让手机用 `session/history` 向前补齐；`cursor` 始终不变，保留窗口 `seq` 严格连续、尾部止于 `cursor`。优先保**近期内容保真**而非窗口深度。
2. **`session/history` 同预算**（`fitPageToBudget`）：翻页是补回被裁窗口的唯一路径，若不设限会在恢复时二次触发同类断开。方向相反——保**最旧**的领先记录，丢新端，并置 `hasMore` 让回滚继续。
3. **实时事件帧同预算**（`fitEventFrame`）：单个超大事件（大工具输出 / 大 `request/header`）此前同样能撑爆整条连接，现在按需收紧叶子。
4. **帧超限不再伪装成背压**：改用不可重试的 `transport/frame-too-large`。确定性的「帧太大」不能靠重连修复，否则只会重放同一份载荷。
5. **`outboundMaxBytes` 配置真正生效**：此前该字段声明了但无人读取，`send()` 硬编码协议默认值。现由传输层、快照、分页共用同一预算，并通过 `hello_ok.limits.maxFrameBytes` 如实下发；补上 1 MiB 默认值。
6. **记录级截断标记**：`SessionRecord` 新增 `truncated`/`originalBytes`，标记挂在**记录（帧）**上而非 `event` 内部，与 `EventFrame` 的既有约定一致；`type/seq/time/surfaceOp/sourceEventSeqs` 一律原样保留。
7. **错误文案去重**：bridge 用 `error.code` 充当关闭原因，手机侧 `describeError` 曾拼成 `code: code` 的双写；现对 `message === code` 去重。

### 验证

- 真实会话回归：事故中失败的 5 个超限会话（11.52 / 11.52 / 7.30 / 5.82 / 3.14 MiB）
  全部降到 0.78–0.94 MiB，且 `contiguous=true`、`tail@cursor=true`、`cursor` 不变、`hasMore=true`。
- 新增 `packages/dsh-mobile-bridge/test/snapshot-budget.test.mjs`（12 例）覆盖：预算内原样返回、
  真实 50 消息窗口收缩、尾部连续且止于 `cursor`、`hasMore` 置位、结构字段不被改写、
  单个超大事件被裁剪而非丢弃、分页保旧丢新、极小预算仍可渲染。
- 全量 292 例通过；`tsc --noEmit` 干净。

### 仍未做

- 该修复需**重启 DSH** 才生效（bridge 在启动时快照配置）。
- 未压测弱网/高并发下的预算抖动；`hasMore` 驱动的多次翻页未做端到端真机回归。
- 本条不声明 4006 已彻底消失：预算把「必然超限」转为「可降级」，但极端单事件仍可能触达上限。

---

## 2026-10-20 · Gateway 安全加固 + C13 部署产物

- 日期：2026-10-20（Asia/Shanghai）
- 范围：`packages/gateway` / `packages/dsh-mobile-bridge`（本条记录已落地的行为，不复述测试计数）、`deploy/`（新增）、docs 纠偏
- 触发：P3a 通道打通后补齐管理面暴露、uplink 准入与部署手册

### 能力变化

1. **管理面收口**：Admin HTTP **只绑 loopback `127.0.0.1:8444`**，且 **强制 Bearer**（fail-closed）。Token 文件 `<dataDir>/admin.token`。公网 `:8443` **不再**服务 `/admin/*`。
2. **Uplink 准入**：`/v1/uplink` 必须带 `workerCredential`（文件 `<dataDir>/worker.credential`）。**首次** host 登记另需一次性 `enrollCode`（host-enroll）。**已存在** host：公钥不匹配直接拒绝，**无轮换**。
3. **限速与连接卫生**：`/v1/join`、`/v1/auth/challenge`、`/v1/auth/session` 每 IP 5 次/分钟；WS `maxPayload` 1 MiB；`ws.on("error")`；challenge map 清扫；uplink presence 按 `lastPingAt` 45s 回收；`link/revalidate` 每 60s。
4. **审计**：写入 + `GET /admin/audit` + CLI `audit`；启动时按 30 天修剪。CLI `start` 打印 gatewayId、SPKI pin、worker credential、admin loopback URL、admin token。
5. **Bridge**：发送 workerCredential + 可选 `gatewayEnrollCode`；`auth/sync` 用真实 `authEpoch`（bindings 最大值）和 `revokedBindings`；`host/info` 可带 `{gateway:{url,pin}}`；配对 QR 可带 `gu`/`gp`；relay 声明 `authMode:gateway-managed` 且带 `authLeaseExpiresAt`（10 min），到期 bye/close 4010。S8：pending 可含 `displayReason` / `commandText` / `diffText`（从 `tool/call` 参数补）。
6. **C13 部署产物**：`deploy/dsh-gateway.service`、`deploy/Dockerfile`、`deploy/docker-compose.yml`、`deploy/README.md`（ufw 8443、接入码、把 pin/worker credential 写入 bridge、备份三类分开、换 IP、换证=重新 pin）。

### 仍未做（不得写成已通过）

- 小米推送（A2 / A8 / N2 / N4）未做。
- App 经 Gateway 的**真机 4G**未验收。R8-gw 只到**进程重启测试级**。
- 即时切断存量 WS 的操作入口是**运行中进程**的 loopback admin（Bearer），不是公网 8443；CLI `revoke` 只写 SQLite，存量链路靠 revalidate / 下次握手收敛。
- 本条**不声明**测试通过条数。

### 文档同步

- [p3-selfhost-gateway.md](./design/p3-selfhost-gateway.md) 页头从「设计基线（未实现）」改为 P3a + 安全加固已落地；§14 仍全部 ⏳。
- [protocol.md](../shared/protocol.md) §1.3 / §2.1 LAN vs Gateway 状态行改为「核心已实现、推送未做、App relay 真机进行中」。
- [feature-matrix.md](./design/feature-matrix.md) R8 行不再写「未做」。
- [handoff/2026-10-20-p3-gateway-impl.md](./handoff/2026-10-20-p3-gateway-impl.md) 追加 R6-gw 纠偏（吊销入口是 admin/CLI，不是公网 admin）。

---

## 2026-10-20 · 手机端小屏消息优化 + 设置/电脑管理分层

- 日期：2026-10-20（Asia/Shanghai）
- 范围：`apps/mobile`（新增会话阅读面、消息组件、电脑管理两级页面；设置页重做）；**无协议/守卫端改动**
- 触发：用户「手机屏幕很小，消息全量展示不太好」（并要求清理设置页里无用的自检类文案、把连接信息按电脑下钻）

### 能力变化

1. **会话阅读面重新落地（`screens/ChatScreen.tsx`）**：`chat` 路由此前直接复用控制台首页（相当于没有消息详情），
   现在独立成屏：顶栏返回 + 会话标题 + 连接阶段/生成中徽标，`FlatList inverted` 上滑分页补历史，底部浮动输入胶囊
   （队列发送；「+」内提供 steer 打断引导），会话内联当前会话的审批/提问卡。
2. **小屏消息呈现策略（`ui/codex/ChatMessageViews.tsx`）**：
   - **过程聚合**：工具调用收成 1 行药丸（工具名 + 入参摘要 + 状态徽标），不再把原始 JSON/输出铺进主列；
   - **抽屉下钻**：点药丸在 `CodexSheet` 中查看完整参数与输出，单次展示上限 4000 字符并显式提示「已截断，可至电脑端查看」；
   - **思考收纳**：流式推理链收成「深度思考中 · 点击查看」药丸，点开抽屉查看；
   - **代码限高**：```` ``` ```` 代码块按语言切出独立卡片，垂直 `maxHeight: 220` + 内部横向滚动，避免长代码把列表顶飞。
3. **纯逻辑可测化（`ui/codex/markdown.ts`）**：Markdown 分段（文本/代码块）与工具入参单行摘要改成无 RN 依赖的纯函数，
   补 `ui.markdown.test.mjs`（5 例）与 `ui.chat-views.test.mjs`（4 例）作为回归。
4. **设置页重做（`screens/SettingsScreen.tsx`）**：删除整块「运行连接自检」面板、`[selftest]`/adb logcat/深链格式等开发期说明，
   以及与当前纯平皮肤矛盾的历史解释文案；主页只保留「电脑与连接 / 外观与显示 / 关于」三块。
5. **电脑管理分层（新增 `HostSettingsScreen` / `HostDetailScreen`）**：多电脑不再把每台机器的 TLS 指纹、URL、绑定 ID
   平铺在设置首页——设置里的入口只显示「N 台电脑 / 当前是哪台」，进入后是电脑列表，再进单台才是连接参数、
   连接诊断（阶段/关闭码/最近错误/连通性测试）与配对管理（重新配对、解除配对）。
6. **电脑可改名（`store.renameHost`）**：详情页首行提供「修改名称」，1–32 字符校验，写回 `hostStore` 持久化；
   仅改本机备注名，不动绑定证书与 `hostId`，改完首页芯片/会话副标题/列表同步刷新。
7. **导航**：`ScreenRoute` 增加 `host_settings` 与 `host_detail`，`AppNavigator` 注册对应屏幕。

### 验证

- `node ./node_modules/typescript/bin/tsc -p tsconfig.base.json --noEmit` → 0 error。
- `node apps/mobile/test/ui.markdown.test.mjs` 5/5、`ui.chat-views.test.mjs` 4/4、`ui.host-settings.test.mjs` 2/2、
  `store.app.test.mjs` 22/22、`chat.reducer.test.mjs` 28/28、`chat.parse.test.mjs` 16/16、`chat.fixtures.test.mjs` 17/17 全 PASS。
- 真机/模拟器视觉走查未做（同 P2 既有口径，仍标 ⏳）。

---

## 2026-10-20 · P3 自托管 Gateway 核心实现与中继打通

- 日期：2026-10-20（Asia/Shanghai）
- 范围：`packages/gateway`（**新增包**：Node.js + SQLite 单进程 Gateway）、`packages/dsh-mobile-bridge`（出站 WSS uplink 客户端、虚拟中继通道）、`apps/mobile`（ProtocolConnection 支持 relay 传输与 Gateway 预置握手）、`packages/mobile-protocol`（relay/uplink 帧与签名上下文）、docs
- 触发：用户「本轮把P3 Gateway做一下吧」

### 能力变化

1. **单进程 Node.js + SQLite 自托管 Gateway（`packages/gateway`）**：
   - 基于 Node 内置 `node:sqlite`（WAL 模式单库事务），管理 `hosts`、`devices`、`bindings`、`device_sessions`、`join_codes`、`audit`；零外部 C++ 二进制编译依赖。
   - 自签 TLS 证书生成与 SPKI Pin 实时导出（纯 IP 8443 端口部署方案）。
   - 纯内存路由表：管理电脑端出站 WSS `/v1/uplink` 与手机端中继接入 `/v1/connect`，支持 `hostId -> uplink` 动态映射与双向帧透传。
   - 提供 `/v1/auth/challenge` + `/v1/auth/session`（设备 Ed25519 挑战签名换取短期 12h session token，服务端只存哈希，支持静默续期）。
   - 提供 `/v1/hosts`（根据设备 token 过滤可见电脑，并结合 uplink 状态实时计算 `online` 状态，不放大数据库写入）。
   - 提供管理 CLI（`start`、`join-code`、`revoke`、`status`）。
2. **电脑 Bridge 出站 WSS Uplink 接入（`packages/dsh-mobile-bridge`）**：
   - 增加 `GatewayUplinkClient`：自动向 Gateway 8443 发起长连接，握手时严格校验证书 SPKI Pin。
   - `auth/sync`：上线后主动向 Gateway 提交本地 bindings 快照，实现电脑与网关授权自动对齐。
   - 虚拟连接适配器（`VirtualRelaySocket`）：收到 Gateway 的 `link/open` 后，将中继链路无缝挂接为 `MobileConnection`，保持电脑原有的 challenge/hello 握手与本地鉴权，代码零冗余。
3. **App 协议连接 Relay 模式（`apps/mobile`）**：
   - `ProtocolConnection` 支持 `transportKind: "relay"` 与 `relayParams`；
   - 自动在 WebSocket 连接后完成 `relay/challenge` + `relay/hello` 预置握手；
   - 强校验电脑发送的 `hostProof`（上下文为 `"relay"`），保证经中继后电脑身份不被篡改；
   - 支持 `authMode="gateway-managed"` 握手。
4. **验证通过的验收门**：
   - **R9（电脑重连免重扫）**：电脑断线重启后重新连接 uplink，手机使用已有 sessionToken 重新拉取列表即可直连，无需扫码。
   - **R8-gw（网关重启恢复）**：网关进程重启后，SQLite 绑定与证书保持不变；电脑自动重连 uplink 并同步快照；手机已有 sessionToken 持续有效。
   - **R6-gw（吊销主动断流）**：吊销 binding 后，活跃的中继链路被主动切断（关闭 WS 4001）；后续连接直接拒绝。

---

## 2026-10-20 · 插件打包化 + DSH Web 配置页 + 设备管理页 + admin token

- 日期：2026-10-20（Asia/Shanghai）
- 范围：`packages/mobile-protocol`（构建产物）、`packages/dsh-mobile-bridge`（bundle 元数据、
  `cordis.patch.yml`、`config.ts`、`client/index.js`、`admin.ts`/`admin-html.ts`/`admin-token.ts`）、
  `tools/bridge-probe`、`tools/mobile-e2e`、docs
- 触发：用户「当前 web 是不是还没有配套的设置页面?」→「都做」

### 能力变化（不是文件清单）

1. **插件可安装、可自动识别**：`@dsh-mobile/bridge` 之前是 `private: true` + `main: ./src/index.ts`，
   按包名装进 profile 会在加载时 `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`。现在：
   - 去掉 `private`，加 `engines.dsh`（`>=0.2.1-rc.2 <0.3.0`）、`dsh.bundle.patch`、`files`、`main: lib/index.js`；
   - `packages/mobile-protocol` 产出 `lib/*.js + *.d.ts`（`rewriteRelativeImportExtensions`），
     bridge 的 32 处相对 import 改为 `@dsh-mobile/protocol` 包名；
   - **实测**：`dsh plugin --profile web add <path>` → 无 warning、`dsh.profile.bundles` 自动出现
     `@dsh-mobile/bridge`、`--dump-config` 出现 `# == @dsh-mobile/bridge` 层；
     `engines.dsh` 不满足时安装被拒并回滚。
2. **DSH Web 配置页**：侧边栏「插件」→ `@dsh-mobile/bridge` → 可编辑 `port`/`adminPort`/`hostName`/
   `maxMessages`/`outboundMaxBytes`/`defaultWorkspacePath`/`ensureDefaultWorkspace`。写入当前 profile
   的 `cordis.patch.yml`，重启 DSH 生效（bridge 在启动时快照配置，页面如实说明）。
   **实测**：页面里把 port 改成 3799 → 保存 → 重启后 bridge 真实监听 3799（LAN IP）。
3. **设备管理页**：`GET /admin/bindings?format=html&token=…` 列出 binding 并提供「解绑此绑定」/
   「吊销此设备」+ 二次确认（勾选 + 输入设备名）。补齐 `security.md §13` 承诺的「桌面端 UI」。
   如实标注 bridge 未采集「最后活跃时间 / IP 区域」，不编造字段。
4. **admin token 鉴权**：`/admin/*` 全部要求 `Authorization: Bearer` 或 `?token=`，
   `crypto.timingSafeEqual` 比较、等长检查在前，**loopback 检查在 token 之前**；token 存
   `<dataDir>/admin.token`（32B base64url，重启复用，停机删文件即轮换）。probe/e2e/页面全部适配。
   `POST /admin/revoke` 新增**可选** `confirm: <deviceName|deviceId>` 服务端校验；不带该字段行为不变
   （旧脚本兼容）。
5. **协议语义未变**：`mobile/v1` 帧/方法/关闭码零改动；改的只是宿主侧配置面与管理面。

### 过程中发现并修复的 3 个自身缺陷（都是静默失败）

1. **default 导出遮蔽 Config**：`cordis-plugin-loader` 取 `module.default ?? module`，首版 entry 写了
   `export default { name, inject, apply }`，导致 `Config` 永远拿不到 → settings 无 namespace →
   配置页静默消失。改为纯命名导出（与所有官方插件一致）。
2. **volatile 字段是 `{ get() }` 访问器**：schemastery `.volatile()` 的字段运行时不是值，
   bridge 直接当数字用 → `listen()` 拿到对象 → 端口不监听。改为构造时 `plainBridgeConfig()` 解包
   （官方插件写 `config.x.get()`）。
3. **主题 token 名写错**：用了不存在的 `--dsw-alias-fill-l1`/`--dsw-alias-state-business-primary`，
   回退到白底 + 近白文字 → 输入内容不可见。改用真实 token
   （`bg-layer-2`/`button-primary-fill`/`label-primary-inverted` 等）。

### 验证

- `node --test packages/dsh-mobile-bridge/test/*.test.mjs` → **61/61**（新增 8 个 client + 5 个 entry 契约测试）
- `node tools/bridge-probe/admin-api-check.mjs` → **35/35**（无 token 401、错 token 401、header/query 200、
  二次确认服务端校验、loopback 优先、JSON 形状不变）
- 真实浏览器（Edge headless + CDP）：配置页在 Plugins 详情内渲染、无 console 错误；
  改 port → 保存 → 重启 → `3799` 真实监听（全部在隔离 `DSH_HOME`，未触碰用户 `~/.dsh/profiles/web`）
- 事实基准：[implementation-facts.md §M](../shared/implementation-facts.md)（12 条，标注源码确认/运行验证）

## 2026-10-20 · P3 实现：工作区分类/筛选/默认工作区 + 审批中心按工作区分组 + 外部作答结果回填

- 日期：2026-10-20（Asia/Shanghai）
- 范围：`packages/mobile-protocol`、`packages/dsh-mobile-bridge`（含新 `workspaces.ts`）、
  `apps/mobile`（store/UI/protocol client，含新 `store/workspaces.ts`）、`tools/bridge-probe`；
  **行为变更**，协议按 2026-10-19 定稿实现
- 触发：用户「直接解决了吧，开始执行」——把上一轮冻结的需求（工作区分类/筛选/默认工作区 +
  审批中心分工作区 + 桌面先答时手机看不到结果）全部实现

### 新增能力（可运行）

1. **`workspace/list`（新方法）**：读 `ctx.workspaceRegistry.list()` 同步投影，
   返回 `{items:[{workspaceId,title,path,sessionCount,createdAt,updatedAt}],
   archivedSessionIds, defaultWorkspaceId?}`。每次现读，不订阅、不缓存。
2. **`session/create` 支持 `workspaceId` / `allowUngrouped`**：与 `cwd` 互斥（bridge 本地拦截）；
   响应回带实际生效的 `workspaceId`。解析顺序：显式 id > `cwd` > `allowUngrouped` >
   bridge 配置默认 > 未分组。
3. **默认工作区（bridge 配置）**：`defaultWorkspacePath` + `ensureDefaultWorkspace`。
   **启动时主动解析一次**（`create({path})` 天然幂等），失败只 warn 不阻塞启动；
   真正建会话时若目录不可用仍显式失败 `workspace/default-unavailable`。
4. **可见性口径落地**：`session/list`、`session/search` 统一隐藏 `origin:"subagent"` 与
   `archivedSessionIds` 成员；**blank 会话照常下发**（有意不对齐桌面，见 §11d）。
5. **`SessionSummary.workspaceId`（bridge 派生）**：一次往返即可分组，手机不做 join。
6. **审批中心按工作区分组**：`PendingItem` / `approval/request` / `question/request` 增加派生
   `workspaceId`；审批中心与会话列表共用同一套分组逻辑。
7. **外部作答结果回填**（此前是已知缺陷）：桌面先答时，bridge 在收到无原因 `cancel` 后的宽限期内
   回读 `session/history` 尾部，按 audit id 找 `approval/decided`，查到则广播
   `settled{outcome, outcomeSource:"durable", external:true}`；另外在收到 pending waterfall 时
   主动 `watchInternal` 该会话（上限 16 个 / TTL 10 分钟），让在线期间的桌面作答直接走事件路径。
   **无证据时仍保持 `closed-unconfirmed`，绝不猜测结果。**

### App 侧

- 会话列表：按工作区分组（顺序 = 注册表顺序，未分组固定最后），组头可折叠，
  未分组超过 30 条默认折叠；「筛选」多选 sheet；`+ 新建` 旁的下拉箭头打开工作区选择器
  （显示各工作区会话数、标记「电脑默认」）；选择器文案明确「仅对接下来新建的会话生效」。
- 审批中心：按工作区分组渲染，扁平化为单 `FlatList` 保持虚拟化。
- 无工作区能力的主机：`workspaces` 保持 `null`，UI 退化为平铺列表，**不报错、不禁用新建**。

### 过程中发现并修复的 4 个缺陷

1. **默认工作区启动未物化**（真实 DSH 首次运行即 FAIL）：首版只在 create 时才解析，
   新主机首个 `workspace/list` 报不出 `defaultWorkspaceId`。改为启动即解析。
2. **`settle()` 硬编码 `external:false`**：即使从 durable 证据推出结果，手机仍显示「结果未知」。
   改为可传 `external`，回读路径传 `true`。
3. **workspaces 失败归一化不一致**：`workspace/invalid-path` 等会原样冒泡给手机，
   客户端无法区分「自己选错了」和「主机配置错」。统一归为 `workspace/default-unavailable`
   并带上原始原因。
4. **`bridge-probe` 未隔离 `DSH_HOME`**（安全/卫生问题）：probe 会写入用户真实
   `~/.dsh/storages/workspace.json`。已补 `DSH_HOME=$OUT_DIR/dsh-home` 并验证：
   跑完真实注册表仍为 8 个工作区，probe 记录落在 `.tmp/bridge-probe/dsh-home/`。

### 验证

| 项 | 结果 |
|---|---|
| `tsc -p tsconfig.base.json --noEmit` | ✅ 0 error |
| `pnpm --filter @dsh-mobile/mobile exec tsc --noEmit` | ✅ 0 error |
| bridge 单测 | ✅ 47/47（新增 `workspaces.test.mjs` 16 例 + `pending.test.mjs` 新增 5 例） |
| mobile 单测 | ✅ 195/195（新增 `store.workspaces.test.mjs` 16 例 + `store.workspace-integration.test.mjs` 13 例） |
| **真实 DSH e2e**（`bridge-probe --only r9,basic`） | ✅ **PASS**，r9 十项断言全过 |
| probe 注册表隔离 | ✅ 真实 `~/.dsh` 未被写入 |

### 未做（保持既有边界）

归档/取消归档**动作**、工作区 create/rename/delete、pin、组内排序、`directoryPicker/*`、
跨工作区迁移会话——均按 2026-10-19 定稿排除。


## 2026-10-19 · 会话按工作区分类/筛选 + 新会话默认工作区（需求冻结 + 协议定稿）

- 日期：2026-10-19（Asia/Shanghai）
- 范围：`docs/shared/implementation-facts.md`（新增 §L）、`docs/shared/protocol.md`（§5.8/§5.9/错误码/caps/§12）、
  `docs/archive/design/feature-matrix.md`（S6 改写 + S6b/S30）、`docs/archive/design/native-mobile-remote-design.md`（三处修正）、
  `docs/handoff/`；**无代码变更，实现排 P3**
- 触发：用户提出「(1) 会话按工作区分类 + 筛选（归档先不做）；(2) 为 dsh_mobie 建独立工作区，
  新会话默认用它 + 支持选择」

### 结论修正（旧文档过时）

- 旧文三处写「workspace 枚举接口未在 0.2.1-rc.2 核实 / 不在核实范围」——**已过时**。
  该版本有完整 Workspace Remote API（`workspace/create|rename|delete|insertBefore|insertSessionBefore|
  archiveSession|unarchiveSession|pinSession|unpinSession|follow|initializeDefault`）。
- 修正落点：`implementation-facts.md` 新增 §L（L1–L10，带包名与行号）；
  `feature-matrix.md` S6 改写；`protocol.md` §12 取舍 11 就地标注「修正（2026-10-19）」；
  `native-mobile-remote-design.md` §4.6 与 §5.2。

### 新增协议能力（只读分类 + 创建时指定归属）

- **`workspace/list`**（新方法，非流式）：数据源是 `ctx.workspaceRegistry.list()` 的**同步内存投影**
  （不做持久化读），返回 `{items:[{workspaceId,title,path,sessionCount,createdAt,updatedAt}],
  archivedSessionIds, defaultWorkspaceId?}`。每次现读，**不订阅 `workspace/follow`**——
  订阅要引入 baseline/增量/重连三套状态，只换来省一次 RPC。
- **`session/create` 增加 `workspaceId`**：与 `cwd` 互斥（bridge 本地先拦）；响应回带实际生效的
  `workspaceId`。默认解析顺序 = 显式 `workspaceId` > `allowUngrouped:true` > bridge 配置默认 > 不传。
- **新增错误码**：`workspace/not-found`、`workspace/default-unavailable`、
  `workspace/attach-failed`、`workspace/unavailable`。
- **caps**：`workspace/list` 为可选能力位；缺失时手机退回平铺列表。

### 语义边界（写进协议，防止实现时误判）

- **会话归属创建时定死，之后不可变更**：官方无跨工作区 attach 的 Remote 方法，
  `insertSessionBefore` 只做组内排序；`attachSession` 要求 canonical cwd 与 workspace path 相等。
  ⇒ 协议不设「移动会话」，UI 不得暗示可迁移。
- **只有 `create {workspaceId}` 才记账**：这是手机新会话全部落「未分组」的根因；
  不传归属参数时 DSH 用 `process.cwd()`，不是「默认工作区」。
- **不复用 DSH 的 `initializeDefault` 做运行期默认**：它是「首次使用 + 空库」语义、由桌面客户端触发、
  删过一次即永久禁用，且其 id 无公开读接口。手机默认只能来自 bridge 配置。
- **可见性口径本期只做归档隐藏**：桌面还隐藏非当前 `blank` 会话，但手机隐藏刚建的空会话会造成
  「刚建就消失」，故有意不对齐（写进 §5.8.2 与 §12-11d）。
- **配置错误显式失败**：默认工作区目录不存在时返回 `workspace/default-unavailable`，
  **不静默降级到未分组**——静默会把「配置写错」伪装成「功能正常」。

### 用户已拍板

| 决策点 | 选择 |
|---|---|
| 「独立工作区」含义 | 新建专用手机工作区目录（不复用 dsh_mobie 项目工作区） |
| 列表口径 | 只读隐藏已归档；不隐藏 blank |
| 新建交互 | 一键用默认 + 下拉箭头展开选择器 |
| 本轮范围 | 先定协议 + 文档，实现放 P3 |

### 未做（明确排除）

- 归档 / 取消归档**动作**（只做读侧隐藏）；工作区 create/rename/delete；pin；组内排序；
  `directoryPicker/*` 目录选择；跨工作区迁移会话。


## 2026-10-19 · 模拟器改为默认「有窗口」+ 修复 Metro/App 启动顺序（红屏）

- 日期：2026-10-19（Asia/Shanghai）
- 范围：`tools/android-env/dev-ui.ps1`、`tools/android-env/start-emulator.ps1`、两份文档；
  **无代码/协议变更**
- 触发：用户问「关键是我电脑怎么看不到？我要怎么才能看到 app 界面？」

### 缺陷 1：模拟器根本没有窗口

- `start-emulator.ps1` 默认 `-no-window` 且用 `-WindowStyle Hidden` 启动，
  进程名是 `qemu-system-x86_64-headless`、`MainWindowHandle` 为 0。
  所以**电脑上不可能出现任何界面**，只能靠 `adb exec-out screencap` 截图。
- 修复：`dev-ui.ps1` 默认改为有窗口模式（新增 `-Headless` 显式关闭）；
  `start-emulator.ps1` 去掉 `-WindowStyle Hidden`，`-Windowed` 时不再传 `-no-window`/`-no-snapshot`。
  有窗口时进程名变为 `qemu-system-x86_64`，标题 `Android Emulator - dsh_p2:5554`。

### 缺陷 2：先起 App 后起 Metro → 必然红屏

- 原顺序是「启动 App → 启动 Metro」。App 在启动瞬间就去取 bundle，
  此时 8081 还没监听，于是显示红屏 `Unable to load script`；
  Metro 随后才起来，但 App 不会自己重试。
- 修复：改为后台启动 Metro → **轮询等端口就绪（最多 120s）** → 再启动 App。
  实测修复后 `Android Bundled 3190ms ... (756 modules)`，界面正常。

### 缺陷 3：`adb reverse` 成功被误判为失败

- `adb reverse` 成功时**不输出任何内容**（exit 0），失败才写 stderr。
  原代码用「输出里是否含端口号」判断，导致每次成功都被报成
  `ERROR: adb reverse failed:`（冒号后为空）。
- 修复：以退出码为准，并用 `adb reverse --list` 复核。已单独验证逻辑返回 True。

### 缺陷 4：`start-emulator.ps1` 有同样的 `get-state` 误判

- 与上一轮 `dev-ui.ps1` 相同的 bug：用 `get-state` 输出匹配 `device`，
  而错误文本 `error: device '...' not found` 含 `device`。
- 修复：同样改为解析 `adb devices` 的精确行。

### 其它

- Metro 日志改为增量流式输出（此前每 2 秒重复打印同样 3 行）。
- 检测到「当前跑的是无头模拟器」时，明确提示如何重启成有窗口模式。
- 顺带验证：模拟器跟随系统深色/浅色设置，浅色主题下全部文字同样可见
  （说明上一轮的配色角色在两种主题下都成立）。

### 验证

- 有窗口模式：进程 `qemu-system-x86_64`、`MainWindowHandle=202050`、
  标题 `Android Emulator - dsh_p2:5554`，窗口真实可见。
- 完整链路：`start-emulator -Windowed` → `dev-ui -SkipEmulator` →
  `Android Bundled` → 截图确认界面正常（浅色主题，文案与配色均正确）。
- 两个脚本均通过 PowerShell 语法解析检查。


## 2026-10-19 · 修复 `dev-ui.ps1` 模拟器在线检测误判（用户首次使用即命中）

- 日期：2026-10-19（Asia/Shanghai）
- 范围：`tools/android-env/dev-ui.ps1`、`tools/android-env/README.md`、
  `docs/app/ui-style.md`；**无代码/协议变更**
- 触发：用户首次运行 `dev-ui.ps1` 时输出「Emulator already running.」
  紧接着却是 `adb.exe: device 'emulator-5554' not found`，之后 Metro 空转、看不到界面

### 缺陷

- 原判断写成 `$state = adb -s emulator-5554 get-state; if ($state -notmatch 'device')`。
  模拟器**未运行**时 adb 返回的是错误文本
  `error: device 'emulator-5554' not found`——其中含有 "device" 一词，
  于是 `-match 'device'` 为真，脚本误判为「已在运行」，**跳过了启动模拟器**。
- 连带后果：`adb reverse` 因设备不存在而失败，但脚本未检查返回值继续启动 Metro，
  用户看到一个没有客户端的 Metro 界面，误以为热更新不工作。

### 修复

1. 用 `adb devices` 的精确行匹配 `<serial>  device` 取代输出子串匹配；
   启动后再复检一次，避免「报告已启动但设备未注册」。
2. App 未安装时**直接 `exit 1`** 并提示 `-Install`，不再启动无意义的 Metro。
3. 检查 `adb reverse` 的退出码与回显，失败即报错退出。
4. 新增「自动启动 App」（`force-stop` + `am start`），否则 Metro 没有客户端。
5. 在输出里说明 Metro 的二维码只对物理手机有效。

### 验证

- 复现场景（模拟器未启动）：修复前误判「已运行」，修复后正确识别为离线。
- `-SkipEmulator` + 未安装 App：输出 STOP 并 `exit 1`。
- 完整路径（模拟器在线 + 已安装）：`adb reverse` → 启动 App → Metro
  `Android Bundled ... (780 modules)` → 截图确认新 UI 显示正常。
- 再次实测热更新：改一句文案 → 约 1 秒内模拟器文字变化 → 还原同样即时生效。


## 2026-10-19 · 消除「文字隐形」结构性隐患 + 模拟器热更新开发循环

- 日期：2026-10-19（Asia/Shanghai）
- 范围：`apps/mobile/src/ui/codex/Primitives.tsx`、新增 `apps/mobile/test/ui.codex-text-color.test.mjs`、
  新增 `tools/android-env/dev-ui.ps1`、`apps/mobile/test/chat.fixtures.test.mjs`（修正断言）；
  **无 wire 协议变化**
- 触发：上一轮只在个别页面手工补了 `color`，用户要求修复**结构性**隐患

### 结构性修复（两层防线）

1. **类型层**：`TextOptions.color` 由可选改为**必填**，`text()` 的 `options` 参数也改为必填。
   漏写颜色现在直接 `tsc` 报错，而不是等到真机上文字消失。
   已实测：故意删掉某处 `color` → `TS2345: Property 'color' is missing`；恢复后 0 error。
2. **测试层**：新增 `ui.codex-text-color.test.mjs`（3 例），扫描 `apps/mobile/src` 下
   ①所有裸 `<Text style={{...}}>` 是否声明颜色、②所有 `text()` 调用是否传色。
   裸 `<Text>` 不走 `text()` helper，类型系统管不到，必须靠源码扫描兜底。
   扫描器自带 self-check，防止重构后静默匹配不到任何东西。
   已实测：投放一个违规 `<Text>` 文件 → 测试失败并打印 `文件:行号`；删除后恢复 3/3。

### 修正一处既有测试错误（不是产品缺陷）

- `chat.fixtures.test.mjs` 的 s29 用例读 `toolResult.data.isError`，但真实事件里
  `isError` 位于 `data.message.isError`（见 `src/chat/parse.ts` 的注释与实现），
  于是断言永远取到 `undefined`、恒判 `done`，而 reducer 正确算出 `error`。
- 改为复用产品自己的 `extractToolResult()`，避免测试与实现各写一套解析再次分叉。
- **更正**：上一轮 changelog 与交接文档把该失败写成「缺 `tools/reducer-fixtures/real/` 本地数据」，
  这是错的——夹具文件都在，真因是断言读错字段。已在交接文档同步更正。

### 开发循环工具

- 新增 `tools/android-env/dev-ui.ps1`：一条命令完成「起模拟器 → `adb reverse` → 起 Metro」，
  并处理三个实测过的坑：`CI`/`NO_COLOR` 置空会让 `expo start` 抛
  `GetEnv.NoBoolean: is not a boolean` 秒退（必须删除而非置空）、旧 Metro 占端口先清理、
  以及自动端口反向。支持 `-SkipEmulator` / `-Install` / `-Screenshot` / `-Stop`。
- **热更新已实测**：改 `view-model.ts` 一句文案，约 1 秒内模拟器文字变化
  （Metro 日志 `Android Bundled ... (1 module)`），改回同样即时；全程未重新编译。

### 验证

- `pnpm --filter @dsh-mobile/mobile exec tsc --noEmit` → 0 error
- `node --test apps/mobile/test/*.test.mjs` → **166/166 通过**（此前 162/163，
  现新增 3 个颜色守护用例 + 修正 1 个既有失败）
- 模拟器（API 36 / AVD `dsh_p2`）实测热更新与还原


## 2026-10-19 · 修复控制页 4 处文字无颜色（黑底隐形）+ 补充「不开真机怎么看新 UI」

- 日期：2026-10-19（Asia/Shanghai）
- 范围：`apps/mobile/src/screens/CodexControlScreen.tsx`、`docs/app/ui-style.md`；
  **无 wire 协议变化**
- 触发：在 Android 模拟器上实跑新 UI，发现静态预览正常、真机渲染却看不见的文字

### 缺陷与修复

- `CodexPrimitives.text()` 在未显式传 `color` 时**不设默认色**，React Native 回落到默认黑色；
  深色主题画布是纯黑 `#000000`，于是这些文字等于隐形。静态 HTML 预览把颜色写死在 CSS 里，
  覆盖了 palette 的取值路径，所以**预览看不出来**。
- 共 4 处，全部补 `color: colors.text`：
  - 空态标题「尚未配对电脑」（新用户第一次打开的唯一引导文案）
  - 「当前电脑」卡片里的主机名
  - 离线列表行「无法连接 · NOMI」「已吊销 · …」
  - 会话列表行标题（`SessionRow`）
- 已用脚本复核 `apps/mobile/src` 全部 `text()` 调用点：缺色调用 **0** 处。

### 文档

- `docs/app/ui-style.md` §5 重写为三层预览方案：
  5.1 静态预览（含 Edge 无头截图命令）、5.2 **静态预览的盲区**（本次缺陷即为实例）、
  5.3 模拟器预览（Metro + `adb reverse`，不需要真机）、5.4 三者如何取舍。

### 验证

- Android 模拟器（API 36，headless AVD `dsh_p2`）真实渲染：修复前后截图对比，
  「尚未配对电脑」由不可见变为正常白色。
- `apps/mobile` tsc 0 error；`ui.codex-view-model.test.mjs` 7/7 通过。
- 全量 mobile 测试 162/163，唯一失败为既有问题
  （`chat.fixtures.test.mjs` 的 real s29 fixture，缺 `tools/reducer-fixtures/real/` 本地数据，
  与本次改动无关；stash 改动后单独复跑同样失败）。


## 2026-10-19 · 移动端控制界面重构为 ChatGPT / Codex 手机版风格

- 日期：2026-10-19（Asia/Shanghai）
- 范围：`apps/mobile` 前端与视觉；**无 wire 协议变化**，无 bridge/网关变更
- 触发：用户指出「前端和 UI 展示逻辑太丑」，要求按 ChatGPT 手机版（截图）重构，且明确**不做聊天部分**，只做「手机控制」

### 行为与结构变更

- **单一控制首页**：新增 `screens/CodexControlScreen.tsx`，把原「我的电脑 + 会话列表」两页合并为
  截图里的单屏结构——顶栏（菜单 / "Codex" + chevron / 搜索）、横向设备芯片、
  离线「无法连接 · 主机名」列表、在线「待处理 / 会话」feed、底部悬浮输入胶囊。
- **新增控件包** `src/ui/codex/`：`palette.ts`（纯色板，Node 与 RN 共用）、`tokens.ts`（`useCodexColors`）、
  `icons.tsx`（View 现画的线性图标，无字体依赖）、`Primitives.tsx`、`AppBar.tsx`、`Composer.tsx`、`Sheet.tsx`、
  `view-model.ts`（可单测的展示决策）。
- **侧栏与弹层**：菜单抽屉（电脑列表 / 审批中心 / 设置 / 刷新 / 断开）、标题切换、「+」快速操作、
  麦克风快捷控制，全部为纯平底部弹层（24dp 圆角 + grabber + hairline 行）。
- **指令下发**：底部胶囊默认为「问问 Codex」；有文字时变发送箭头，走 `session/steer`；
  未选中会话时自动新建或挂到最近会话后再投递。
- **导航收敛**：`openSession` 在控制页上改为 `replaceTop`，切换会话不再堆栈（Back 不会出现"点了没反应"）。
  ⚠️ 该结论在 2026-10-21 被推翻：对**根路由**（`hosts`/`sessions`）也 `replaceTop` 会把整个栈替换成
  唯一的 `chat`，返回键无上级可弹，会话页变成走不出去的空页；正确做法是"只替换栈顶 chat，从控制页进入必须 push"，
  详见本文件顶部《2026-10-21 · 会话返回导航修复（从会话页返回后卡在空会话页）》。

### 视觉变更

- 弃用新拟物皮肤：`theme/neumorphism.ts` 色板改为中性灰阶，`surfaceStyle()` 改为
  「纯色 + 1px 描边」，不再产生任何阴影；`NeuSheet` / `NeuInput` / `NeuSegmented` / `NeuSwitch`
  同步去掉立体感。`Neu*` 命名保留以兼容既有组件与测试。
- 深色为默认（`app.json` 启动页与 `ThemeProvider` 默认值），浅色主题映射同一套角色色。
- 删除 `screens/HostsScreen.tsx`、`screens/SessionsScreen.tsx`、`screens/ChatScreen.tsx`、
  `ui/neu/NeuBubble.tsx`、`ui/components/ToolCard.tsx`（聊天阅读面不再属于本产品范围）。

### 测试与工具

- 新增 `apps/mobile/test/ui.codex-view-model.test.mjs`（7 例）：芯片状态映射、设备芯片构建、
  会话搜索、空态文案、composer 占位、运行计数、目录缩写。
- `apps/mobile/test/store.app.test.mjs` 增加「切换会话不堆栈」用例（22 例全过）。
- 新增 `tools/ui-preview/render.mjs`：直接用 `palette.ts` 生成 1200x2670 设计稿尺寸的 HTML 预览，
  没有模拟器时也能逐项对照截图；输出目录已 gitignore。
- 同步新增 `docs/app/ui-style.md`，并把 `docs/archive/design/mobile-ui-style.md` 标记为已弃用。


## 2026-10-19 · P3 部署形态改为自托管 Gateway（Node.js + SQLite，纯公网 IP + 自签 pin）

- 日期：2026-10-19（Asia/Shanghai）
- 范围：**docs 与 README**；**无代码变更**，无 wire 语义变化
- 触发：P3 方案讨论定稿——**一次绑定后按在线状态选电脑，不再扫码**；用户提供自有服务器并明确不用域名、不用 Quick Tunnel

### 决策变更（文档层面）

- **P3 Gateway 主方案由 Cloudflare Workers + DO 改为自托管 Node.js + SQLite**；Cloudflare 降为备选。
- **不使用 Quick Tunnel**：临时域名每次重建都变，手机无法稳定找到电脑；要补齐需再加地址登记服务，复杂度更高。
- **不使用域名**：端点固定为 `wss://<gateway-ip>:8443`；TLS 采用**自签证书 + SPKI pin**。
  依据：Let's Encrypt IP 证书自 2026-01 起可用，但**有效期仅 160 小时**，续期运维成本高
  （<https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability>）。
- **端口 8443 独立监听**，不改动服务器现有 443/Caddy（`timonstack.cloud`）业务。
- **凭据模型**：原「短期 JWT + refresh 轮换」改为 **session token（默认 12h）+ 设备签名续期**；
  `relay/hello` 字段由 `jwt` 改为 `sessionToken`，其余帧名与语义不变。
- **安全状态权威**：由「DO 单事务 + D1 单调投影」简化为**同一 SQLite 事务**。

### 新增验收门

- **R9 免重扫**：电脑重启、DSH 重启、App 重启、Wi-Fi↔4G 切换、电脑换局域网后，均不需要重新扫码。
- **R6-gw / R7-gw / R8-gw**：网关侧吊销、多电脑隔离、网关重启与 uplink 重连。

### 服务器实测结论（只读采集，未改动服务器）

以 `ubuntu` 账户 SSH 只读检查（未部署、未改配置；密码不入库）：

| 项 | 实测 |
|---|---|
| 系统/内核 | Ubuntu 24.04.4 LTS / 6.8.0-124 x86_64 |
| CPU / 内存 | 4 vCPU / 3.6 GiB（可用约 2.3 GiB） |
| 磁盘 | 59 GB，可用 23 GB |
| 运行时 | Node.js 22.23.1、Docker 29.6.2、Caddy 2.11.4 |
| 端口 | 22 / 80 / 443 已占用（Caddy）；**8443 空闲** |
| 防火墙 | UFW active；放行 22/80/443/18000，**8443 待放行** |
| 现有容器 | xiaozhi-esp32-server、redink-web、redink-worker、mysql |
| 网卡出流量 | 46 天累计 3.73 GB ≈ **2.5 GB/月** |
| 负载 | 0.09 / 0.04 / 0.01 |

**容量评估**：腾讯云轻量**流量包只计出流量**（<https://cloud.tencent.com/document/product/1207/44368>）。
按文本流式 5 KB/s 估算，重度使用（8 小时/天）约 **4.4 GB/月**，加现有基线仍在个位数 GB，相对 500 GB 余量充足；
**5 Mbps 峰值带宽**是真正约束，且与现有语音容器共享，需实测。

### 文档同步

- **新增** `docs/archive/design/p3-selfhost-gateway.md`：决策表、部署环境实测、组件模型、寻址与身份、连接流程、数据模型、
  presence/重连/幂等、吊销、容量与流量预算、安全、运维、分期、待验证。
- `docs/shared/protocol.md`：§1.3/§2.1/§2.7/§3.3.1/§8.1/§10.6/§12 的传输、凭据、吊销权威表述按新方案修订；
  `relay/hello` 字段名改为 `sessionToken`。
- `docs/archive/design/security-v1-draft.md`：§1/§2/§4.2/§6.3/§7/§9.3/§9.4/§12/§13 的托管方、存储分工、证书校验表述改为自托管主方案，
  Cloudflare 段落标注为备选。
- `docs/archive/design/native-mobile-remote-design.md`：§0/§4.1/§4.8/§6/§7.1/§7.3/§8 的部署、分期、风险条目同步；
  新增 R9 与 R8-gw 口径。
- `docs/archive/design/feature-matrix.md`：C4/C13/E3/E4b/R8 与 P3 里程碑描述同步。
- `README.md`：架构图、认证、Gateway、进度与文档索引同步。

### 兼容 / 迁移

- **无代码与数据迁移**：P3 尚未实现，本次只改设计与文档。
- P1/P2 的 LAN 路径、`mobile/v1` 业务帧、bridge 行为**均不受影响**。
- 服务器侧**尚未做任何变更**（未放行 8443、未部署服务、未生成证书）。

### 未验证（不得写成已实现）

- 蜂窝/公司网络到该服务器的实际 RTT 与丢包；
- 5 Mbps 与现有语音容器共存时的可用带宽；
- 自签 + pin 在 Android 公网场景的握手成功率（P2 仅验证 LAN）；
- SQLite 在长连接高频小写入下的写放大；
- 云厂商安全组是否与 UFW 形成双层限制。

---

## 2026-10-18 · P2 Android App LAN MVP（Expo/RN 客户端 + S29 reducer + 原生 pinned TLS/Ed25519 模块）

- 日期：2026-10-18（收尾至 2026-10-19 凌晨）
- 范围：**apps/mobile（新增 App）+ tools（e2e/fixtures/spikes/android-env）+ docs**；
  `packages/mobile-protocol` 与 `packages/dsh-mobile-bridge` 的 **wire 语义未变**（只复用 P1 协议与 bridge）
- commit：`f2a9842`（代码/工具）；本文档所在 docs 提交见 `git log -1 -- docs/archive/changelog.md`
- 触发：P2 里程碑（Android App LAN MVP，只走 bridge `mobile/v1`；不做 Gateway/推送/账号/E2EE/多用户）
- 基线：P1 已验收提交 `8ee0c3d`/`75279a0`；本机 DSH `0.2.1-rc.2`、Node `v24.18.0`、pnpm `11.7.0`、Windows 11 x64

### 行为变更（P2 新增能力）

- **Android App（Expo SDK 58 / RN 0.88 / Hermes v1 / New Architecture）**：扫码（expo-camera）+ 手填配对、
  电脑列表/切换（凭据/缓存/pending/assistant 按 host 分区）、会话列表/新建（不自动重试）、聊天流式（assistant
  start/chunk/end + 持久事件）、工具卡折叠、发送（queue/steer，同 requestId 重试）/停止、历史分页、审批/提问卡
  （settled/closed-unconfirmed/revoked 区分，不显示假成功）、断线自动重连 + §6.6 恢复、吊销清凭据/停重连、
  深色/字号/简化阴影/无障碍基础（自研轻量导航，无 expo-router）。
- **纯 TS 协议客户端**（`apps/mobile/src/protocol`）：pinned HTTPS claim + 绑定证书验签、challenge/hello
  设备签名、RPC/心跳、订阅 seq 连续性与 assistant revision/index/end.index 校验→rebaseline、pending 分发、
  close-code 决策表、指数退避重连、§6.6 恢复顺序、send requestId 稳定 outbox；Node 传输仅供测试/e2e。
- **S29 聊天 reducer**（`apps/mobile/src/chat`）：snapshot 重建、`surfaceOp` append/replace（compaction 删除
  被替换区间 + notice）、工具 call/result 配对、未知/截断保留、assistant §6.4 状态机（committed 暂存→step/end
  退休、abandoned 丢弃、违规 resync）、history prepend 去重；按真实夹具修正：注入型上下文消息不渲染为用户气泡、
  reasoning-only 不产生空气泡。
- **原生模块 `DshMobileNative`**（Kotlin Expo Module）：OkHttp + 自定义 `X509TrustManager` 的
  **SPKI pinned TLS/WSS**（pin 失败在 TLS 层中止、不发身份帧）；设备 Ed25519（BouncyCastle 1.78.1）在原生签名，
  seed 用 Android Keystore AES-256-GCM 包装，**私钥不出原生安全存储**。
- **设备验收自检**：App 内置 `dshmobile://selftest?cfg=<base64url JSON>`（basic/reconnect/revoke/dual-host/
  pin-negative），结果写屏幕 + logcat `[selftest] SUMMARY`；host 脚本 `tools/android-env/run-emulator-acceptance.ps1`
  自动起真实 dsh+bridge、安装 APK、断言并清理。

### 验证结果（2026-10-18 最终）

- 单测/类型：根 `tsc` 0 error；bridge `pnpm test:unit` 26/26；App `tsc` 0 error、`node --test apps/mobile/test/*.test.mjs` **155/155**。
- host e2e（真实 dsh+bridge + App 协议客户端 Node 传输）：**10/10 PASS**（smoke/basic/R1/R2/R3/R4/R5/R6/R7/S29），`processErrors=[]`。
- S29 真实夹具：4 个（含 mid-attempt 重连、user-message 帧级截断），`verify.mjs` **10/10 ok**；
  `chat.fixtures` 24/24 PASS（真实夹具按 .gitignore 不提交，可本地重抓）。
- **Android 模拟器**（AVD `dsh_p2` API 36 x86_64，真实 APK `dev.dshmobile.app`，真实 bridge）：
  basic 11/0、reconnect 14/0（R1 断流重连、final 不重复）、revoke 7/0（4001/停止重连）、dual-host 16/0（R7）、
  pin-negative `ok=true`（pin 拒绝、bridge 0 binding/未收到 claim）。证据 `.tmp/android-env/acceptance-*/`。
- P1 回归 `pnpm probe:bridge`：**13/13 PASS**（最终复跑；高负载期曾出现 q1-* 偶发 closed-unconfirmed，见 p2-report §6）。

### 文档同步（先按实测改文档）

- 新增 `docs/archive/reports/p2-report.md`（逐项 PASS/FAIL/未做，真实进程/模拟器/mock 分界、风险）与 `docs/archive/reports/p2-spikes.md`
  （TLS pin / Hermes Ed25519 / Keystore / secure-store / SDK58 构建，含 24 个来源与本地证据）。
- `docs/shared/implementation-facts.md` 新增 §K（P2 平台事实：RN TLS 限制、Hermes/Ed25519、**Android Keystore 不支持
  Ed25519**、secure-store、SDK58 构建、模拟器 `adb reverse` 网络口径、Gradle 代理）；K6 已按模拟器实测标记。
- `docs/archive/design/security-v1-draft.md` §5.1/§11/§17.3：设备签名落地为「原生软件 Ed25519 + Keystore AES-GCM 包装」，
  **明确不得宣称硬件密钥**；备份排除、私钥不出原生。
- `docs/shared/protocol.md` §2.1/§3.1：补 Android 原生 pin 实现与私钥存储口径（wire 无变化）。
- `docs/archive/design/native-mobile-remote-design.md` §5.1：Expo SDK 55→**58**（RN 0.88/React 19.3）；`docs/archive/design/mobile-ui-style.md`
  记录 safe-area-context 因 Windows 构建移除的临时方案（⏳ 真机 safe-area）。
- `README.md`/`docs/archive/design/feature-matrix.md`：P2 进度、命令、R1–R7 状态与链接更新；handoff 索引新增 P2 条目。
- **与桌面 transcript 的已知差异**：mobile/v1 §6.2.1 的 `surfaceOp.replace` 会收起被替换消息并显示 summary notice，
  桌面 Chat 保留 append-origin 历史 + compaction 标记；P2 按协议实现，差异记录于 p2-report §6/§9，未改协议语义。

### 兼容 / 迁移

- **协议兼容**：mobile/v1 wire/错误码/签名上下文/QR 载荷无变化；P1 bridge 与 probe 原样可用（13/13 回归）。
- **依赖**：`apps/mobile` 新增 expo 58.0.14/react-native 0.88.0/react 19.3.0、expo-camera/secure-store/crypto、
  zustand、@noble/ed25519+hashes；移除 `react-native-safe-area-context`（Windows 构建长路径限制，见
  `tools/android-env/README.md`）。根依赖未变。
- **本机构建要求**：JDK 17 + Android SDK 37（compileSdk 37/build-tools 37）+ 短路径副本（`D:\m` 类）+ ninja 1.13.1；
  `tools/android-env/` 提供引导/构建/模拟器/验收脚本，Windows 260 字符限制与 Gradle 代理问题已记录。
- **数据/隐私**：真实会话夹具（multi-MB，含真实会话 payload）不入 git（`.gitignore`），只提交 synthetic 夹具与抓取工具；
  `.tmp/` 证据与日志不入 git；代码/文档不含 token/配对码/私钥。

### 验证命令与结果（复现见 p2-report §7）

```powershell
npx tsc -p tsconfig.base.json --noEmit           # 0 error
pnpm test:unit                                   # 26/26
node --test apps/mobile/test/*.test.mjs          # 155/155
pnpm probe:bridge                                # 13/13 PASS（最终复跑）
node tools/mobile-e2e/run.mjs --port 3998 --bridge-port 3788 --admin-port 3789 `
  --port2 3997 --bridge-port2 3787 --admin-port2 3786 --llm-timeout 420000   # 10/10 PASS
pwsh -File tools/android-env/run-emulator-acceptance.ps1 -Mode basic -Apk <debug apk>
```

---

## 2026-10-18 · P1 文档准确性修复（验收"有条件通过"项）+ 测试覆盖补强

- 日期：2026-10-18
- 范围：**docs / probe / bridge(test)**（无产品行为变更，除 rate-limit 桶缺陷外）
- commit：`8ee0c3d`（测试/探针/脚本 + pairing 限速桶修复）；本文档所在 docs 提交见 `git log -1 -- docs/archive/changelog.md`。
- 触发：独立验收最终判定「P1 实现通过；文档有条件通过」，列出过期标记、过度声称、报告数字、测试覆盖缺口。

### 行为变更

- **修复配对失败限速桶缺陷**：失败计数按来源 IP 累积，但成功 claim 只清空 deviceId 键 → 5 次失败后同一 IP
  的后续**合法** claim 也会被 `auth/pairing-rate-limited` 拒绝。新增提交的压测脚本（双设备 100 轮）复现后
  修复为成功 claim 清零来源 IP，并加单测锁定（`pairing.test.mjs`）。
- 新增 **7 个单元测试**（共 26）：配对过期 / 限速 / 成功清零；session seq 缺口 → `sub_end resync-required`
  （且缺口事件不转发）；`REPLY_QUEUED` → `interaction/conflict`；cancel→`closed-unconfirmed` 宽限。
- probe 新增两个**正式场景**：`q1-nosub`（无 session 订阅时提问靠投影轮询迁移/结算）、`device-revoke`
  （device 级吊销：记录/帧 authEpoch/4001/重连/其他设备）。probe 共 **13 个场景**。
- 新增仓库内压测脚本 `tools/bridge-probe/stress-pairing-race.mjs`（`pnpm stress:pairing`），替代不可复现的
  `.tmp` 临时脚本；owner-client-lab 去除硬编码 `C:\Users\nomit` fallback。

### 文档同步（对应验收反馈逐条）

- 过期标记：protocol §2.1 P1 TLS 行、§5.3 content 映射、§7.3 answers 映射、§7.4 REPLY_QUEUED、
  implementation-facts §H4 owner 客户端、feature-matrix A6 全部改为 ✅（并指向 P1 报告/测试）。
- 过度声称：protocol §11.1 #6 的「限速/过期单测」与 #8 的「seq 缺口单测」现由真实测试文件支撑；
  security §15 #4/#10 明确测试来源，并把 cancel→closed-unconfirmed 标注为**单测覆盖**（probe 只覆盖 durable settled 方向）；
  §11.1 #3 与 §7.4 的 REPLY_QUEUED 说法统一（单测覆盖，probe 不构造）。
- 报告数字：p1-bridge-report 修正时间戳双 Z；basic 会话数/r1 assistant 帧数改为「随环境变化 + 历史/本轮实际值」，
  不再是旧运行数据；补充 13/13 场景与最终运行窗口。
- changelog 旧条目中的 `.tmp` 压测脚本引用改为仓库内 `pnpm stress:pairing`。

### 兼容 / 迁移

- 无协议字段/配置变更；仅测试、脚本与文档。配对限速修复使合法 claim 不再被历史失败误伤。
- `pnpm test:unit` 用例数从 19 增至 26；probe 场景从 11 增至 13。

### 验证命令与实际结果

```powershell
npx tsc -p tsconfig.base.json --noEmit       # PASS
pnpm test:unit                               # 26/26 PASS
pnpm stress:pairing                          # same-device 100×2 / 100×8 + two-device 100：failures=0
pnpm probe:bridge                            # 13/13 场景 PASS，exit 0（2026-10-18T15:10:17.871Z–15:11:37.988Z）
```

- 证据：`.tmp/bridge-probe/`（token 已脱敏）、[p1-bridge-report.md](./reports/p1-bridge-report.md)、[handoff](./handoff/2026-10-18-p1-doc-accuracy.md)。


---

## 2026-10-18 · P1 验收反馈修复（Blocking 1–3 + probe 断言/文档同步）

- 日期：2026-10-18
- 范围：**protocol / bridge / probe / docs**
- commit：`b3bc278`（代码+测试+验收工具）；本文档所在 docs 提交见 `git log -1 -- docs/archive/changelog.md`。
- 触发：独立验收会话按 design §7.1 / protocol §11 复验 P1，提出 3 个 blocking 与 probe 断言、文档问题。

### 行为变更（修复）

- **提问结算（Blocking 1）**：bridge 现在对 open / continued 提问都做 durable 结算，不再只写 `submitted`：
  - 新增证据源：会话事件 `tool/result`（`pending:true` → open→continued 迁移；`answers` → settled）、`userQuestions` 投影轮询（1.5s，作为无订阅/桌面作答的兜底）、`user/message` 的 `source.kind="user-question-reply"`（continued 回答的持久证据）；
  - `question/respond` 前置路径复核：`phase=continued` 时走 `ctx.userQuestions.answer`，返回 `queued`，待 durable 证据后升级 `settled`；
  - settled/closed 后从 `pending/list` 移除；`interaction/closed{reason:"settled", outcome:{value:{answers:[...]}}}`；
  - timed 提问的 `open→continued` 迁移使用**同一 pendingId** 重新广播 `question/request{phase:"continued", answerPath:"answer"}`；
  - 宽限：open/continued 答复后若 12s/20s 内无 durable 证据则 `closed-unconfirmed`（不伪造 settled）。
- **配对并发原子性（Blocking 2）**：`PairingManager.claim` 串行化（per-manager 队列）+ 两阶段事务：
  - `available→claiming` 在同一 store 事务内写 `claimId/devicePubKey/bindingId`（**预留 bindingId**）；
  - 签名在事务外进行，`claiming→claimed` 再在事务内复核 `state/devicePubKey/bindingId` 并只创建一条 binding；
  - 并发同设备：全部返回同一个 `bindingId`/同一证书（`duplicate:true`）；并发不同设备：仅一个成功，另一个 `auth/pairing-code-used|invalid`；
  - 崩溃恢复：claiming 阶段已有预留 bindingId，重试续签同一 binding。
- **吊销闭环（Blocking 3）**：补齐 protocol §8.5 P1 条件：
  - **逐请求检查**：每个 `req` 分发前校验 binding 存在/未吊销/device 未吊销/`authEpoch` 严格相等（新 `checkConnectionAuthorization`），失败返回 auth 错误并关闭（4001/4003）；审批/提问答复在吊销后返回 `interaction/revoked`；
  - **pending 撤销**：吊销 binding/device 时，已由该设备答复的 pending 全局关闭 `interaction/closed{reason:"revoked"}`；其余 live pending 只向被吊销设备的连接发 `interaction/closed{reason:"revoked"}`，不影响其他设备；
  - **帧字段**：`binding/revoked` 新增必需 `authEpoch`（吊销后的新版本）；
  - **诊断**：loopback admin `POST /admin/revoke` 新增 `closeConnections:false`（仅用于确定性地验证逐请求检查；不跳过吊销，下一请求仍拒绝）。
- **验收工具修正**：probe 新增 q1-open、q1-continued、pair-race、multi-device 场景；R1/R3/R4/R6 断言改为可失败条件（raw 计数、cursor 边界、eventId 映射、精确错误码、settled 必达）；evidence 全量脱敏（token 不再写入日志）；probe 临时实例把 shipped `standard` preset 的 `tool-ask-user` 覆盖为 `mode: timed` 以真实触发 timed 提问；新增 `pnpm test:unit`（19 个用例：并发配对、握手/伪造签名/epoch、提问结算/continued、吊销撤销、逐请求授权）。
- **安全**：不再在启动日志打印配对码/配对 URI（只提示从 loopback admin 读取）；恢复 `tools/owner-client-lab` 与 `tools/tls-lab` 验证工具，修正文档引用。

### 协议字段/错误码/状态机（新增或明确）

- 提问：`question/request.phase` 现在会真实从 `open` 迁移到 `continued`（同一个 pendingId）；`question/respond` 的 `settleState` 区分 `queued`（continued 已入队）与 `settled`（durable）；结算 `outcome.value={answers:[...]}`。
- 错误码：新增使用 `interaction/revoked`（吊销后的答复/已关闭 pending）；逐请求 auth 失败使用 `auth/unknown-binding|auth/binding-revoked|auth/epoch-mismatch`。
- `binding/revoked` 帧增加 `authEpoch:number`（协议 §8.6 既有示例的落地）。
- 管理面：`/admin/debug` 的 pending 项新增 `eventId/callId/phase/answerPath`（loopback 诊断，用于 eventId 映射断言）。
- 文档裁决见 protocol.md §14.8（提问结算证据、continued 迁移、逐请求授权、吊销顺序、admin 诊断开关、probe timed preset）。

### 文档同步（修正/补充）

- `docs/shared/protocol.md`：§0.1/§1.3 的 P1 状态从「待原型」改为 ✅（bridge-probe 已运行验证）；§7.5.1 记录提问 durable 证据已实现；§8.5 记录 P1 逐请求/吊销证据与诊断开关；§11 逐条更新已运行验证项；新增 §14.8。
- `docs/archive/design/security-v1-draft.md`：§15 安全验收清单按本次真实证据逐项打勾/标注部分；§17 重写 P1 安全状态（并发原子性、提问结算、逐请求吊销、pending 撤销、authEpoch 帧；明确 attachWait/投影恢复/App 侧仍未做）。
- `docs/shared/implementation-facts.md`：D3 改为 ✅已运行验证；新增 §J 事实（timed 工具 preset、提问结算证据、逐请求吊销、并发配对实测）。
- `docs/archive/reports/p1-bridge-report.md`：新增「验收反馈修复」章节，更新结论与未验证列表。
- `docs/archive/design/native-mobile-remote-design.md`、`README.md`、`docs/archive/design/feature-matrix.md`：移除过期的「⏳待 P1 原型验证」标记，改指向 P1 验收报告。
- `docs/archive/handoff/README.md` + `docs/archive/handoff/2026-10-18-p1-acceptance-fixes.md`：本次会话交接与复现步骤。
- 修正 `docs/archive/changelog.md` 历史条目中的坏链接（`../protocol.md` → `./protocol.md`）。

### 兼容 / 迁移

- 新增协议字段 `binding/revoked.authEpoch` 与真实 `question.phase=continued` 广播：P1 probe 已适配；未来 App 必须解析 `authEpoch` 并在收到 `interaction/revoked` 时清卡片。
- admin `/revoke` 的 `closeConnections:false` 是 loopback 诊断选项，默认 true；不影响协议与手机。
- 无旧数据迁移；既有 `bridge-state.json` 格式不变（pairing 记录已含 bindingId 字段）。
- 定时提问/continued 仅当 DSH 的 `tool-ask-user` 为 `mode: timed` 时由 projection 跟踪；legacy 工具提问不进投影，若无 session 订阅则只能 `closed-unconfirmed`（⏳ 已知限制，见报告 §7）。

### 验证命令与实际结果

```powershell
pnpm test:unit                              # 19/19 PASS
pnpm stress:pairing                          # tools/bridge-probe/stress-pairing-race.mjs，failures=0
npx tsc -p tsconfig.base.json --noEmit       # 通过
pnpm probe:bridge                           # 11/11 场景 PASS，exit 0
```

- 完整 probe 运行（提交后复跑）：`2026-10-18T14:55:55.769ZZ`–`2026-10-18T14:57:12.394ZZ`，11 个场景全 PASS（basic/r1/r2/r3/r4/q1-open/q1-continued/pair-race/multi-device/r6/r5），端口清理正常；evidence 无 token。
- 证据/报告：`.tmp/bridge-probe/`、[p1-bridge-report.md](./reports/p1-bridge-report.md)、[handoff](./handoff/2026-10-18-p1-acceptance-fixes.md)。



## 2026-10-18 · P1 Host 适配原型 + LAN 设备鉴权 + 可靠性闭环

- 日期：2026-10-18
- 范围：**protocol / bridge / probe / docs**
- commit：`13766a4`（feat: bridge + protocol + bridge-probe）、`f7625d4`（fix: session-list 裁剪/超限帧显式失败）；
  本文档所在提交为同一里程碑的 docs 提交（见 `git log -1 -- docs/archive/changelog.md`）。

### 行为变更（新增能力）

- 新增 `packages/mobile-protocol`：mobile/v1 帧（challenge/hello/hello_ok/ping/pong/req/res/error/bye/event/assistant/sub_end/approval/request/question/request/interaction/closed/binding/revoked）、
  错误码表（auth/protocol/transport/session/stream/interaction/internal）、默认 limits/关闭码/caps；
  Ed25519 身份与 5 类签名上下文、绑定证书（13 字段固定序）、QR payload/URI、设备/主机 id 派生、Crockford 配对码。
- 新增 `packages/dsh-mobile-bridge`（DSH Cordis Host 插件，TypeScript 源码由 Node 24 直接加载）：
  - 持久状态 `bridge-state.json`（version=1）：host 身份密钥、TLS 证书/SPKI 指纹、devices/bindings/pairings、hostBootCount；原子写（tmp+rename，0600 best-effort）。
  - LAN TLS 监听 `wss://<host>:<port>/mobile/v1`（自签 10 年证书，SAN 含 loopback+当前 LAN IP；SPKI 指纹用于 pin）+ `POST /mobile/v1/pair/claim`。
  - 配对：`available → claiming → claimed` 原子状态机，60s 码、同设备重试幂等、claimed 证书持久化、每 IP 5 次/分钟失败限速、跨设备复用拒绝。
  - 认证：challenge（hostBootId/nonce/hostProof/transport=lan）→ hello（nonce+hostId+deviceId+bindingId+authEpoch 的 Ed25519 签名）→ hello_ok（generation/host/binding/limits/caps）；
    同 binding 新连接 supersede 旧连接（4005）；每 host ≤8 连接；应用层 ping/pong、idle 75s、出站 2MiB/2000 帧背压。
  - 会话适配：`host/info`、`session/list|search|create|rename|fork|history|send|stop|subscribe|unsubscribe|projections`；
    持久事件原样转发（仅长叶子截断并置帧级 `truncated:true`）+ assistant start/chunk/end 原样转发；upstream seq 缺口发 `sub_end{resync-required}`。
  - `session/send` 幂等：按 `(sessionId, requestId)` 在途合并 + 内容哈希；60s「已接受」表拒绝同键不同内容（`session/request-id-conflict`），同内容重复返回 `duplicate:true`。
  - 审批/提问：插件内 loopback 官方 owner 客户端（`/connect?interactions=answer` + `/api/remote.mux` `$events` + `POST /api/$events/result`）；
    pending 按「每次发生」分配 `pendingId`，`eventId` 稳定、`clientId` 随连接代变化；
    审批以会话流中 `approval/asked`+`approval/decided` 为 durable 证据，把 `submitted` 升级为 `settled`；`cancel` 帧 3s 宽限后无证据才 `closed-unconfirmed`；
    `kind:'rejected'` 不映射为用户拒批；重复同值幂等、不同值 `interaction/conflict`。
  - 吊销：`POST /admin/revoke {bindingId|deviceId}` 原子置 `revokedAt`+`authEpoch++`；现有 WS 先 `binding/revoked` 再 4001 关闭；重连返回 `auth/binding-revoked`；其他设备不受影响。
  - 管理面：loopback-only `http://127.0.0.1:<adminPort>/admin`（info/pair-new/bindings/revoke/debug/health）；二维码/配对码由桌面端从此读取。
- 新增 `tools/bridge-probe`（假手机验收客户端 + 桌面等价 owner 客户端 + 场景编排 + 证据输出），可一条命令拉起/清理临时 DSH。
- 根 `package.json` 新增脚本 `probe:bridge`；新增依赖 `selfsigned@5.5.0`、`ws@8.22.0` 与 devDeps TypeScript/@types。

### 协议字段/错误码/状态机（新增或明确）

- 协议实现裁决写入 [protocol.md](../shared/protocol.md) §14：QR 的精确 URI 编码（显式 query 参数）、配对签名输入的规范化（UTF-8/LF/base64url、码用 `XXXX-XXXX` 形式）、
  P1 loopback 管理 API、C→S 256 KiB / S→C 1 MiB 的方向性、caps 语义（hello 请求子集 vs hello_ok 启用集）、
  pin 失败不走 4013、吊销帧序列、`hostBootId/generation` 语义、pending durable 证据与 `outcome` 单层形状、`bridge-restarted` 实际不可达、
  `session/send` 60s 已接受幂等表、`session/list` 投影裁剪、follow 激活冷会话等。
- 新增错误码实现（与协议 §4.3 一致）：`auth/pairing-*`、`session/request-id-conflict`、`interaction/*`、`transport/*` 等；
  `interaction/closed.outcome` 统一为 `{value: <DSH outcome 原值>}`。

### 文档同步（修正/补充了什么、依据）

- `docs/shared/protocol.md` 新增 §14（实现裁决与补充）：解决 §3.2.1 URI/签名规范化、§2.2 管理入口、§2.4/§3.3.2 caps 与帧上限、
  §3.6 pin 失败、§7.5 durable 证据/取消宽限/bridge-restarted、§5 列表裁剪等未定项；依据 = 本机 DSH 源码 + bridge-probe 实测。
- `docs/shared/implementation-facts.md` 新增 §J：`Agent.id===SessionId`、SessionSummary 无 title（投影 title）、approval displayReason 为对象、
  question callId 在 `wait.callId`、follow 激活冷会话、插件内 owner 客户端与重连/重投实测、持久审计事件可作结算证据（均标 ✅）。
- `docs/archive/design/security-v1-draft.md` 新增 §17：P1 已运行验证的安全性质 + 实现选择与残余限制（密钥落盘、admin 无鉴权、审计缺失、测试污染）。
- `docs/archive/design/feature-matrix.md` §9 增加 P1 实现状态（R1–R6 LAN 全部 ✅已运行验证，R7/R8 未做）。
- `README.md` 增加 P1 验收/变更/交接链接、P1 进度与 `pnpm probe:bridge` 快速验证。
- `docs/archive/reports/p0-probe-report.md` 未改（其范围声明仍然有效；P0 结论不因 P1 通过而升级）。

### 兼容 / 迁移

- 新增协议与插件，无旧数据/旧配置迁移；`bridge-state.json` 首次启动自动生成。
- 运行要求：Node ≥ 22.18（验证 24.18.0，依赖默认类型剥离；TS 只用可擦除语法）；DSH `0.2.1-rc.2`；Windows/Linux/macOS 的 Node 均可（已验证 Windows）。
- 重新生成 TLS 证书 = 旧手机 pin 失效，必须重新配对；换 LAN IP 不影响 pin 校验（SAN 不用于身份）。
- 测试副作用：bridge-probe 使用默认 DSH profile，会创建测试会话；后续版本用隔离 `DSH_HOME` 修正。

### 验证命令与实际结果

```powershell
npx tsc -p tsconfig.base.json --noEmit     # 通过（无输出）
pnpm probe:bridge                          # 退出码 0；7/7 场景 PASS
node tools/bridge-probe/bridge-probe.mjs --only basic,r6,r5  # 定向回归 PASS
```

- 最终完整运行：`2026-10-18T14:25:17Z`–`14:26:12Z`，basic/r1/r2/r3/r4/r5/r6 全 PASS；dsh/桥/管理端口清理确认（result.json cleanup 全 true）。
- 首次完整运行 `14:20:56Z`–`14:21:48Z` 亦 7/7 PASS；中间重复运行发现 session-list 超帧预算问题并修复（见 `f7625d4`）。
- 详细证据、逐场景实际输出与未验证项：[docs/archive/reports/p1-bridge-report.md](./reports/p1-bridge-report.md)、[handoff](./handoff/2026-10-18-p1-bridge-probe.md)。

---

## 2026-10-18 · 文档基线（历史补记，commit `f73f66c`）

- 范围：docs/protocol、docs/security、docs/implementation-facts、docs/native-mobile-remote-design、docs/feature-matrix、docs/p0-probe-report、README
- 行为变更：无代码；冻结 mobile/v1 规范、安全模型、DSH 0.2.1-rc.2 事实基准、P0 三分口径（source-verified / run-verified / pending）。
- 文档同步：按 DSH 源码修正 assistant revision/end.index/settlement、pending 身份/结算、prompt 幂等窗口、配对 claiming 中间态、CF DO/D1 权威划分、relay TLS 分支等。
- 兼容/迁移：无。验证：`git show f73f66c`；P0 探针结果为当时唯一运行证据。
