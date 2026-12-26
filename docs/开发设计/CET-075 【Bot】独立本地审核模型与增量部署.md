# CET-075 【Bot】独立本地审核模型与增量部署

[需求原卡](https://app.notion.com/p/442fec54979f8149a82cf5056e285877) · [CET-075 明细](https://app.notion.com/p/442fec54979f8121b274cae2f98cdad0) · [前置 CET-057](https://app.notion.com/p/43dfec54979f81ceae02c361e3e35328)

**状态**　本文保留已确认的设计基线 `36c1ac9e5bd8a1c5379670f69983a9ab8932b4c4`、原建议与合成示例。工作树已实施 P1 至 P5，[验证范围](../shared/feature-matrix.md#独立本地审核模型)列出 P6 证据与目标环境待验项。实际配置由[部署工具](../../deploy/bot-runtime/README.md#独立本地审核模型)生成，含制品摘要。接口以[平台契约](../shared/platform.md#独立本地审核)和[审批协议](../shared/protocol.md#浏览器审批与任务信任)为准。引擎和机器容量以目标 Mac 实测为准。

## 需求功能简述

用户在已获授权的 Bot 上开启「智能审批」时，可以直接采用节点的本地小模型。即使切换聊天模型，审核仍由独立模型完成。管理员能确认实际使用的模型、开销和转人工原因。新装、加装和停用都要保留普通聊天、人工审批和历史查证。

| 已确认的决定 | 谁来操作 | 默认及生效边界 |
| --- | --- | --- |
| 部署审核服务 | 运维在 Bot 宿主机操作 | 标准部署不安装引擎、不下载模型。增强部署可随时加装，安装成功只表示组件就绪。 |
| 使用本地审核 | 管理员在 Gateway「Bot 与节点」选择节点 | 默认关闭。选择已就绪的审核模型并授权账号，节点应用策略后才供审核使用。 |
| 允许自动执行 | 节点安全配置和用户分别控制 | 节点 `privateChat.autoReview` 默认 `shadow`，个人默认每次确认。只有 `enforce`、本人明确选择智能审批且符合原规则，模型才可能触发自动执行。 |

关闭 Gateway 开关停止相应业务调用，保留服务和模型。释放内存、删除组件由运维单独操作。Gateway 不接收审批正文，不安装程序、不控制宿主机进程。保持 CET-057 的单回合授信、敏感操作确认及硬禁止项，范围不扩展到 DSH 审批、命令、群聊或定时任务。

## 详细设计

#### 关键模块的细节设计(表结构说明/数据字典等)

**现有边界。** [容器入口](../../deploy/bot-runtime/entrypoint.mjs)启动时加载配置，[热更新](../../packages/bot-runtime/src/model-catalog.ts)只替换顶层 `models[]`。[审核器](../../packages/bot-runtime/src/auto-review/index.ts)用 `reviewModelId ?? effectiveModel`，并检查聊天的 `allowedModels` 和目录。[引擎](../../packages/bot-runtime/src/engine/mastra-engine.ts)在执行前也检查该授权。仅设 `exposeToGateway: false` 会令审核一起失效。旧版[偏好协议](../shared/protocol.md#浏览器审批与任务信任)明确把省略模型解释为复用工作模型。

**独立部署与热加载。** 让 Mac 宿主机运行可独立维护的推理服务。Bot 镜像只包含审核客户端。复用[现有只读配置目录与持久卷](../../deploy/bot-runtime/docker-compose.yml)，在 `BOT_CONFIG_PATH` 同目录单独读取 `review.json`。标准安装可完全没有该文件。禁止向普通 `providers` 或 `models[]` 注入专用模型。

1. 部署工具在宿主机检查已有服务、模型版本和来源，下载缺失制品并校验，按配置预热。先用合成样例验证输出，再在同一目录内原子替换配置。重复安装不重复下载或改变有效标识。安装失败时保留上一次可用部署。
2. Bot 进入服务状态后独立轮询配置，建议间隔 5 秒。按内容变化生成本地代次 `generation`，取消旧探测，核对节点身份、配置权限和连接目标，再从容器内验证模型身份和可用性。旧异步结果不得覆盖新代次。删除、损坏、越权、模型版本不符时停用该审核路径，普通模型目录不变。
3. 容器回环只指向容器自身。优先复用现有宿主网关，验证 Mac/Colima 的实际解析和访问边界。仅回环监听的推理服务可由宿主侧受限代理转接，只允许目标节点访问指定推理和健康路径，独立鉴权，拒绝重定向、任意出站目标及管理接口。禁止公网、公共反代和 Tailnet 发布推理端口。凭据仅由本机受限文件提供。探测不通就报告不可用。
4. 换模先准备并验证新制品，保留旧模型到策略切换完成。新制品获得新标识，管理员选择后生效。停止、卸载或变更驻留时只操作审核组件。复用已有 Ollama 时不得停止共享进程、删除他人模型或修改其他模型的驻留策略。

**审核与聊天隔离。** 审核客户端只接收已校验的候选和本地模型句柄。审核专用标识不得进入账号 `allowedModels`、`defaultModel`、创建 Bot 的默认选择、握手目录、`bot/model/options`、图片候选、群聊或调度。Gateway 分配及节点入口、持久偏好恢复、模型解析和单次 `modelOverride` 都要拒绝专用标识。

复用已有推理服务前，先核对普通目录的自动发现、静态别名和缓存。下载前就要确保普通目录无法发现该制品，停止服务或撤掉 `review.json` 后也不能解除隔离。若现有聊天 provider 能枚举该模型且不能保证持续过滤，则保留原聊天路由，改用独立实例或模型目录。用故障注入覆盖安装中途、配置损坏和卸载后仍有模型文件的情况。

**Gateway 管理。** 在[节点列表](../../packages/gateway/src/platform-console-bots.ts)的节点详情展示安装状态、可用模型与版本、引擎、最近探测时间与耗时、功能开关、默认审核模型、获准账号、期望与生效修订及用量。审批执行策略只读。只允许管理员从该节点已获电脑权限的有效账号中授权，沿用当前仅管理员有电脑权限的限制。空名单对任何账号均不生效。

| 现场状态 | 管理台操作与用户结果 |
| --- | --- |
| 旧节点不支持、节点离线或报告过期 | 分别显示「需升级」「离线」「状态未知」。不能新开或换模，允许提交关闭并显示待同步。 |
| 未安装、准备中或配置错误 | 显示安装指引或原因，阻止新开。不能把探测超时显示成未安装。 |
| 已就绪，开关关闭 | 可核对本机连通性。无本地业务审核，原有普通模型选择不变。 |
| 已提交，尚无应用回执 | 显示待同步，不能根据保存成功声称节点已生效。 |
| 已应用且模型可用 | 仅为获准账号提供节点默认审核。`shadow` 仍须用户确认。 |
| 已启用但模型失联、过载或被移除 | 保留期望值，显示不可用及原因。相关操作转人工。恢复仅用于新的合格请求，旧请求不补放行。 |

**App 交互。** 在[电脑操作审批](../../apps/mobile/src/ui/codex/AutoReviewSettings.tsx)保留「每次确认 / 智能审批」。将模型设置显示为「审核方式」，提供「跟随节点默认（本地独立审核）」「复用当前 Bot 模型」「指定已授权模型」。专用模型不作为选项枚举。首次启用智能审批时展示将采用的方式和仅建议或允许执行的范围，用户确认才保存。审核卡显示方式、结果和转人工原因，管理员可从诊断查证具体版本。修改偏好不更换聊天模型。

#### 模型设计

**审核路由。** 复用 `bot_computer_settings` 的 `(bot_id, account_id)`、`revision` 和 `auto_review_json`，增加可选判别字段 `route`。新端协商成功后写入明确方式，`mode` 仍为 `manual` 或 `smart`。只改电脑开关或命令策略时保留整个审核偏好。

| 保存值或状态 | 解析结果 | 不可用时 |
| --- | --- | --- |
| 无记录、空值、损坏数据或 `manual` | 逐次确认，不调用审核模型。没有历史选择的用户首次开启时，已获准且就绪则预选 `node`，标准节点展示原复用选项并明确告知。 | 未确认不写入。 |
| 旧 `smart` 无 `route`、无 `reviewModelId` | 保留复用本轮工作模型的语义。 | 失权或不可用转人工。 |
| 旧 `smart` 带 `reviewModelId` | 保留指定模型及原授权规则，不自动迁移。 | 临时故障转人工，正式撤权按原流程清除相应偏好。 |
| `route: "node"` | 跟随已应用策略中的审核专用模型。请求不带 `reviewModelId`。 | 开关关闭、无授权、失联、同一工作模型或无法确认独立性时转人工。 |
| `route: "current"` | 用户主动复用本轮工作模型，禁止同时提交模型 ID。 | 失败转人工。 |
| `route: "selected"` | 必填普通授权模型 `reviewModelId`。用户指定优先，切换工作模型不会改写它。 | 新选择与工作模型相同提示使用「复用」。切换后两者相同时转人工，请用户重新选择。 |

已选择 `node` 时，即使服务故障或开关关闭，也要保留并显示该选择。**临时停用与撤权分开。** 账号被移出审核授权范围时清除该账号的 `node` 智能偏好并推进设置修订，电脑权限或 Bot 授权代次变化沿用[原撤权事务](../../packages/bot-runtime/src/ledger.ts)。重新授权不复活旧授权。仅关闭节点功能时保留名单和偏好，重新开启前提示已有智能偏好对后续任务的影响。

**配置和存储。** 新增契约均严格校验，拒绝未知字段、重复标识和越界值。时间戳用 Unix 毫秒，修订用非负安全整数。节点、账号、普通模型沿用共享校验器。建议专用 `key` 使用 `lr_` 加 32 位小写十六进制，绑定节点、推理服务、模型版本与校验过的制品，同一标识不得换内容。

| 所在位置 | 建议保存的字段与约束 | 初始值及生命周期 |
| --- | --- | --- |
| 宿主 `review.json` | `schemaVersion: 1`、`nodeId`、`engine`、`target`、`port`、`models[]`。引擎 `ollama / llama.cpp`，连接目标为受限预设 `host / loopback`，端口 1～65535。每项含 `key`、本地 `model`（1～160 字符）、展示名 `name` 和 `version`（各 1～64 字符）。 | 最多 8 项，按标识去重。无文件表示未部署。凭据从受限文件单独读取，上报不含地址、端口、路径或凭据。 |
| Gateway `platform_bot_review_settings` | `node_id TEXT` 主键关联原节点，`revision INTEGER`、`enabled INTEGER`（0/1）、`reviewer_key TEXT` 可空、`account_ids_json TEXT`（去重排序的账号数组）、`updated_at INTEGER`。 | 缺行等于修订 0、关闭、空模型和空名单。启用必须有匹配的就绪模型和授权账号。关闭可保留原选择。节点解绑或账号失权清除相应授权。 |
| Gateway `platform_bot_review_observations` | `node_id TEXT` 主键，`node_epoch INTEGER`、`sampled_at INTEGER`、`received_at INTEGER`、`body_json TEXT`（限定为下文状态报告）。 | 每节点只保留当前代次最新样本。失联变未知，不能继承旧节点的就绪状态。 |
| Bot 设置、审批记录与审计 | 复用原设置列和审批卡。审核专用调用在原 `review.reviewModelId` 保存 `local-review/<key>` 作为历史引用，审计按 `confirmId` 关联实际版本、方式、策略修订、耗时、原因、用量。 | 审计引用不可用于模型调用。模型更换、卸载后历史仍指向当时版本。沿用原查证权限、保留及清理规则。 |

Gateway 新表使用幂等增量初始化，纳入建库、迁移校验、备份和恢复检查。无需回填用户偏好。允许同一审核引擎备选多个版本，首版每节点只激活一个默认模型。

```json
{
  "schemaVersion": 1,
  "nodeId": "bn_00000000000000000000000000000001",
  "engine": "ollama",
  "target": "host",
  "port": 11434,
  "models": [{"key":"lr_00000000000000000000000000000001","model":"review-demo","name":"Review Demo","version":"demo-v1"}]
}
```

例中端口仅为格式示意。目标为任意 URL、节点不匹配或两项使用同一 `key` 时，报告 `invalid_config`，不发推理请求。服务连接参数只从节点受信配置解析。

#### 流程图/时序图

```mermaid
sequenceDiagram
    participant O as 宿主部署工具
    participant L as 本地推理服务
    participant B as Bot Runtime
    participant G as Gateway
    participant A as App
    O->>L: 安装或复用、校验、预热
    O->>B: 原子更新挂载目录内的审核配置
    B->>L: 从节点检查模型身份与可达性
    B->>G: 分开上报支持能力和运行状态
    G->>G: 管理员选择模型和账号，保存开关
    B->>G: 按原通道拉取策略
    G-->>B: 签名快照
    B->>G: 应用策略、作废旧授权后回执
    A->>B: 确认审批方式和设置修订
    B->>B: 核实本人私聊、候选证据、授权和配额
    opt 符合本地审核条件
        B->>L: 仅发送脱敏枚举，一次无工具请求
        L-->>B: 结构化建议及用量
    end
    alt 仅建议、条件不足或审核失败
        B-->>A: 原卡交给本人确认
    else 允许执行且复核通过
        B->>B: 原子记录决定，执行前再次检查现场
        B-->>A: 分别报告审批决定和实际执行结果
    end
```

#### 升级方案

1. **先发兼容版本。** 共享协议先行，随后 Gateway、Bot Runtime、App。旧镜像未包含新审核客户端，首次升级需替换一次 Bot 容器。先排空在途任务并备份，复用原 Compose 项目、所有覆盖、节点身份、密钥和实际数据卷，保持单写者。核对原 Bot、会话、记忆、连接、待办与历史。禁止清卷或另建同名节点。
2. **兼容节点增量接入。** 首次升级时验证目录挂载和私有网络，默认不加装模型。日后安装、换模、调整预热或驻留、启停、卸载都不修改 Bot 的镜像、环境变量、挂载及网络声明。普通聊天持续运行。缺少前置条件时指出需修复的配置，不静默重建容器。
3. **新旧 Gateway 互通。** 旧节点未上报新能力时只投递原结构。节点降级需同步检查待投递快照，避免旧解析器收到新字段。新节点遇严格旧网关拒绝新增报告字段时按[目录兼容逻辑](../../packages/bot-runtime/src/platform-sync.ts)只剥离不支持的扩展，保留原有能力。区分鉴权、网络错误与明确的格式不支持。缺签名策略时关闭本地审核，不影响原同步。
4. **新旧 App 共存。** 必须同时协商新能力和上下文标记。旧端读写其他电脑设置仍保留偏好。`current` 和 `selected` 对旧端投影为原来的省略 ID 或指定 ID。持有 `node` 偏好而发起端不支持时，本次走人工，旧端隐藏该偏好，不得用旧的智能审批写入覆盖 `node`，允许显式改为每次确认。旧端涉及本地审核的历史裁剪 `review` 整体，保留决定和执行，不伪造归因。新端连旧节点走 CET-057。
5. **回退。** 先关闭 Gateway 开关，等待目标策略回执并核实新调用停止。节点离线时状态为待同步，可在本机先停用审核组件。核对在途结果，不重放。需要退回旧程序时先使 `node` 偏好安全落为人工，保留原始偏好备份并转换其余新格式为旧端等价语义，清理新字段投递及缓存，验证旧端能读库、查历史后再换版。不能证明兼容时保留新版并关功能，禁止以旧快照覆盖新业务数据。

#### 伪代码参考

```text
先按 CET-057 分离逐次确认、回合授信和智能审核
非智能审核或候选不合格 → 沿用原处理，零审核调用
解析明确偏好，固定该次目标、设置修订、授权代次、现场证据和截止时间
若为 node → 检查当前审核策略、授权名单、本机代次、健康和独立性
若为 current 或 selected → 检查工作模型或指定普通模型的实时授权
任一条件不足 → 转人工，不切换模型
调用一次，核算用量，校验完整返回，复查授权、证据和代次
仅当 enforce 且低风险且原子提交前仍有效 → 记录自动决定
其余 → 原卡人工确认，禁止以任务信任绕过本次转人工
发给守护进程前再次复核，失效则停止，结果不明则查原记录
```

#### 接口改动

扩展节点能力、签名策略和手机审批设置，新增独立的运行状态上报与管理接口。沿用原控制长轮询和 ACK。普通聊天协议、浏览器现场凭证及 Mac 守护进程保持原契约。请求和响应见[接口文档](#接口文档)。

#### 其他

**审核安全。** 沿用[候选筛选](../../packages/bot-runtime/src/auto-review/eligibility.ts)和[安全边界](../shared/security.md)。仅本人有电脑权限的已协商私聊，专属 Chrome 中明确请求的 GitLab.com 项目议题列表相邻翻页、筛选、查询可进入审核。发布、上传、写入、二次确认、意图不明、证据不足或硬禁止项不进入模型。不得向审核服务发送原话、页面、项目名、网址、截图、定位标识、令牌、工具或聊天历史。

**执行与计量。** 复用[现场审核](../../packages/bot-runtime/src/engine/browser-review.ts)和[实际发送前检查](../../packages/bot-runtime/src/capabilities/mac-browser.ts)。将模型授权参数区分为普通或本地目标，替换审核器及引擎内两处硬编码的聊天目录检查，保留所有主体和现场检查。审核总预算 3 秒，含排队、解析和推理，最多输出 64 token。只接受完整的 `allow/low_risk` 或 `manual/uncertain` 组合。异常、截断、额外字段、超时、过载均转人工，不重试或调用备用模型。保留现有多审批和额度保护。用量并入原回合一次，不增加回合数。缺计量时明确标为估算或未知，不覆盖工作模型的原计量。

**撤权竞态。** 切换策略、更新偏好、换模、断线、切换控制权时中止或作废受影响的在途判断。响应返回、审批事务提交及真正发送动作前均检查原绑定。自动决定已记账但尚未发送时若失效，标明未执行。已发送而无回执时标明待核实。新旧连接争用一张卡只能消费一次。仅有新的健康报告不能恢复旧请求。

**待实测。** 以 Ollama 和 llama.cpp 为候选，优先用兼容 OpenAI 的同一非流式客户端，先测 Qwen2.5 0.5B Instruct，记录制品来源、许可、量化和版本。相同脱敏样例在目标 Mac 上分别测冷启动、预热、空闲、连续 20 次审核及聊天并发高负荷。记录 CPU、内存峰值及空闲常驻量、磁盘、延迟 p50/p95、超时数/总数、错误放行数/应拦截数、误拒数/合格数和普通对话延迟变化。区分规则拦截与模型判错。先跑 `shadow`，出现误放行须查明并回归，不以延长超时或扩大范围换取通过。运维据实选择引擎和驻留参数。已有[Windows 隔离验证](../shared/feature-matrix.md#私聊浏览器审批与任务信任)不能代替目标机验收。

## 验收check_list

- [ ] A1 干净环境分别完成标准与增强部署。标准路径没有额外服务、模型下载或推理请求。增强路径能查询版本、预热结果、实际连通性和重启后可用性，外部无法访问推理端口。
- [ ] A2 存量节点首次升级保留身份和业务数据。兼容后在连续聊天中加装、换模、调整驻留、启停和卸载，用前后容器 ID、启动时间、重启次数、连接与消息回执证明未重建、未重启、普通聊天未中断。
- [ ] A3 安装、Gateway 启停、用户偏好、节点执行策略可独立变化。待同步、已生效、未部署、故障与过期可区分。开关不改变节点审批级别或用户偏好。
- [ ] A4 专用模型只接受经授权的审核请求。普通目录、选择器、创建、切换、覆盖、群聊、调度及直接提交标识均无法使用，诊断能追溯实际模型与用量。
- [ ] A5 旧记录与新旧端组合无隐式改选。切换工作模型、故障、超时、撤权或停用均无静默回退。敏感操作和手动模式保持原边界。
- [ ] A6 完成隔离回归、目标 Mac 资源与风险评估、Android 真机联合验收、故障恢复及回退演练。分开记录模拟、现场、发布和部署证据，缺环境的项目保留未验。

## 影响范围

| 模块 | 主要落点与责任 |
| --- | --- |
| PRO | [节点契约](../../packages/mobile-protocol/src/bot-contracts.ts)、[节点控制](../../packages/mobile-protocol/src/bot-node.ts)、[审核校验](../../packages/mobile-protocol/src/bot-auto-review.ts)、[电脑设置](../../packages/mobile-protocol/src/bot-computer.ts)、[握手](../../packages/mobile-protocol/src/bot-frames.ts)。类型、常量、精确校验和兼容夹具先行。 |
| GTW | [节点入口](../../packages/gateway/src/platform-api.ts)、[策略与投递](../../packages/gateway/src/platform-bots.ts)、[管理 API](../../packages/gateway/src/platform-web.ts)、[存储](../../packages/gateway/src/platform-bot-schema.ts)及控制台。 |
| BOT | [启动接线](../../packages/bot-runtime/src/index.ts)、[准入](../../packages/bot-runtime/src/admission.ts)、[传输](../../packages/bot-runtime/src/transport.ts)、[私聊投影](../../packages/bot-runtime/src/private-service.ts)及上述审核链路。独立客户端不加入通用模型解析器。 |
| APP | [偏好状态](../../apps/mobile/src/store/bot-auto-review.ts)、[审批卡](../../apps/mobile/src/ui/codex/PrivateApproval.tsx)、设置和传输能力。切换账号、Bot、话题、连接时丢弃过期结果。 |
| ENG | [部署指南](../../deploy/bot-runtime/README.md)、增量管理工具、模拟推理服务、回归及目标机验收步骤。首版不改 Bridge 与 Mac Computer Daemon 协议，不改变宿主机升级代理职责。 |

实现时按[文档同步矩阵](../documentation.md)更新平台与业务协议、安全、兼容、部署、管理台、App 使用指南、现状表及受影响的 `Unreleased`。重建并审阅仓库跟踪的 `lib`。本设计不指定发布版本、排期或部署授权。

## 工作项拆分

按每项不超过 8 小时估算，含对应单元测试。合计 **64 人时**，不含外部环境等待、发布和问题返工。P1 后可并行推进 P2 和 P3，联调前统一接口夹具。

| 顺序 | 工作项及完成标志 | 人时 | 对应验收 |
| --- | --- | ---: | --- |
| P1 | PRO 定义能力、审核策略、状态、偏好与旧端正反例，先运行协议测试 | 6 | A3–A5 |
| P2.1 | BOT 独立配置热加载、受限连接、模型身份校验与探测 | 6 | A1、A2 |
| P2.2 | BOT 路由与用途校验、现场复核、撤权中止、用量与审计 | 8 | A4、A5 |
| P2.3 | BOT 新旧偏好存储、握手裁剪、签名同步和状态报告 | 6 | A3–A5 |
| P3.1 | GTW 管理存储、授权校验、签名投递、状态接收与回执 | 8 | A3、A4 |
| P3.2 | GTW 节点详情、开关、授权范围、诊断与过期状态 | 4 | A3 |
| P4 | APP 审核方式、首次确认、授权变化、混合版本与历史 | 6 | A4、A5 |
| P5 | ENG 加装、复用、换模、驻留、停止与卸载工具及部署说明 | 6 | A1、A2 |
| P6.1 | 隔离升级、端到端回归、故障与降级演练，更新指南 | 6 | A1–A6 |
| P6.2 | 目标 Mac 两种引擎同集评测，Android 真机、Chrome 联合验收并记录结论 | 8 | A6 |

## 主要功能场景&自测场景check_list(复杂功能必须)

- [ ] **安装与复用**　全新安装、重复安装、复用已有 Ollama、模型缺失、下载中断、配置半写、撤掉配置、宿主重启。验证失败不污染原服务，卸载不删除共享模型和 Bot 数据。
- [ ] **实时切换**　连续发送聊天并切换审核开关。断开控制面后关闭、再连接，验证 ACK 前状态、过期转人工、恢复不重放。两位管理员从同一修订保存，后提交者得到冲突并重读。
- [ ] **身份与隔离**　合法审核一次成功，未授权、跨账号或跨节点均零调用。通过普通模型列表、自动发现别名、旧缓存、直接 `bot/model/set`、`modelOverride`、群聊和定时任务尝试使用专用模型，断言无专用推理请求且工作模型未变。
- [ ] **偏好与兼容**　覆盖无记录、旧记录两种形状及新三种方式。新旧网关、节点、App 交叉配对，含仅回显能力名、旧端修改命令策略、双端修订冲突及升级后降级。检查旧智能选择仍按原语义，`node` 不被旧端写成复用。
- [ ] **执行条件**　同一合格翻页依次验证 `false`、`shadow`、`enforce` × `manual`、`smart`。对敏感写入、含糊意图、证据过期、配额不足断言零模型请求。旧任务信任和智能策略不能互相绕过。
- [ ] **故障与审计**　模拟模型慢于 3 秒、HTTP 失败、无效 JSON、重复字段、工具输出和取消。用两个计数器证明专用模型最多调用一次，工作模型收到的额外审核请求为零。核对原卡、计量和历史归因。
- [ ] **竞态**　在请求中、建议返回后、决定提交后和发出动作后分别触发换模、撤权、断线与接管。断言没有重复执行、旧授权复活或将未知结果记作成功。停服后仍能查询原有审批。
- [ ] **验证入口**　先构建共享包及受影响产物，执行 `pnpm test:protocol`、`pnpm test:gateway`、`pnpm test:bot`、`pnpm test:app`、`pnpm test:deploy`，保留 CET-057 回归。跨端集成执行 `pnpm verify`，单列 Android、Mac、真实 Chrome 和资源采样证据，未运行项不得勾选。

## 接口文档

以下为拟新增或扩展的接口。示例中的 `key` 用于管理和审计，手机不能指定节点私有模型或服务地址。所有扩展均由共享协议统一声明，旧形状继续精确校验。

### 1. Bot 与 Gateway

- **扩展 `POST /api/v1/bot-nodes/report`**。只在 `capabilities` 增加 `localReview: true` 表示理解审核契约。`models`、`reportRevision` 和响应保持原义。能力与安装状态分离，延迟或健康变化不引起目录修订或策略反复重签。
- **新增 `POST /api/v1/bot-nodes/review-status`**。复用 `bot-node-control` 证明、节点审批、身份和路径校验。启动、配置变化以及周期探测时发送，不阻塞原策略轮询。建议 20 秒一次轻量探测，空闲不触发推理或续驻。统计按进程启动以来的计数快照展示，重发不累加。状态为 `absent / preparing / ready / unavailable / invalid_config`。仅 `ready` 且候选版本匹配才允许新增启用。`engine` 可空，`models` 每项含 `key / name / version / ready`，名称限 1～64 字符的非敏感展示名，`latencyMs` 未测为 `null`。`stage` 是节点上限（`false`、`shadow` 或 `enforce`），实际仍须按账号判定。

```json
{
  "schemaVersion": 1, "nodeEpoch": 3, "sampledAt": 1798200000000,
  "state": "ready", "engine": "ollama", "stage": "shadow",
  "models": [{"key":"lr_00000000000000000000000000000001","name":"Review Demo","version":"demo-v1","ready":true}],
  "latencyMs": 12, "stats": {"calls":20,"timeouts":1,"manual":2}
}
```

成功返回 `{"accepted":true,"receivedAt":1798200000100}`。同代次、同时间、同内容重传只返回原回执，不续期。相同时间不同内容或旧样本返回 `revision/conflict`。节点代次错误拒绝，时间按可信时钟检查。建议超过 60 秒无新样本显示未知。测试连通性按钮等下一次新探测并展示采样时间，超时显示未知。无需远程控制推理服务。

- **扩展 `GET /api/v1/bot-nodes/control` 的 `bot-policy` 签名快照**。仅兼容节点接收可选 `localReview`，内容为下节 `settings` 的完整对象。严格验证授权账号属于当前有效节点和电脑权限集合。移除账号、关闭、更换模型或丢失能力走限制性投递。节点验签并按修订应用，在作废旧调用后再 `POST /api/v1/bot-nodes/control-acks`，保留原 `applied / failed / unknown` 回执语义。检查未应用限制、过期、代次及最后成功同步时间，建议连续 60 秒无有效控制同步就停止本地审核。状态报告不能替代授权或续期。

### 2. Gateway 管理台

新增 `GET /api/v1/admin/bot-nodes/{nodeId}/review` 及同路径 `POST`。沿用[管理台](../../packages/gateway/src/platform-web.ts)管理员会话、同源校验和写请求 `x-csrf-token`。每次只读写一个节点，无分页。GET 返回 `settings`、`desiredRevision`、`appliedRevision`、`observation` 和 `receivedAt`，无观测时后两项为 `null`，观测内容为上节报告。POST 示例及保存结果如下。

```json
{
  "expectedRevision": 0, "enabled": true,
  "reviewerKey": "lr_00000000000000000000000000000001",
  "accountIds": ["acc_AAAAAAAAAAAAAAAAAAAAAA"]
}
```

```json
{
  "settings": {"revision":1,"enabled":true,"reviewerKey":"lr_00000000000000000000000000000001","accountIds":["acc_AAAAAAAAAAAAAAAAAAAAAA"]},
  "desiredRevision": 18, "appliedRevision": 17
}
```

`expectedRevision` 比对审核配置修订，`desiredRevision/appliedRevision` 沿用节点策略修订。写事务内检查权限、修订、候选和名单，再保存设置、审计并排队。相同状态不重复投递。冲突 `revision/conflict`，格式或未知模型 `request/invalid`，越权 `permission/denied`，状态过期禁止启用并说明需重新探测。响应丢失先 GET 核实。关闭或缩减权限不依赖服务在线，禁止夹带新授权。移除最后一个账号时一并关闭。管理台对比已应用快照中的审核修订和期望值，再结合新鲜的模型报告判断可用性，避免把无关策略的延迟当作审核未生效。

### 3. App 与 Bot

新增可选能力 `bot/v1/review-routing` 和 `bot/accepted.context.reviewRouting: true`，依赖原 `bot/v1/auto-review` 全部条件。能力表示支持设置协议，实际状态每次按当前用户读取。扩展 `bot/computer/settings/get`（参数 `{}`）与 `bot/computer/settings/set`，保留原 `expectedRevision`。仅新连接返回只读 `localReviewState`，取值 `ready / disabled / unauthorized / unavailable / unknown`。不返回专用模型清单、端点或授权名单。

```json
{"expectedRevision":7,"autoReview":{"mode":"smart","route":"node"}}
```

```json
{"enabled":true,"execPolicy":"smart","revision":8,"autoReview":{"mode":"smart","route":"node"},"localReviewState":"ready"}
```

`{"mode":"smart","route":"selected","reviewModelId":"demo/chat-b"}` 表示指定已授权普通模型。`{"mode":"smart","route":"node","reviewModelId":"demo/chat-b"}` 相互冲突，返回 `protocol/args-invalid`。未协商新方式返回 `capability/unavailable`，无授权返回 `permission/denied`，普通模型未分配返回 `turn/model-not-allowed`。设置修订冲突返回 `personal/settings-conflict`，先重读再由用户决定。旧连接不得接收新结构。`bot/private/records` 和 `bot/private/card` 复用原审批投影及按能力裁剪的规则。

### 4. 宿主部署工具与本地推理

建议提供 `deploy/bot-runtime/review.sh`，以 `install`、`status`、`model`、`start`、`stop`、`uninstall` 支持首次和增量管理。`install` 接受引擎、模型及是否复用已有实例，`model` 选择已校验的制品，`start` 支持预热与驻留参数。`status` 输出组件归属、当前版本、检测结果及资源概况。重复启停幂等，操作互斥，失败以非零退出并给出脱敏原因。卸载默认保留模型文件。实际参数和示例见[部署手册](../../deploy/bot-runtime/README.md#独立本地审核模型)。

本地推理优先适配 `POST /v1/chat/completions`，固定受信目标、`stream: false`、不提供工具。将 `reviewCandidate` 的 `prompt` 和原审核指令映射为消息，候选示例为 `{"intent":{"resource":"gitlab_issues"},"operation":"click","kind":"paginate","field":"page"}`。沿用原严格结构化输出校验和超时，标准化后仅接受 `{"decision":"allow","reason":"low_risk"}` 或 `{"decision":"manual","reason":"uncertain"}`。输出不兼容的服务不能进入就绪集合，禁止宽松解析模型自由文本。
