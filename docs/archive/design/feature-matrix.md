# DSH 手机端功能盘点与取舍表（Android 先行 · 方案 C）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 用途：给你做**功能取舍**用的决策清单。每项给出用户价值、成本、依赖、风险和建议档位。
> 你可以直接按 ID 回复"要做哪些 / 不要哪些"，不需要逐条看长文。
>
> 前提（已拍板）：**Android 先行、不做 iOS**；架构采用**方案 C：原生 App + 窄协议 Host 插件 + Gateway 中转**；
> **推送用小米 Mi Push**；**无账号体系**（一次性配对）；**多设备 = 多台电脑**。
> 事实基准见 [implementation-facts.md](../../shared/implementation-facts.md)；方案与阶段见
> [native-mobile-remote-design.md](./native-mobile-remote-design.md)（§7.1 阶段表 / §7.2 验收清单）；
> 协议与安全分别见 [protocol.md](../../shared/protocol.md)、[security.md](./security-v1-draft.md)。

## 0. 口径

- **不做人日/工期估算**；用「规模 S/M/L/XL」表示相对范围（S 小、M 中、L 大、XL 很大），仅用于横向比较。
- 依赖列只写"必须先有"的东西；风险列只写会显著改变实现方式的点。
- **P0–P4 是阶段档位，与设计文档 §7.1 的「阶段 0–4」一一对应**（不再混用旧的「P0 验证 / P1 MVP / P2 1.0」口径）：
  - **P0 协议事实验证（已完成、范围有限）**：`tools/protocol-probe`（Node 24 客户端）只固定官方 HTTP/WS 的
    一小片协议事实；V1–V3 仅作验证工具，**不是产品路线**。
  - **P1 Host 适配原型**：`mobile-protocol` 类型 + `dsh-mobile-bridge`（LAN TLS 监听、配对/设备证书、
    `ctx.sessionController` 适配、事件流、内部 loopback 官方 owner 客户端转发审批/提问、设备吊销）+
    `tools/bridge-probe`（假手机 Node 客户端）。**P1 的验收工具是 Node 测试客户端，不是 App。**
  - **P2 Android App LAN MVP**：Expo/RN，配对扫码、设备列表/切换基础、会话/流式/发消息/停止、审批/提问卡、
    断线恢复、凭据安全存储。
  - **P3 自托管 Gateway**：Node.js + SQLite（纯公网 IP，自签 + pin），host 接入码/配对/presence/帧转发/推送 provider；
    设备 session token、多电脑切换、吊销闭环、进程重启恢复。
  - **P4 增强**：搜索/fork、E2EE、托盘/自启、上架（附件 S14/S15 已于 2026-10-21 提前落地）。
- 每项「建议」列 = 该功能**第一次端到端可验收**的阶段：协议/桥接/鉴权/可靠性能力落 P1；
  App 内交互落 P2；外网、多电脑、推送落 P3；增强项落 P4。
- 推进方式：**P0（已完成）→ P1 → P2 → P3 → P4**；**完成 = 有可复现证据（测试记录/演示），不是代码写完**
  （对应设计 §7.2 的 R1–R8，见本文 §9）。

---

## 1. 先看结论：五档功能包

| 档位 | 包含 | 达到的效果 |
|---|---|---|
| **P0 协议事实验证** | V1–V3（仅验证） | 固定协议事实：官方 HTTP/WS 的一小片行为可被 Node 客户端消费；**不证明手机端/桥接可行** |
| **P1 Host 适配原型** | C1、C2、E1、E2、E4a、E5、E6（LAN）、E7（LAN）、E9（LAN）、N3、A6 + 验收 R1–R5 与 R6（LAN 部分） | bridge 窄协议 + 局域网 TLS + 设备证书；`bridge-probe` 跑通发消息/流式/断线恢复/审批提问竞争/吊销 |
| **P2 Android App LAN MVP** | P1 + C3、C5/C6（LAN 基础）、S1–S7、S29、A1、A5、G4 | 模拟器完成：扫码/手填配对 → 列表 → 流式 → 发送/停止 → 审批/提问 → 断网恢复；两台电脑数据不串；真机 ⏳ |
| **P3 Gateway + 多电脑 + 推送** | P2 + C4、C5/C6（Gateway）、C7、C8、C13、S8/S11/S12、**S6b/S30**、A2、A4、A8、N2、N4、E3、E4b、E6/E7（Gateway）、E8、E12、**E13**、G1 + 验收 R6（Gateway）、R7（Gateway）、R8-gw、**R9** | 4G 可用、**一次绑定免重扫**、多台电脑切换、**小米推送**审批、丢手机可吊销、网关重启后恢复；**会话按工作区分类/筛选 + 新会话默认进指定工作区** |
| **P4 增强** | C9–C12、C14、C15、S9/S10/S13、S16–S28、A3、A7、A9、N1、N5、N6、E10、E11、G2、G3、G5–G8 | 搜索/fork、通知动作、离线缓存、E2EE、电脑托盘、上架；**S14/S15 已提前到 2026-10-21 落地** |

> 已定：N2 = **小米 Mi Push**；C11 账号体系不做（远期）；多设备按电脑。
> 原 E4（设备级凭据）拆为 **E4a LAN 设备凭据（P1）/ E4b Gateway 设备凭据（P3）**，见 §7。

---

## 2. 验证包（P0，仅验证）

