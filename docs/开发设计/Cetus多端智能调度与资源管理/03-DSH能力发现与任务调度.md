# 03 DSH 能力发现与任务调度

[总体设计](00-总体架构与产品设计.md) · P3 · 目标设计

## 需求功能简述

同一个 Bot 能找到不同电脑上的项目，接续本机已有会话，或在已注册工作区新建会话。用户核对一次目标与范围后可以持续交流。专业判断由目标 DSH 完成。目标不唯一时展示短名单，无法落实执行限制时不得派发受限工作。

## 详细设计

#### 关键模块的细节设计(表结构说明/数据字典等)

当前 [Bot 工具](../../../packages/bot-runtime/src/capabilities/dsh-dispatch.ts)支持单次确认的创建、续发和停止。[节点实现](../../../packages/bot-runtime/src/dsh-dispatch.ts)会话枚举单次最多 50 条，摘要最多 8 段、每段最多 600 字符。[Bridge](../../../packages/dsh-mobile-bridge/src/bridge.ts)支持搜索和分页，当前 Bot 的列表工具没有完整翻页能力。第一页没找到不能推断无历史会话。

| 选择步骤 | 确定性证据 | 不确定时 |
| --- | --- | --- |
| 识别任务 | 先验证引用卡片或显式任务 ID，再查同空间工作项类型、编号、仓库与版本族 | 重名、不同版本或多个活跃绑定时展示标题、工作区、状态和最后活动时间 |
| 选择主机 | 新任务按显式目标、项目偏好、唯一就绪主机排序。恢复沿用原主机 | 用户指定与绑定冲突进入交接预览。原机离线仍绑定原机 |
| 选择项目 | [02 的环境映射](02-环境管理与跨平台Skill规范.md)加已登记工作区和实际仓库核对 | 缺工作区给出注册入口，不从模型文本拼目录 |
| 选择会话 | 有绑定直接查 ID。用户要接续时，在选定工作区分页搜索可见会话，核查最近原文、归档及运行状态 | 语义仅排序。搜索不完整则提供继续查找和显式新建，禁止静默重复创建 |
| 选择动作 | 已安装的真实技能、执行端、平台映射、Bot 开关、空间授权及所有连接器同时满足 | 不可用只解释本人可见的缺项，禁止调用其他身份或自动改写任务 |

