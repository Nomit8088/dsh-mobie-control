# 阶段 B Gateway HTTP 与存储交接

状态：阶段 B 控制面经 2026-11-18 整改复核通过，见[复核第 8 节](phase-b-review.md#8-整改独立复核2026-11-18)。本文补充 Gateway 的 HTTP 载体、存储与启动边界。共享实体、签名对象及校验继续以[阶段 A 工程契约](phase-a-contracts.md)和[协议源码](../../../../packages/mobile-protocol/src/platform.ts)为准。启动命令见[网关运维](../../operations.md)。

## 连接与编码

Tailnet 内客户端使用预配置的单个 Serve HTTPS origin、系统 CA 和主机名校验。请求禁止重定向。示例 origin 为 `https://gateway.example-tailnet.ts.net`。Serve 上游固定监听 IPv4 loopback，须保留原 `Host`。Gateway 使用配置中的 origin，忽略转发头。账号接口无 Tailnet 入网或会话业务转发入口。旧静态 token 仅适用于原分发服务。

JSON 请求使用 `Content-Type: application/json` 和共享规范 UTF-8 JSON，最多 65536 字节。无压缩、BOM、重复键、查询参数或 percent 路径编码。签名使用共享用途、原始 Ed25519 公钥及签名。所有响应 `Cache-Control: no-store`。下表省略路径公共前缀 `/api/v1`。

## 接口

| 方法与路径 | 认证 | 请求与结果 |
| --- | --- | --- |
| `GET /trust/keys` | 无 | 可带 `X-Platform-Keyset-Version`。返回 `{latestVersion,keyset}`。未指定版本时经受信 HTTPS 取得当前集合，已有信任时逐版本验证更新链。链断开时停止授权并运维核实 |
| `POST /trust/time` | 无 | 阶段 A `PlatformTimeRequest`，返回签名 `platform-time`。两项信任端点均禁止携带 Cookie/Bearer |
| `GET /auth/web-csrf` | 初始匿名或 Web Cookie | 返回 `{csrf}`。匿名设置临时 `__Host-cetus-csrf`，已登录返回会话 CSRF。浏览器页面另有原生表单 |
| `POST /auth/login` | Web CSRF 或 App `app-login` 证明 | `{clientType,username,password}`。Web 返回 principal 并设 Cookie。App 返回 `{principal,accessToken,refreshToken,rotation}` |
| `POST /auth/activate`、`POST /auth/reset-password` | 匿名 Web CSRF | `{token,password}`。成功返回 `{completed:true}`。对应 `/activate` 与 `/reset` 页面，可粘贴一次性代码 |
| `POST /auth/refresh` | App 刷新 Bearer + `app-refresh` | `{requestId}`。同请求 ID、摘要、设备钥和旧刷新凭据在有界 30 秒缓存内恢复原结果，使用新 challenge。异参返回 409，过窗、轮换再次推进或重启后旧 token 返回 401。重启后需要重新认证 |
| `POST /auth/logout` | Web CSRF 或 App 访问 Bearer + `app-refresh` | `{clientType}`。成功 `{revoked:true}`。App 路径和请求摘要与 refresh 不同 |
| `POST /registrations/phones` | App 访问 Bearer + `app-register` | `{deviceId,publicKey}` 须匹配已登录设备身份。返回登记，管理审核独立 |
| `GET /app/instances`、`GET /app/registrations` | App 访问 Bearer + `app-register` | 空请求体。只返回本账号的成员实例或登记记录。显示记录与业务准入分别判断 |
| `POST /business-leases` | App 访问 Bearer + `lease-request` | `{hostId,registrationId}`。成功返回阶段 A 签名租约。未确认模式/缺能力返回 409 |
| `POST /bridge/registrations` | `host-register` | `{hostId,publicKey,displayName,description,osVersion,dshVersion,bridgeVersion}`。首次自签只建立待审核记录，审核时核对本机公钥指纹。库存字段为自报信息 |
| `GET /bridge/control` | 固定实例钥 + `host-control` | 见下节 |
| `POST /bridge/control-acks` | 固定实例钥 + `host-control-ack` | 见下节 |
| `GET /me`、`GET /me/instances`、`GET /me/registrations` | Web Cookie | 本人 principal、成员实例或登记记录 |
| `POST /me/password` | Web CSRF + Cookie | `{currentPassword,newPassword}`。成功后清除当前 Cookie，全部旧登录退役 |
| `GET /admin/users`、`GET /admin/instances`、`GET /admin/registrations`、`GET /admin/audit` | 仍有效的管理员 Cookie | 账号/实例/登记列表及最近 100 个审计记录 |
| `POST /admin/users` | 管理员 Cookie + CSRF | `{operationId,username,displayName,role}`，返回一次性代码。精确重试返回原凭证元数据，代码原文只展示一次 |
| `POST /admin/users/<accountId>/invitations`、`POST /admin/users/<accountId>/password-resets` | 管理员 Cookie + CSRF | `{operationId}`。补发或重置。旧同用途代码失效 |
| `POST /admin/control-operations` | 管理员 Cookie + CSRF | `{operationId,expectedRevision,type,payload}`。`expectedRevision` 分别取 `accountRevision`、登记 `revision` 或实例 `desiredRevision`。返回共享控制操作。中心本站操作已落库时为 `applied`，主机待同步为 `202`。未具备宿主能力的模式结果为 `blocked` |
| `GET /admin/operations/<operationId>` | 管理员 Cookie | 返回原控制操作。查询 JSON 不回传签名私钥、令牌或口令 |

Web 写请求必须带精确 `Origin`、会话 Cookie 或临时 Cookie，以及 `X-CSRF-Token` 或表单的 `csrf` 字段。Web Cookie 为 `Secure; HttpOnly; SameSite=Strict; Path=/`。服务端会话 30 分钟闲置、12 小时绝对到期。App 访问凭据 15 分钟，登录绝对到期 30 天。App 客户端单账号退役属于后续消费端工作。

## 证明与控制投递

先对目标请求的规范 JSON 原始字节计算小写十六进制 SHA-256，向 `POST /api/v1/auth/challenges` 提交 `{path,bodyDigest,deviceId,publicKey,hostId,registrationId}`。四个身份字段未使用时显式填 `null`。App 初登提交 `deviceId/publicKey`，之后只提交 `deviceId`，签租约另带 `hostId/registrationId`。实例首次登记提交 `hostId/publicKey`，之后只提交 `hostId`。挑战请求使用与目标请求相同的 Bearer 时必须带上。Gateway 根据实际路由、登录和登记重建上下文。

目标请求带 `X-Platform-Identity` 和 `X-Platform-Proof`。两值分别是上述四字段对象和共享 `app-proof` 或 `host-proof` 签名封套的规范 JSON 字节，再用无填充 base64url 编码。`kid` 为实际设备或实例钥的 SHA-256 指纹。证明 payload 为 `{schemaVersion:1,challenge,keyFingerprint}`。挑战只用一次，重试申请新的挑战。App 两个 GET 自查路径对空字节串取 SHA-256。

轮询使用 `X-Platform-Poll`，其原始规范 JSON 为 `{afterCursor,reconcileOperationIds,waitMs}`。签名摘要取解码后的 JSON 字节，请求体为空。初始 `afterCursor=0`，`waitMs` 最大 25000，客户端总预算 35000。每次最多提供一个未消费投递和一个显式请求的历史 ACK 结果。投递的 `kind` 为 `operation`、`policy` 或 `login-revocation`，携带 `cursor`、`operationId`、`desiredRevision`、`baseAppliedRevision` 及相应内容。`snapshot` 为签名 `host-policy` 或 `null`。模式目标在原 operation 中，首次模式确认后可从 ACK 或按原操作 ID 对账返回签名策略。

ACK 精确字段为 `{operationId,status,resultRevision,controlCursor,error,resultDigest}`。`resultDigest` 是规范 JSON `{hostId,desiredRevision,operationId,status,resultRevision,controlCursor,error}` 的 SHA-256，`desiredRevision` 取原投递。`resultRevision` 只在 `applied` 时为原目标修订，`error` 只在 `blocked/failed` 时为错误码。响应含 `{delivery,ack,operation}`，其中 `operation` 对策略刷新和独立撤销为 `null`。`unknown` 可消耗该游标，使下一条限制性投递前进，仍需按同一原 ID 核实终结。轮询响应丢失时，下一次轮询重取同一未消费投递。中心在缺少 ACK 时保留该投递和 `applying` 状态，主机按自己的持久证据回传原结果或 `unknown`，不会因超时跳过游标。ACK 入库成功仅代表中心接收，bridge 在真实宿主上的落盘语义待 C/D 验收。

模式 `applied` ACK 依据原投递和已应用策略基线结算。后续限制性变更只推进 `desiredRevision` 时，中心仍可登记原模式结果，并将当前停用和撤销纳入签名策略。`unknown` 后仅确认独立的 `login-revocation` 时，原模式仍可对账为 `applied`。若更新的完整快照已投递且未确定结果，先对账该快照。若它已推进 `appliedRevision`，较早模式的 `applied` ACK 返回 `409 revision/conflict`。管理控制 API 的 JSON 仅接受 `operationId`、`type`、`expectedRevision` 和 `payload` 四个顶层字段，多传字段返回 `400 request/invalid`。

### 脱敏请求样例

以下 ID、摘要和 Origin 为占位。正式请求使用共享规范编码生成字节，例如控制操作字段排列为 `expectedRevision,operationId,payload,type`，不得把展示格式原样交给签名。

```text
POST /api/v1/admin/control-operations
Origin: https://gateway.example-tailnet.ts.net
Cookie: __Host-cetus-platform=<session>
X-CSRF-Token: <csrf>
Content-Type: application/json

{"expectedRevision":7,"operationId":"<op_id>","payload":{"exclusiveOwnerAccountId":null,"hostId":"<host_id>","mode":"shared"},"type":"instance.mode.set"}
```

| HTTP | 含义 |
| --- | --- |
| 400 / 413 | `request/invalid` 或 `request/too-large` |
| 401 | 凭据、证明、重放或过期。请求新挑战，已失效凭据按登录流程恢复 |
| 403 / 404 | 当前无权或对象不存在 |
| 409 | 修订/同 ID 参数冲突、模式门槛或最后管理员约束。重新读取当前状态，未知副作用使用原 ID 对账 |
| 429 | 限流。按响应 `Retry-After` 及客户端退避预算处理 |
| 503 | 权威存储、可信时间或签名覆盖不可用。保留操作 ID，恢复后查询原结果 |

## SQLite 与签发边界

首次授权只通过独立 `platform.sqlite` 初始化。当前 schema 为 `user_version=1`，区分 SQLite application ID。状态与审计读取以 immutable 方式打开库，遇非空 WAL 拒绝以免读取旧 schema 或改写 sidecar。正常授权事务采用 SQLite `BEGIN IMMEDIATE` 和 `synchronous=FULL`。见证使用独立库，锁序为见证后主库。主库提交、见证提交后才返回结果。主库领先一代可补齐尚未发布的提交，主库落后则停写。见证应放在授权库恢复域之外。两个库及其高水位一起回退无法由本机文件独立识别。

平台签名钥采用本机私有 Ed25519 PEM。`platform-init` 建立版本 1，`platform-publish-keyset` 从规范 JSON 发布下一版本。新钥按阶段 A 提前分发。签发前检查完整寿命和撤销保留窗口，覆盖不足时停止签发。持久 keyset 公钥历史和签发期限高水位在发出签名对象之前提交。逐登录撤销先停止签发并保存逐 host 最大已签到期、撤销和 outbox，签名准备成功时与撤销同事务缓存，签名不可用时保留待签记录和审计。即使已过 `retainUntil`，仍保留 outbox 账本和签名历史以供对账。

只允许隔离测试注入可信夹具能力。生产 CLI 无此输入，生产模式及 ACK 拒绝依赖尚未验证的宿主能力。控制面 API 与 App 的直连业务链路独立。
