# 独立 Bot 运行时与双轨权限模型架构设计

状态：**设计定稿（待实施）**。本文沉淀独立 Bot 运行时（`packages/bot-runtime`）与“工作台 + Bot”双轨权限模型的目标架构，尚未进入源码实现。当前已上线行为仍以[系统架构](../shared/architecture.md)、[公网平台协议](../shared/platform.md)、[业务协议](../shared/protocol.md)与[安全与权限模型](../shared/security.md)为准；实施完成后按[文档维护约定](../documentation.md)将有效契约合入正式规范。

- **日期**：2026-11-28
- **适用范围**：新增独立模块 `packages/bot-runtime`，以及 `packages/mobile-protocol`、`packages/gateway`、`apps/mobile` 的对接增量；`packages/dsh-mobile-bridge` 保持零改动。
- **关联文档**：[系统架构](../shared/architecture.md) · [公网平台与 mobile/v3](../shared/platform.md) · [安全与权限模型](../shared/security.md) · [业务与更新协议](../shared/protocol.md) · [App 视觉与交互规范](../app/ui-style.md) · [手机控制](../app/device-control.md)

---

## 0. 设计摘要（TL;DR）

1. **产品交互目标**：Cetus 同时承接两类心智——面向普通用户的 **Personal Agent / Bot（类 Grok Bot 极简对话、定时任务、隔离浏览器）** 与面向开发者的 **DSH 工程工作台（多主机、工作区树、Diff 审查、分叉、本地预览）**。App 首页由权限自然分流：仅获 Bot 授权的普通用户只见 Bots；同时获工作台授权的用户看到“顶部 Bots + 下方工作台”共存视图。
2. **核心解耦决策**：**Bot 与 DSH 彻底解耦**。DSH + Bridge 继续专注做工程工作台，不承载多用户 Bot 逻辑，也不破坏现有 `exclusive` 固定 owner 域的安全铁律；Bot 由独立的 Node.js + TypeScript 服务 `packages/bot-runtime` 托管，可单独部署在服务器/Docker，也可与 DSH 在同一台物理机上并排独立运行。
3. **三轨正交权限模型**：Gateway 统一管账号、已审核手机与授权画布，往下拆成三条互不隐含的轨道——① DSH 工作台权限（现有 `Membership + PhoneGrant` 不变）；② Bot 使用权限（新增 `BotGrant(nodeId, botId, accountId, role, grantEpoch)`）；③ 手机本机权限（现有 `ControlService` 不变）。
4. **安全基线（能力包而非任意脚本）**：`bot-runtime` 默认**硬性禁用任意 Shell / 脚本执行**，按能力包组装白名单工具（首批：`Core` 基础对话/白名单模型/隔离记忆/配额定时任务 + `Search` 信息检索 + `Browser` 隔离浏览器；后期扩展 `Media / OpenFilm` 白名单剪辑工具与断网渲染沙箱）。多用户共享同一 Bot 定义时，底层严格按 `(botId, accountId)` 隔离会话、记忆、目录、浏览器 Profile 与定时任务。
5. **引擎选型与可替换边界**：选用 **Mastra（Apache-2.0）** 作为 `packages/bot-runtime` 的默认执行内核（复用其多用户 `resourceId × threadId` 记忆、MCP Client、`requireApproval`/`suspend` 审批与 `schedules` 调度），同时通过一层薄的内部 `BotEngine` 接口隔离框架依赖，并由外层自持 Gateway 鉴权、SQLite 幂等/配额账本与退权自动停摆围栏。

---

## 1. 背景与解耦动机

### 1.1 两种交互范式的边界

当前 Cetus App（见[视觉规范](../app/ui-style.md)）以 `电脑（Host） → 工作区（Workspace） → 会话（Session）` 为主轴，对多机、多仓库并行开发的重度用户高效且边界清晰；但对非技术普通用户而言，发第一句话前需要跨过电脑选择、工作区选择、模型/预设/权限配置等工程决策，且[本机助手](../../apps/mobile/src/screens/LocalAssistantScreen.tsx)藏在侧栏，体验割裂。

对照 Personal Agent（如 Grok Bot）及双形态共存工具（如 Orca）的实践，两类任务本质上对应不同的上下文锚点：