Windows 首轮核对的 DSH `0.2.2-rc.1` 提供 `SessionSkillCatalog.list({sessionId})`，查询用户可调用元数据。`modelInvocable` 表示是否向模型公开，不能证明可执行或具备强制隔离。[Windows 隔离探针](../../shared/implementation-facts.md#windows-上的-skill-目录与消息受理)已确认，工具守卫与用户入口展开分属不同阶段。新建会话可先用安装回报筛选，用户确认创建后才建空会话，再按真实会话复核目录。失败标记「已创建，未派发」，保留会话坐标，重试只复核这一份。用户主动调用的别名保留显式调用证据。

#### 模型设计

| Bot 节点记录 | 字段与约束 |
| --- | --- |
| `task` | `taskId,Scope,originThreadId,taskThreadId?,kind,workItemId?,versionFamily?,title,state,revision`。同一工作项不同版本可有多个任务，业务编号仅作索引 |
| `task_binding` | `taskId,target,sessionId?,source=created/resumed,handoffFrom?,revision`。同一账号、主机、会话只允许一个活动写绑定，跨空间复用要求显式交接 |
| `task_grant` | [00 的 Grant](00-总体架构与产品设计.md)加 `contextDigest,skillIds[],connectorRevisions,deviceEpoch,revokedAt?`。任务结束、撤销或签发主体变化即失效 |
| `task_route` | `routeId,taskId?,target,action=create/resume,catalogRevision,readiness,expiresAt`。新建时 `prepare` 才分配任务 ID。候选短期有效，不含本机绝对路径 |

离线主机只可凭仍有效的上次映射生成待核实候选。没有唯一项目或工作区时仅保存意图，禁止预授权自动执行。恢复后重新获取候选，原映射、动作、任务内容或权限修订发生变化时，旧确认不能复用。目录的有效期与离线任务本身的有效期分别校验。

本次动作按范围记录，例如 `discuss`、`inspect`、`writeCode`、`test`、`publishMR`。`inspect` 是否允许在独立位置生成分析文档须在卡片明确展示。用户要求「不写任何文件」时禁止建档，Skill 强制要求写文件时暂停并解释。`writeCode` 不包含推送、外部评论和删除。一个需求可顺序使用设计、开发和评审技能，切换时检查依赖与新增动作。

#### 流程图/时序图

```mermaid
sequenceDiagram
  participant A as App
  participant B as Bot Runtime
  participant G as Gateway
  participant H as Bridge
  A->>B: 查找任务或项目
  B->>G: 按本人已授权主机申请租约
  B->>H: 查询可见工作区和候选
  B-->>A: 确认目标、原文包、动作与有效期
  A->>B: 确认预览摘要
  B->>H: 复核映射，创建或关联原会话
  H-->>B: 返回会话、技能目录与可强制的限制
  B->>H: 发送已授权的原文指令
  H-->>B: 受理或返回待核实状态
```

#### 升级方案

现有 `/mobile/bot-v1` [明确禁止](../../shared/protocol.md#bot-dsh-调度协议)宿主审批、文件、设备、目录树、权限修改等方法。保留原帧和白名单。为受管任务拟增独立 `/mobile/bot-v2`，Gateway 签名扩展目录声明端点、SPKI、能力与到期时间，沿用固定 owner、Tailnet、短租约、双向挑战和授权代次检查。签名用途、受众、握手 transcript 分离，direct 与 relay 都验证精确路径及目标。旧客户端不能通过 v1 接续受限会话或改发相同动作。

主机启用受管模式前验证宿主能否按来源执行限制。若不能防止受限业务通过通用文本或脚本越权，**禁用该主机的 Bot 自由派发写入口和无法保证的受管执行**，仅开放已证明的读取与本人工作台。启用时同步收紧旧通道，旧节点不满足条件时不签发旧写授权。禁止自动降级，不能仅用关键词过滤或提示词充当权限控制。此项为上线前技术验证，未声称既有 DSH 已支持。

#### 伪代码参考

```text
if bound and requestedHost != null and requestedHost != bound.host: return handoffPreview
route = resolveWithinAuthorizedScope(request, binding, registeredProjects)
if ambiguous or stale: return choices
if offline: persistIntentWithoutLease()
else if !enforceable(route, actions): return unavailable
else if !matchesActiveGrant(route, actions, revisions): return preview
else: revalidateLeaseThenDispatchStableCommand()
```

#### 接口改动

App 由私聊协商 `bot/v1/tasks`。任务确认仅授权该任务的后续交流。Bridge 执行每个动作前后核验主机权限与有效期，节点同步核验 Bot 开关、实际连接器及空间。新增动作、主机切换、项目或工作区变化要求重新预览。既有确认卡已明确同一作用范围和摘要时不弹第二次。宿主本身的审批仍由本人在原通道处理。

#### 其他

复用 [Gateway 主机授权](../../../packages/gateway/src/platform-bot-dsh.ts)，保持 `exclusive` 固定所有者在 App 开通、管理员只能撤销的规则。任务级许可只持久化可核对的授权记录，不能延长现有 25 秒主机租约。短租约失效时重新证明。主机关联只指向原会话，解除关联不删除或停止会话。非交互定时任务和共享群聊不挂载受管派发。停止请求显式绑定当前执行回合，见 [06](06-离线恢复与并发调度.md)。

## 验收check_list

- [ ] 「继续昨天的 KLC」有两个候选时用户能选定，后续按稳定 ID 恢复，不把标题当身份。
- [ ] 已关联任务在原机离线时进入等待，未换机。重复确认不会产生第二个会话。
- [ ] 直接输入被停用的业务技能名称、续发旧任务、调用传统入口均不能获得已撤销能力。

## 影响范围

Gateway 签名目录与租约、共享协议、Bridge、节点任务表和 App 主机选择。普通直连 DSH 保留用户原有体验；本地操作改变当前目标时触发远端复核。

## 工作项拆分

预估 **48 人时**。候选检索 6，绑定与迁移 6，签名和通道协商 8，主机约束探针 6，权限执行 8，预览确认 6，兼容回归 8。宿主缺失强制能力时另行评估宿主扩展成本。

## 主要功能场景&自测场景check_list(复杂功能必须)

- [ ] 首次派发后连续三次原文回复无需重复派发审批，开始修改代码要核对新动作，Push 不被顺带同意。
- [ ] 确认后更换工作区、连接器账号或主机 owner，旧授权无法继续。清理展示中的过期候选。
- [ ] 第 51 条候选命中时可以继续分页，点选已归档会话不自动解档。新会话创建后标题设置失败不重新创建。

## 接口文档

拟新增方法如下，统一身份及写入字段见 [00](00-总体架构与产品设计.md)。

| 通道与方法 | 输入 → 返回 | 处理 |
| --- | --- | --- |
| App `bot/task/resolve` | `threadId,messageIds[],hostId?,projectId?,taskId?,cursor? → routes[],nextCursor?,reason?` | 只读，返回 `ready/ambiguous/offline/unavailable` |
| App `bot/task/prepare` | `routeId,contextId,actions[],offlineMode? → taskId,previewId,digest,expiresAt` | 保存待确认任务，预览来自 [04](04-任务上下文与语义保真.md) |
| App `bot/task/confirm` | `taskId,previewId,digest,decision=allow/deny → grantId?,state` | 一次消费，拒绝不派发 |
| App `bot/task/detach` | `taskId → state` | 停止追踪和待发消息，提示原机执行状态 |
| Gateway `POST /api/v1/bot-nodes/task-leases` | `accountId,hostId,grantEpoch,purpose,taskId?,scopeDigest,requestedCaps → signedLease` | 仅本人授权节点，独立受众，不含正文。`discover` 无任务 ID，仅限目录与候选查询；`task` 必须有任务 ID，不能用发现租约发送 |
| Bridge `task/discover` | `workspaceId?,sessionId?,query?,cursor? → projects,sessions,skills?,enforceableActions,nextCursor?` | 按已授权范围分页，目录去绝对路径 |
| Bridge `task/bind` | `taskId,target,action,authorizationDigest → bindingRevision,sessionId,checks` | 新建时仅允许已登记工作区。失败返回可核对原操作的坐标 |

例：项目 `kingeye-v4`、工作项 `p130_14583`、动作 `[inspect]` 已授权，下一条补充说明继续原会话。若提交 `[writeCode]`，节点返回 `needsConfirmation` 并列明新增范围，不发送指令。
