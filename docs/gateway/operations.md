# Gateway 开发与运维

状态：当前开发源码指南。适用于默认 APK 分发服务和阶段 B 的独立 Gateway 平台控制面。现行手机业务认证与吊销由 bridge 本地负责。阶段 B 的平台控制面仅用于隔离研发和中心端测试，生产启用仍受 A-04/A-05 约束。历史生产记录对应各自版本，部署资产及原环境路径见[部署手册](../../deploy/README.md)。

## 构建与运行

推荐 Node.js 24、仓库锁定的 pnpm；命令从仓库根执行：

```powershell
pnpm install --frozen-lockfile
pnpm build:gateway
pnpm typecheck:gateway
pnpm test:gateway
node packages/gateway/lib/cli.js start --host 127.0.0.1 --port 8443 --data-dir .tmp/gateway-local
```

build 先构建 protocol，输出本模块 lib。部署保留 protocol 包解析关系、编译产物与运行依赖，并明确绝对 data-dir。公网部署按目标配置 `--host` 与 `--public-ip`，核对实际证书 SPKI；示例本身不部署服务。

## 默认 APK 分发模式的监听与接口

| 监听器 | 默认 | 接口 |
| --- | --- | --- |
| 公开 HTTPS | `0.0.0.0:8443` | `GET /health`；`GET/HEAD /v1/updates/apk/*` |
| 管理 HTTP | `127.0.0.1:8444` | `/admin/*` 全部 `Authorization: Bearer <admin.token>` |

公开其他 HTTP 路由及所有 WebSocket upgrade 返回 404；旧 `/v1/join`、设备认证、hosts、uplink/connect、接入码和吊销路由均删除。`GET /health` 返回 `{status:"ok",gatewayId,service:"apk-distribution",updatesEnabled}`，只说明分发进程状态。

APK 分发模式使用 `start`、`status` 和 `audit`。以下命令从仓库根执行。

```powershell
node packages/gateway/lib/cli.js status --data-dir <DATA_DIR>
node packages/gateway/lib/cli.js audit --limit 50 --data-dir <DATA_DIR>
```

`status` 显示分发服务、数据库与最新发布；无 join-code、revoke 或业务 credential rotate。管理 `GET /admin/status` 为 `{gatewayId,service:"apk-distribution",updatesEnabled,latestRelease}`；`GET /admin/audit` 查询更新审计。旧 `/admin/join-code`、`revoke-*` 经过同一 Bearer 鉴权后返回 404。

CLI 的 `--port` 只修改公开端口。管理地址/端口由 `GatewayServer` 的 `adminHost/adminPort` 配置；管理面保持 loopback，远程发布通过 SSH 转发，不开放 8444。

## 数据与不兼容迁移

| 文件 | 保留用途 |
| --- | --- |
| `gateway.sqlite`、`-wal`、`-shm` | gateway_id、更新激活账本、更新审计、分发迁移标记 |
| `gateway.cert` / `gateway.key` | 现有 TLS 证书与私钥，维持 SPKI |
| `admin.token` | 本机管理 Bearer，正常重启复用 |
| `updates/` | 既有 APK、精确签名 manifest 与暂存文件 |

新程序首次打开旧库时，在 SQLite 事务中删除 `device_sessions`、`bindings`、`join_codes`、`devices`、`hosts`，删除旧中继审计及额外 gateway_meta，保留 `gateway_id`、`update_releases` 的精确 manifest 原文及更新审计，并写入 `distribution_schema=1`。该迁移不可恢复旧业务授权，不提供导入通道。

启动仅窄范围删除 dataDir 下 `worker.credential` 与 `worker.credential.tmp` 普通文件；不递归、不跟随软链，不删除 admin token、TLS 或更新目录。配置删除 sessionTtlMs/challengeTtlMs/joinCodeTtlMs/workerCredential/rateLimitMax/rateLimitWindowMs/uplinkTimeoutMs/revalidateIntervalMs/revalidateGraceMs，保留 TLS/admin/updatesDir/updatePublicKey。

