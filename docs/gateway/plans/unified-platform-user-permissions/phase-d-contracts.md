# 阶段 D 会话共享与对象隔离契约

状态为隔离实现，待真实验收。适用于 Bridge、Gateway、App 与共享协议的阶段 D 工作项 21–29。生产共享、初始平台模式、模式转换和依赖的业务授权仍受 A-05 门控。A-04 仍约束真实 Android 与 Serve 链路。阶段 D 的源码内测试能力只用于隔离数据目录、端口、身份和密钥，普通启动配置无法启用共享。A-05 仍需证明真实会话根下的全部写者围栏、可信创建记录和完整清单，以及独立恢复域高水位。总体范围见[总体设计](../unified-platform-user-permissions.md)，前置条件见[阶段 C 契约](phase-c-contracts.md)。

## 1. 会话归属与对象访问（D21、D22、D25）

- `Principal` 来自当前已验证绑定和租约。共享模式下，只有具备当前实例业务授权的 owner 或 ACL 收件人可访问关联对象。只有 owner 可写共享 ACL，平台管理员身份本身不授予内容或共享权限。owner 被停用以后，仍在 ACL 中且持有有效实例授权的其他收件人可继续访问。
- 列表、搜索、分页和工作区集合使用当前可见会话集合，直接访问历史、订阅、投影、附件、交付物、预览和关联操作时重新检查会话授权。无访问的对象按不可见处理。共享模式下，未分配和结果未明的会话不进入正常业务结果。共享 RPC 白名单按 Bridge 实际能力协商，客户端不得从 host-local `mobile/v2` 的方法表推断共享能力。通用宿主命令执行和全局工作区管理留在既有本机通道。会话设置和目标写入在实际调用前复核当前会话权限。实现见[Bridge 分派](../../../../packages/dsh-mobile-bridge/src/bridge.ts)和[会话权威](../../../../packages/dsh-mobile-bridge/src/platform-session-service.ts)。
- `session/create` 和 `session/fork` 先提交意图和宿主已派发标记，再调用宿主一次。记录宿主实际返回的 ID。创建提交依赖同一会话根下完整、协调的宿主清单和可绑定到原操作的完成记录。完成记录须匹配实例、原操作 ID、创建者、规范请求摘要和源会话，并证明该 ID 新建或可安全复用空会话。空内容、相似标题和请求里的候选 ID 本身缺乏归属证明。结果未明时隔离候选，缺真实 ID 时冻结可能属于该操作的新发现对象。提交所有者、私有 ACL、操作结果和审计后才发布目标。fork 的 owner 为调用者，目标从空共享列表开始，源 ACL 保持原状。实现见[会话权威](../../../../packages/dsh-mobile-bridge/src/platform-session-service.ts)。

## 2. 实验室线协议与短回执（D22、D29）

业务保留阶段 C 的精确 `/mobile/v3` 路径、canonical JSON 帧及 `account/context/v2`、`platform/lease/v1`、`session/access/v1`。App 在发帧边界统一将握手和业务请求按规范序列化。在共享及固定 owner 独享模式，Bridge 均拒绝非规范帧。共享模式下的会话访问接口如下。字段校验见[共享定义](../../../../packages/mobile-protocol/src/platform-session-access.ts)。

| 帧或方法 | 数据 | 约束 |
| --- | --- | --- |
| `session/access/get` | `{sessionId}` | 当前会话访问者可读。 |
| `session/access/set` | `{sessionId, sharedWith, expectedRevision, operationId}` | owner 提交目标收件人全集及读到的 ACL 修订。空集清空共享，禁止重复或把 owner 加进收件人全集。 |
| 上述两方法的响应 | `{sessionId, ownerAccountId, sharedWith, accessRevision, canManageSharing}` | `canManageSharing` 由当前授权计算，收件人不能用读能力写 ACL。 |
| `session/access/revoked` | `{t: "session/access/revoked", sessionId}` | 发给此会话中失权的收件人，触发按会话清理。 |
| `POST /api/v1/bridge/share-authorizations` | `{operationId, sessionId, expectedAclRevision, sharedWithAccountIds, ownerLease}` → `{receipt}` | Bridge 使用 `session-share` 宿主证明，`ownerLease` 为已签名 `business-lease`，回执用途为 `session-share-receipt`。 |

