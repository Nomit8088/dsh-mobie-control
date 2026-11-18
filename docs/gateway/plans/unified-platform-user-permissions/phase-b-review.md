# 阶段 B 独立验收：身份认证、授权与控制一致性

状态：已完成整改复核。**当前 B 控制面验收结论：通过（2026-11-18 整改复核；2026-11-18 首次验收“不通过”历史结论完整保留于第 1、5 节）**；**C / 生产业务准入条件：继续阻断（A-04 / A-05 仍开放）**。所属模块：Gateway 平台控制面与跨模块安全约束。验收范围为[主设计工作项 7–13](../unified-platform-user-permissions.md#工作项拆分)、[阶段 B 契约](phase-b-contracts.md)及[阶段 B 证据](phase-b-evidence.md)。

本报告严格依据工作区实际源码、测试、编译产物、CLI 进程与 HTTP 请求独立判定。首次验收不修改被验收源码、测试、既有文档或编译产物，不提交、推送、发布、安装、重启或部署。

## 1. 验收结论与使用边界

### 1.1 B 控制面验收结论：不通过

工作项 7–13 在隔离 SQLite 存储与见证防回滚、Argon2id 与一次性凭据消费、最低 Web HTML/JSON 控制台、App 持钥证明与 30 天刷新期限、登记/成员/手机授权独立校验、租约/keyset 寿命覆盖、r7→r8 blocked→r9 revoke 基础链路等方面已形成实质实现与可复跑隔离测试。

但本次独立审查与实测复现了 **1 项 P1 控制状态机并发死锁缺陷（B-01）** 与 **1 项 P2 控制请求严格字段校验不一致缺陷（B-02）**：

- **B-01（P1）**：`PlatformControl.ack` 对 `instance.mode.set` 的 `applied` ACK 错误要求 `host.desiredRevision === operation.desiredRevision` 与 `operation.expectedRevision + 1 === host.desiredRevision`，且在限制性并发下再以 `validateMode` 抛错阻塞队头。当模式切换处于在途未决状态或 `unknown` 状态时，只要期间发生用户注销触发的 `login-revocation` 或任何限制性撤销（仅推进 `desiredRevision` 而尚未有更高快照应用），主机正常提交 `applied` ACK 即被服务端以 `409 revision/conflict`（或账号/实例已停用时的 `403 permission/denied`）拒绝，**导致逐主机 outbox 队头永久卡死、后续 `login-revocation` 与限制性撤销无法投递**。
- **B-02（P2）**：`PlatformControl.submit` 未像同接口 `PlatformAuth.submitUserOperation` 那样先行执行 `platformExact` 精确字段校验，向 `POST /api/v1/admin/control-operations` 提交包含多余字段（如 `status`、`requestedBy`、`desiredRevision`）的实例/登记控制体时被静默覆盖并返回成功，而非按契约拒绝为 `400 request/invalid`（未造成 actor 越权，但违反严格输入契约与双分支一致性）。

按验收标准，存在 P1 阻断缺陷时阶段 B 控制面判定为**不通过**，交回实施会话整改并按原编号复核。

### 1.2 C / 生产业务准入条件：继续阻断

1. **阶段 B 门未闭合**：须先关闭 **B-01**、**B-02**，补齐相应并发与严格入参回归测试，重建 `packages/gateway/lib/` 并通过阶段 B 整改复核。
2. **阶段 A 遗留真实能力门持续生效**：即使阶段 B 后续整改通过，亦**不关闭** [A-04](phase-a-review.md#a-04--p1-能力缺口工作项-3-尚无真实平台网络验证)（真实 Mac Serve HTTPS + Android 内嵌 Tailnet/CA/SNI/3xx/生命周期）与 [A-05](phase-a-route-review.md#5-a-05-逐项关闭清单)（`A05-01～12` 宿主全入口协调、完整 catalog 与耐久 `PolicyStore.durableCommit`/ACK）。
3. **测试夹具隔离**：`platform-start` 生产 CLI 不接受控制能力夹具，初始平台模式、模式转换与业务租约签发在未具备已验证生产宿主能力前继续强制阻断。

## 2. 实际基线、范围区分与环境

- **工作目录**：`D:\dev\agent_dev\dsh-mobie-control`
- **Git 基线**：HEAD `3a16f2bb9864f167e3c2c1290d1e0b460d39f616`，暂存区为空；验收覆盖工作区全部已跟踪修改与未跟踪交付，未要求实施者先提交。
- **环境**：Windows、`Node.js v24.14.1`、`pnpm 11.7.0`；仅使用隔离临时目录、本机测试端口（`127.0.0.1:0`）、临时生成的 Ed25519 测试密钥与独立测试见证 SQLite。未接触任何真实账号、数据目录、Tailnet/Serve 或运行中服务。
- **验收前 Git 状态总计**：**223 条目**（**50 个 `M`**，**173 个 `??`**），较[阶段 A 复核](phase-a-review.md#92-复核基线范围与安装产物)的 161 条目（41 `M` / 120 `??`）净增 62 条目（其中含 `phase-a-review.md` 与 `phase-b-entry.md` 等既定文档及本轮新增 Gateway 交付）：
  - **既有阶段 A 保留（非阶段 B 代码改动）**：
    - `packages/dsh-mobile-bridge/lib/*` 19 项与 `packages/mobile-protocol/lib/*` 7 项仅换行规范化 `M`（共 26 项，Git 实质 diff 为空）。
    - 既有阶段 A 实质 `M` 且阶段 B 未扩展产品接线：**6 项**（`packages/mobile-protocol/src/index.ts` 与 `lib/index.{js,d.ts}`、`packages/dsh-mobile-bridge/test/device-sdk-prototype.test.mjs`、`tools/bridge-probe/README.md`、`tools/tls-lab/README.md`、`docs/bridge/plans/tailscale-multi-device-isolation.md` 共 7 项）。
    - 既有阶段 A 未跟踪交付：**122 项**（`packages/mobile-protocol/` 36 项、`tools/bridge-probe/` 72 项、`tools/tls-lab/` 8 项，及 `docs/gateway/plans/` 下主设计与 `phase-a-*` 5 项、`phase-b-entry.md` 1 项）。
  - **阶段 B 新增与修改范围**：
    - Gateway 新增未跟踪文件 **49 项**：`packages/gateway/src/` 15 项（14 个 `platform-*.ts` 与 `sqlite-inspect.ts`）、`packages/gateway/lib/` 30 项（对应 `.js`/`.d.ts`）、`packages/gateway/test/` 4 项（`platform-storage.test.mjs`、`platform-identity.test.mjs`、`platform-control.test.mjs`、`platform-http.test.mjs`）。
    - Gateway 已跟踪 `M` **8 项**：`packages/gateway/src/cli.ts`、`src/db.ts`、`lib/cli.js`、`lib/db.js`、`lib/db.d.ts`、`test/gateway.test.mjs`、`README.md`、`CHANGELOG.md`（其中 `cli.ts`/`db.ts` 接入 `platform-*` 与只读 `inspectSqlite`，`gateway.test.mjs` 仅将 `spawnSync` 改为文件描述符重定向以适配管道受限环境，业务断言未削弱）。
    - 阶段 B 新增计划文档 **2 项**：`phase-b-contracts.md`、`phase-b-evidence.md`。
  - **无法仅凭 Git 单工作树严格逐行拆分阶段 A/B 的范围**：**9 项共改文档 `M`**（[根 README](../../../../README.md)、[文档中心](../../../README.md)、[Gateway README](../../README.md)、[网关运维](../../operations.md)、[架构](../../../shared/architecture.md)、[兼容规则](../../../shared/compatibility.md)、[功能现状](../../../shared/feature-matrix.md)、[协议参考](../../../shared/protocol.md)、[安全模型](../../../shared/security.md)），其在阶段 A 已有 `M` 并于阶段 B 叠加了状态同步；经只读通读，当前表述均准确区分了“已隔离实现的 Gateway 控制面”与“尚未实现的 App/bridge 消费端及 A-04/A-05 门槛”。

关键交付原始字节 SHA-256（用于校验本次验收未改动任何待验交付）：

| 文件 | SHA-256 |
| --- | --- |
| [platform-store.ts](../../../../packages/gateway/src/platform-store.ts) | `f053e182b3115eb2d08326ae44328464670b6c9f756d0eda4e50463410066434` |
| [platform-auth.ts](../../../../packages/gateway/src/platform-auth.ts) | `9c5b202b4e6154eaf4fa63f629a9dceb88af2c0946a12d2885b146c1c6abd9e0` |
| [platform-control.ts](../../../../packages/gateway/src/platform-control.ts) | `a4ad324b7680118ab0e1200ccb5f0abebc20038b0ebe609d54e6728bcb9114d5` |
| [platform-signing.ts](../../../../packages/gateway/src/platform-signing.ts) | `5c8902114cc95b5c82212781fcbaf622424914042a2ee8f76e83934a7af0ae0f` |
| [platform-api.ts](../../../../packages/gateway/src/platform-api.ts) | `80d5cc28d9297ca026e8edcbd25f18745c27efa8a41d59513e835f5353bea3ee` |
| [platform-web.ts](../../../../packages/gateway/src/platform-web.ts) | `ba26b99130078f44c6666a4f41949102aaa9a5dff476d82cceed94a669ec4402` |
| [platform-cli.ts](../../../../packages/gateway/src/platform-cli.ts) | `823af9a699e5ffb0d80cc301eb4828d4dd1df6368aafb39fd281fc2c24274eea` |
| [platform-server.ts](../../../../packages/gateway/src/platform-server.ts) | `c14ca458cb495406e843c0e779a072146f92633bfb55caf1e06d124f67346e7b` |
| [platform-control-test-capability.ts](../../../../packages/gateway/src/platform-control-test-capability.ts) | `f9b4cb9c11c61dca4b6d515811a3f607176fca52cd1687de84b1c4391f85e124` |
| [cli.ts](../../../../packages/gateway/src/cli.ts) | `ac551fa59e572df6939d0ee3665fa57007036b596a934d97a61cc8b5054d3532` |
| [db.ts](../../../../packages/gateway/src/db.ts) | `2c4f6a5aea0e54329326b6f49df7523bc4f71f0a0feb06c9aefdba4b226d1332` |
| [phase-b-contracts.md](phase-b-contracts.md) | `57c114877c03d6b3ad8a0ce95a49bd9f357593076a96b5ac284b6ddc80f41b8a` |
| [phase-b-evidence.md](phase-b-evidence.md) | `06f7ca52107237ffcb3d4fa73d7d1898d5f5dc03c15441a2ec96bc3f62769200` |

## 3. 工作项 7–13 逐项矩阵与独立证据

| 工作项 | 需求与实现定位 | 独立验证证据 | 结论 |
| --- | --- | --- | --- |
| **7 数据与首管** | 独立 `platform.sqlite`（`user_version=1`, `application_id=0x43455450`）与库外见证库（`0x43455457`）；[platform-store.ts](../../../../packages/gateway/src/platform-store.ts#L65-L239)、[sqlite-inspect.ts](../../../../packages/gateway/src/sqlite-inspect.ts#L12-L28)、[db.ts](../../../../packages/gateway/src/db.ts#L14-L41)、[platform-cli.ts](../../../../packages/gateway/src/platform-cli.ts#L16-L66)、[storage 测试](../../../../packages/gateway/test/platform-storage.test.mjs#L119-L291) | 复跑 `platform-storage.test.mjs` 通过，并独立用编译 `lib/cli.js` 验证：1) 回滚日志、活跃 WAL 与已关闭 WAL 下的未来 schema 在 `platform-status`/`platform-audit`/`platform-init`/`status`/`audit` 前全部拒绝，目录内主库与 `-wal`/`-shm` 字节 SHA-256 零变化；2) `platform.sqlite` 冒充 `gateway.sqlite` 及见证放于授权目录内均拒绝；3) 不读取/迁移旧 `gateway.sqlite` 业务数据；4) 公开 `POST /api/v1/auth/bootstrap` 返回 `404`；5) 双真实子进程并发首管恰 1 成功 1 `operation/conflict`；6) `before-commit`/`after-commit` 故障注入可恢复且旧主库回滚被见证拒绝（`trust/rollback`）。注：主库与见证同刻一起回滚本地文件无法自证，依赖部署隔离见证域。 | **通过** |
| **8 用户与口令** | 用户名小写 ASCII 规范化唯一；Argon2id（`m=65536,t=3,p=1` 随机 16B salt / 32B tag）；24h 激活、30m 重置/本机恢复单次消费、重发互斥失效与 `account` 最后管理员事务保护；[platform-auth.ts](../../../../packages/gateway/src/platform-auth.ts#L102-L554)、[identity 测试](../../../../packages/gateway/test/platform-identity.test.mjs#L48-L177) | 复跑 `platform-identity.test.mjs` 通过，并独立核实：1) 激活/重置并发消费仅 1 次成功；2) 不 trim 口令、PHC 原串核对一致；3) 重发使旧凭据失效、`consumed_at`/`invalidated_at` 互斥约束；4) `localRecovery` 仅限非 disabled admin、记录 `local` 审计而不泄露凭据原文；5) `applyAccountPatch` 在 `BEGIN IMMEDIATE` 内校验 `role='admin' AND status='active' AND account_id<>?`，并发双管理员互降级测试确保持续存在 1 名活跃管理员；6) 持久限流（`platform_rate` 上限 4096 桶，失败同样计数）与并发 Argon2id 上限 `MAX_HASHES_IN_FLIGHT=2`。 | **通过** |
| **9 Web 与管理** | 最低可用 HTML 控制台与管理 JSON API；[platform-web.ts](../../../../packages/gateway/src/platform-web.ts#L20-L230)、[platform-console.ts](../../../../packages/gateway/src/platform-console.ts#L4-L168)、[platform-server.ts](../../../../packages/gateway/src/platform-server.ts#L30-L78)、[platform-http-wire.ts](../../../../packages/gateway/src/platform-http-wire.ts#L31-L127)、[http 测试](../../../../packages/gateway/test/platform-http.test.mjs#L180-L248) | 独立启动编译后 `cli.js platform-start` 并实操完整 HTML/HTTP 流程：1) `/activate` → `/login`（Cookie `__Host-cetus-platform` 为 `Secure; HttpOnly; SameSite=Strict; Path=/`，登录后轮换会话并清 `__Host-cetus-csrf`）→ `/` → `/admin/users/create`（明文一次性代码仅本次展示、HTML 转义、未进 `href`/审计）→ `/admin/control`（实例审核、手机审核、成员/手机授权、模式申请、重定向 `/admin/operations/<opId>` 查看结果）→ `/logout` 撤销；2) 校验 30m 闲置/12h 绝对到期、精确 `Origin`/`Host` 校验、忽略 `X-Forwarded-*`、重复/非规范 JSON 拒绝、旧分发 `admin.token` 返回 401/403、普通用户访问 `/api/v1/admin/*` 返回 403、错误用户名与错误密码同为 `401 auth/invalid` 且对未知用户名对称限流；3) 管理员本身无隐式租约权限。**遗留问题 B-02**：`control.submit` 未对主机/登记控制体先执行 `platformExact`，多余字段被静默覆盖而非 `400 request/invalid`。 | **部分通过（见 B-02）** |
| **10 App 登录与刷新** | 设备持钥挑战/证明、持久挑战一次消费、15m 访问凭据、30d 登录绝对期限、轮换与 30s 进程内安全重试；[platform-proof.ts](../../../../packages/gateway/src/platform-proof.ts#L13-L80)、[platform-api.ts](../../../../packages/gateway/src/platform-api.ts#L57-L215)、[platform-auth.ts](../../../../packages/gateway/src/platform-auth.ts#L247-L332)、[http 测试](../../../../packages/gateway/test/platform-http.test.mjs#L250-L323) | 独立重放签名请求验证：1) 挑战严格绑定 `origin`、`method`、`path`、`bodyDigest`、`deviceId`、设备公钥指纹与 `loginSessionId`，改写任意一字段均拒；2) 挑战在 `SAVEPOINT` 外持久 `consumed_at`，服务重启后重放稳定返回 `401 auth/replay`；3) 并发同 `requestId` 双刷新只推进一次 `rotation` 并返回相同新凭据，同 `requestId` 异参或不同 `requestId` 复用旧刷新令牌返回 `409 operation/conflict`；4) 刷新事务提交后注入响应丢失可在 30s 内存窗内用同 `requestId` + 新挑战恢复，超 30s、再次轮换或重启后返回 `401 auth/invalid`；5) 推进时钟至第 30 天边界多轮刷新后，15m access token 到期可正常刷新，**`absoluteExpiresAt` 始终保持首次登录 +30d 且到点即时失效**，错密钥被拒。 | **通过** |
| **11 登记与授权** | 实例键固定与账号级手机登记分离、成员与手机授权复合约束、主体代次、隔离夹具门控；[platform-control.ts](../../../../packages/gateway/src/platform-control.ts#L156-L457)、[platform-control-schema.ts](../../../../packages/gateway/src/platform-control-schema.ts#L1-L77)、[platform-control-test-capability.ts](../../../../packages/gateway/src/platform-control-test-capability.ts#L13-L43)、[control 测试](../../../../packages/gateway/test/platform-control.test.mjs#L82-L190) | 独立验证拒绝矩阵：1) “仅批准手机无成员”“仅成员无批准手机/缺手机授权”均无法签发租约或创建授权；2) 同物理 `deviceId` 由管理员与普通用户先后登录登记时，各自产生独立 `registrationId`，后者不继承审核，且普通用户在 `/auth/challenges` 即被 `403 device/not-approved` 拒绝借用前者 `registrationId`；3) 跨 host、跨 registration、换设备公钥、旧 `authEpoch` 均拒；4) 停用/恢复推进 `membershipEpoch`/`grantEpoch`/`registrationEpoch` 并保持原快照围栏，撤销手机后重登生成新 `pending` 登记无法复活旧授权；5) 实例自报字段在 `exact(...)` 即被拒，非确认/无夹具实例强制 `blocked`，无法靠伪造 ACK 越权。 | **通过**（实机租约签发仍受 B-01 在模式并发下的连带影响及 A-05 门槛约束） |
| **12 租约、撤销、时间与密钥** | 独立 Ed25519 keyset、签名时间 `platform-time`、签发高水位 `keyHistory`、完整对象寿命与撤销保留覆盖、L1/L2 串行隔离；[platform-signing.ts](../../../../packages/gateway/src/platform-signing.ts#L27-L209)、[platform-control.ts](../../../../packages/gateway/src/platform-control.ts#L588-L847)、[storage/control 测试](../../../../packages/gateway/test/platform-control.test.mjs#L192-L384) | 独立手写规范序列化器与 `node:crypto` `verify` 验证 `keyset`、`platform-time`、`business-lease`、`host-policy`、`login-revocation` 全通过且与 `platformSigningBytes` 逐字节一致；独立验证：1) `lease.expiresAt === min(issuedAt + 24h, loginAbsoluteExpiresAt)`，15m access token 过期后 24h 租约仍有效；2) HTTP 并发验证 L1 `logout` 与 `business-leases` 在 SQLite `BEGIN IMMEDIATE` 下串行，若先签发则 `LoginRevocation.maxIssuedLeaseExpiresAt` 覆盖最晚到期、`retainUntil >= max + 300s`，若先注销则签发即拒，同账号 L2 不受影响；3) `cleanupRevocations` 在 `retainUntil` 前或未获终结 ACK（含 `unknown`）时不清理；4) 短于对象寿命的 key/keyset、未满 24h 预分发的 `platform-publish-keyset` CLI、`maxSignedExpiresAt` 缩窗及已退役 `kid` 复用全部被拒；5) 生产 CLI `platform-start` 无任何能力夹具后门，强制拒签业务租约。 | **通过** |
| **13 控制与 ACK** | 控制账本、逐 host outbox、单头长轮询、`unknown` 对账及失败隔离；[platform-control.ts](../../../../packages/gateway/src/platform-control.ts#L241-L784)、[platform-api.ts](../../../../packages/gateway/src/platform-api.ts#L92-L135)、[control 测试](../../../../packages/gateway/test/platform-control.test.mjs#L98-L326) | 基础路径通过：`r7 → r8 blocked → r9 revoke` 维持 r7 `mode/owner`；`r8 unknown` 后仍允许 `r9` 限制撤销推进且拒绝正增权；重复 `operationId` 先检当前管理员权限再查重、异参返回 `409`；错误 `hostId`/未投递游标/篡改 `resultDigest` 拒绝；长轮询并发返回 `429 rate/limited` 且结束后释放槽位；`before-commit`/`after-commit` 故障注入未见提前发布。**但存在阻塞性缺陷 B-01**：当 `instance.mode.set` 在途（或 `unknown` 且尚无更高快照应用）期间发生并发 `logout`（`login-revocation`）或限制性撤销时，`ack(applied)` 因过严检查 `host.desiredRevision === operation.desiredRevision` 及 `validateMode` 而拒收并发前已生效的 `applied` ACK，造成 outbox 队头死锁。另确认 B 中正向成功 ACK 仅以进程内测试夹具模拟，不证明真实 bridge 耐久落盘。 | **不通过（见 B-01）** |

## 4. 独立复跑命令、结果及证据限界

以下所有命令均在验收基线工作区上于仓库根目录直接执行，未修改仓库测试正文或源码。

| 检查命令 / 方式 | 实际结果 | 范围与限界说明 |
| --- | --- | --- |
| `node node_modules/typescript/bin/tsc -p packages/gateway/tsconfig.build.json --outDir <isolated>` 与 `packages/gateway/lib` 比对 | **exit 0；52/52 文件清单一致，LF 规范化后 0 差异** | 证明提交前 `packages/gateway/lib` 与当前 `src/` 完全同步；未覆盖 `lib` 手改偏差 |
| `node node_modules/typescript/bin/tsc -p packages/mobile-protocol/tsconfig.build.json --outDir <isolated>` 与 `packages/mobile-protocol/lib` 比对 | **exit 0；58/58 文件清单一致，LF 规范化后 0 差异** | 证明共享协议产物与源码同步 |
| `pnpm typecheck:gateway` | **exit 0** | TypeScript 类型检查通过 |
| `pnpm test:gateway` | **exit 0；118 项：116 pass / 0 fail / 2 skip** | 本验收环境允许子进程管道，默认 runner 全部运行；2 项 skip 为原分发模块 Windows 文件符号链接权限跳过（`gateway.test.mjs`、`updates.test.mjs`） |
| `node --test --test-isolation=none packages/gateway/test/*.test.mjs` | **exit 0；118 项：116 pass / 0 fail / 2 skip** | 与实施证据口径一致复核，结果完全匹配 |
| `pnpm test:protocol` | **exit 0；132 项：132 pass / 0 fail / 0 skip** | 共享协议与整改反例全通过 |
| `pnpm release:check` | **exit 0** | `bridge 0.2.0`、`app 0.6.5 (vc 18)`、`gateway 0.0.0` 构建顺序与清单一致 |
| `pnpm docs:check` | **exit 0；114 份 Markdown / 1384 个本地链接 / 0 errors** | 含本报告新增前全仓文档链接；新增本报告后已再次重跑确认 |
| `git diff --check` | **exit 0** | 已有 tracked 差异无空白错误（含原有 LF/CRLF 提示） |
| 独立对抗与端到端脚本（于本地 `.tmp` 隔离目录与临时 `TEMP` 执行并在结束清理） | **复现 B-01、B-02；其余 CHECK 1–5 独立断言全通过** | 覆盖真实 `lib/cli.js` 全周期（`platform-init`/`bootstrap`/`start`/`status`/`audit`/`recover`/`publish-keyset`）、真实 HTML 表单端到端、30d/24h/15m 边界、独立 `node:crypto` 验签、未来 WAL 指纹对比与长轮询竞争 |

证据限界：

1. 本阶段所有正向模式确认、策略应用 ACK 与 `business-lease` 签发均来自**进程内已验签测试夹具**（`PlatformControlTestCapability`），不代表真实 bridge 的 `PolicyStore.durableCommit`、本地 `SessionAccess` 原子落盘或完整宿主协调已实现或通过。
2. SQLite 配置为 `synchronous = FULL` 的默认 rollback journal 模式，测试覆盖进程退出、多进程竞争与注入事务断点，**未在真实断电/磁盘写缓存关闭下测试物理存储耐久性**。
3. 真实 Tailscale Serve HTTPS 与 Android 内嵌网络（A-04）及宿主全写者/完整 catalog（A-05）本轮未测，保持开放。

## 5. 问题清单与可验证整改标准

严重程度定义：**P1** 为破坏控制/安全/可用性状态机核心不变量的阻断问题；**P2** 为契约严格校验一致性或边界缺陷。首次验收按规定只记录不代修。

### B-01 / P1：`instance.mode.set` 的 `applied` ACK 校验过严，并发登录注销或限制性撤销时被拒并导致 outbox 死锁

- **定位**：[platform-control.ts](../../../../packages/gateway/src/platform-control.ts#L743-L753)（另见 [validateMode](../../../../packages/gateway/src/platform-control.ts#L392-L399)）
- **复现条件**：
  1. Host H 处于已确认 `exclusive`（或 `shared`）模式（`appliedRevision = 4, desiredRevision = 4`），且某账号会话 L1 已在该主机签发过租约。
  2. 管理员提交 `instance.mode.set`（`expectedRevision = 4, desiredRevision = 5`），主机轮询取走该投递（游标 4）并正在执行本地提交。
  3. **并发分支 A（在途）**：在游标 4 尚未 ACK 时，L1 执行 `logout`（或管理员提交 `instance.phone-grant.set(revoked)` 等限制性操作），中心入队游标 5 并把 `host.desiredRevision` 增至 `6`。随后主机按游标 4 回传 `ack({ status: 'applied', resultRevision: 5, controlCursor: 4 })`。服务端因第 744–745 行检查 `host.desiredRevision === operation.desiredRevision`（`6 === 5`）和 `operation.expectedRevision + 1 === host.desiredRevision`（`5 === 6`）失败，返回 **`409 revision/conflict`**。游标 4 卡在 `consumed_cursor` 之后，**导致游标 5 的 `login-revocation` 或手机撤销被永久阻塞在 outbox 队头**。
  4. **并发分支 B（`unknown` 对账）**：游标 4 的 `instance.mode.set` 先被 ACK 为 `unknown`（`consumed_cursor = 4`，`appliedRevision` 仍为 `4`）；随后 L1 注销产生游标 5 独立 `login-revocation`（`snapshot = null`）并被主机 ACK 为 `applied`（`host.appliedRevision` 仍为 `4`）；之后主机核实原模式转换确已生效并提交 `status: 'applied', resultRevision: 5`，服务端同样以 `409 revision/conflict` 拒绝。
  5. **连带条件**：若在途 `instance.mode.set` 期间管理员停用了目标独享账号或停用了主机（均属限制性操作，入队在游标 5），第 747 行 `this.validateMode(host, operation)` 直接抛出 `403 permission/denied`，同样令队头游标 4 无法消费，阻断游标 5 的停用快照下发（此时即使停用，新快照 `buildSnapshot` 也已将 `accountStatus` / `hostStatus` 设为禁用，并不恢复权限；或若明确判定模式前提失效，应仅在有更高已应用快照或可安全终结时拒绝，不能把停用指令锁死在队头）。
- **影响**：只要模式转换期间并发发生一次用户退出或限制性撤销，中心就会拒绝主机已经本地持久化完成的合法 `applied` ACK，并阻塞同一主机后续全部安全撤销的投递。可直接通过附录可移植脚本复现。
- **违反的契约**：[主设计 §5/§6](../unified-platform-user-permissions.md#5-会话访问租约控制操作与审计) 与 [阶段 A 契约 §6](phase-a-contracts.md#6-控制撤销与提交ack)“限制性撤销独立推进且不与模式转换互相阻塞；只有更高策略快照已应用使前提失效时才拒绝迟到转换，未消费游标不得死锁”。
- **可验证整改标准**：
  1. 在 `PlatformControl.ack` 的 `instance.mode.set` 分支中移除 `host.desiredRevision === operation.desiredRevision` 与 `operation.expectedRevision + 1 === host.desiredRevision` 检查；保留 `host.pendingModeOperationId === operation.operationId`、`delivery.desiredRevision > host.appliedRevision`、`host.appliedRevision === delivery.baseAppliedRevision`（保证尚未应用更高快照）及唯一单成员不变式（`members.every(...)`）。注意分析并正确处理并发停用主机/目标账号场景，确保队头游标 4 的模式结果可终结且后续游标 5 的限制性快照能立即下发并在该快照中保持禁用态。
  2. 新增自动化回归测试并实测通过：
     - `instance.mode.set`（r5）在途未 ACK 时并发发生 L1 `logout`（r6 `login-revocation`）与 `phone-grant` 撤销（r6），r5 的 `applied` ACK 均能成功提交（r5 快照已包含最新撤销表记录与数据库限制），且游标 5 紧接着可被轮询并应用；
     - `r8 unknown` 后仅有独立 `login-revocation`（`snapshot = null`）应用时，r8 仍可按原 ID 对账为 `applied`；
     - `r8 unknown` 后已有 `r9` 快照应用至 `appliedRevision = 9` 时，r8 迟到的 `applied` 仍被 `409 revision/conflict` 拒绝。
  3. 同步重建 `packages/gateway/lib/`。

### B-02 / P2：`PlatformControl.submit` 未严格校验输入顶层字段，多传控制状态字段被静默覆盖

- **定位**：[platform-control.ts](../../../../packages/gateway/src/platform-control.ts#L257-L264)、[platform-web.ts](../../../../packages/gateway/src/platform-web.ts#L218-L221)（对照 [PlatformAuth.submitUserOperation](../../../../packages/gateway/src/platform-auth.ts#L364-L367)）
- **复现条件**：管理员通过 `POST /api/v1/admin/control-operations` 提交 `{"operationId":"op_...","type":"instance.approval.set","expectedRevision":0,"payload":{"hostId":"h_...","approved":true},"status":"blocked","requestedBy":"acc_AAAAAAAAAAAAAAAAAAAAAA","desiredRevision":999}`。
- **影响**：服务端返回 `200 applied`（`desiredRevision: 1`），未返回 `400 request/invalid`。因 `newOperation` 在 `...input` 后覆盖了 `schemaVersion`、`requestedBy`、`status` 等字段，当前未产生提权或 actor 欺骗；但违反严格线协议拒绝未知字段要求，且与同端点 `user.*` 操作（会拒收多余 `status` 字段）不一致。
- **违反的契约**：[阶段 A 契约 §2](phase-a-contracts.md#2-字段标识与大小)“拒绝未知字段”与[阶段 B 契约](phase-b-contracts.md#接口) `POST /admin/control-operations` 精确入参定义 `{operationId,expectedRevision,type,payload}`。
- **可验证整改标准**：
  1. 在 `PlatformControl.submit` / `newOperation` 对输入先以 `platformExact` 验证精确顶层四字段 `{ operationId, type, expectedRevision, payload }`（禁止直接 `{ ...input, ... }`），确保向 `POST /api/v1/admin/control-operations` 提交任意未知或只读字段时统一返回 `400 request/invalid`。
  2. 补充 HTTP / control 负向测试（覆盖 `status`、`requestedBy`、`desiredRevision` 等多余字段），并同步重建 `packages/gateway/lib/`。

## 6. 阶段 A 遗留条件及阶段 C 能力边界

| 条件 / 问题 | 对阶段 B 的影响 | 对阶段 C 与生产业务的实际边界 |
| --- | --- | --- |
| **B-01 / B-02（本轮新增）** | 阻断阶段 B 控制面正式验收通过 | 整改通过并复核前，阶段 C 联调不得把中心 `instance.mode.set` 并发控制账本视为稳定通过 |
| **A-04（开放 P1）** | 不阻塞隔离控制面源码开发与本机测试 | **持续阻断**真实 App `PlatformApiTransport`、真机 Tailnet/Serve HTTPS 通道与平台登录联调；Node loopback 测试不替代设备结果 |
| **A-05（开放 P1）** | 不阻塞中心控制账本与测试夹具逻辑 | **持续阻断**真实 bridge 的 `PolicyStore.durableCommit`、初始模式启用、双模式转换、可信宿主 ACK 及业务租约签发 |

阶段 C 的可用与阻断边界：

- **可参考使用的研发契约**：[阶段 B 契约](phase-b-contracts.md)中的 HTTP 路径、challenge/proof 绑定格式、签名封套（`keyset`、`platform-time`、`business-lease`、`host-policy`、`login-revocation`）、错误映射与[网关运维](../../operations.md#阶段-b-隔离平台控制面)中的隔离启动 CLI（工作项 7/8/10 及已验证路径）。
- **仍必须阻断的能力**：阶段 B 正式验收通过宣称、真实业务签发、任何依赖真实 Mac Serve / Android 内嵌网络的 App 上线接线（A-04）、任何依赖真实宿主持久化/完整库存的初始模式/转换/真实 bridge ACK（A-05），以及阶段 E 完整控制台与三产品发布目录。

## 7. 收口检查与后续复核说明

本报告写入后已再次执行 `pnpm docs:check` 与文本格式审阅（无尾部空白、无替换字符、围栏闭合、以换行结束），并重新核对第 2 节 13 份关键交付的 SHA-256 与验收开始前完全一致；工作区仅新增本报告，未修改任何被验收源码、测试、已有文档或编译产物，所有隔离验证临时目录已清理。

后续整改复核时，须由独立验收员核对最新工作区与 `B-01`、`B-02` 回归证据，**在本报告追加复核章节并保留本节首次“不通过”历史结论**，不得静默改写过程记录。

## 附录：B-01 与 B-02 可移植独立复现

在仓库根目录以 `node --input-type=module` 执行以下脚本（仅使用编译后的 `packages/gateway/lib` 与 `packages/mobile-protocol/lib` 及临时目录，不联网、不改产品文件）：

```javascript
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { platformControlFixtureBytes, verifyPlatformControlFixtures } from './packages/gateway/lib/platform-control-test-capability.js';
import { controlAckResultDigest } from './packages/gateway/lib/platform-control.js';
import { platformServices } from './packages/gateway/lib/platform-server.js';
import { PlatformSigning } from './packages/gateway/lib/platform-signing.js';
import { PlatformStore } from './packages/gateway/lib/platform-store.js';

const origin = 'https://repro.example-tailnet.ts.net';
const sha256 = v => createHash('sha256').update(v).digest('hex');
const genKey = () => {
  const p = generateKeyPairSync('ed25519');
  const raw = p.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return { ...p, raw: Buffer.from(raw).toString('base64url'), fp: sha256(raw) };
};
const opId = () => `op_${randomBytes(16).toString('base64url')}`;
const root = mkdtempSync(join(tmpdir(), 'cetus-b-repro-'));

try {
  // B-01 复现：mode.set 在途时发生并发 logout，applied ACK 被 409 拒绝并阻塞游标
  const dir = join(root, 'b01');
  mkdirSync(dir);
  const store = new PlatformStore({ dbPath: join(dir, 'a', 'platform.sqlite'), witnessPath: join(dir, 'w', 'witness.sqlite'), origin, initialize: true });
  try {
    const sk = genKey(), hk = genKey(), pk = genKey();
    const h1 = `h_${'1'.repeat(32)}`, d1 = `d_${'2'.repeat(32)}`;
    const signing = new PlatformSigning(store, sk.privateKey.export({ format: 'pem', type: 'pkcs8' }));
    signing.initialize();
    const pin = { hostId: h1, publicKey: hk.raw };
    const cap = verifyPlatformControlFixtures([pin], [{ ...pin, signature: sign(null, platformControlFixtureBytes(pin), hk.privateKey).toString('base64url') }]);
    const { auth, control } = platformServices(store, cap, signing);
    const admin = auth.bootstrap('admin.b01', 'Admin');
    await auth.completeCredential(admin.token, 'StrongPass!123', 'src', 'activate');
    const acc = admin.account.accountId;
    const app = auth.openApp(await auth.authenticate('admin.b01', 'StrongPass!123', 'src'), pk.fp);
    const reg = control.registerPhone(acc, { deviceId: d1, publicKey: pk.raw });
    control.registerHost({ hostId: h1, publicKey: hk.raw, displayName: 'H', description: '', osVersion: 'win', dshVersion: '0.2.2', bridgeVersion: '0.2.0' });
    const applyAll = () => {
      let del;
      while ((del = control.poll(h1).deliveries[0])) {
        const res = { operationId: del.operationId, status: 'applied', resultRevision: del.desiredRevision, controlCursor: del.cursor, error: null };
        control.ack(h1, { ...res, resultDigest: controlAckResultDigest(h1, del, res) });
      }
    };
    control.submit(acc, { operationId: opId(), type: 'instance.approval.set', expectedRevision: 0, payload: { hostId: h1, approved: true } });
    control.submit(acc, { operationId: opId(), type: 'instance.mode.set', expectedRevision: 1, payload: { hostId: h1, mode: 'exclusive', exclusiveOwnerAccountId: acc } });
    applyAll();
    control.submit(acc, { operationId: opId(), type: 'instance.member.set', expectedRevision: 2, payload: { hostId: h1, accountId: acc, status: 'enabled' } });
    applyAll();
    control.submit(acc, { operationId: opId(), type: 'registration.approval.set', expectedRevision: 0, payload: { registrationId: reg.registrationId, approved: true } });
    control.submit(acc, { operationId: opId(), type: 'instance.phone-grant.set', expectedRevision: 3, payload: { hostId: h1, accountId: acc, registrationId: reg.registrationId, deviceId: d1, status: 'enabled' } });
    applyAll();
    store.transaction(() => {
      const claims = control.leaseEligibility({ hostId: h1, registrationId: reg.registrationId, accountId: acc, loginSessionId: app.principal.loginSessionId });
      const lease = { ...claims, leaseId: `lease_${randomBytes(16).toString('base64url')}` };
      signing.issue({ schemaVersion: 1, purpose: 'business-lease', payload: lease }, { kind: 'host', hostId: h1 });
      control.recordLease(lease);
    });

    control.submit(acc, { operationId: opId(), type: 'instance.mode.set', expectedRevision: 4, payload: { hostId: h1, mode: 'shared', exclusiveOwnerAccountId: null } });
    const modeDel = control.poll(h1).deliveries[0];
    auth.logout(app.principal); // 入队 login-revocation（游标 5，desiredRevision=6）
    const appRes = { operationId: modeDel.operationId, status: 'applied', resultRevision: modeDel.desiredRevision, controlCursor: modeDel.cursor, error: null };
    assert.throws(() => control.ack(h1, { ...appRes, resultDigest: controlAckResultDigest(h1, modeDel, appRes) }), { code: 'revision/conflict' });
    assert.equal(control.poll(h1).deliveries[0].cursor, modeDel.cursor); // login-revocation 被阻塞在后方

    // B-02 复现：control.submit 接受多余只读字段（整改后应抛 request/invalid）
    const h2 = `h_${'2'.repeat(32)}`;
    control.registerHost({ hostId: h2, publicKey: hk.raw, displayName: 'H2', description: '', osVersion: 'win', dshVersion: '0.2.2', bridgeVersion: '0.2.0' });
    const extraOp = control.submit(acc, {
      operationId: opId(), type: 'instance.approval.set', expectedRevision: 0,
      payload: { hostId: h2, approved: true }, status: 'blocked', requestedBy: 'acc_AAAAAAAAAAAAAAAAAAAAAA', desiredRevision: 999,
    });
    assert.equal(extraOp.status, 'applied');
    console.log('B-01 and B-02 reproduced');
  } finally { store.close(); }
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
```

## 8. 整改独立复核（2026-11-18）

基于首次独立验收记录的 **B-01** 与 **B-02**，实施会话完成源码修改、测试补充及 Gateway 编译产物重建，并更新[阶段 B 契约](phase-b-contracts.md#证明与控制投递)与[阶段 B 证据](phase-b-evidence.md#2026-11-18-实施整改)。以下为独立复核结论（保留上文首次“不通过”历史结论及附录原反例）。

### 8.1 复核基线与交付变化

- **Git 基线**：HEAD 仍为 `3a16f2bb9864f167e3c2c1290d1e0b460d39f616`，暂存区为空；复核过程未修改任何被验收源码、测试、`lib` 产物或既有文档。
- **关键交付变化核对**：对比第 2 节 13 份关键交付的 SHA-256，本轮仅以下 3 份变化（其余 10 份字节不变；另含对应的 `packages/gateway/lib/platform-control.{js,d.ts}`、`packages/gateway/test/platform-control.test.mjs` 与 `packages/gateway/test/platform-http.test.mjs` 更新）：
  - [platform-control.ts](../../../../packages/gateway/src/platform-control.ts)：`a4ad324b...` → `94fa589f7c0e0450afae4741e75aeec1336b9f06a4b6edb80dc19f9d5149ab24`
  - [phase-b-contracts.md](phase-b-contracts.md)：`57c11487...` → `c837648add8e374f814b8c2d0972a69da2b45260cfe4813a266488194effdb21`
  - [phase-b-evidence.md](phase-b-evidence.md)：`06f7ca52...` → `b04fa606a631dd53a3537e61d6fe18e730003542763a17688a38b94fa6ac1276`
- **构建产物一致性**：在隔离目录执行 `tsc -p packages/gateway/tsconfig.build.json --outDir <isolated>` 生成 52 份产物并逐文件比对 SHA-256，与工作区 `packages/gateway/lib/` **52/52 完全一致（0 差异、0 缺失、0 多余）**。

### 8.2 原编号逐项复核与工作项更新

| 编号 / 工作项 | 整改定位与验证依据 | 复核结论 |
| --- | --- | --- |
| **B-01（P1）→ 工作项 11、13** | [platform-control.ts](../../../../packages/gateway/src/platform-control.ts#L397-L408) 将 `validateMode` 拆出仅检查单成员/owner 约束的 `validateModeMembership`；[ack](../../../../packages/gateway/src/platform-control.ts#L751-L774) 改为校验 `host.pendingModeOperationId === operation.operationId && host.appliedRevision === delivery.baseAppliedRevision && delivery.desiredRevision === operation.desiredRevision && operation.expectedRevision + 1 === delivery.desiredRevision`（取消与最新 `host.desiredRevision` 相等约束），对已有 `row.ack !== null`（`unknown` 对账）仅阻断后续已投递未决完整快照（`json_type(body,'$.snapshot')='object' AND (ack IS NULL OR json_extract(ack,'$.status')='unknown')`），调用 `validateModeMembership` 后递增 `hostEpoch` 并按 `delivery.desiredRevision` 签发保留当前禁用/撤销记录的确认快照。[SQLite 回归](../../../../packages/gateway/test/platform-control.test.mjs#L174-L268) 覆盖在途 `logout`、`phone-grant` 撤销、`host-disabled`、`owner-disabled` 4 类并发及 `unknown` r8 模式经独立 r9 `login-revocation` 后按 ID 对账；[HTTP 签名集成](../../../../packages/gateway/test/platform-http.test.mjs#L474-L491) 覆盖 `mode.set` 投递后并发 `logout`、确认模式快照携带 `revokedLoginSessions` 及下一游标撤销签收。<br>独立剧本验证：1) 附录原 B-01 反例链路现可直接 `applied`（r5 快照含已注销会话，cursor+1 紧接着投递并签收 `login-revocation`）；2) 在途 `mode.set` 并发 `instance.status.set(disabled)` 时 r5 与 r6 均带 `hostStatus: 'disabled'` 且不再阻塞队头，随后 `leaseEligibility` 被 `permission/denied` 拒绝；3) `unknown` r5 后若有未轮询 r6（`snapshot` 尚为 `null`）仍可先行对账 r5 为 `applied` 并由后续 r6 基于 r5 物化，若 r6 已投递为完整快照且未决（`null`/`unknown`）或已应用则 `applied` 对账按 `409 revision/conflict` 拒绝，若 r6 终结为 `failed` 则 r5 仍可成功对账为 `applied`。 | **已关闭**；**工作项 11：通过**；**工作项 13：通过**（在隔离夹具边界内） |
| **B-02（P2）→ 工作项 9** | [newOperation](../../../../packages/gateway/src/platform-control.ts#L257-L269) 在构造 `ControlOperation` 前以 `platformExact` 严格校验 `{ operationId, type, expectedRevision, payload }` 四字段。[HTTP 回归](../../../../packages/gateway/test/platform-http.test.mjs#L344-L350) 验证多传 `status`、`requestedBy`、`desiredRevision`、`unknownField` 均返回 `400 request/invalid`，同 `operationId` 随后按四字段合法重试返回 `200 applied`。<br>独立剧本验证：直接调用 `control.submit`、经 HTTP `POST /api/v1/admin/control-operations` 提交 `instance.*` 与 `user.*` 多余字段均返回 `400 request/invalid`，同 `operationId` 合法重试成功；同时走通 `GET /` → `POST /admin/control` 表单提交 → `303 /admin/operations/<opId>` 结果页展示流程。 | **已关闭**；**工作项 9：通过** |

### 8.3 整改复核验证命令与结果

复核阶段在仓库根目录实际重新执行以下命令（临时验证脚本在执行完成后清理，未留脏文件）：

| 验证命令 / 方式 | 实测结果 | 说明 |
| --- | --- | --- |
| `tsc -p packages/gateway/tsconfig.build.json --outDir <isolated>` SHA-256 比对 | **exit 0；52/52 一致（0 差异）** | 验证重建后的 `packages/gateway/lib/` 与源码完全同步 |
| `pnpm typecheck:gateway` | **exit 0** | TypeScript 静态类型检查通过 |
| `pnpm test:gateway` | **exit 0；123 项：121 pass / 0 fail / 2 skip** | 较首次验收增加 5 项 B-01 并发/对账用例；2 项 skip 仍为 Windows 文件符号链接权限限制 |
| `node --test --test-isolation=none packages/gateway/test/*.test.mjs` | **exit 0；123 项：121 pass / 0 fail / 2 skip** | 无进程隔离口径结果完全一致 |
| `pnpm test:protocol` | **exit 0；132 项：132 pass / 0 fail / 0 skip** | 共享协议契约全通过 |
| `pnpm release:check` | **exit 0** | 三产品版本与构建顺序校验一致 |
| `pnpm docs:check` | **exit 0；115 份 Markdown / 1467 个本地链接 / 0 errors** | 更新本报告后全仓 Markdown 与本地链接零错误（不含外部 URL 与标题锚点） |
| `git diff --check` | **exit 0** | 无空白规范错误 |
| 独立对抗与端到端脚本（临时执行后清理） | **全部断言通过** | 验证原 B-01 反例反转通过、`host-disabled` 并发、`unknown` 四类分支（未轮询/已投递未决/已应用/已失败）以及 B-02 直调/HTTP 400 拒绝与 HTML `/admin/control` 重定向 |

### 8.4 更新后的结论与 C / 生产业务准入边界

- **B 控制面验收结论：通过（2026-11-18 整改复核）**。工作项 7–13 现均已满足阶段 B 的隔离持久化、首管并发、身份口令与限流、最低 Web 管理入口、App 持钥刷新与 30 天期限、登记/成员/手机授权隔离、keyset/租约寿命覆盖及单头控制状态机一致性要求；**B-01**、**B-02** 已关闭。本结论不抹除首次验收“不通过”的历史记录。
- **C / 生产业务准入条件：继续阻断**。阶段 B 通过**不关闭**阶段 A 遗留条件，也不等同于真实独享业务闭环通过：
  1. **阶段 C 可使用的范围**：阶段 C 可按[阶段 B 契约](phase-b-contracts.md)、[阶段 B 证据](phase-b-evidence.md)与隔离运行的 Gateway 控制面开展消费端协议适配与本地集成测试；`bridge`/`app` 端侧消费接口边界已稳定。
  2. **仍必须阻断的能力**：
     - **[A-04](phase-a-review.md#a-04--p1-能力缺口工作项-3-尚无真实平台网络验证)（开放 P1）**：真实 Mac Tailscale Serve HTTPS 与 Android 内嵌 Tailnet / DNS / SNI / CA / 禁重定向 / 生命周期验证尚未完成，真实移动端与公网/Tailnet 联调准入阻断。
     - **[A-05](phase-a-route-review.md#5-a-05-逐项关闭清单)（开放 P1）**：真实 bridge 的 `PolicyStore.durableCommit`、完整宿主调度/写者协调与可信持久化 ACK 尚未实现，阶段 B 仍依赖进程内签名能力夹具；生产 `platform-start` 对初始模式启用、模式转换与业务租约签发继续强制阻断。
     - 阶段 E 完整控制台与三产品发布目录尚未开始。
