# Gateway 开发与运维

本页描述当前源码的运行方式与关键约束。systemd、Docker、Compose 及已有部署说明见[部署手册](../../deploy/README.md)。涉及具体环境时先确认实际加载的代码路径、数据目录和监听参数；以下示例均使用占位地址。

## 构建与测试

推荐 Node.js 24、根锁文件对应的 pnpm。在仓库根目录执行：

```powershell
pnpm install
pnpm --filter @dsh-mobile/protocol build
pnpm --filter @dsh-mobile/gateway build
pnpm typecheck:gateway
pnpm test:gateway
pnpm test:protocol
```

[构建配置](../../packages/gateway/tsconfig.build.json)输出 `packages/gateway/lib/*.js` 和类型声明；先构建 protocol，再构建 gateway。运行编译产物时保留 `@dsh-mobile/protocol` 的包解析关系、编译产物及运行依赖，单独复制 CLI 文件不足以启动服务。

源码运行可使用 `pnpm --filter @dsh-mobile/gateway start`，默认数据目录相对于该包工作目录。为了避免误用目录，部署时明确传入绝对 `--data-dir`，并固定工作目录。

## 监听与启动

```powershell
node packages/gateway/lib/cli.js start --host 127.0.0.1 --port 8443 --data-dir .tmp/gateway-local
```

这是本机验证配置。公网部署改用目标监听地址并设置 `--public-ip <GATEWAY_IP>`，通过实际部署的证书核对 SPKI pin。

| 监听器 | 默认 | 内容 |
| --- | --- | --- |
| 公开 HTTPS/WSS | `0.0.0.0:8443` | `/health`、设备认证/主机接口、`/v1/uplink`、`/v1/connect`、APK 下载 |
| 管理 HTTP | `127.0.0.1:8444` | `/admin/*`，全部要求 `Authorization: Bearer <TOKEN>` |

CLI 的 `--port` 只改变公开端口；管理端口仍是 8444。`GatewayServer` 程序接口支持 `adminHost/adminPort`，当前 CLI 没有相应参数。部署防火墙及容器仅发布公开监听器；远程管理通过到 loopback 的隧道进行。

启动输出含 admin token 和 worker credential，应限制日志读取范围。已有有效凭据文件会被复用；正常重启不自动轮换。缺失或格式无效时才创建新值。

## 数据与权限

| 数据目录内容 | 用途 |
| --- | --- |
| `gateway.sqlite`、`-wal`、`-shm` | 主机、设备、绑定、session 哈希、接入码、审计和更新发布记录 |
| `gateway.cert` / `gateway.key` | TLS 证书及私钥，SPKI pin 由证书公钥导出 |
| `admin.token` | 本机管理 Bearer |
| `worker.credential` | bridge 登记/uplink 接入凭据 |
| `updates/` | 公开分发的 APK、签名清单及隐藏暂存文件 |

Linux 上由专用用户持有数据目录，目录 0700，敏感文件按 0600 管理，并设置适当 umask。源码为新建凭据文件设置 0600；SQLite 文件由 `DatabaseSync` 创建，代码没有统一为数据库及目录设置这些权限，因此部署侧必须落实。Windows 使用对应账户 ACL。

备份应覆盖数据库、TLS 身份、凭据及需保留的发布文件。SQLite 启用 WAL：停服后备份一致数据，或使用可靠的 SQLite 在线备份方案；运行时只复制主库可能遗漏 WAL 中的数据。不要将密钥、token 或数据库放入公开 `updates` 目录。

## 登记、状态和吊销

CLI 示例（从仓库根运行，数据目录须指向目标实例）：

```powershell
node packages/gateway/lib/cli.js join-code --purpose host-enroll --data-dir <DATA_DIR>
node packages/gateway/lib/cli.js status --data-dir <DATA_DIR>
node packages/gateway/lib/cli.js audit --limit 50 --data-dir <DATA_DIR>
```

首次主机接入需要一次性登记码，以及 bridge 的 `gatewayUrl`、`gatewayPin`、`gatewayWorkerCredential`、`gatewayEnrollCode` 和 `gatewayEnabled`；见[bridge 配置](../bridge/development.md)。后续通过绑定同步和授权复查维护设备访问。

| 管理路由 | 作用 |
| --- | --- |
| `GET /admin/status` | 当前 uplink 与 link 数量 |
| `GET /admin/audit` | 按时间/类型筛选审计 |
| `POST /admin/join-code` | 创建接入码 |
| `POST /admin/revoke-binding` | 吊销绑定并关闭匹配在线 link |
| `POST /admin/revoke-device` | 吊销设备并关闭该设备在线 link |
| `POST /admin/revoke-host` | 吊销主机、关闭其 link 并移除 uplink |

CLI 的 `revoke` 直接打开 SQLite 落库，没有运行中 router 的引用；要同时立即关闭在线连接，使用目标实例的管理 HTTP 吊销接口。`status` CLI 显示 Gateway ID 和数据库位置，在线连接数量从管理 HTTP 读取。

## APK 发布管理

- 公开读取：`GET/HEAD /v1/updates/apk/manifest` 与 `/v1/updates/apk/<artifact>`，APK 支持单段 Range。
- 管理入口：Bearer 鉴权的 `/admin/updates*`，支持库存查询、stage、activate、deactivate、remove；详细格式见[协议的 APK 更新章节](../shared/protocol.md)。
- 上传经流式写入、临时文件、哈希校验；激活验证签名、有效期、版本递增及产物一致性后原子更新清单并记录账本。
- 单个 APK 当前上限为 256 MiB；公开文件名仅允许单段受限字符，拒绝软链及非普通文件。
- 更新签名使用离线发布私钥；Gateway 默认使用与 App 同源的协议公钥验签，服务器不需要私钥。轮换必须考虑已安装 App 的信任公钥。

生成和上传工具为 [publish.mjs](../../tools/release/publish.mjs) 与 [upload.mjs](../../tools/release/upload.mjs)。操作前查看工具参数并按实际发布渠道配置；成功上传、激活、手机下载验签和系统覆盖安装是分别需要确认的步骤。

## 诊断与验收

1. `/health` 确认进程可达，再看管理状态中的 uplink/link；`health` 本身不证明目标电脑已完成授权同步。
2. uplink 缺失时核对 bridge 开关、地址、pin、worker credential、首次登记及主机吊销状态。
3. 主机在线但手机连接失败时核对设备 session、binding、授权版本和 bridge 端日志。
4. 发布清单或文件异常时查管理库存、哈希、激活账本及更新审计；App 端仍独立验签。
5. 变更后分别记录后端自动化、中继联调、目标生产部署和手机蜂窝/后台恢复结果。历史通过范围见[变更记录](../../packages/gateway/CHANGELOG.md)。

Mi Push、E2EE 仍属未实现项。已有中继与更新功能应按当前实现验收，不再列为整体待开发。