Gateway 校验宿主证明、当前 owner 租约及候选账户的实例成员资格，签发绑定宿主、会话、owner、原操作、预期 ACL 修订、规范目标集合摘要和随机 nonce 的短回执。相同宿主、账号和原操作 ID 的精确重试可重取有效回执，重试不延长截止时间。Gateway 校验实例资格，Bridge 以本机 ACL 确认实际会话 owner。Bridge 在联网返回后重新检查调用者、owner、收件人资格和预期修订，验证回执签名、用途、受众、截止时间及目标摘要。一次 authority 提交完成 ACL CAS、消耗 issuer 和 nonce、记录原操作结果及审计。回执有效期上限为 60 秒，nonce 由 Gateway 随机生成 32 字节。实现见[Gateway 签发](../../../../packages/gateway/src/platform-api.ts)、[回执校验](../../../../packages/mobile-protocol/src/platform-share.ts)和[Bridge 提交](../../../../packages/dsh-mobile-bridge/src/platform-session-service.ts)。

会话修订用于 ACL CAS。每个收件人的授权代次独立推进，仍保留在目标中的收件人无需退役。移除后重新加入会取得新代次，旧订阅、读取句柄和在途发布不会恢复授权。Bridge 在发布前重验授权，并按受影响连接和会话退役订阅、pending、通知、文件、预览和附件；App 依据当前连接及会话退役相关界面状态和通知。阶段 D 的 App 接线包含 owner 编辑、收件人只读和 fork 提示。fork 复制到私有目标的历史不会因后来失去源会话权限而删除。实现见[Bridge 发布](../../../../packages/dsh-mobile-bridge/src/bridge.ts)和[App 平台业务](../../../../apps/mobile/src/store/platform-business.ts)。

共享 `session/search` 仅在宿主支持按完整可见 ID 集合过滤的查询时公布。请求 `{query, archived?, cursor?}`，响应 `{items, hasMore, nextCursor?}`。续页绑定主体、查询、归档条件和授权集合，游标失效或串用时以 `protocol/args-invalid` 和 `details.restart: true` 提示从首页重查。保持宿主相关度顺序。

共享通知回放使用已认证收件人作用域，断线后可用同一作用域和游标静默恢复。回放重新校验会话授权代次，明确取消订阅删除回放窗口。共享 Android 系统通知支持打开会话，经原生 inbox 校验后，由 App 重新建立或核验连接，再向 Bridge 检查当前 ACL。审批与提问答复在正常 App 业务页面操作。

## 3. 原操作查询与业务写入（D21、D26–D28）

共享模式的 `session/create`、`session/fork`、`session/send`、`session/stop`、`session/queue/update`、`approval/respond`、`question/respond` 和 `session/access/set` 携带原始 `operationId`。ID 格式为 `bop_` 加 16 个随机字节的无填充 base64url 编码。每个宿主按账户和 ID 定位业务记录，记录真实 actor 的 `Principal`，并以服务端规范化请求的摘要校验重试。同一作用域和 ID 改变请求内容返回 `operation/conflict`。相同请求获取当前授权允许的已记录结果，不再次调用宿主。ACL 写入重试使用原 `session/access/set` 请求。当前 owner 权限及操作记录仍有效时，精确重试可取回原结果，即使已有更新的 ACL 修订。读取最新 ACL 使用 `session/access/get`，其在途响应仍校验当前修订。

记录态包括 `intent`、`host_dispatched`、`host_recorded`、`unknown`、`committed` 和 `failed`。业务写入未获证据时以 `operation/unknown` 和 `details.operationId` 回传原 ID。调用方使用 `session/operation/get {operationId}` 查询业务账本，可以得到 `{operationId, status, sessionId, requestId, messageId, sequence, error}`。查不到或已失去相关会话访问时按不可见处理。创建未提交前，查询隐藏候选 `sessionId`。紧接提交失败或重启后仍使用原 ID 对账，已派发但证据不足的原操作保持未知，禁止重派发。发送的宿主 `requestId` 按宿主、真实操作者账号及原业务 ID 派生，账本保留原业务 ID、派发时的 owner 和宿主使用的 `requestId`。`accepted` 确认该方法受理状态，聊天或回合的进度继续由事件及历史提供。实现见[共享业务分派](../../../../packages/dsh-mobile-bridge/src/bridge.ts)和[业务账本](../../../../packages/dsh-mobile-bridge/src/platform-session-service.ts)。