| ID | 功能 | 价值 | 成本 | 依赖 | 风险/限制 | 建议 |
|---|---|---|---|---|---|---|
| V1 | 薄协议客户端验证（Node 24）：v1 cookie + `POST /api` + `/api/remote.mux`，跑通 `session/list` / `follow` / `control` | 用最小代码确认官方协议可被原生端消费的**部分事实** | M | `tools/protocol-probe` | 只验证了 Node 客户端与空闲会话 snapshot；Android/Hermes、prompt、token 流未验证；抓 Set-Cookie 需禁止跟随 303 | P0（已完成，仅验证） |
| V2 | 扫码/手填 `dsh web` 打印的 `?token=` URL 获取 v1 cookie（30 天） | 免改 DSH 的临时"配对"（仅实验） | S | V1 | 官方 cookie 是 **owner 全权限**、无设备身份、不可逐设备吊销、authority 变了失效； **不能作为手机长期凭据** | P0（仅验证） |
| V3 | 最小交互验证：触发一次 `prompt`，观察 `assistant-stream` / `cancel` / `$events` waterfall | 验证运行中 token 流与审批帧的形态 | M | V1；需真实回合 | 本机尚未做；结论只能作为 P1 原型的输入，不能替代 P1 验收 | P0（可选补充） |

> **P0 修正**：P0 只固定协议事实，**不证明"手机能舒服地看/发/批"**。正式路线从 P1 开始：
> bridge 窄协议 `mobile/v1` + LAN 设备证书；旧 v1 cookie 直连只作对照实验，不进入产品。

---

## 3. 连接与设备

| ID | 功能 | 价值 | 成本 | 依赖 | 风险/限制 | 建议 |
|---|---|---|---|---|---|---|
| C1 | **bridge LAN 监听（TLS + 设备证书）** | 家庭/办公室主场景，零服务器成本 | M | E2、E4a、E6、E9 | 自签证书需在配对时固定指纹；仅同网段；**不把官方 Web API/owner cookie 暴露到 LAN** | P1 |
| C2 | 手填 LAN 地址 + 配对码配对 | 兜底/开发调试；P2 App 的配对入口之一 | S | C1、E4a | 用户需手动输入地址与一次性码；码限时限速、原子核销 | P1（bridge）/ P2（App UX） |
| C3 | 扫码配对（QR：host/port/hostId/证书指纹/pairCode） | 上手体验（对标扫码登录） | M | C2、E4a、E9；P3：C13、E4b | 二维码才能同时固定主机身份；码一次性/限时/限速；别把码/凭据放 URL/log | P2（LAN）/ P3（Gateway 辅助） |
| C4 | **Gateway 外网中转**（电脑 outbound WSS） | 4G/公司网可用，不开端口不配公网 IP | L | E3 | 运维成本、限流/防滥用；Gateway 只做帧转发；**一次绑定后免重扫**见 [p3-selfhost-gateway.md](./p3-selfhost-gateway.md) §1.3 R9 | P3 |
| C5 | 设备列表 + 在线状态（presence） | 多设备切换的基础 | M | C2；P3 加 C4、E3 | LAN 基础列表在 P2；Gateway presence 有心跳/TTL、断线误判 | P2（LAN）/ P3（Gateway） |
| C6 | 设备切换器（当前操控哪台电脑） | **核心体验**（对标 ChatGPT/HA 多服务器） | M | C5 | 每绑定独立凭据/缓存；切换恢复 = 重开 snapshot + page + assistant baseline（**无 lastSeq**），并清旧 assistant 流/pending 映射 | P2（切换基础）/ P3（多电脑） |
| C7 | 设备重命名/图标/排序 | 多设备可辨认 | S | C5 | — | P3 |
| C8 | 设备解绑/吊销（踢掉某台手机） | 安全底线（丢手机/分享） | M | E4a；P3 加 E4b、E3 | 授权版本权威 + 关闭存量 WS + 拒新连接 + 重连先同步；单 binding 与整机吊销分开；不能依赖凭据自然过期 | P1（LAN 撤销）/ P3（Gateway 闭环） |
| C9 | LAN ↔ 中转自动切换 | 回家自动走局域网，快且省流量 | M | C1、C4 | 探测/回退逻辑复杂 | P4 |
| C10 | 恢复码/短码配对 | 所有手机丢失时自救；不方便扫码时 | M | C3 | 需防爆破；服务端只存哈希 | P4 |
| C11 | 账号自动绑定（电脑/手机登同一账号自动出现） | 零摩擦（像 ChatGPT） | L | 自建账号服务/OAuth | **已定不做**（无账号）；仅远期可选 | **P4** |
| C12 | 多主机并行连接（后台同时连多台） | 切换更快、聚合提醒 | M | C6 | 费电、连接管理复杂；默认"只连当前一台"更稳 | P4 |
| C13 | Gateway 部署（自托管 Node.js + SQLite + systemd/容器） | 部署简单、无平台配额 | M | C4、E3 | 需一台公网服务器；纯 IP + 自签 pin；IP 变更需更新端点。**产物已落 `deploy/`**（systemd / Dockerfile / compose / runbook）；公网主机尚未按手册实装 ⏳ | P3 |
| C14 | 固定域名/TLS 反代指南（含 Nginx/Caddy 示例） | 公网稳定地址 | S | C4 | 证书/合规由用户负责 | P4 |
| C15 | 电脑端托盘/开机自启/守护（可选） | 电脑开机即在线 | M | — | 不必须；`dsh web` 手动跑也能用 | P4 |

---

## 4. 会话与对话（App 核心）

> P1 用 `tools/bridge-probe`（假手机 Node 客户端）验证会话/事件语义；下表 App 交互条目在 P2 落地。
> 映射关系见设计 §4.2（`session/list`/`session/subscribe`/`session/send`… → `ctx.sessionController`）。

