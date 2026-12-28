# 05 独立个人 Bot

[总册](00-总体架构与产品设计.md) · D6 · [设备身份](02-扫码配对与设备身份.md) · [验收 B01～B04](07-实施计划与验收.md)

## 需求功能简述

用户只运行 Bot Runtime 和 Cetus App，在节点本机选择一个可用模型，扫描二维码进入自己的私聊。保存话题、历史和操作状态，手机和节点都能重启。无需 DSH、Bridge、Gateway 或外部 TLS 反代。云模型仍需要相应账户、费用和网络，已有兼容本地推理服务可以作为另一种模型来源。

## 详细设计

#### 关键模块的细节设计(表结构说明/数据字典等)

| 当前边界 | 个人入口的改造 | 继续复用 |
|---|---|---|
| [容器入口](../../../deploy/bot-runtime/entrypoint.mjs)组装上游和平台同步，[运行入口](../../../packages/bot-runtime/src/index.ts)先验证平台配置 | 增加显式的个人启动方式和独立配置解析。默认仍走原托管入口。缺少平台配置绝不推断为个人 | 恢复锁、目录权限、模型配置和关闭流程 |
| [配置及定义解析](../../../packages/bot-runtime/src/config.ts)校验 `platformId` 和已归属的定义 | 本地所有者初始化独立定义，按实际数据来源生成有效 Bot 描述，不写托管同步命令 | 模型目录、提供方解析、人格和话题的必要字段 |
| [托管准入](../../../packages/bot-runtime/src/admission.ts)在握手和运行中核对租约与策略 | 个人 WSS 独立验证，按本机设备、Bot 定义、授权修订和模型限制产生业务范围 | [业务作用域的模型、话题与配额字段](../../../packages/bot-runtime/src/types.ts) |
| [当前传输](../../../packages/bot-runtime/src/transport.ts)用 HTTP 监听，公网依赖 TLS 反代 | 只给个人入口增加 TLS 终结和路径白名单，拒绝管理、回调、反向桥与平台控制路由 | 话题、私聊、限帧及回合缓冲逻辑 |
| [手机 BotStore](../../../apps/mobile/src/store/bot-store.ts)每次调用账号端取时间和新租约 | 独立个人连接和原生代次，目标来自已确认的本地记录，直接进入唯一 Bot 的话题 | 消息投影、草稿交互、流序号、历史分页与已知结果展示 |

**最小部署**　由同一 Runtime 发行物提供本机个人启动入口，目录和运行模式由操作者显式选择。首启给出本机向导，服务器无桌面时用终端交互和终端二维码。只要求模型选择、必要凭据、监听网络和本机确认。节点进程需要可写的独立数据与受保护密钥目录。现有只读容器密钥挂载不得通过放宽权限实现首启，预先准备密钥或为个人实例单独初始化。现有部署无需改启动参数。

#### 模型设计

| 新增本地记录 | 字段、默认值与唯一性 | 正例与拒绝例 |
|---|---|---|
| 本机节点 | 受限目录内单例 `schema=1,mode=personal,nodeId,ownerId,keyRef,tlsRef,state`。标识一次生成，密钥引用是内部别名，状态 `initializing/ready/blocked` | 新目录创建一个本地主体。发现托管标识、其他节点数据库或密钥缺失，停止并提示原目录恢复 |
| 个人定义 | `(nodeId,ownerId)` 每对仅一个活动 `botId`，`name` 1～64 字符，`definitionRev` 正整数，`ready` 默认 false，`mainThreadId` 稳定 | 本人 Bot 重启沿用原主话题。重复初始化不再建第二个 Bot |
| 模型与限制 | `providerId,baseUrl?,apiKeyEnv?,allowedModels[],defaultModel,policyRev,maxDailyTurns,maxDailyTokens`。按[模型配置](../../../packages/bot-runtime/src/config.ts)及[配额上下界](../../../packages/mobile-protocol/src/bot-contracts.ts)验证。模型去重，默认项必须在有效交集 | `allowedModels=["ollama/local-chat"]` 且目录实际有该模型时可选。默认项变为不可用则阻断新回合并提示重选 |
| 业务范围 | 内存 `source=personal,ownerId,nodeId,botId,threadId,bindingId,grantRev,definitionRev,policyRev,allowedModels,quotas`。每回合捕获，设备、定义或策略变动失效 | 本人当前话题可续订，其他绑定的未决操作不可代查，其他节点同名话题不可读 |