审批/答题使用实际调用者的设备、binding、pending ID、交互种类、原业务 ID 和规范答复摘要。仅匹配原尝试的肯定结算证据才将未知升级为已提交，且仍检查源会话授权代次。竞争答复和不同 payload 不继承他人的成功证据。当前 App 发送业务 ID，并在未能确认 fork 或共享变更时提示刷新核对。原 ID 查询契约由 Bridge 提供，App 尚未接入按原 ID 自动对账。实现见[Pending 证据](../../../../packages/dsh-mobile-bridge/src/pending.ts)和[App 平台业务](../../../../apps/mobile/src/store/platform-business.ts)。

## 4. 模式转换与首次 owner 分配（D23、D24）

`instance.mode.set` 通过 Gateway 控制账本提交。隔离验证的初始共享及模式转换要求 Gateway 对实例和宿主公钥的有效测试证明，以及 Bridge 绑定同一实际会话根的同步全写者围栏、完整清单和可信水位。Bridge 在围栏内把 ACL/模式更新和中心冻结的完整签名策略与本机控制结果一次提交，再发送精确 ACK。更高修订的限制性控制沿用阶段 C 的收敛规则。阶段 C 的固定 owner 整域认领继续采用原专用入口。实现见[Bridge 控制消费](../../../../packages/dsh-mobile-bridge/src/platform-control.ts)和[Gateway 控制账本](../../../../packages/gateway/src/platform-control.ts)。

- Gateway 对原冻结提案校验精确应用摘要。已消费的 `unknown` 按原控制 ID 对账，仅在当前协调证据与冻结修订仍匹配时续做。更高修订已应用时不重放旧模式。
- Gateway 在认证控制轮询中报告尚未送达的限制修订。Bridge 先持久化限制围栏，再尝试较早的 ACK。围栏有效期间暂停实例业务准入，重启后继续生效，直到相应的已验证限制落盘。中心控制账本继续按原顺序对账。
- 独享转共享按完整清单保全原独享 owner，已有兼容归属维持原样。存在不一致 ACL、隔离候选或未结操作时阻断。
- 共享转独享要求所有清单会话已归属目标独享 owner，ACL 无残留共享，并排除其他账户的有效实例成员或手机授权。未知、未分配、他人所有的会话和未结操作阻断转换。阶段 D 夹具不提供独享模式直接换主，固定 owner 认领域也不进入上述互转。

Bridge 对已应用共享模式报告最多 100 条受限元数据，中心在内存维护最近报告。报告须来自已核验的 Bridge 并与已应用策略相符。实例变更、策略过期、报告满 60 秒或 Gateway 重启后须重新报告。API 及首次分配流程如下。实现见[报告格式](../../../../packages/mobile-protocol/src/platform-session-access.ts)、[Gateway 校验](../../../../packages/gateway/src/platform-control.ts)和[Bridge CAS](../../../../packages/dsh-mobile-bridge/src/platform-session-service.ts)。

| 入口 | 请求与响应 |
| --- | --- |
| `POST /api/v1/bridge/reports` | 使用 `host-control` 宿主证明上报 `{policyRevision, sessions: [{sessionId, workspaceId, createdAt, status, aclRevision}]}`，成功返回 `{observedAt}`。`workspaceId` 和 `createdAt` 可为 `null`。`status` 为 `unassigned` 时 `aclRevision` 为正整数，为 `unknown` 时为 `null`。报告不含标题、目录路径、正文和子对象。 |
| `GET /api/v1/admin/instances/:hostId/unassigned-sessions` | 管理员 Web 会话可读 `{hostId, policyRevision, observedAt, fresh, sessions}`。报告缺失或陈旧时 `fresh: false` 且 `sessions: []`。 |
| `POST /api/v1/admin/control-operations` | 使用管理员 Web 会话、Origin 与 CSRF 校验提交 `{type: "session.owner.assign", operationId, expectedRevision, payload: {hostId, sessionId, ownerAccountId, expectedAclRevision}}`。该 `operationId` 属于控制账本，格式为 `op_` 加 16 个随机字节的无填充 base64url 编码。`expectedRevision` 为中心实例期望修订，`expectedAclRevision` 来自同实例的新鲜 `unassigned` 项。 |

中心确认目标 owner 启用且是实例成员，核对新鲜报告并冻结控制提案。Bridge 在同根完整清单、当前共享策略、当前 owner 为空和 ACL 修订一致等条件下首次分配并审计管理员 actor。`unknown` 项不可分配。客户端按原控制操作 ID 查终态，等待 Bridge ACK 后才把分配显示为已完成。分配后的 owner 使用常规业务授权访问，管理员只有在满足同一业务访问规则时才能看到内容。控制状态查询见[阶段 B 契约](phase-b-contracts.md)。
