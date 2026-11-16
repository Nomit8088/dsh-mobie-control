# Gateway 开发与运维

状态：当前开发源码指南。Gateway 现为独立 Node.js + SQLite APK 分发服务；业务认证与吊销由 bridge 本地负责。此改造尚未部署，历史生产记录不证明线上已移除中继。部署资产及原环境路径见[部署手册](../../deploy/README.md)。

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

## 监听与接口

| 监听器 | 默认 | 接口 |
| --- | --- | --- |
| 公开 HTTPS | `0.0.0.0:8443` | `GET /health`；`GET/HEAD /v1/updates/apk/*` |
| 管理 HTTP | `127.0.0.1:8444` | `/admin/*` 全部 `Authorization: Bearer <admin.token>` |

公开其他 HTTP 路由及所有 WebSocket upgrade 返回 404；旧 `/v1/join`、设备认证、hosts、uplink/connect、接入码和吊销路由均删除。`GET /health` 返回 `{status:"ok",gatewayId,service:"apk-distribution",updatesEnabled}`，只说明分发进程状态。

CLI 仅保留 `start`、`status`、`audit` 与帮助：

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

在部署新程序或使用 CLI 打开旧库前，先备份一致 SQLite、TLS、admin token 和发布目录。SQLite 使用 WAL，停服备份或使用可靠在线备份，不能只复制运行中的主库。Linux 专用账户/dataDir 0700、敏感文件 0600；Windows 落实对应 ACL。更新目录公开，不存凭据。当前任务没有运行线上迁移、重启或删除任何线上记录。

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

## 验收

分别记录分发自动化、旧库迁移、TLS/admin/已发布字节保留、匿名下载/Range、认证后旧路由 404、所有 WS 404、隧道上传/激活、手机下载验签与系统安装。历史中继测试只作为[原版本记录](../../packages/gateway/CHANGELOG.md)，不能证明当前代码已部署，也不能把分发 health 当作手机业务认证成功。
