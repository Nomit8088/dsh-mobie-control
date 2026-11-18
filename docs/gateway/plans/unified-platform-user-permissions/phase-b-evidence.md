# 阶段 B Gateway 隔离实施证据

阶段 B 控制面经 2026-11-18 整改复核通过，见[复核第 8 节](phase-b-review.md#8-整改独立复核2026-11-18)。[首次独立验收](phase-b-review.md)判定不通过，原结论与基线保留。所属模块为 Gateway。验证日期为 2026-11-18，Windows、Node.js 24.14.1、pnpm 11.7.0。工作区基线为 `master` 的 `3a16f2bb9864f167e3c2c1290d1e0b460d39f616`，开始前已有阶段 A 的文档、共享协议、bridge 生成物及探针的已跟踪改动和未跟踪文件。本阶段在该工作区上接线，保留这些内容。运行环境使用临时数据目录、本机端口、生成的测试密钥与独立 SQLite 见证。阶段 C 消费端所需 HTTP 接口、状态边界、错误映射和脱敏示例见[阶段 B 契约](phase-b-contracts.md)，启动方式见[网关运维](../../operations.md#阶段-b-隔离平台控制面)。

## 工作项 7–13

| 工作项 | 实现与隔离验证 |
| --- | --- |
| 7 数据与首管 | 主库和见证各有 SQLite 标记，校验在初始化和清理前。真实子进程并发首管恰有一个成功。测试拒绝公开首管、未来版本及未可信的 WAL，并比较主库与 sidecar 字节。旧分发的状态与审计命令独立以只读方式检查。[存储和进程测试](../../../../packages/gateway/test/platform-storage.test.mjs) |
| 8 用户与口令 | Argon2id、时效与单次消费检查、重发替换、持久限流、受控本机恢复、口令变更与撤销在 SQLite 中验证。管理事务保护最后有效管理员，用户操作比较 `accountRevision` 并在重放前检查当前角色。[身份测试](../../../../packages/gateway/test/platform-identity.test.mjs) |
| 9 Web 与管理 | 最低入口覆盖登录、退出、用户、激活与重置、实例和登记审核、成员和手机授权以及控制状态。HTTP 集成检查 Cookie、Origin、CSRF、非管理员、旧 token 和真实账号审计。管理页显示中心状态和独立的主机状态。[Web 入口](../../../../packages/gateway/src/platform-web.ts) |
| 10 App 登录 | 设备持钥证明绑定请求和可信上下文，持久挑战消费跨重启生效。15 分钟访问凭据和 30 天登录绝对期限分别校验。同参数并发刷新只推进一次，在 30 秒进程内窗口恢复已提交的丢响应。过窗、下一次轮换或重启后需按接口重新认证。[HTTP 集成](../../../../packages/gateway/test/platform-http.test.mjs) |
| 11 登记与授权 | 实例钥和账号登记钥分别固定，审核、成员和手机授权分开。限制及恢复更新主体 epoch，保留撤销历史。中心在模式和授权确认前阻断租约。隔离 host/device 客户端使用真实签名，测试所用能力证据仅由进程内认证夹具提供。[控制域测试](../../../../packages/gateway/test/platform-control.test.mjs) |
| 12 租约与撤销 | keyset、签名时间、签发高水位和独立见证持久化。签发先校验完整寿命，预留撤销期限。租约与 logout 共享事务边界。并发 HTTP 请求验证 L1 的 logout 与签发串行，撤销覆盖最后已签到期并保留至 `retainUntil`，L2 可继续签发。签名后提交失败无可发布结果。[签发实现](../../../../packages/gateway/src/platform-signing.ts) |
| 13 控制与 ACK | 记录原操作 ID、摘要、期望修订、逐 host 投递游标、有效策略和终结结果。r7 → r8 blocked → r9 revoke 保持原 mode/owner，r8 维持 blocked。unknown 模式可让后续限制性操作推进，增权仍受阻。ACK 验证实例、原投递、摘要、修订和游标，可通过原 ID 对账。[控制域测试](../../../../packages/gateway/test/platform-control.test.mjs) |

## 故障验证与边界

- 实际子进程退出覆盖首管提交前和主库提交后、见证更新前的窗口，进程重启可识别主库领先一代。恢复旧主库而保留见证时阻断授权。主库和见证一起被恢复到同一旧时间点无法由本地文件独立识别，部署必须将见证放在独立恢复域。
- 事务故障注入覆盖 ACK 入库失败、已提交 ACK 响应丢失、签名后提交失败以及撤销事务回滚。轮询重取未消费 outbox 的固定内容，重取 ACK 按原 ID 返回相同结果。HTTP 测试在刷新事务提交后注入响应丢失，核对同一请求的恢复窗口及重启边界。
- SQLite 配置 `synchronous=FULL`，测试证据覆盖进程退出与注入存储故障。实际断电、磁盘缓存和文件系统耐久性未测试。生产恢复若无法证明高水位，需停止签发并重新建立信任。
- A-04 仍需真实 Mac Serve 和 Android 内嵌 Tailnet、DNS/SNI/CA、重定向与生命周期验证。A-05 保持 bridge 包内 provider 路线，完整 catalog、所有宿主写者及持久提交与 ACK 待实现和验证。生产初始模式、模式转换和依赖授权继续受门槛约束。版本发布目录等属于阶段 E。

## 验证命令

从仓库根执行。最终命令结果记于下表。

| 命令 | 结果 |
| --- | --- |
| `pnpm build:gateway` | 通过。重建共享依赖及 Gateway 的 JS、声明产物。阶段 B 未改共享协议源码 |
| `pnpm typecheck:gateway` | 通过 |
| `pnpm test:gateway` | Windows 沙箱中的默认测试进程隔离遇到 `Error: spawn EPERM` |
| `node --test --test-isolation=none packages/gateway/test/*.test.mjs` | 116 通过、0 失败、2 跳过。两项分发符号链接用例缺 Windows 权限。显式子进程用例仍启动真实子进程 |
| `pnpm docs:check` | 默认检查器所用的 Node 到 Git 的管道被 Windows 沙箱拒绝，报 `spawnSync git EPERM` |
| 仓库 `checkDocuments` 与归档 catalog | 使用文件描述符接收相同 `git ls-files` 参数的输出，核对 114 份 Markdown、1384 个本地链接和归档目标，0 错误 |
| `git diff --check` | 通过。另检查 51 份新增源码、测试、文档和生成物的行尾空白 |

## 2026-11-18 实施整改

以首次独立验收的 B-01、B-02 为范围，基线仍为 `3a16f2bb9864f167e3c2c1290d1e0b460d39f616` 上的未提交阶段 B 工作区。

- B-01 模式 ACK 以原投递修订和已应用策略基线结算，仍检查待决操作 ID 和独享成员不变量。只推进期望修订的限制性变更进入模式确认快照，随后按自身游标投递和确认。SQLite 回归覆盖在途注销、手机授权撤销、实例及目标账号停用，以及 `unknown` 后独立撤销与更高完整快照两种对账顺序。HTTP 签名集成覆盖模式投递后注销、签名模式快照携带撤销、下一游标撤销签收。
- B-02 控制意图仅接受四个顶层字段。HTTP 回归用相同操作 ID 验证 `status`、`requestedBy`、`desiredRevision` 及未知字段均返回 `400 request/invalid`，随后合法请求仍可创建操作，审计主体由会话决定。

`pnpm build:gateway` 和 `pnpm typecheck:gateway` 通过，已重建 Gateway `lib`。默认 `pnpm test:gateway` 遇到 Windows 沙箱 `spawn EPERM`。以 `node --test --test-isolation=none packages/gateway/test/*.test.mjs` 复跑全套，121 通过、0 失败、2 项既有分发符号链接用例因 Windows 权限跳过。`pnpm docs:check` 在本沙箱仍遇到 `spawnSync git EPERM`。以文件描述符传递 Git 清单后，仓库检查逻辑核对了 115 份 Markdown、1452 个本地链接及归档目录，0 错误。`git diff --check` 和新增整改文件的行尾空白检查通过。

整改结果等待独立复核，阶段 C 准入及 A-04/A-05 真实能力门继续阻断。

## 独立验收重点

- 核对未知 SQLite、旧主库恢复、双文件恢复域、首管和最后管理员并发。运维验证需留存真实文件系统与 ACL 证据。
- 核对错实例、错设备钥、跨账号审核、失效 epoch、访问凭据自然到期和逐登录撤销。真实 Serve 接入后复跑 Cookie、配置 origin、上游 Host 和 TLS 失败路径。
- 复核中心 ACK 的 r8 blocked、unknown、跨实例、乱序和丢响应。C/D 联调同时观察 bridge 实际落盘、返回 ACK 与重启后的服务围栏。以原 ID 追踪模式确认、签名策略、撤销以及拒绝增权的各个状态。
- 复核 keyset 轮换的预分发窗口、签发覆盖与签名高水位，演练旧钥丢失、过期和签发中断恢复。真实部署记录独立于本次隔离结果。