选用与现有 ID 校验兼容的随机本地标识，类型上显式区分来源。内部历史表若沿用 `accountId` 分区列，只在独立库的存储适配处映射本地所有者 ID。禁止用该值生成平台登录、签名绑定、策略快照或伪租约。设备可以更换，话题归本地所有者和 Bot 所有，新手机须由所有者明确授权后才能重新取得同一历史。

沿用 `ledger.sqlite` 保存本地授权、回合意图、配额和终态，`mastra.sqlite` 保存引擎话题消息。托管与个人不共享目录或数据库。跨库恢复以账本和可验证的消息关联为准，不能按相似文本或最新一条回复判定完成。两库和节点身份需要同批备份，恢复期间停止服务，防止过期授权复活。

#### 流程图/时序图

```text
显式个人启动 → 取得恢复锁和目录独占 → 校验或创建本机身份
  → 配置模型来源及限额 → 检查凭据可读、目录和默认模型
  → 仅一次创建本人 Bot 与主话题 → 持久化 ready → 选择私网接口 → 出码
  → 双方确认 → 个人连接 → 本地核权 → 加载原话题 → 文本回合
  → 记录意图及配额 → 校验模型和工具范围 → 流式回复 → 保存终态
```

初始化可从最后已验证的步骤恢复。首启失败保留已生成的身份和排错入口，不能把中间状态当作空目录再初始化。默认只做目录、连接和配置检查。可能产生费用的试发须在本机明示并由用户触发。目录探测通过只证明能找到模型。已配对节点模型不可用时仍允许已授权历史读取及撤权。

#### 升级方案

新入口不得调用原平台同步、上报、推送、外部连接器初始化或自动升级代理。个人目录遇到托管启动、托管目录遇到个人启动都拒绝，先检查再打开数据库。回退前停发新回合、保存未知项并核实双库，旧托管程序只打开原托管目录。个人版停用后保留独立数据。

#### 伪代码参考

```text
实际可选模型 = 节点实有的聊天模型 ∩ 本地所有者允许集合 ∩ 设备权限
进入回合及每次模型调用前 → 核对设备、话题、修订、额度、实际模型
只装配允许的文本能力 → 发布每批增量及终帧前重新核权
进程重启 → 对账原回合 → 已发未证实保持 unknown → 禁止自动再次推理
```

#### 接口改动