| ID | 功能 | 价值 | 成本 | 依赖 | 风险/限制 | 建议 |
|---|---|---|---|---|---|---|
| S1 | 会话列表（未读、最近活跃、搜索入口） | 每天第一眼 | M | `sessionController.list`、事件增量 | 列表水位/重连对齐；不用缓存做权限判断 | P2 |
| S2 | 打开会话 + 历史分页（上滑加载） | 基础 | M | `session/subscribe`、`session/history`（throughSeq/beforeSeq） | 超长会话内存/渲染 | P2 |
| S3 | **实时流式输出**（assistant 文本/推理/工具调用增量） | 核心爽点 | L | `session/subscribe`（DSH `session/follow {assistantStream:true}`） | 持久 seq + assistant `attemptId/revision/index` + snapshot baseline 三态机；**revision 每帧 +1（跳号才是错）、`end.index`=chunk 总数、`frame.type` 为官方字段**；settlement 用 `surfaceOp/startedAfterSeq/turn/step` 关联，成功行保留到 step/end；RN 高频渲染性能 | P2 |
| S4 | 发消息（文本；queue / steer） | 核心 | S | `session/send` → `sessionController.prompt` | 客户端 `requestId` 幂等重试；**bridge 必须按 `(sessionId,requestId)` 合并在途调用并校验内容一致**（官方查重与异步入队之间有窗口）；忙态/队列语义 | P2 |
| S5 | 停止当前回合 | 核心 | S | `session/stop` → `sessionController.cancel` | 只取消当前回合，保留 pending inbox | P2 |
| S6 | 新建会话（默认工作区 + 可选工作区） | 手机上开新任务 | M | `session/create {workspaceId?}`；`workspace/list` | `create` 无幂等键，响应丢失**不自动重试**；`workspaceId` 与 `cwd` 互斥；归属创建后**不可变更**（官方无跨组 attach，`implementation-facts.md` §L1/L3） | ✅ P3 已实现（probe r9） |
| S6b | **默认工作区配置**（bridge 侧 `defaultWorkspacePath`，一键新建即落入该工作区） | 免去每次手选，手机产生的会话自动归类 | S | bridge 配置 + `workspaceController.create({path})`（天然幂等，§L6） | 目录不存在时**显式失败**不静默降级；DSH 的 `initializeDefault` 不能复用（首次使用语义 + 无公开读接口，§L5/L8） | ✅ P3 已实现（启动即解析 + r9） |
| S30 | **会话按工作区分类 + 筛选**（分组渲染、分组标题栏切换当前工作区、未分组兜底；归档三态筛选） | 会话一多就找不到人；这是 P2 后最痛的可用性缺口 | M | `workspace/list` → `ctx.workspaceRegistry.list()` 同步投影；`session/list` 附派生 `workspaceId` + `archived` 三态（§5.8.2） | 官方 list **不过滤归档/空白**（§L7），bridge 必须派生口径；**不隐藏 blank**（§11d）；归档动作、置顶、排序已实现（S12），未归属会话也能排序；不做跨组迁移 UI（§L1）；`workspace/list.sessionCount` 仍是默认 hide 口径，show/only 下由手机自行计数 | ✅ P3 分组/切换已实现；**2026-10-21** 补齐归档筛选与组织动作 |
| S31 | **审批中心按工作区分组**（pending 帧带派生 `workspaceId`） | 多工作区并行时先看哪个 | S | `PendingItem.workspaceId`（bridge 派生） | 与 S30 共用分组逻辑；无 workspace 能力时退化为单桶 | ✅ P3 已实现 |
| S32 | **外部作答结果回填**（桌面先答时手机也能看到结果，而非「结果未知」） | 多端并行审批的核心体验 | M | `session/history` 回读 `approval/decided` + `watchInternal` 主动 follow | 仍需 durable 证据；无证据时**必须**保持 `closed-unconfirmed`，不得猜测 | ✅ P3 已实现（§7.5） |
| S7 | 工具调用卡片（基础折叠） | 看懂 agent 在干什么 | M | 事件渲染 | 事件 `data` 是自由 JSON，需自建 schema/兜底 | P2 |
| S8 | 工具卡片详情：命令全文/diff/结果 | 审批和排错需要 | M | S7、bridge 从 `tool/call` 参数补齐 | 官方审批帧只有 toolName/reason/displayReason，diff 是 bridge enrichment。**bridge pending 已可带 `displayReason` / `commandText` / `diffText`**；App 详情 UI / 真机 ⏳ | P3 |
| S29 | **聊天事件 reducer / 展示契约**（原始事件 → 消息 DTO，覆盖 compaction/replace、工具配对、未知类型、超长截断） | 决定聊天 UI 正确性；bridge 不做 DTO | L | 协议 §6.2.1；真实会话对拍 | 不能用「seq 去重」代替 surface 语义；P2 前必须定稿并过用例 | P2 |
| S9 | 消息排队编辑 / steer（打断并引导） | 高级交互 | M | `session.queueUpdate`（P4）/ `prompt(mode:'steer')` | 交互复杂，容易做错；协议层 steer 在 P1 映射里已具备 | P4 |
| S10 | 模型切换 | 不同任务不同模型 | S | `models.catalog`/`models.select` | 模型列表可能长（搜索/分组） | P4 |
| S11 | todo/goal 进度展示 | 长任务可见性 | S | 事件/投影 | — | P3 |
| S12 | 会话重命名/归档/fork/**置顶/排序** | 管理多任务 | M | `session/rename`、`session/fork`、`session/archive|unarchive|pin|unpin|reorder`（§5.8.2/§5.8.4） | rename/fork/组织动词均无幂等键，响应丢失不自动重试；**顺序**只能落在桥接自持的 `manualOrders`（DSH registry 数组是 membership，桌面默认按 updatedAt 排序，不显示该顺序）；`session/not-grouped` 不再使用（未归属会话也可排序） | ✅ **2026-10-21 实现**：App 手柄菜单（置顶/重命名/分叉/归档）+ 长按拖拽排序三端联通；桥接 34 例 + App 33 例单测 |
| S13 | 消息搜索 | 找回历史 | M | `session/search` | 服务端索引可用性；非 P1 必需 | P4 |
| S14 | 图片发送（拍照/相册） | 截图/参考图 | M | `prompt` image(base64)；`mobile/v1` `attachment/*`（§5.10） | 压缩/流量；图片需模型支持 vision，否则映射 `session/attachment-invalid` | ✅ **2026-10-21 提前实现**：拍照/相册→JPEG 2048 压缩→分片上传→prompt image part；e2e image 准入通过 |
| S15 | 文件发送/附件（receipt/上传） | 传代码/文档 | L | 独立 HTTP 路由 + 附件 → **改为 WS 分片** + DSH `fileUploads` receipt | 分片、断点、大文件；不塞 `session/send` | ✅ **2026-10-21 提前实现**：`expo-document-picker` 选文件（真实显示名）→分片→bridge `fileUploads.uploadStream`→prompt file part；e2e 245 KiB 多分片 + 断点续传/幂等/作用域通过 |
| S16 | 图片/文件预览与下载 | 看 agent 产物 | M | `deliverables/presented` 事件 + `file/list|stat|read|read/abort`（§5.11） | 声明即能力（坐标寻址）；工作区外交付物需确认；无内容摘要→三重弱校验 | ✅ **2026-10-24 实现（交付物入口）**：聊天流交付物卡片（静默丢弃已移除）→ 坐标寻址 `file/stat`/`file/read` 窗口拉取 → LRU 缓存（256 MiB，离线可看）→ 文本类预览 + 二进制 `File.preview()` 交系统；bridge 16 例 + App 15 例单测。消息内附件的按需取字节仍为后续 |
| S17 | 语音输入 | 走路/躺着发指令 | M | Android STT | 权限、方言/隐私 | P4 |
| S18 | 消息复制/反馈/重试 | 日常小便利 | S | `messageFeedback` | — | P4 |
| S19 | 子 agent 查看 | 复杂任务排查 | M | `session/activity` / `session/activity/history` | external/异常记录仅显示状态；inactive 不代表成功 | ✅ 2026-10-21 已实现（仅会话页；只读历史/分页） |
| S20 | Job 列表 + kill | 管后台任务 | M | `session/activity` / `session/job/output` / `session/job/kill` | 严格会话归属；输出有保留窗口；停止需后续确认 | ✅ 2026-10-21 已实现（仅会话页；非消费输出/停止） |
| S21 | 文件浏览（只读） | 看产物/仓库 | M | `workspaceFiles/*` | 安全面（路径/大文件） | P4 |
| D1 | DSH 操作手机（只读工具） | 期望② | L | `device/*` 通道（§5.12）+ `device_fs_list/fs_read/media_recent/calendar_upcoming` | 自报≠授权（StoredDeviceGrant 真相）；结果 ≤180 KiB **raw**（两端共用 `DEVICE_TOOL_RESULT_MAX_BYTES`） | ✅ **2026-10-24 实现 + 验收缺陷修复**：注册改**编译后 raw JSON Schema**（原 author DSL 形态被宿主校验器拒绝、致 bridge 半启动）；pre-execute 适配 `(exec,next)`；bridge lib 已重建；bridge 227 例；真机验收待跑 |
| D2 | 手机文件读写分离 | 期望① | L | SAF 树授权 + `FilePolicyEngine` + `device_fs_write`（**默认关**，`deviceWriteEnabled`） | 只读=按**实得 flags** 裁 WRITE 位；写=DSH 审批 + **每次**本机确认 + WriteTicket 策略闸 | ✅ **2026-10-24 实现 + 验收缺陷修复**：Kotlin 改用 Expo58 `OnActivityResult`（原 API 在 58.0.22 不存在，该代码从未编译过）；`gradlew :dsh-mobile-native:compileReleaseKotlin` **BUILD SUCCESSFUL**；策略引擎 9 例 + 写执行器 + SAF；真机验收待跑 |
| D3 | 不依赖远端 DSH 的本机能力 | 期望③ | L | T0 确定性技能 + T2 DeepSeek 直连（T1 端侧模型待真机实测） | 订票=槽位→深链预填→支付留给用户；离线不假装；深链 scheme 白名单 | ✅ **2026-10-24 实现（T0+T2）+ 验收缺陷修复**：4 个离线技能 + 云端循环；`tool_calls` 保留模型 `id`/`type` 并按 OpenAI 形状出站；App 571 例；真机验收待跑 |
| S22 | 定时任务 schedule 管理 | 定时跑任务 | M | `schedule/*` | — | P4 |
| S23 | 命令/skills 触发（/命令、技能） | 高级用户 | M | `commands/*`、`skills/list` | 发现性与 UI | P4 |
| S24 | 会话分享/导出（markdown） | 交付/记录 | S | — | — | P4 |
| S25 | 终端（交互式 attach） | 手机应急 | L | `terminal/attach` 双向流 | 小屏体验差、风险高（DSH 可执行代码） | **P4（不建议）** |
| S26 | 设置/插件管理 | 桌面功能 | M | `settings/*`、`pluginManager/*` | 权限面过大，手机无必要 | **P4（不建议）** |
| S27 | DeepSeek 账号/余额 | 桌面已有 | S | `account/*` | 这不是 App 登录账号；loopback 回调手机做不了 | **P4（不建议）** |
| S28 | 多账号登录（多个 DSH 身份） | 团队/多身份 | L | 账号体系 | 首版单人多设备，没必要 | **P4（不建议）** |

---

## 5. 审批与人机交互

| ID | 功能 | 价值 | 成本 | 依赖 | 风险/限制 | 建议 |
|---|---|---|---|---|---|---|
| A1 | App 内审批卡片（同意/拒绝） | **核心卖点**：人不在电脑前也能放行 | M | bridge 内部 owner 客户端的 `$events` waterfall + `$events/result` | 必须活跃 WS；`cancel` 帧无原因，不能判「桌面已答」；答复先 `submitted`，有 durable 证据才 `settled`，否则 `closed-unconfirmed`；`kind:'rejected'` 是 listener 异常、不是用户拒批 | P2 |
| A2 | 审批推送（锁屏收到，**小米推送**） | 真正"随时批" | M | Gateway、N2（Mi Push） | 仅覆盖小米系设备；通知只提醒，点开进 App | P3 |
| A3 | 通知动作「同意/拒绝」直接处理 | 少点两层 | M | A2、通知 action | **Mi Push 通知按钮支持有限 → 降级**；后台完成 RPC 不可靠，失败需 fail-closed | P4 |
| A4 | 审批详情（命令全文/diff/风险说明） | 敢批的前提 | M | S8、bridge enrichment | 官方帧信息有限，需 bridge 补 | P3 |
| A5 | 提问回答（选项 + 自定义） | agent 卡住时救场 | M | `userQuestions` 投影；区分 **open / continued** | `open` 走当前 waterfall；`continued` 只能 `userQuestions.answer`（steer 新消息）；`answer()` 成功仅入队，需投影/`user-question-reply` 才确认；open→continued 是同一 pending 的阶段转换，不关闭重开；重开后从投影恢复 pending | P2 |
| A6 | **多端审批/提问仲裁（谁有资格答）** | 避免桌面+手机抢答 | M | E2（bridge 内部 owner 事件客户端） | 复用官方 `$events` first-result-wins/cancel，bridge 与桌面是同级 owner client（✅ P1 已运行验证，见 P1 报告）；**每次 pending 发生一个 ID，eventId 稳定、clientId 换代**；不用 callId 合并；取消只代表关闭，结果需 durable 证据 | P1 |
| A7 | 桌面在线时静默（不推手机） | 少打扰 | S | 桌面侧 presence 上报 | **当前没有现成的桌面在线 API**：需桌面 UI 插件上报，bridge 只能看到自己的连接；后置 | P4 |
| A8 | 通知去重/冷却/分类 | 不轰炸 | S | Gateway | 同一 pending 只推一次；遵守 Mi Push 配额 | P3 |
| A9 | 高风险审批要求生物识别 | 防误触/丢手机 | S | Android BiometricPrompt | 增加操作成本 | P4 |

---

## 6. 通知与后台

| ID | 功能 | 价值 | 成本 | 依赖 | 风险/限制 | 建议 |
|---|---|---|---|---|---|---|
| N1 | FCM 推送（非小米/海外设备，可选） | Android 通用推送 | M | Gateway、Google 服务 | 首版不做：国内无 GMS 收不到；留作后续扩展 | **P4** |
| N2 | **小米推送 Mi Push（首版选定）** | 小米系设备锁屏提醒 | L | 小米开放平台 AppID/AppKey/AppSecret + App 原生模块 + Gateway push provider | 只覆盖小米/Redmi/POCO；Expo Go 不支持；有配额/频次限制 | **P3（已定）** |
| N3 | 前台/后台自动重连 + 断线恢复（AppState/网络切换/在线恢复） | 打开就能用、不丢消息 | M | bridge 恢复语义（R1/R3） | follow **没有 lastSeq**：恢复 = 重开 follow 拿新 snapshot + history 补旧页 + assistant baseline；seq 跳号需重同步；assistant revision 正常每帧 +1，跳号/回退才重订阅；后台/退出后 pending 以 bridge/投影为准 | P1（协议/模拟）/ P2（App） |
| N4 | 通知设置（按类型开关/免打扰时段） | 控制打扰 | S | N2 | — | P3 |
| N5 | Android 前台服务常驻连接（"实时模式"开关） | 非小米设备/无推送时的替代 | M | — | 常驻通知、耗电、被 ROM 杀；只建议作为可选模式 | P4 |
| N6 | 静默推送唤醒 | 努力保持实时 | S | — | 不可靠，别依赖 | P4 |

> **已定：N2 小米推送为主通道**。接入要点：① 小米开放平台注册应用（包名+签名）拿 AppID/AppKey/AppSecret；
> ② App 内嵌 Mi Push SDK（Expo config plugin + dev build，**Expo Go 不可用**），注册得 `regId`；
> ③ `regId` 随配对/启动上报 Gateway（持久库存 device 记录，变化要更新）；④ Gateway 用 AppSecret 调小米服务端 API；
> ⑤ 去重/冷却/合并，遵守配额。非小米设备收不到通知——接受该限制，provider 接口预留 FCM/其它厂商（N1/N5 兜底）。

---

## 7. 安全与运维

| ID | 功能 | 价值 | 成本 | 依赖 | 风险/限制 | 建议 |
|---|---|---|---|---|---|---|
| E1 | 协议包（TS 类型 / codec / 版本协商 / 错误码） | 三端唯一协议真相源 | M | — | 版本不兼容策略要早定 | P1 |
| E2 | **Host 插件骨架**（`mobile/v1` 白名单 + `ctx.sessionController` 映射 + 事件适配 + 内部 loopback 官方 owner 客户端 + LAN TLS 监听/配对/设备库） | 方案 C 的核心 | L | `ctx.sessionController`、`$events`、`userQuestions`、`ctx.webServer` | DSH 内部 API 变化快；只依赖稳定缝；官方接口只在 loopback 使用；owner 客户端方案 ✅已运行验证（bridge-probe，见 P1 报告） | P1 |
| E3 | **Gateway 核心**（Node.js + SQLite：host 接入码、配对、presence、帧转发、推送路由；无账号） | 外网与多设备的地基 | L | — | **安全事实只在单库事务内提交（版本+吊销）**；gateway-managed LAN 使用授权租约；出流量 500GB/月、带宽 5Mbps（实测余量充足）；纯 IP 端点 | P3 |
| E4a | **LAN 设备凭据**（Ed25519 设备密钥 + 主机签名绑定证书；挑战-响应；authEpoch；可吊销） | P1 手机鉴权的底线 | M | E2、C1 | 不复用官方 owner cookie；私钥只存 Android Keystore；证书轮换需重新配对 | P1 |
| E4b | **Gateway 设备凭据**（session token + 设备签名续期 + 吊销） | 外网长期登录 + 可踢人 | L | E3 | 官方无此能力，必须自建且真吊销（授权版本 + 关闭存量 WS + 重连先同步）；token 短不等于存量连接失效 | P3 |
| E5 | 方法白名单/角色（operator 默认；插件侧强制） | 手机≠全权 owner | M | E2 | 本版本 DSH 只有 owner principal，bridge 必须自己拦 | P1 |
| E6 | TLS/WSS（证书校验） | 否则凭据/内容明文 | S | — | LAN 自签需指纹固定；Gateway 用正规证书 + WSS | P1（LAN）/ P3（Gateway） |
| E7 | 配对/登录限速防爆破 | 暴露面的底线 | S | E3 | LAN 配对与 Gateway 配对都要限速 + 原子核销 | P1（LAN）/ P3（Gateway） |
| E8 | 审计日志（设备操作/审批记录） | 事后追溯 | S | E2/E3 | 隐私边界；bridge 记录设备/方法/审批，Gateway 记录连接/吊销 | P3 |
| E9 | 证书固定（自签/自托管场景） | 防中间人 | S | E6 | 二维码携带证书指纹；换证流程要提示重配对 | P1（LAN 指纹固定）/ P3（Gateway 可选） |
| E10 | 端到端加密（帧级，Gateway 只见密文） | "中转不存内容"可验证 | L | Gateway 身份固定 + 认证握手 | **v1 Gateway 是可信中继、内容可读**；E2EE 需二维码包含 Gateway 公钥/指纹 + 认证握手与密钥确认，手填短码不足 | **P4** |
| E11 | 隐私政策/权限说明/安全提示 | 上架与信任 | S | — | 需说明中转保留策略、非 E2EE | P4 |
| E12 | Gateway 自托管管理凭据（admin token / host 接入码） | 防止陌生人注册 worker、管理设备 | M | E3 | 无账号体系的必要安全层；管理面只监听 loopback（`127.0.0.1:8444` + 强制 Bearer，fail-closed）；密钥在 dataDir 的 `admin.token` / `worker.credential`（0600），公网 8443 不提供 `/admin/*` | P3 |
| E13 | **网关 APK 上传/管理面**（loopback `/admin/updates*`：上传 → 校验 → 原子激活 + 激活账本 + 审计 + 撤回/删除；客户端 `tools/release/upload.mjs`） | 把「发布错误」挡在用户之前：顺序/一致性/版本/签名四类问题在字节成为「当前更新」前就被拒 | M | E3、E12；需离线签名流程（`tools/release/publish.mjs`） | **无账号体系的必要安全层**（同 E12）：只监听 loopback + 强制 Bearer，公网 8443 不提供；网关用**与 App 同一把 pin 公钥**做前置校验（**纵深防御，非信任锚**，服务器无任何私钥）；发布目录仍**公开可读**；`scp` 手工替换**绕过全部校验**；不支持断点续传；`allowDowngrade=1` **不是**回滚手段（Android 不允许低版本覆盖安装） | P3 |

---

## 8. 工程与体验

| ID | 功能 | 价值 | 成本 | 依赖 | 风险/限制 | 建议 |
|---|---|---|---|---|---|---|
| G1 | 桥接/e2e 测试（假手机 Node 客户端 ⇄ bridge ⇄ 真 DSH；P3 加 Gateway） | 防回归，R1–R8 的证据来源 | M | E1、E2；P3 加 E3 | `tools/bridge-probe` 先跑 P1；`packages/e2e` 从 P2 起；搭测试环境要投入 | P1（bridge-probe）/ P3（Gateway e2e） |
| G2 | 本地缓存/离线只读 | 地铁/弱网可看 | M | S1–S3 | 按 `(host, session, seq)` 建模；临时 token 流不缓存为持久事实 | P4 |
| G3 | 多语言（中/英） | 覆盖面 | S | — | — | P4 |
| G4 | 深色模式/字号/无障碍 | 夜间/长辈 | S | — | 新拟物阴影在低端机需降级（简化阴影开关） | P2 |
| G5 | 崩溃/性能监控 | 线上排障 | S | — | 可选自建/第三方 | P4 |
| G6 | 应用分发（内测 APK / 上架） | 装到手机 | M | — | 商店审核（远程控制类要说明定位）；内测 APK 可随 P2 构建，正式上架在 P4 | P4 |
| G7 | 桌面小组件（待审批数/最近会话） | 一眼可见 | M | — | — | P4 |
| G8 | EAS 热更新（JS 层） | 快速修 bug | S | — | 审核政策 | P4 |

---

## 9. 可靠性验收（对应设计 §7.2 的 8 条）

> 编号与设计文档 §7.2 完全一致；**P1 用 `tools/bridge-probe`（假手机 Node 客户端）验收**，
> 涉及真机/推送/Gateway 的项在后续阶段验收。**完成 = 有可复现证据，不得把待验证写成通过**；
> 半成品状态口径沿用 [p0-probe-report.md](../reports/p0-probe-report.md) 的三分表。

| ID | 验收项（设计 §7.2 简述） | 阶段与简要通过标准 |
|---|---|---|
| R1 | **断网恢复** | P1：输出中断网再恢复，临时文本与最终消息不重复、不丢最终内容（snapshot-first + history + assistant baseline；revision 每帧 +1、end.index 正确、settlement 关联正确） |
| R2 | **发送丢响应** | P1：重试有 `requestId` 与去重规则；并发同 requestId 只入队一次（bridge 在途合并）；内容不一致被拒 |
| R3 | **后台/进程退出** | P1（协议/模拟）：后台或进程退出后重开仍能处理**仍有效**的 pending，失效项能解释原因；P3（真机推送） |
| R4 | **审批竞争** | P1：桌面先答后手机卡及时失效；`cancel` 不判结果，有 durable 证据才 `settled`，否则 `closed-unconfirmed`；重复答复不二次执行 |
| R5 | **DSH 重启** | P1：旧交互句柄正确失效，界面能解释状态（`host-restarted`），不出现假按钮 |
| R6 | **吊销生效** | P1（LAN）：已连接手机被吊销后旧 WS/旧凭据不能继续操作；P3（Gateway）：单 binding 与整机吊销行为符合定义；gateway-managed LAN 租约到期关闭（`offline-lan` 标待同步） |
| R7 | **多电脑隔离** | P2（LAN 双电脑）/ P3（Gateway）：切换时凭据、缓存、流式状态、pending 不串 |
| R8 | **Gateway 重启/重连** | P3：Gateway 进程重启、uplink 重连后身份与路由正确恢复；pending 重投/取消不丢；单库事务提交、relay TLS（gateway pin）分支符合安全模型。**R8-gw 已在进程重启测试级落地**；App 真机 4G 未做 |

> 设计 §5.4 的 P2 门槛：P2 完成时至少 R1–R5、R7 在真机通过，R6 在 LAN 路径通过；
> R7 依赖 App 双机场景，不在 P1 验收范围；R8 与 R6 的 Gateway 语义在 P3 验证。

**P1 实现状态（2026-10-18，真实进程验证）**

> 验收工具：[`tools/bridge-probe`](../../../tools/bridge-probe/bridge-probe.mjs)（假手机 Node 客户端，真实 `dsh --profile web` + bridge 插件）。
> 报告：[docs/archive/reports/p1-bridge-report.md](../reports/p1-bridge-report.md)（含命令、实际输出摘要、未验证项）。

| 验收项 | 状态 | 说明 |
|---|---|---|
| R1 断网恢复 | ✅已运行验证（P1 wire 级） | 流式中断网→重连→新 snapshot：seq 连续、assistant revision/index/end.index 合规、最终消息不丢不重 |
| R2 发送丢响应 | ✅已运行验证 | 并发同 requestId 只入队一次；不同内容被拒（bridge 在途+60s 已接受幂等表） |
| R3 后台/进程退出 | ✅已运行验证（模拟） | 手机断开后 pending/list + 重投恢复；答复后 durable 证据才 settled |
| R4 审批竞争 | ✅已运行验证 | 桌面先答→durable settled；手机先答→桌面收 cancel、手机 settled；重复/冲突答复正确 |
| R5 DSH 重启 | ✅已运行验证 | TLS/设备身份持久、hostBootId 换代、旧 pendingId 失效、重连可用 |
| R6 吊销（LAN 部分） | ✅已运行验证 | active WS 4001 关闭、重连被拒、其他设备不受影响 |
| R7 多电脑隔离 | ✅已运行验证（host-e2e + Android 模拟器） | App 侧 switchHost A→B→A、凭据/binding/pending/assistant 路由隔离；模拟器双 bridge（共享 DSH_HOME，不断言 session 列表互斥）；真机真 Wi-Fi 拓扑 ⏳ |
| R8 Gateway 重启 | **R8-gw 进程重启测试级已落地**（SQLite 绑定/证书保留，uplink 自动重连 + `auth/sync`）；**App 真机 4G 未做** | P3a 通道；非真机外网验收 |

**P2 App 状态（2026-10-18，详见 [p2-report.md](../reports/p2-report.md)）**

> 实现：`apps/mobile`（Expo SDK 58）+ 纯 TS 协议客户端 + S29 reducer + 原生模块（pinned TLS/WSS + Keystore 包装 Ed25519）。
> 验证：mobile 单测 155/155；真实 dsh+bridge+AppClient e2e 10/10 PASS；Android 模拟器（API 36）basic/reconnect/revoke/
> dual-host/pin-negative 场景（真实 APK + 真实 bridge）；**真机 ⏳**（Doze/后台冻结/Wi-Fi/相机/卸载清除/release）。

| P2 功能 | 状态 | 说明 |
|---|---|---|
| C3 扫码配对（+ 手填兜底） | ✅逻辑/模拟器配对；⏳真机相机扫码 | QR 解析/校验单测；expo-camera 扫码 UI；手填要求 tlsFp+hostId |
| C5/C6 电脑列表/切换 | ✅ | host 分区凭据/缓存/pending/assistant；切换先断旧再连新 |
| S1/S2 会话列表 + 历史分页 | ✅ | 模拟器实测 session/list、snapshot、history beforeSeq |
| S3/S4/S5/S6/S7 流式/发送/停止/新建/工具卡 | ✅ | 模拟器 assistant 帧 64 帧 dense revision；queue/steer、同 requestId 重试、create 不自动重试 |
| S29 展示契约 | ✅ | 155 单测 + 4 个真实会话夹具（mid-attempt 重连/截断/工具/长文本）；compaction 仅 synthetic |
| A1/A5 审批/提问卡 | ✅ 协议/UI；⏳真机竞争场景 | P1 已验证真实审批；App 端 pending 状态机单测 |
| N3 重连恢复 | ✅ | host-e2e R1 + 模拟器 reconnect（disconnect→自动重连→§6.6→final 不重复） |
| G4 深色/字号/无障碍/简化阴影 | ✅ 代码 + 单测；⏳视觉走查 | 自研轻量导航（无 expo-router）；safe-area 临时方案 ⏳ |
| R1–R5（真机） | ✅ 模拟器 + host-e2e；⏳真机 | 真机 Doze/后台冻结等未验证 |
| R6 LAN（App 侧清凭据/停重连） | ✅ host-e2e + 模拟器 | 模拟器 revoke：binding/revoked→phase revoked |
| R7 LAN 双电脑 | ✅ host-e2e + 模拟器 | 真机真 Wi-Fi 拓扑 ⏳ |
| 安全（pin 负向/私钥安全存储/日志） | ✅ 模拟器 + Node lab | pin 负向：App TLS 层中止、bridge 0 binding；日志无敏感内容 |

第二轮独立验收（2026-10-18）修复后补充：提问 durable 结算与 open→continued 迁移（q1-open/q1-continued）、
并发配对原子性（pair-race/单元测试）、逐请求吊销/pending 撤销/`binding/revoked.authEpoch`（r6）、多设备广播与撤销（multi-device）；
probe 11 场景 + 19 单测作为回归基线。

其余 P1 范围（E1/E2/E4a/E5/E6/E7/E9 的 LAN 部分、C1、C2 的 bridge 侧、N3 协议/模拟、A6）均已实现并随报告给出证据；
P2 的 App 交互、扫码 UX、真机断网/双电脑仍待做。注意：P1 的 R1 是协议 wire 级验证，不等于手机 reducer/UI 正确（P2 用真实会话对拍 S29）。

---

## 10. 依赖关系（先做什么）

```
P0: V1 → V2（V3 可选；只固定协议事实）
P1: E1 → E2 → (C1 + E4a + E5 + E6/E9 + C2) → N3/R1/R2/R3 → A6/R4/R5
    → tools/bridge-probe 跑通发消息/流式/断网恢复/审批提问竞争；R6 的 LAN 部分随 C1/E4a
P2: S1 → S2 → S3 → S4/S5 → S6 → S7、A1、A5；C3 扫码配对、C5/C6 LAN 基础
    → 真机过 R1–R5、R7（两台电脑 LAN 隔离）
P3: E3 → E12/E13/E7/E4b → C4/C13（自托管 Node+SQLite）→ C5/C6（Gateway）/C7/C8 → N2 → A2/A4/A8、S8/S11/S12、G1
    → 验证 R6（Gateway）、R7（Gateway）、R8-gw、**R9 免重扫**
P4: 其余增强（C9–C12/C14/C15、S9/S10/S13–S28、A3/A7/A9、N1/N5/N6、E10/E11、G2/G3/G5–G8）
```

**关键路径**：
- E2（Host 插件/会话与事件适配）+ S3（流式状态机）决定"能不能用"；
- C1 + E4a + E9（LAN TLS/设备证书/指纹固定）决定"敢不敢在局域网用"；
- R1–R5 与 R6（LAN 部分）（断线恢复/幂等/pending/多端竞争/重启/吊销）决定"用起来是否可靠"；
- E3/E4b/E12/E13/C8（Gateway/凭据/吊销/更新发布面）决定"敢不敢上公网"；
- N2（小米推送）决定小米用户"收不收得到通知"。

---

## 11. 如果不想逐项选：默认勾选建议

**P1 最小闭环（推荐直接勾，`bridge-probe` 验收）**

```
C1 C2 E1 E2 E4a E5 E6 E7 E9 N3 A6
+ 验收 R1 R2 R3 R4 R5，以及 R6 的 LAN 部分
```

**P2 局域网 MVP 集**

```
上面的全部 +
C3 C5 C6（LAN 基础）
S1 S2 S3 S4 S5 S6 S7 A1 A5 G4
+ 真机 R1–R5、R7（LAN 双电脑）
```

**P3 "可以对外说可用" 1.0 集**

```
上面的全部 +
C4 C7 C8 C13
S8 S11 S12
A2 A4 A8
N2 N4
E3 E4b E8 E12 E13
G1
+ R6（Gateway）、R7（Gateway）、R8
（C5/C6 的 Gateway presence/切换随 C4/E3 补；E6/E7 的 Gateway 部分随 E3 补）
```

**P4 增强集**

```
C9 C10 C11 C12 C14 C15
S9 S10 S13–S28
A3 A7 A9
N1 N5 N6
E10 E11
G2 G3 G5 G6 G7 G8
```

> 按已定决策：N2=小米推送；A3 降级 P4；N1（FCM）不做；C11（账号）不做；
> A7 依赖桌面侧 presence 上报（当前无现成 API，后置）。

---

## 12. 决策状态与还需要你回复的

**已定**：方案 C（Host 插件 + Gateway）；Android 先行、iOS 暂缓；**推送以小米 Mi Push 为主、预留其它厂商
provider**；**无账号**（扫码/手填一次性配对，设备密钥 + 绑定证书）；**多设备 = 多台电脑切换**；
**P3 Gateway 自托管 Node.js + SQLite（纯公网 IP，自签 + pin）**；**可靠性/鉴权前移**；
**P1 先做 Host 适配原型，再展开完整 App 与 Gateway**；**按 P0→P4 顺序推进**；不做人日估算；
视觉风格采用 neumorphism（见 [mobile-ui-style.md](./mobile-ui-style.md)）。

**待你提供/确认**：

1. **功能取舍**：P1/P2/P3/P4 里要哪些？（按 ID 回复）
2. **服务器**：已定现有主机（Ubuntu 24.04，8443 端口，纯 IP，自签 + pin）；也可先用本地
   `wrangler dev` 开发、部署后补配置。
3. **小米开放平台配置**：应用包名 + 签名、AppID/AppKey/AppSecret（Mi Push 必需）。
4. **视觉确认**：先看 neumorphism 静态稿/组件预览，确认后固化 tokens。

> 回复形如："P1 全做；P2 全做；P3 要 C4/C7/C8/C13/A2/A4/A8/N2/N4/E3/E4b/E8/E12/G1，砍 S8/S11/S12；P4 暂缓"。