在部署新程序或使用 CLI 打开旧库前，先备份一致 SQLite、TLS、admin token 和发布目录。使用停服一致备份或 SQLite 在线备份。分发库启动不再强制切换到 WAL。若现有库有非空 WAL，程序停止打开，须由运维保留一致备份并核对后 checkpoint。Linux 专用账户/dataDir 0700、敏感文件 0600；Windows 落实对应 ACL。更新目录公开，不存凭据。当前任务没有运行线上迁移、重启或删除任何线上记录。

## APK 发布管理

公开 `GET/HEAD /v1/updates/apk/manifest` 和 `/v1/updates/apk/<artifact>`，APK GET 支持单段 Range。管理接口保留：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/admin/updates` | live、库存、激活账本 |
| GET | `/admin/updates/artifact?name=<name>` | 单件大小、时间及摘要 |
| POST | `/admin/updates/stage?artifact=<name>[&overwrite=1]` | 流式上传 APK 原始字节 |
| POST | `/admin/updates/activate[?allowDowngrade=1]` | 校验并原子激活 manifest 原始字节 |
| POST | `/admin/updates/deactivate` | 幂等撤回 live |
| POST | `/admin/updates/remove` | 删除非 live 引用的产物 |

上传临时文件、流式摘要、签名/时间窗/递增版本检查、原子激活及审计均保留。APK 上限 256 MiB，清单上限 64 KiB；拒绝软链、非普通文件与目录穿越。发布私钥离线保管，服务只需更新公钥；App 仍独立验签，Android 覆盖安装还需相同 APK 签名和递增 versionCode。清单格式 `dshmobile/update-apk/v1` 不随业务 mobile/v2 改动。

工具：[离线签名](../../tools/release/publish.mjs)、[上传管理](../../tools/release/upload.mjs)。完整字段/错误码与重传、撤回、回滚限制见[协议 §15](../shared/protocol.md#15-app-在线更新apk2026-10-22)。App 更新源与业务配对独立；分发服务离线不影响已安装 App 对在线 bridge 的访问。

## 阶段 B 隔离平台控制面

平台使用独立 `platform.sqlite` 和明确指定的稳定 HTTPS origin，进程固定监听 `127.0.0.1` 的 HTTP 上游并校验 `Host` 与配置的 origin 主机名一致。目标 HTTPS 终止点为 Tailnet 内的 Tailscale Serve。转发头不作为来源或身份凭证。隔离研发仅使用专用数据目录、本机端口和测试凭据。平台协议及中心实现范围见[阶段 B 契约](plans/unified-platform-user-permissions/phase-b-contracts.md)。

从仓库根执行，先构建 Gateway。以下示例为新的测试平台初始化数据库与首个管理员。预先准备测试用 Ed25519 私钥 PEM。各写命令使用同一 origin 和同一见证文件。

```powershell
pnpm build:gateway

$authority = '.tmp/platform-b-authority'
$witness = '.tmp/platform-b-witness/witness.sqlite'
$origin = 'https://gateway.example-tailnet.ts.net'
$key = Join-Path '.tmp/platform-b-keys' 'signer.pem'