使用 `/personal/bot/v1` 和 [02 的个人认证](02-扫码配对与设备身份.md#接口文档)。取当前账户策略、模型目录、回合上限和有效定义的位置改为消费已经验证的本地事实。保留托管 `BotAdmissionController` 的签名与时效检查。个人连接只映射下表允许的参数到原业务逻辑，先拆外层 `operationId` 再交[严格帧校验器](../../../packages/mobile-protocol/src/bot-frames.ts)，不得向旧 `/bot/v1` 增加必填字段。

本机默认只授予当前 Bot 的 `bot.read` 和 `bot.chat`。前者允许本人话题列表、历史、可见回合状态和订阅，后者还允许创建话题和发送文本。选模另授 `bot.model`。握手标记 `threadsSummary`、`turnStatus`、`recentHistory` 和 `modelOptions` 按真实能力返回。缺少话题和回合查证时禁止新写，未协商最近分页时沿用原顺序。绑定、Bot 和本地策略共同收窄结果。

#### 其他

**限额**　建议初值复用现有 100 回合、200,000 token 每 UTC 日，允许节点所有者调整并在向导显示。用[账本](../../../packages/bot-runtime/src/ledger.ts)按所有者原子预留、结算和处理未决占用。拒绝并发超额和重复计费。无可信用量时显示估计，模型服务商账单独立。未启用的工具由权限与装配共同关闭，不能仅用配额判断权限。

**最小能力**　设 `search/browser/schedules/connectors` 均为 false，电脑、派发、空间、群聊、MCP、外部 CLI、公共技能、自动审核和后台工作器均不装配。现有默认策略中的搜索与定时、旧定义中默认开启的记忆与账号继承都不可直接套用。只保留当前话题上下文和历史。分别阻断长期记忆召回、自动提炼和异步回写，并验证未将历史工具加载到模型。按 [MastraEngine](../../../packages/bot-runtime/src/engine/mastra-engine.ts) 的实际回合路径检查，不能只隐藏按钮。

后续可单独开放本机只读技能和用户主动开启的长期记忆。定时还需无人值守授权、配额、重启对账、停用与唤醒时复核。连接器等 [CET-079](https://app.notion.com/p/443fec54979f81bfa87fd13ce6f05bb9) 具备按服务、Bot、动作授权及迁移规则后再评估。已有 `personalBot` 电脑派发与此入口分离，未来即使同时配对电脑也不自动授予派发权。

## 验收check_list

- [ ] 在不配置 Gateway、DSH、Bridge 和公网反代的空目录完成初始化、配对、私聊和历史恢复。
- [ ] App、二维码、诊断和审计不出现模型密钥。真实请求只发往本人明确选择的服务。
- [ ] 同一笔回合断线或重启后按原号查证，设备撤销后旧连接和工具不可用。

## 影响范围

Runtime 启动、配置、准入、个人监听、账本与引擎组装。App 增加个人 Bot 连接和入口，复用现有聊天组件。保留原容器部署、平台额度、连接器和 Mac 管理路径。节点上的模型和网络费用由所有者选择的服务决定。

## 工作项拆分

见 [07](07-实施计划与验收.md) 的 M3.01～M3.16。依赖个人配对、网络和数据隔离契约，不依赖 DSH 本身或 CET-079 上线。

## 主要功能场景&自测场景check_list(复杂功能必须)

- [ ] 初始化中断再开、已有数据库丢密钥、恢复锁占用、错误模式启动，均不创建替代节点或覆盖原数据。
- [ ] 云凭据错误、本地模型停服、目录收窄、额度满、切话题时迟到回复，均不静默切模型、不写错话题。
- [ ] 模型请求前与请求后分别杀进程，前者可证未派发时返回 `not_dispatched`，后者证据不足返回 `unknown`。
- [ ] 用显式工具请求和伪造 RPC 验证无连接器、记忆、定时、电脑和派发能力。

## 接口文档

个人本机向导调用 `node.initialize` 和 `model.configure`，仅本机所有者可用，不向手机暴露。输入示例为 `{mode:"personal",name:"我的助手",providerId:"ollama",baseUrl:"http://127.0.0.1:11434/v1",defaultModel:"ollama/local-chat",allowedModels:["ollama/local-chat"]}`，要求本地已有相应兼容模型。响应 `{state:"ready",nodeId,botId,definitionRev,policyRev}`。模型更新带预期 `policyRev`，冲突时重读。云端仅通过受保护的本地引用取凭据，公网端点要求 HTTPS，回环示例仅适用节点自身的模型服务。禁止从聊天消息、手机或配对 URL 改写提供商地址。

| 已认证个人方法 | `args` → `value` 关键字段 | 限制与错误 |
|---|---|---|
| `bot/thread/list`、`bot/thread/create` | `{limit:20}` → `{threads}`。`{title:"本周计划"}` → `{thread}` | 按[话题契约](../../../packages/mobile-protocol/src/bot-threads.ts)校验，创建另带外层操作号。超限不删除旧话题 |
| `bot/history` | `{threadId,limit:40,order:"recent"}` → `{threadId,items,nextCursor,hasMore}` | 仅协商最近优先后传 order。limit 1～200，续页带原 cursor，末页为 null |
| `bot/turn/send` | `{threadId,requestId,text:"你好"}` → `{turnId,requestId,threadId,status:"started",model}` | 外层操作号与 requestId 一致。非空文本至多 64,000 字符并遵守帧限额，禁止附件、空间及未授权模型。启动不等于完成 |
| `bot/turn/subscribe` | `{threadId,turnId,afterSeq:12}` → `{subscribed,turnId,active,lastSeq,gap,replayed,…}` | 只订阅原话题可见回合，有缺口回读历史。`active=false` 不推断成功 |
| `bot/turn/status` | `{threadId,requestId}` → `{requestId,status,turnId?}` | 必须协商。可为 `running/completed/cancelled/failed/incomplete/unknown/not_dispatched`。原绑定不符无权查询，已获权但查无记录返回未知 |
| `bot/model/options`、`bot/model/set` | `{}` → 当前获准模型目录。`{model:"ollama/local-chat"}` → `{model:"ollama/local-chat"}` | 可选，另需选模许可。更新带外层操作号。目录收窄后拒绝旧选择，不返回密钥、请求头或隐藏模型 |

回合按 [原流式契约](../../../packages/mobile-protocol/src/bot-frames.ts)的 `bot/turn/delta` 和 `bot/turn/terminal` 分发，校验原回合、话题、连接和序号。未开放的方法返回 `capability/unavailable`，策略失效返回 `permission/denied`，无权模型返回 `turn/model-not-allowed`。通用写入和查证遵守 [06](06-模式共存与数据安全.md)。