| 维度 | Bot（Personal Agent 范式） | DSH 工作台（工程控制台范式） |
| --- | --- | --- |
| **上下文锚点** | 具名角色、持续主聊天、长期记忆、定时例程 | 真实代码目录、Git 分支/工作区、多并发工程会话 |
| **典型任务** | 信息检索、网页浏览与信息整理、定时汇报、后期素材剪辑、手机本地事务 | 写代码、审回合/工作区 Diff、分叉试验、本地网页预览与截屏反馈 |
| **面向人群** | 普通用户 & 开发者日常碎片委派 | 开发者 / 运维 / 宿主机固定 Owner |
| **主机依赖** | 7×24 常驻节点（服务器/容器/常开机），弱化机器拓扑 | 直连用户真实电脑，强显式展示电脑与目录边界 |

### 1.2 为什么将 Bot 与 DSH 解耦

如果把面向普通用户的托管 Bot 塞进现有的 DSH + Bridge：
- 现有 `exclusive`（固定 owner）实例绑定了唯一 `fixedOwnerDomainId` 与单一 `exclusiveOwnerAccountId`（见[平台协议](../shared/platform.md#mobilev3-握手与固定-owner)与 [platform-admission.ts](../../packages/dsh-mobile-bridge/src/platform-admission.ts)），不得混入其他账号的主体授权；
- DSH 并非面向多租户 Bot 设计（无原生 Bot 实体与隔离记忆，`selectModel` 在 DSH `0.2.2-rc.4` 会顺带改写宿主全局新会话默认模型，见[协议 §5.1](../shared/protocol.md#51-方法总表按实际能力协商的业务白名单)）；
- 在跑着个人代码仓库、SSH 密钥与管理员浏览器的真实开发机上向第三方普通用户暴露代理执行面，横向隔离与安全审计成本过高。

将 Bot 独立为 `packages/bot-runtime` 后：
- **DSH 与 Bridge 零污染**：保持现有工程能力、协议与安全不变量原封不动；
- **物理与进程级隔离**：普通用户使用的 Bot 可直接部署在独立服务器或容器，完全不触碰开发机环境；
- **免 Tailnet 门槛**：服务器托管的 Bot 节点可经公网 HTTPS/WSS 接入，普通用户无需等待内嵌 Tailnet 与个人电脑在线即可对话。

---

## 2. 逻辑实例与物理部署模型

在逻辑服务与权限层面，**DSH 实例**与 **Bot 节点**各自独立；在物理机器层面，两者可按需单独部署或同机并排运行：

- **DSH 实例（`hostId`）**：对应一个 `DSH + dsh-mobile-bridge` 工作台进程，维持现有 `exclusive` / `shared` 两种模式；未配置任何 Bot，也不承担 Bot 调度开销。
- **Bot 节点（`nodeId`）**：对应一个独立的 `packages/bot-runtime` 进程。**单个 Bot 节点可同时托管 1..N 个不同职责的 Bot 定义**（如检索 Bot、隔离浏览器 Bot、后期剪辑 Bot），并在内部按 `(botId, accountId)` 为每位授权用户劈出隔离运行上下文。
- **手机本机 Bot（`local:assistant`）**：继续运行在 Android App 本地（见[手机控制](../app/device-control.md)），不依赖任何远端实例授权，在首页与远端 Bots 统一展示。

典型部署组合：

| 物理节点 | 部署内容 | 典型用途 |
| --- | --- | --- |
| 开发者主力机 | 仅 `DSH + Bridge`（`exclusive`） | 纯个人工程工作台，零 Bot 负担 |
| 云服务器 / Docker 主机 | 仅 `bot-runtime` | 7×24 在线，统一服务多名普通用户的类型 C Bot |
| 家庭常驻机（如 Mac mini） | `DSH + Bridge` 与 `bot-runtime` 同机并排（独立数据目录/容器） | Owner 独享开发工作台 + 独立沙箱向家人提供受控 Bot，互不串权 |

---

## 3. 三轨正交权限模型（User × Bot × DSH Instance）

Gateway 继续作为唯一的公网账号与设备审核控制面，往下派生三条互不隐含的授权轨道：

```text
                       ┌──────────────────────┐
                       │     User (Account)   │
                       │  + 已审核手机 (Phone) │
                       └──────────┬───────────┘
                                  │
       ┌──────────────────────────┼──────────────────────────┐
       │ 轨道 1：工作台权限（不变）  │ 轨道 2：Bot 权限（新增）   │ 轨道 3：手机本机（不变）
       │ Membership + PhoneGrant  │ BotGrant (nodeId, botId) │ Android ControlService
       ▼                          ▼                          ▼
┌────────────────┐       ┌──────────────────────┐    ┌─────────────────┐
│ DSH 实例       │       │ Bot 节点 (nodeId)     │    │ 手机本机 Bot     │
│ (hostId)       │       │ ├── Bot A (检索)      │    │ (local:assistant)│
│ exclusive /    │       │ ├── Bot B (隔离浏览)   │    │ 仅操作手机本机   │
│ shared         │       │ └── Bot C (后期剪辑)   │    │ 授权资源         │
│ └── 工作区树    │       │       ↓ 按用户物理隔离 │    └─────────────────┘
│ └── 会话 ACL   │       │  (botId, accountId)   │
└────────────────┘       │  独享记忆/会话/浏览器  │
                         │  Profile/定时任务配额  │
                         └──────────────────────┘
```

### 3.1 角色与体验分流矩阵

| 用户权限组合 | Gateway 授权连线 | App 首页表现 | 权限边界 |
| --- | --- | --- | --- |
| **普通用户（仅 Bot）** | 仅授 `BotGrant(nodeId, botId)`，无任何 DSH `Membership` | **纯 Bot 界面**：仅展示「手机本机 Bot + 获授权的远端 Bots」，完全隐藏电脑栏与工作台 | 仅可在授权 Bot 内对话、切换允许清单内的模型、新建/管理个人定时任务、使用该 Bot 勾选的能力包；零脚本权、无工作台入口 |
| **纯工作台用户** | 仅授 DSH `Membership + PhoneGrant` | 保留完整 DSH 工作台（本机助手保留轻入口） | 与现有 Cetus 行为完全一致 |
| **双形态用户** | 同时持有 DSH 授权与 `BotGrant` | **顶部 Bots + 下方工作台共存** | 碎片问答、定时巡检与网页浏览走顶部 Bots；代码开发与 Diff 审查走下方工作台；两边授权与撤销完全独立 |

### 3.2 多用户强隔离与撤销不变量

1. **按 `(botId, accountId)` 实例化隔离**：
   - 管理员定义 1 个 Bot 模板/实例并授权给多位普通用户时，每位使用者在 `bot-runtime` 内部拥有**严格独立的会话历史、记忆作用域（`resourceId = "${botId}:${accountId}"`）、用户沙箱目录（`bots/<botId>/users/<accountId>/`）、独立浏览器 `userDataDir` 与定时任务归属**；
   - 严禁多人共用一条聊天会话、严禁多人共享同一可写记忆文件（防止数据泄露与跨用户间接提示词注入）、严禁把管理员个人私密 MCP/OAuth 凭据共享给多用户 Bot（防止困惑代理人越权）。
2. **细粒度授权与立即退权**：
   - `BotGrant` 维护独立 `grantEpoch` 与 `role`（`manager | user`）；
   - Gateway 撤销单个 `(nodeId, botId, accountId)` 授权、停用账号或停用手机登记时，推进对应 epoch 并同步至 `bot-runtime`：
     - 立即拒绝新请求并围栏/断开该用户的在途流式响应与待发布内容；
     - **自动暂停/终止该用户在该 Bot 名下的全部活跃定时任务**（防止退权后后台定时任务继续执行并消耗模型额度）；
     - 同步退役该 Bot 的推送投递与 App 本地加密缓存；
     - 单只 Bot 撤销不影响该用户其他 Bot 或 DSH 工作台权限。
3. **本机手机控制严守边界**：
   - 远端 `bot-runtime` **一律禁止**反向调用用户 Android 手机控制能力；手机自动化继续仅由本机助手在 [ControlService](../../apps/mobile/src/device/control-service.ts) 的系统权限与资源级授权下执行。

---

## 4. Bot 能力包与宿主机安全边界

为避免“非黑即白的脚本开关”，每个 Bot 的可执行边界由节点管理员以**能力包（Capability Packs）**静态声明，对普通使用者只读锁死，不可在客户端提权。

### 4.1 能力包定义

| 能力包 | 覆盖能力 | 开放范围 | 强制护栏 |
| --- | --- | --- | --- |
| `core`（默认） | 主聊天对话、允许清单内模型切换、个人隔离记忆、个人定时任务、附件与交付物 | 所有 Bot 默认开启 | 按 `(botId, accountId)` 隔离会话与记忆；校验 `allowedModels` 白名单；校验任务数与最短周期配额；退权自动停摆 |
| `search` | 联网检索、管理员指定的只读知识库 / 公共只读 MCP | 首批可选 | 仅只读工具；限制返回字节与单次超时 |
| `browser` | 隔离浏览器网页浏览、信息提取、受控交互 | 首批可选 | 见 §4.2 五道浏览器护栏 |
| `media-openfilm` | 只读素材引用（可对接只读 NAS 目录）+ 用户专属项目目录编辑 + 白名单 `openfilm` / `ffmpeg` 工具 | 后期可选 | 无 Shell 拼接（全部经固定参数 `execFile`）；渲染期 Chromium 断外网并锁目录；节点级渲染并发队列、单视频时长与磁盘配额上限 |
| `host-script`（宿主机任意脚本 / Shell） | 任意命令行、宿主机目录读写、Git / DevPreview | **在 `bot-runtime` 内硬性禁用** | 仅归属 DSH 工作台，走现有 `exclusive` / `shared` 协议与高低风险审批模型 |

> **关于后期接入 OpenFilm / 剪素材**：不需要为剪素材开放任意 Shell/Python 脚本能力。素材剪辑和 OpenFilm（`film.html` + `openfilm look` / `openfilm render`）所需动作完全可枚举，应封装为强 Schema 的白名单工具，底层采用与 [workspace-review.ts](../../packages/dsh-mobile-bridge/src/workspace-review.ts) 相同的无 Shell `execFile` 与路径 containment 校验；针对 OpenFilm 渲染阶段会执行 AI 生成 JS 的特性，渲染用 Headless Chromium 必须**彻底禁外网与内网访问**并限定项目目录读写，必要时将该渲染 Worker 放进无网络 Docker 容器。

### 4.2 隔离浏览器五道硬护栏（`browser` 能力包）

在禁用任意脚本的前提下，浏览器控制是首批最高风险面，必须同时落实以下约束：

1. **Profile 物理隔离**：按 `(botId, accountId)` 分配独立干净的 `userDataDir`，绝不借用宿主机个人浏览器或其他用户的 Cookie/密码；空闲超时后自动关闭并回收内存。
2. **协议与出网 SSRF 围栏**：仅放行 `http:` / `https:`，硬禁 `file:`、`chrome:`、`data:`、`javascript:`；解析目标域名全部 A/AAAA 记录后拒绝 `127.0.0.1`、`::1`、RFC1918 私网、Link-Local、CGNAT 与 Tailnet `100.64.0.0/10`（沿用 [platform-webhook-net.ts](../../packages/gateway/src/platform-webhook-net.ts) 的防 SSRF 与防 DNS 重绑定原则）。
3. **并发与下载限额**：限制单节点最大并发浏览器上下文数（如 2–4 个，防内存打爆）、单步导航超时；下载文件强制写入当前用户沙箱目录并限制单文件及总配额。
4. **敏感动作审批分流**：
   - **业务意图确认**（如表单提交、外部发信、高成本操作）经工具审批拦截，在 App 会话内弹出确认卡片由当前使用者确认；
   - **宿主机越界动作**一律在 `bot-runtime` 层 fail-closed 直接拒绝，绝不向普通用户弹出宿主机权限审批。
5. **人工接管预留（V1.1 演进）**：后续支持登录/MFA 场景时，参考独立浏览器接管模式——在 App 展示实时受控画面，进入敏感步骤时由用户点击“接管”，接管期间停止向模型输送 DOM 与截图，完成后交还 Bot。

### 4.3 模型切换与定时任务的三道护栏

1. **模型白名单（`allowedModels`）**：每个 Bot 定义允许使用的 `(provider, model, reasoningEffort?)` 列表，用户只能在白名单内切换个人偏好，防止调用高价模型导致账单失控；用户模型偏好保存在 `bot-runtime` 本地账本的 `(botId, accountId)` 记录中，互不串扰。
2. **定时任务归属与配额**：允许用户在 Bot 内像 Grok Bot 一样通过对话或面板新建、修改、暂停、删除定时任务，但 `bot-runtime` 强制校验：① 任务仅绑定当前 `(botId, accountId)`；② 单用户单 Bot 活跃任务数上限（如默认 5 条）；③ 最短触发周期下限（如默认 ≥ 30 分钟）与单次运行超时。
3. **退权联动停摆**：一旦 Gateway 通知账号停用或 `BotGrant` 撤销，`bot-runtime` 立即暂停/移除该用户在对应 Bot 下的全部活跃计划。

---

## 5. 引擎选型与 `packages/bot-runtime` 模块架构

### 5.1 内核选型结论

在保持全栈 **Node.js 24 + TypeScript + SQLite** 且规避 AGPL-3.0 许可证传染的前提下，重点评估了两类开源路线：

- **成品个人 Bot 平台（如 OpenClaw / PiBot / Hermes Agent）**：原生偏单主人控制面，与 Cetus 现有 Gateway（多账号/设备审核/推送）重叠度高，或存在 AGPL-3.0 许可/Python 跨栈问题；其中 PiBot 的 Always-on 定时交接、隔离浏览器人工接管与自学习思路值得架构借鉴，但不直接基于其源码开发。
- **底层持久化原语（`@earendil-works/pi-durable`，MIT）**：原生 `node:sqlite` 事务级断点续跑与 `replay: "safe"` 语义极为严谨，但上游仍标为 Experimental，需自行补齐大量上层基础设施（记忆、定时调度、MCP 编排、溢出恢复补丁），在团队同时维护 App / Bridge / Gateway 时研发负担过重。
- **应用层全栈 TS 框架（`Mastra`，Apache-2.0）——选定方案**：结合对 Mastra 源码（`1.86.x` 基线）的核实，核心包已原生覆盖大部分 Always-on Bot 刚需：
  - `@mastra/core/agent/durable`：原生 `Agent.durable.executionEngine` / `createDurableAgent`，提供可恢复流、崩溃恢复（`recoverActiveRuns()`）与优雅停机时的 `interrupted` 状态；
  - `@mastra/memory`：原生按 `resourceId × threadId` 隔离的历史、Working Memory、Observational Memory 与语义检索，并提供 `asUserTurn` 转义防多用户消息标签伪造；
  - `@mastra/core/schedules`：基于 `croner` 的持久定时任务 CRUD 与 Agent 调度能力；
  - `@mastra/core/browser`：`MastraBrowser`、`ThreadManager` 与 `ScreencastStream`（为后续 V1.1 实时画面与敏感步骤人工接管提供现成基础）；
  - `@mastra/mcp` 与 `@mastra/libsql`：标准 MCP Client 与单文件本地 SQLite 存储（后续可平滑迁远程库）。

为规避框架小版本演进耦合与安全默认过宽的风险，落实**四条 Cetus 工程纪律**：
1. **鉴权与边界不交给框架**：所有请求先经外层 `admission.ts` 校验签名租约与 `botGrantEpoch`，由外层硬注入 `resourceId = "${botId}:${accountId}"`、经 `asUserTurn` 包装可信发送者、过滤模型白名单与能力包工具集；
2. **幂等、配额与退权围栏自持 SQLite 账本**：外层维护独立账本记录 `requestId` 幂等去重、单 Bot 串行锁、任务配额与退权停摆，不依赖框架内存状态；
3. **通过薄 `BotEngine` 接口隔离 Mastra**：Gateway、协议与 App 永远只认自有契约，未来如切换内核仅替换 `engine/` 实现层；
4. **精确锁版本并与参考仓对齐**：`packages/bot-runtime` 精确锁定正式稳定版（不跟 `-alpha` 预发布，且避免使用 `^` 自动跨 minor），仓库外只读参考源码（见[本机工具链](../shared/local-toolchain.md#仓库外参考源码只读)）同步切至同一 release tag。

#### 已定板的初始依赖基线

| 包名 | 锁定版本 | 说明 |
| --- | --- | --- |
| `@mastra/core` | `1.86.0` | 当前最新正式稳定版；含原生 Durable Agent、Schedules、Browser 基础与精简发布包 |
| `@mastra/memory` | `1.41.3` | 配套稳定版；含 `asUserTurn` 安全转义与 prompt cache 修复 |
| `@mastra/mcp` | `2.11.0` | 配套稳定版；精简 38 MB 安装体积，peer 要求 `zod ^4.2.0` |
| `@mastra/libsql` | `1.32.0` | 配套稳定版；peer 明确要求 `@mastra/core >= 1.86.0`，含 step guard 与 takeover 支持 |
| `zod` | `^4.2.0` | 满足 `@mastra/core` 与 `@mastra/mcp` 的共同 peer 约束 |
| `playwright-core` | `1.65.1` | 严格匹配本机共享工具链预装的 Chromium Headless Shell rev 1255 |

升级跟踪：`packages/bot-runtime` 初期精确锁定上述正式版（不跟 `-alpha`）；待 `@mastra/core@1.87.0` 正式版发布后整组评估升级（重点关注 OpenAI Responses 中止恢复 `#31368`、Durable 快照附件引用化 `#31405`、审批挂起 24h TTL 对齐 `#31184` 与 `@mastra/mcp` 4xx 重连修复 `#31766`），届时通过 `BotEngine` 隔离层消化差异。

### 5.2 `packages/bot-runtime` 目录规划

```text
packages/bot-runtime/
├── package.json                 # @dsh-mobile/bot-runtime（独立版本、构建与测试）
├── src/
│   ├── index.ts                 # 进程入口、配置校验与优雅停机
│   ├── config.ts                # Bot 模板清单、本地模型凭据读取、能力包与默认配额
│   ├── platform-sync.ts         # 对接 Gateway：节点登记、上报 Bot 目录、轮询退权与策略
│   ├── admission.ts             # 校验 BotLease、accountId、botGrantEpoch 与在途围栏
│   ├── ledger.ts                # 自持 SQLite：requestId 幂等、用户模型偏好、任务配额、审计
│   ├── engine/
│   │   ├── types.ts             # 内部抽象接口 BotEngine 与 BotActorScope
│   │   └── mastra-engine.ts     # Mastra 封装：LibSQLStore / Memory / Stream / Approval / Schedules
│   ├── capabilities/
│   │   ├── registry.ts          # 按能力包动态装配白名单工具（硬禁 Shell/任意脚本）
│   │   ├── search.ts            # 联网搜索与只读知识库 MCP
│   │   ├── browser.ts           # 隔离 Playwright 管理器（Profile 隔离 + SSRF 拦截 + 并发上限）
│   │   └── sandbox-fs.ts        # 用户沙箱目录 bots/<botId>/users/<accountId>/（含防逃逸校验）
│   ├── transport.ts             # `/bot/v1` WSS 对话流与附件/交付物安全端点
│   └── notifications.ts         # 回合终态/待确认/定时触发 → 调 Gateway 推送（零正文泄露）
└── test/
    ├── admission.test.mjs       # 越权、模型白名单、退权在途围栏回归
    ├── ledger.test.mjs          # 幂等去重、任务配额、退权自动停摆回归
    └── browser-policy.test.mjs  # Profile 隔离与内网/Tailnet/本地协议拦截回归
```

### 5.3 核心内部接口（`src/engine/types.ts`）

```ts
export type BotCapabilityPack = "core" | "search" | "browser" | "media-openfilm";

export interface BotActorScope {
  readonly nodeId: string;
  readonly botId: string;
  readonly accountId: string;
  readonly botGrantEpoch: number;
  readonly allowedModels: readonly string[];
  readonly capabilityPacks: readonly BotCapabilityPack[];
  readonly quotas: {
    readonly maxActiveSchedules: number;
    readonly minScheduleIntervalSec: number;
    readonly maxBrowserMinutesPerTurn: number;
  };
}

export interface BotEngine {
  sendTurnStream(input: {
    scope: BotActorScope;
    requestId: string;
    text: string;
    attachments?: readonly BotAttachmentRef[];
    modelOverride?: string;
    signal: AbortSignal;
  }): AsyncIterable<BotStreamEvent>;

  cancelTurn(scope: BotActorScope, turnId: string): Promise<void>;
  respondConfirmation(
    scope: BotActorScope,
    confirmId: string,
    decision: BotConfirmDecision,
  ): Promise<void>;
  listHistory(
    scope: BotActorScope,
    cursor?: string,
    limit?: number,
  ): Promise<BotHistoryPage>;

  listSchedules(scope: BotActorScope): Promise<readonly BotSchedule[]>;
  createSchedule(scope: BotActorScope, spec: BotScheduleInput): Promise<BotSchedule>;
  updateSchedule(
    scope: BotActorScope,
    scheduleId: string,
    patch: BotSchedulePatch,
  ): Promise<BotSchedule>;
  pauseSchedule(scope: BotActorScope, scheduleId: string): Promise<void>;
  deleteSchedule(scope: BotActorScope, scheduleId: string): Promise<void>;

  suspendAllForUser(botId: string, accountId: string): Promise<void>;
}
```

---

## 6. 跨模块最小对接设计

### 6.1 `packages/mobile-protocol`
- 新增 `src/bot.ts`：定义 `BotDescriptor`、`BotCapabilityPack`、`BotGrant`、`BotLease`、`BotBinding` 及 `/bot/v1` 线协议帧（流式文本、工具进度、确认卡片、交付物坐标、定时任务增删改查与 `bot/access/revoked` 退役帧）。
- 延续既有协议原则：未知、未完成、取消、失败与成功分别表达；已派发但结果未知的请求不静默重放。

### 6.2 `packages/gateway`
- **新增独立 Schema（不破坏现有 DSH 外键约束）**：对齐 [platform-control-schema.ts](../../packages/gateway/src/platform-control-schema.ts) 的 `RESOURCE_SCHEMA` 与 [platform-resources.ts](../../packages/gateway/src/platform-resources.ts) / [platform-nas.ts](../../packages/gateway/src/platform-nas.ts) 范式，新增三张独立表：
  - `platform_bot_nodes`：登记并审核 `bot-runtime` 节点公钥、接入端点与在线心跳；
  - `platform_bot_registrations`：保存节点上报的脱敏 Bot 元数据（`node_id, bot_id, display_name, description, avatar, capabilities_json, status, report_revision, reported_at`），**不存储模型 API Key、系统提示词原文、聊天正文或本地路径**；
  - `platform_bot_grants`：保存 `(node_id, bot_id, account_id, role, status, grant_epoch)`，独立于 `platform_control_members`（支持仅授 Bot 而不授 DSH 工作台权限）。
- **新增控制面接口**：
  - 节点侧：`POST /api/v1/bot-nodes/{register,report,poll,ack}`（使用节点持钥证明）；
  - App 侧：`GET /api/v1/app/bots`（带在线态一次性返回当前账号全部获授权远端 Bot）、`POST /api/v1/bot-connect`（持设备钥证明核对账号、已审核手机与 `BotGrant`，原子签发短期 `BotLease` + `BotBinding`）。
- **管理台与推送**：
  - 在管理台「账号关系画布」增加平级的「Bot 节点 / Bot」连线授权；
  - 复用现有独立推送（FCM / 账号级 Webhook），继续严守[零正文泄露边界](../shared/security.md#通知与后台操作边界)（仅推 Bot 名称、事件类型与时间，绝不发送聊天正文、提示词或工具详情）。

### 6.3 `apps/mobile`
- **首页双形态融合**：改造 [PlatformHomeScreen.tsx](../../apps/mobile/src/screens/PlatformHomeScreen.tsx) 为纵向两段：
  - **顶部 `Bots` 区**：聚合「手机本机助手」（从抽屉提至顶层入口）与 `GET /api/v1/app/bots` 返回的远端 Bots；节点离线时就地给出温和状态提示，不阻断其他可用 Bot；
  - **下方 `工作台` 区**：仅当当前账号至少拥有 1 台获授权 DSH 实例时渲染（保持现有横向电脑栏、[GlobalInboxSheet.tsx](../../apps/mobile/src/ui/codex/GlobalInboxSheet.tsx) 与工作区层级树不变）。
- **新增 `BotChatScreen` 与 `BotStore`**：
  - 复用 [PlatformChatScreen.tsx](../../apps/mobile/src/screens/PlatformChatScreen.tsx) 背后的聊天行组件（`ChatRows`、`MarkdownBlock`、`Composer`、`DeliverablePreviewModal`、`ScheduleDetailSheet`）；
  - 按 Bot 模式精简控件：保留对话、语音、附件、白名单模型选择、Bot 定时任务与业务确认卡片；隐藏工作台专属控件（权限预设盾牌、Git Diff 审查、分叉、工作区文件树、本地网页预览）；
  - 本地离线文字缓存继续走 Keystore 加密存储，隔离键扩展至 `platform × account × login × device × registrationEpoch × nodeId × botId × botGrantEpoch`，退权或登出按精确范围立即清理。

---

## 7. 分阶段实施路线与验收目标

| 阶段 | 范围 | 核心交付 | 最小验收标准 |
| --- | --- | --- | --- |
| **M1 · 协议与引擎骨架** | `packages/mobile-protocol`、`packages/bot-runtime` | 定义 `bot` 协议契约；搭建 `packages/bot-runtime`、`MastraEngine`、`BotEngine` 接口、SQLite 幂等/配额账本、模型白名单与 `search` 能力包 | 单元测试覆盖多用户 `resourceId` 隔离、模型白名单拦截、`requestId` 幂等、定时任务增删改查与配额超限拒绝 |
| **M2 · 隔离浏览器与安全闭环** | `packages/bot-runtime` | 接入 Playwright 隔离 `userDataDir`、SSRF/本地协议硬拦截、并发/下载上限与 `suspendAllForUser` 退权停摆 | 安全回归覆盖 `127.0.0.1` / 私网 / `100.64.0.0/10` / `file://` 阻断、跨用户 Cookie 隔离、退权后在途流终止且定时任务全部停摆 |
| **M3 · Gateway 双轨授权** | `packages/gateway`、`packages/bot-runtime` | 新增 Bot 节点/目录/授权表、节点上报与策略轮询、`/api/v1/app/bots`、`/api/v1/bot-connect`、管理台关系画布连线与推送接线 | Gateway 单测覆盖纯 Bot 用户可获 `BotLease` 但被 DSH `/business-connect` 拒绝；撤销 `BotGrant` 后 `bot-runtime` 确认停摆；现有 Bridge 与 Gateway 回归全绿 |
| **M4 · App 首页与 Bot 会话** | `apps/mobile` | 首页升级为“顶部 Bots + 下方按权限显隐工作台”、本机助手提上首页、接入 `BotStore` / `BotChatScreen` 与隔离加密缓存 | `pnpm typecheck:app`、`pnpm test:app` 通过；覆盖纯 Bot 账号隐藏工作台、双形态账号共存、离线节点提示及退权清缓存行为 |

*(后期扩展阶段 **M5 · Media / OpenFilm 能力包**：复用 M1–M4 的能力包机制与 Gateway 只读素材/NAS 授权，增量挂载无 Shell `openfilm`/`ffmpeg` 白名单工具与断网渲染沙箱队列，不改主体架构。)*

---

## 8. 明确的非目标与待确认细节

### 非目标（本阶段不做）
- 不修改 `packages/dsh-mobile-bridge`，不向现有 DSH 宿主塞入多用户 Bot 概念；
- 不在 `bot-runtime` 内开放任意 Shell/脚本执行，不开放宿主机个人浏览器 Profile；
- 不允许远端 Bot 反向控制用户 Android 手机；
- 不直接复制或基于 AGPL-3.0 项目源码开发。

### 进入 M1 前待拍板的 3 个实施细节
1. **反代与接入域**：初期 `bot-runtime` 是与 Gateway 共用同一公网 HTTPS origin（反代按路径如 `/bot/v1` 分流），还是独立配置子域名与证书？
2. **工作台快捷 Bot**：对于同时拥有 DSH 独享工作台的用户，是否在 M4 顺带支持“把某个常用工作区 + Agent 预设一键置顶为快捷入口出现在顶部 Bots 区”（纯 App 侧视图封装）？
3. **浏览器人工接管优先级**：M2 是否先只做“无头隔离浏览 + 截图/确认卡片”，把“App 实时画面查看与敏感登录步骤人工接管”明确排在 M4 之后的 V1.1？