node packages/gateway/lib/cli.js platform-init --data-dir $authority --witness $witness --origin $origin --signing-key-file $key
node packages/gateway/lib/cli.js platform-bootstrap --data-dir $authority --witness $witness --origin $origin --username lab-admin --display-name 'Lab Admin'
node packages/gateway/lib/cli.js platform-start --data-dir $authority --witness $witness --origin $origin --signing-key-file $key --port 18444
```

受控本机终端负责接收 `platform-bootstrap` 与 `platform-recover` 输出的一次性凭据。按激活或恢复用途交付，避免写入守护进程日志。以下命令分别为只读检查、现有管理员恢复及 keyset 轮换发布。发布输入为预制的规范 JSON，使用当前可信签名密钥和符合契约的下一版本 keyset。

```powershell
node packages/gateway/lib/cli.js platform-status --data-dir $authority
node packages/gateway/lib/cli.js platform-audit --data-dir $authority --limit 50
node packages/gateway/lib/cli.js platform-recover --data-dir $authority --witness $witness --origin $origin --username lab-admin
node packages/gateway/lib/cli.js platform-publish-keyset --data-dir $authority --witness $witness --origin $origin --signing-key-file $key --keyset-file '.tmp/platform-b-keys/next-keyset.json'
```

`platform-status` 和 `platform-audit` 只读检查主库，拒绝未知 schema 和未 checkpoint 的 WAL，不验证见证。`platform-audit` 的 `--limit` 默认为 50，范围 1–500。平台签名密钥和 APK 离线发布密钥分开保管。

**见证 SQLite 必须置于授权库恢复域之外。** 示例中的同级目录只用于本地隔离实验。实际恢复流程必须从授权库备份与回滚范围排除见证，避免一并恢复旧库和旧见证而丢失独立高水位。高水位、issuer 或 origin 无法核实时停止平台授权写入和签发。恢复信任的前提与故障行为见[阶段 B 契约](plans/unified-platform-user-permissions/phase-b-contracts.md)。

## 阶段 D 隔离共享控制

共享实例注册、租约、短回执和首次分配的正向验证使用隔离夹具。Gateway 的夹具证明绑定实例 ID 和宿主公钥，普通 `platform-start` 没有启用共享夹具的开关。共享短回执由已授权 Bridge 在线申请，由 Bridge 在本机完成 ACL 提交。接口、签名用途和重试约束见[阶段 D 契约](plans/unified-platform-user-permissions/phase-d-contracts.md)。

Bridge 在认证控制轮询发现更高的待处理限制修订时，先持久化准入围栏，再重试早先的 ACK。围栏可跨重启保持，直至相应限制落盘。调查停用或注销时同时核对本机限制修订与 Gateway 原操作状态，尤其是旧 ACK 仍未确认时。

D24 的管理员接口仅返回最近一次报告的未分配或未知会话元数据。管理员只能以新鲜 `unassigned` 项的 ACL 修订和中心实例期望修订提交 `session.owner.assign`。报告满 60 秒、实例修订变化、策略过期或进程重启后，应等待 Bridge 重新报告。`unknown` 项须由 Bridge 按原业务操作 ID 核验。首次分配须等 Bridge 完成本机 CAS 并 ACK，再按原控制操作 ID 查询确认。内容访问依旧要求管理员账号具备相应的实例授权与会话 ACL。管理接口见[阶段 D 契约](plans/unified-platform-user-permissions/phase-d-contracts.md)。

## 验收

APK 分发模式的验收分别记录分发自动化、旧库迁移、TLS/admin/已发布字节保留、匿名下载/Range、认证后旧路由 404、WS 404、隧道上传/激活、手机下载验签与系统安装。历史中继与分发记录见[模块变更记录](../../packages/gateway/CHANGELOG.md)。

阶段 B 的中心端测试覆盖持久化与回退见证、账号和会话、登记审核、签名与租约、撤销及控制 ACK。正向租约和成功 ACK 使用隔离主机夹具。阶段 C 消费端和阶段 D 会话共享已有隔离实现。真实平台接入、初始模式、模式转换及依赖授权仍受阻断，A-04 需验证真实 Android/Serve，A-05 需验证完整宿主能力及恢复条件。见[阶段 B 证据](plans/unified-platform-user-permissions/phase-b-evidence.md)、[阶段 C 证据](plans/unified-platform-user-permissions/phase-c-evidence.md)和[阶段 D 契约](plans/unified-platform-user-permissions/phase-d-contracts.md)。
