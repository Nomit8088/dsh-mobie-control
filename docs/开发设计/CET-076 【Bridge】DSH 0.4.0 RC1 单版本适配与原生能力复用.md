# CET-076 【Bridge】DSH 0.4.0 RC1 单版本适配与原生能力复用

[需求与调查证据](https://app.notion.com/p/443fec54979f813796ccc4dd702c66ae) · [CET-076 明细](https://app.notion.com/p/443fec54979f8192b16dc8f5411d15c9) · [CET-051 消息与调度](https://app.notion.com/p/43dfec54979f81618ff5fbabf9afa871) · [CET-078 个人直连](https://app.notion.com/p/443fec54979f8153bea7eebe8f4bce40)

**状态**　[Bridge 2.1.0 已发布](../releases.md#bridge-原生市场发行)。下文保留原设计和当时的实施范围，实际结果见[正式切换记录](../shared/implementation-facts.md#bridge-210-正式切换)与[验收边界](../shared/feature-matrix.md#bridge-宿主适配-cet-076)。

设计基线为 Cetus `e7c7f202`、Bridge `2.0.0` 与 [DSH `0.4.0-rc.1`](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-rc.1)。本次决定取代原调查的双版本建议。全部目标宿主统一升级，代码、打包、验签和正向测试仅支持这一精确版本。旧版只用于拒绝测试和运维恢复。宿主准备、插件实现、真实链路验收与正式发布分别记录。

## 需求功能简述

升级后，手机用户能继续打开已有工作区，查看历史、搜索、发消息、处理待办和读取获授文件。Bot 能在原授权内继续派发、观察与核对结果。宿主新增多目录、流式搜索和作业状态后，不能因路径重名、断线或旧缓存把别的会话内容交给当前用户。

**交付顺序**　A 为必须完成的兼容迁移和安全降级。B 为通过对照验证后可合入的精简。CET-078 独立实现个人扫码。本需求不开放新的网络入口、不发布安装包、不更换用户身份体系。仅 macmini 用于升级和调试，Windows 正在运行的 DSH、已链接的 Bridge 与其他任务保持原状。

## 详细设计

#### 关键模块的细节设计(表结构说明/数据字典等)

**A1　安装与发布约束**

- 对齐 [包声明](../../packages/dsh-mobile-bridge/package.json)、[运行时版本常量](../../packages/dsh-mobile-bridge/src/host-version.ts)、[插件入口](../../packages/dsh-mobile-bridge/src/index.ts)、[历史提供方](../../packages/dsh-mobile-bridge/src/platform-provider.ts)。运行时由启动器安装锚验证包名及版本，不能信任客户端自报。RC1 对应 Cordis `4.3.0` 和 JSONL `0.4.0-rc.1`。维持 Cordis 实例、实现所有者、加载代次、真实根、摘要稳定与固定所有者验证。禁止版本豁免和跨安装目录拼装。
- 原生 JSONL 已实现删除能力，Bridge 复用该实现。共存路径验证现有实例，接管路径挂载同版本后端。每个历史根仅允许一个写入者。身份不成立时拒绝托管接入，能安全保留的原生存储继续服务。后端不存在时明确报错，禁止静默切到空目录或 SQLite。
- [市场生成器](../../tools/release/bridge-market.mjs)、[Gateway 验签](../../packages/gateway/src/platform-release.ts)、[管理台版本提示](../../packages/gateway/src/platform-release-web.ts)、[实例预检](../../packages/gateway/src/platform-upgrades.ts) 和 [清单约束](../../packages/mobile-protocol/src/release-manifest.ts) 使用相同精确目标。运行时包与发行包独立可装，不为读取常量引入跨产品运行依赖。用测试断言各处与实际包声明一致。同步 [环境预检](../../tools/bridge-platform-preflight.mjs)、[M1 探针](../../tools/bridge-probe/m1-field.mjs)、[P3 宿主](../../tools/bridge-probe/p3-host.mjs)、[P3 市场](../../tools/bridge-probe/p3-market.mjs) 和 [端到端入口](../../tools/mobile-e2e/lib/dsh.mjs)。
- 旧发行记录保持原签名字节，仅供历史查证。切换前核对旧候选与进行中的升级，停止旧投递。新校验拒绝非目标版本，测试旧包不会被选为可装候选。不重签旧包，不把未验证元数据当可信版本。Bridge 产品版本、市场提交和签名另按[发布规范](../releases.md)确定。

**A2　历史与搜索**

- 用[原生事件分页](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/api/session-controller/src/index.ts#L383-L458)替换 [会话](../../packages/dsh-mobile-bridge/src/sessions.ts)、[子代理](../../packages/dsh-mobile-bridge/src/activity.ts)、[历史图片](../../packages/dsh-mobile-bridge/src/session-attachment.ts)、[任务证据](../../packages/dsh-mobile-bridge/src/task-cordis-host.ts) 对宿主 `page` 的调用与能力探测。保留内部分页封装。首次读取时保存宿主返回的截点，后续翻页固定该截点。任务核实必须拿到完整连续前缀，不能复用裁剪后的手机帧。
- [App](../../apps/mobile/src/store/platform-business.ts) 与[待办](../../packages/dsh-mobile-bridge/src/pending.ts) 约定的 `Number.MAX_SAFE_INTEGER` 表示最新，只在该语义的入口省略宿主 `throughSeq`。真实事件坐标和已固定截点不得重解释。校验 `beforeSeq` 进度与消息窗口。协议里 `turnWindow` 是可选数字，宿主需要含两个下限的对象，禁止直接透传。先核对已用语义，未使用时省略，无法无歧义映射时返回参数错误。
- 独占会话和有完整访问权的请求用 `sessionController.searchStream`，按顺序合并 `matches`，读取唯一的 `done`。`hide/show/only` 映射到 `exclude/include/only`。通过可见会话表映射摘要，过滤空白、子代理和已失权项。不得返回原生正文、思考和工具片段。Bot 的 `session/list/page` 列表筛选仍保持原语义。
- 受限请求用 `sessionSearch.stream`，把允许的会话 ID 与归档、可见性条件求交后传 `includeSessionIds`。空集直接返回空页，绝不省略范围。不能先查全库再过滤。宿主无此能力时不协商受限搜索。不可用、不完整、缺终帧或超时都不得假报空页。保留现有错误协议，具体见文末。
- 续查沿用短期服务端游标，绑定连接、主体、权限修订、查询、归档条件和可见 ID 集。保存未发送的匹配与已见 ID，维持现有帧上限、过期时间和数量限额。续查前和交付响应前重新核权，授权变化、过期或无进度时废弃游标。宿主 `seen` 或 `continuation` 只用于推进搜索，不能充当授权凭据。

**A3　工作区、文件与派发**

- [工作区服务](../../packages/dsh-mobile-bridge/src/workspaces.ts) 以 `workspaceId` 和 `workspaceRegistry.resolveBySession` 表达归属。`environments.mainDirectory(defaultEnvironmentId)` 只用于默认主目录展示和新会话起点。路径配置唯一匹配才可沿用，多个匹配拒绝自动选择。只传 `cwd` 的新会话保持未分组，和 `workspaceId` 互斥。工作区改名和相同路径不改变成员身份。
- [工作区审查](../../packages/dsh-mobile-bridge/src/workspace-review.ts)、[个人派发](../../packages/dsh-mobile-bridge/src/personal-host.ts)、[模型改选](../../packages/dsh-mobile-bridge/src/dispatch-config.ts) 和 [任务资源](../../packages/dsh-mobile-bridge/src/task-resource-adapter.ts) 在读取、写入、恢复和交付前核对当前环境、执行主机、有效目录集合和物理身份。禁止用列表中的 `cwd` 直接推断本地可读范围。遇到无法验证的多根、远端或切换后的环境，拒绝受影响的操作。发消息也要校验实际可触发的执行范围。已授权的基础历史可独立读取。
- [交付物](../../packages/dsh-mobile-bridge/src/files.ts) 仍凭 `sessionId + seq + index` 找回 `deliverables/presented`，再核对文件身份、版本、大小、链接和权限。每次读取及发送前重验，撤权时终止在途操作和预览缓存。历史图片只接受指定会话中用户消息确实引用的图片。单轮差异复用 `workspaceChanges`，累计 Git 差异保持单独实现并验证只读副作用。
- `workspace/session-stop` 遍历 `sessionIds` 停在途工作并释放句柄。仅对 `workspace/session-deleted` 确认删除的成员清理订阅、续查状态、标题、待办和活动授权索引，保留审计与防重放证据。归档或删除失败不抹历史。`workspace/remove` 仍只注销工作区。

**A4　输入、审批与观察**

- [待办监听](../../packages/dsh-mobile-bridge/src/pending-freshness.ts) 与 [Bridge 组装](../../packages/dsh-mobile-bridge/src/bridge.ts) 使用 `{ prepend: true }`。所有者事件流只在宿主内运行，手机仅可答复已授权的待办。`userQuestions.answer` 处理对应活跃 Agent 的继续态问题。只有已定序投影或可复查的原始事件才能证实结果，迁移缓存、HTTP 收到、暂停状态均不足以结算。断线后先核实，避免重复答复。
- `prompt` 沿用请求 ID、内容冲突检测、在途合并与权限重验。`accepted` 只证明进入收件箱，停止仍可能保留队列。订阅恢复不发新消息，不自动调用 `resumeQueue`。原生冷会话 `queue=null` 保持未知。子代理保留归属链、继续条件及排除继承段的验证。手机任务通知保留独立来源与所有者代次。
- 原生 `attached` 作业在列表、输出和终止三个入口均不可见或不可操作，分离后再按精确所有者校验。判断宿主忙闲仍计入前台任务。Bot 的派发回读保留租约、实际模型选择、消息与回合对应关系、落盘证据和资源占用。不能用空闲或一次回合结束推断整体成功。
- 纠正能力误报。原生定时任务按目标及投递会话表达，旧解码器要求顶层 `sessionId`。不能证明目录、目标、每次投递及修改条件时关闭对应能力，包括直接调用路径。没有 Timeline 服务时隐藏相关能力。保留当前根会话团队开关的语义。核对旧配置键、模型与推理档位，禁止静默切换模型。

**B　可选精简，独立验证与撤销**

| 候选 | 验证通过后可减少的实现 | 仍须保留或停止条件 |
| --- | --- | --- |
| `modelController.catalog` 与 `officeKit.convert` | 移除无效的 `modelCatalog` 回退，按实际服务启用 [Office 预览](../../packages/dsh-mobile-bridge/src/file-preview.ts) | 服务缺失要降级。用真实文档校验 PDF、取消、字体和源版本变化。 |
| `readTitleSnapshots` 与 `sessionSkillCatalog.list` | 减少冷日志扫描和不必要的 Agent 激活 | 先过滤不可见会话，保留首条本人文本兜底、空白判定、草稿预设、去路径与命令重名处理。 |
| `uploadImageStream` 与状态观察接口 | 减少 Base64 常驻及列表轮询 | 测回执跨会话、过期、取消、重试及内存峰值。状态观察不能代替完整事件快照。 |
| `workspaceFiles`、Timeline | 试验原生列举和文本读取，按同级递归权重复核摘要 | 目录限制不得变宽。父组权重 3 且子项全完成，另一个权重 1 未完成，进度应为 75%。无公开等价接口时不深引私有包。 |

同一输入对照正确性、首次打开耗时、扫描字节和峰值内存。若无可证实收益或出现权限、重试、弱网回归，仅保留 A。定时任务新目标、队列恢复按钮等新增交互另行立项。已有授权、NAS、开发预览、手机执行、受管技能、独立 Bot 和平台发布仍由各自模块负责。

#### 模型设计

不新增持久表、平台角色、业务协议版本或对外必填字段。宿主负责工作区和定时任务存储域升级。以下是适配层的有效输入，复用已有对象和校验器，不额外保存会话正文。

| 数据 | 类型与来源 | 有效期与边界 |
| --- | --- | --- |
| 会话与环境 | `sessionId`、可选 `workspaceId`、环境标识、主机标识与目录集合，均由宿主解析 | 发起和交付时核对。未分组不猜工作区。环境漂移后旧证据失效。 |
| 历史截点 | 可选安全整数 `throughSeq`，首读可省略，后续固定宿主的 `cursor` | `beforeSeq` 排除该序号。最新哨兵不落盘。越界和无进度都失败。 |
| 受限搜索范围 | 当前主体、连接、权限修订及授权会话 ID 集合 | 空数组表示无可读项。过期、断线、撤权或集合变化作废。 |
| 派发和审批结果 | 现有请求 ID、授权代次、事件位置和操作状态 | 受理、成功、取消、失败与未知分开保存。未知结果只查证，不自动重放。 |

#### 流程图/时序图

```text
App 或 Bot → 已认证连接 → 核实操作、会话和有效环境 → RC1 服务
                                                       ↓
手机或 Bot ← 发布前复核授权 ← 限帧、脱敏、映射状态 ← 事件或终帧
                 ↓ 授权变化                     ↓ 写入结果不明
          丢弃结果、释放句柄                 查原请求，不补发
```

**给 CET-078 的接口边界**　托管准入生成已验证的主体、可操作范围与重新核验函数。宿主适配只消费这些事实，不能自行假定所有者。未来个人连接单独完成设备持钥验证、授权和撤销，再复用相同业务逻辑。本期只整理该边界，不引入个人凭据、通用 APK 或新监听器。原生扫码发放浏览器所有者 Cookie，不能下发给手机。可复用设置扩展和设备目录。独立 Bot 的身份与模型配置另行设计。

#### 升级方案

1. **远端准备。** 通过 `ssh macmini` 检查实际安装锚、版本、工作负载与挂载来源。先用隔离目录验证目标包及 profile。核对无运行、排队、审批、传输和未决写入后停写，保存旧安装、配置、存储、日志、附件、Bridge 身份与见证的一致快照。备份留在目标机，仅当前用户可读。
2. **先恢复可用宿主。** 当前 Mac 的旧 Bridge 独占提供 JSONL。RC1 暂停不兼容的 Bridge 和提供方，由原生 JSONL 打开相同历史根，保持 Web 访问边界不变。核实 CLI、运行进程、会话控制器、旧会话和缺失插件。过渡期间手机及 Bot 无法通过该 Bridge 接入。
3. **隔离开发。** Windows 工作区已链接现用插件。使用独立开发工作树或远端源码副本，避免在现用目录重建受跟踪的 `lib`、安装依赖或重启本机服务。新工作树不自动包含未提交方案，使用原工作区文档或 Notion 附件。Mac 调试使用专用 `DSH_HOME`、独立 profile、历史与数据目录、空白身份、不同端口。只通过 SSH 转发访问回环 Web。需要手机联调时显式分配独立 Tailnet 端口和测试授权，禁止共用正式历史域、主机密钥或平台登记。
4. **切换与恢复。** 新包先在调试实例验证，再按授权安排原实例安装。共存或接管都须证明仅有一个历史写入方。原生工作区和定时任务会迁至 v3，`environment/change` 可能使旧版无法读取会话。失败时停止写入、保全新数据，优先在 RC1 关闭插件并恢复原生后端。只有经核对的完整旧快照可以配合旧运行时灾难恢复，禁止直接降级读新目录、倒退撤权记录或补发未决请求。

#### 伪代码参考

```text
读取受限搜索请求
  核验连接和授权，生成可见 ID 集，核对已提交的分页游标
  集合为空时直接返回空页
  用可见 ID 集启动搜索，按顺序收集本页摘要
  发现范围外命中、缺失终帧或不完整索引时拒绝本页
  重新读取授权并比较范围，变化时丢弃游标与结果
  只交付限额内的摘要，为剩余结果生成短期游标
```

#### 接口改动

对外保持 [mobile/v3 业务方法](../../packages/mobile-protocol/src/methods.ts) 与 [Bot 调度方法](../../packages/mobile-protocol/src/bot-dsh.ts)。仅调整宿主侧调用、错误映射、协商能力及发布目标。保留各方法当前请求 ID、权限、订阅与断线处理。新增能力必须另行协商。

#### 其他

宿主辅助模型可能改变标题、翻译与 Timeline 的提供方及费用。检查凭据插件、旧 `reportReasoningEffort`、`compactionRetries` 和自定义工具注册表。运行日志只记版本、计数、耗时、脱敏原因及摘要。禁止把登录链接、密钥、设备标识或会话正文写入 Notion 和调试报告。

## 验收check_list

- [ ] A1　正确版本能安装并激活，错配、错误历史域、重复写入者与错误清单被拒绝。重载后能重新证明身份。
- [ ] A2　旧会话、子代理、图片、交付物与 Bot 回读正常。普通和受限搜索都能区分空结果、未完成与权限变化。
- [ ] A3　同名同路径下按 ID 选择，未分组正确。换环境和撤权不会扩大范围。归档、部分删除与永久删除的清理可区分。
- [ ] A4　发送与停止、队列、审批、继续态提问、后台任务、重连和派发回执满足授权及幂等约束。
- [ ] A5　Mac 隔离宿主完成真实加载、卸载、恢复和重启验证。Windows 现用插件与服务没有被替换。真机及平台联调按实际结果单列。
- [ ] B　每项候选有行为对照及保留、移除理由。未验证项不得声明已交付。

## 影响范围

Bridge 是主改动。Gateway 涉及发行校验和提示。共享协议、App 与 Bot 做调用方回归，仅在既有数据契约确需同步时修改。重点检查 [App 业务入口](../../apps/mobile/src/store/platform-business.ts)、[Bot 调度](../../packages/bot-runtime/src/dsh-dispatch.ts) 与 [Bridge 路由](../../packages/dsh-mobile-bridge/src/bridge.ts)。不扩大个人、共享或管理员权限，不增加许可要求。

后续实现同步[宿主事实](../shared/implementation-facts.md)、[兼容规则](../shared/compatibility.md)、[Bridge 开发指南](../bridge/development.md)、[功能现状](../shared/feature-matrix.md)、[安全规则](../shared/security.md)、相关发布说明和变更记录。产品版本与宿主版本分别管理。

## 工作项拆分

以下为单人有效工时估算，非承诺排期。正式发布、等待外部授权及 CET-078 单独评估。

| 工作项 | 依赖与完成证据 | 预估 |
| --- | --- | ---: |
| A1a 单版本加载、JSONL 共存与接管 | Mac 宿主已就绪，错配拒绝与卸载重绑 | 6 h |
| A1b Gateway、市场和探针 | 清单目标、签名与候选正反测试 | 4 h |
| A2a 事件分页与历史消费者 | 截点、分帧、图片引用与任务证据 | 5 h |
| A2b 搜索与受限游标 | 同词双会话、超时与撤权测试 | 7 h |
| A3a 环境、目录归属与删除 | 重名、多根、未分组、部分删除 | 6 h |
| A3b 文件和派发授权复核 | 依赖 A3a，验证换根、跨机和任务恢复 | 6 h |
| A4 监听、队列、作业和能力降级 | 依赖 A2a，双端竞答与未知结果 | 6 h |
| A5a Mac 实例与跨端联调 | 依赖 A1 至 A4，提供可复验结果与缺口 | 6 h |
| A5b 文档、生成物与全量检查 | 审阅差异，按模块回填证据 | 3 h |
| B1 模型、Office、标题、技能 | 依赖 A，逐项比较后决定是否合入 | 6 h |
| B2 图片回执、状态与目录树对照 | 依赖 A，记录性能与权限回归 | 6 h |

**合计**　必需 A 约 49 小时，B 第一轮对照约 12 小时。两部分合计约 61 小时。新增界面和超出对照范围的重构未计入。

## 主要功能场景&自测场景check_list(复杂功能必须)

- [ ] 先写能复现旧调用失败的用例。空会话、冷历史、固定截点、超大快照翻页、不合法截点、子代理继承段和崩溃补尾分别验证。
- [ ] 两条同词会话，允许甲、乙、空集和两者时分别命中 1、1、0、2 条。未授权正文、摘要和数量不外泄。分页期间撤权、断流、重复终帧和过期游标均不交付错误结果。
- [ ] 相同标题和主目录的两个工作区分别新建。验证工作区切换、多根新增、远端同路径、链接替换、读取中撤权与删除失败，原有工作区和历史保持正确。
- [ ] 同号同文只执行一次，同号异文拒绝。停止后队列仍在时不重发。Web 与手机同时答复仅一次生效，待迁移投影不产生伪确认。
- [ ] 前台作业无法被手机列出、读取或终止，转后台后仅正确会话可操作。Bot 只凭当前请求与日志证据结算。无能力或缺服务时关闭入口。
- [ ] 仅在隔离工作树运行 `pnpm build:bridge`、`pnpm typecheck:bridge`、`pnpm test:bridge`、`pnpm test:bridge:probe`、`pnpm test:gateway`、`pnpm test:release`，最终运行 `pnpm verify` 并审阅 `lib`。明确区分模拟、macOS 原生、Linux 专用探针、真机和正式分发。记录未执行项和原因。

## 接口文档

| 现有调用 | RC1 映射和正常例 | 边界与反馈 |
| --- | --- | --- |
| App `session/history` | `{"sessionId":"S","throughSeq":9007199254740991,"maxMessages":40}` 调用 `events({address:{kind:"session",sessionId:"S"},maxMessages:40}, signal)`。沿用 `records` 和 `hasMore`。 | 后续传真实截点与 `beforeSeq`。普通越界不得截成最新。Bot 原本可省略截点，保持不变。 |
| `session/search` | `{"query":"日报","archived":"hide"}` 对应 `searchStream` 的 `exclude`。受限查询先传授权 ID。零命中为 `{"items":[],"hasMore":false}`。 | 旧共享游标沿用既有失效反馈。无服务时不宣告，运行中失效用 `capability/unavailable`，超时用 `internal/upstream-timeout`，缺终帧或不完整用 `internal/upstream-error`。不发送原始错误正文。 |
| `session/create`、`workspace/list` | `{"workspaceId":"W"}` 以 W 的默认环境开始。返回原 `sessionId` 及适用的 `workspaceId`。目录字段仅展示默认主目录。 | 同传 `cwd` 返回 `protocol/args-invalid`，默认目录歧义用 `workspace/default-unavailable`。权限不足不返回路径。 |
| `session/send`、`session/stop`、`session/queue/update` | 保持 `prompt`、`cancel`、`updateQueue` 及原受理回执。 | 不同内容复用请求 ID 时用 `session/request-id-conflict`。丢失写入结果按原操作核实，禁止隐式重发。 |
| `approval/respond`、`question/respond` | 保留 `sessionId`、`pendingId`、`operationId` 和原答复字段。 | 旧代次、跨会话、已失权或已处理请求不能再生效。无持久证据保持未知。 |
| `session/attachment`、`file/*`、`workspace/*`、`session/job/*`、`schedule/*` | 仅在数据来源和操作范围可证明时返回现有协议值。 | 失权中止，取消句柄，沿用各域错误。能力检查覆盖协商、实际处理及响应发布三处。 |

上游参考包括[工作区迁移](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/docs/upgrade-guide/v0.4.0-alpha.1/workspace-environment/guide.zh.md)、[搜索流](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/docs/upgrade-guide/v0.4.0-alpha.2/session-search-remote-stream/guide.zh.md)、[设备与扫码](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/client/remote-connection/README.zh.md#L28-L66)。
