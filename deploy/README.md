# DSH Mobile Gateway 部署手册

状态为当前部署参考。阶段 E 的生产准入见[独立验收](../docs/gateway/plans/unified-platform-user-permissions/phase-e-review.md)。本文档的历史章节仅保留原服务器与中继证据。

## 1. 选择运行入口

| 需求 | 入口与数据目录 |
| --- | --- |
| 保留经批准的旧 APK 快照 | 编译后的 `lib/cli.js start`，使用旧分发库和原快照目录。`status`、`audit` 和经过本机 Bearer 的查询仍可用，旧发布 POST 返回 410。旧监听只对外提供 `/health` 和 `/v1/updates/apk/*`。 |
| 管理台及阶段 E 发布 | 编译后的 `lib/cli.js platform-start`，使用独立 authority、独立见证和 `<data-dir>/release-catalog`。管理 Web 和 App/Bridge API 共用公网 HTTPS origin，TLS 反代与 Node 上游共享 loopback。App 分发使用独立只读 HTTPS 监听，保留现有 App 信任的下载地址与 SPKI。发布和撤回从 `/console/releases` 提交。 |

从仓库根用锁定的 pnpm 安装并构建 `pnpm build:gateway`，准备 Gateway `lib`、protocol `lib` 及运行依赖。推荐 Node.js 24。服务账号使用专用身份和绝对数据目录，目录设为 0700，密钥和凭据设为 0600 或等效 ACL。授权见证留在 authority 的备份恢复域之外。

### 配置公网控制面

为平台分配一个公网 DNS 域名，例如 `https://platform.example.com`。DNS A/AAAA 记录应指向可达的反代，允许 TCP 443（HTTPS）与 80（ACME/重定向）。[Caddy 配置](Caddyfile)在该域名终止公网 CA TLS，保留请求 Host，将管理 Web 与平台 API 转发到 `127.0.0.1`，拒绝协议升级。Gateway 校验 Host，Web 写操作校验精确 Origin 和 CSRF。上游端口仅供同机反代使用。Gateway 无需安装 Tailscale；手机业务经内嵌 Tailnet 直连电脑。

复制[环境模板](.env.example)为 `/etc/cetus/platform.env`。只允许服务管理员读取，初始化命令的运行账号也需能读取。`CETUS_PLATFORM_ORIGIN`、App 构建变量 `EXPO_PUBLIC_PLATFORM_ORIGIN` 和 Bridge `platformOrigin` 使用相同的小写 HTTPS FQDN，省略端口、路径和末尾斜杠。IP、`.ts.net`、Serve、Funnel 和非 443 公网端口均不适用。新域名使用新 authority、新见证和新平台身份，重新登记手机和电脑。

| 环境变量 | 作用 |
| --- | --- |
| `CETUS_PLATFORM_DATA_DIR`、`CETUS_PLATFORM_WITNESS` | 绝对 authority 目录与独立恢复域内的见证文件。服务账号需可写两者。 |
| `CETUS_PLATFORM_SIGNING_KEY_FILE` | Gateway 可读的 Ed25519 平台签名私钥 PEM，与 APK 发布密钥分开。 |
| `CETUS_APK_UPLOAD_KEY_FILE` | 可选。服务账号可读的 APK 上传密钥文件绝对路径，Compose 中放在只读密钥挂载内。[配置与请求样例](../docs/gateway/operations.md#用密钥上传-apk) |
| `CETUS_PLATFORM_PORT` | loopback HTTP 上游，模板为 8444。Gateway 和反代使用同一值。 |
| `CETUS_PLATFORM_REQUEST_TIMEOUT_MS`、`CETUS_PLATFORM_UPLOAD_TIMEOUT_MS`、`CETUS_PLATFORM_DOWNLOAD_TIMEOUT_MS` | 可选，毫秒。控制面整请求接收预算默认 35000；上传与下载各自独立预算默认 600000（10 分钟），用于放宽大 APK 上传/下载，不影响其余请求的短预算。 |
| `CETUS_TAILSCALE_CLIENT_ID`、`CETUS_TAILSCALE_CLIENT_SECRET_FILE` | Tailscale Cloud OAuth client 与仅含 secret 的文件。也可仅设置 `CETUS_TAILSCALE_CLIENT_SECRET` 作为密钥来源。 |
| `CETUS_TAILSCALE_TAILNET` | Cloud API 的 tailnet 标识，`-` 代表 OAuth client 所属网络。 |
| `CETUS_SECRETS_DIR`、`CETUS_WITNESS_DIR` | Compose 按相同绝对路径分别挂载只读的密钥目录和可写的见证目录。 |

在 Tailscale 管理端为网关创建专用 OAuth client，授权 `auth_keys` 与 `devices:core`，将授权范围限定到 `tag:phone`；ACL 的 `tagOwners` 需包含 `tag:phone`。Gateway 按登记派生唯一 hostname `cetus-phone-<suffix>`，以仅含 `tag:phone` 的预授权 key 签发；收到节点上报时从 Cloud 核对目标 tailnet 节点的非外部身份、唯一 `tag:phone` 标签和 hostname 与登记一致，再确认手机与登记的对应关系。逐次随机的云端姿态属性（`custom:cetusEnrollment`）需要付费 Tailscale 套餐，Free 网络建 key 时会返回 `feature not available on current billing plan`，因此不再依赖它：可信边界是本 OAuth client 与该 tailnet 的管理员。给 `tag:phone` 至获准电脑的 TCP 3780 配置最小 grant，同时检查已有的宽范围 grants/ACL。电脑通过官方客户端入网。手机审核后按次获得短期、一次性、预授权 key，停用或撤销后应检查节点已删除或进入待重试状态。OAuth secret 和 auth key 均不可放入 APK 或请求日志。

### systemd 或 Compose 启动

两种部署均运行[同一入口](platform.mjs)。使用新目录，保持旧快照、发布根和历史分发端口独立。旧快照的管理端口也可能占用 8444，若两者共存，给平台和代理选择不同的上游端口。

**systemd**。在 `/opt/dsh-mobie-control` 构建 Gateway（Node.js 24）。创建 `dsh-gateway` 专用账号，按模板预建 authority 和独立见证目录，归服务账号所有，权限 0700。在密钥目录准备权限 0600 的 Ed25519 PEM（新平台可用 `openssl genpkey -algorithm ED25519` 生成）和 OAuth secret，确保服务账号可读。在受控本机终端、以服务账号初始化一次并领取管理员激活凭据：

```sh
node --env-file=/etc/cetus/platform.env deploy/platform.mjs init
node --env-file=/etc/cetus/platform.env deploy/platform.mjs bootstrap --username admin --display-name Admin
```

将[服务单元](dsh-gateway.service)安装到 systemd，按主机实际位置核对 Node 可执行文件。为 Caddy 的 systemd 服务单独设置 `Environment=CETUS_PLATFORM_ORIGIN=https://platform.example.com` 和对应的 `CETUS_PLATFORM_PORT`，将 [Caddyfile](Caddyfile)安装为站点配置并验证后加载。Caddy 仅需 origin 和端口。完成检查后执行 `systemctl daemon-reload`、`systemctl enable --now dsh-gateway`。

**Compose**。预建模板中的两个写目录和密钥目录，容器内服务 UID/GID 为 `10001:10001`。持久保存 Caddy 的证书卷；两个服务共享网络命名空间，只有代理的 80、443 发布到宿主机。在仓库根执行：

```sh
docker compose --env-file /etc/cetus/platform.env -f deploy/docker-compose.yml build gateway
docker compose --env-file /etc/cetus/platform.env -f deploy/docker-compose.yml run --rm gateway init
docker compose --env-file /etc/cetus/platform.env -f deploy/docker-compose.yml run --rm gateway bootstrap --username admin --display-name Admin
docker compose --env-file /etc/cetus/platform.env -f deploy/docker-compose.yml up -d
```

使用其他 env 文件时同时设置 `CETUS_ENV_FILE` 为其绝对路径。默认镜像用于平台控制面；需要 APK 准入时安装 Java 和 Build Tools，将模板中的三个 `CETUS_APK_*` 值一并配置。独立 APK TLS 监听和发布接管见[网关运维](../docs/gateway/operations.md#发布写者与下载接管)。若在容器中对外提供独立下载监听，须配置分发监听地址并在 `proxy.ports` 单独发布相应端口。

**本地回归**。从仓库根先构建 Gateway，再执行 `node --test deploy/platform.test.mjs`。设置 `CADDY_BIN` 为 Caddy 2 可执行文件的绝对路径会同时运行真实 TLS 反代、账号激活和管理台登录回归。测试使用临时密钥、独立数据库及 loopback 动态端口。

**现场验收**。在未入 Tailnet 的外部网络用浏览器访问 `/console`，验证系统 CA、管理员激活和登录。用新 APK 先登录并登记，审核前仅查看进度，审核后核对手机在 Cloud 的 `tag:phone` 与登记标记，连接获授的实例。停用后核对新租约拒绝及 Cloud 节点删除或最终重试成功。外部直连上游端口应失败，公网 `/mobile/v3` 升级应被拒绝。保留测试的版本、域名、时间和脱敏结果。

## 2. 接管实际下载入口

1. 先备份原库、已批准快照、TLS 与见证，记录 App 实际访问的 origin、SPKI、清单与 APK 的 SHA-256、HEAD 和 Range。旧分发库的向前迁移见[数据与不兼容迁移](../docs/gateway/operations.md#数据与不兼容迁移)。
2. 清点并停止旧写进程、定时任务、发布脚本和直接文件投递。移除旧账号对新根的写权限，检查服务、容器卷和 SSH/文件复制访问。保留新根专用写者。使用旧 token 重试旧写路径，验证拒绝且两边快照的摘要没有变化。
3. 用独立端口预验准备发布的签名制品。以 Web 提交发布，记录原操作 ID，独立 HTTPS 校验签名和实际字节。执行接管后，旧快照从用户所用地址摘除，重复 SPKI、清单、APK 和 Range 检查。撤回后从同一地址核对两个新请求均为 `404`，并从原 ID 核对已生效结果。完整步骤及停机处理见[发布写者与下载接管](../docs/gateway/operations.md#发布写者与下载接管)。
4. 目标 origin、签名、字节、见证或唯一写者无法核实时停在当前检查点，保留现场。根据[回退前检查](../docs/gateway/operations.md#回退前检查)恢复已批准快照或暂停分发。目标 Android 安装、公网证书与真实宿主接入分别验收。

## 历史说明

以下 §3.1 及公网中继排查保留原环境事实和当时接口，当前分发版禁止按其中步骤配置业务接入；worker credential、uplink 数量、旧路由与旧诊断均不再是新版接口。原生产服务是否升级必须实查，本轮没有连接或修改该机器。
### 3.1 历史生产机形态（原中继版本记录）

`114.132.184.78` 上的 `dsh-gateway` 不是按上面「源码目录 + `src/cli.ts`」跑的，而是**编译产物部署**：

| 项 | 实际值 |
|---|---|
| 工作目录 | `/opt/dsh-gateway` |
| 启动命令 | `/usr/bin/node lib/cli.js start --port 8443 --data-dir /opt/dsh-gateway/data --public-ip 114.132.184.78` |
| 代码 | `/opt/dsh-gateway/lib/*.js`（**编译后的 JS**，不是 `.ts`） |
| protocol 依赖 | `/opt/dsh-gateway/protocol/lib`；`node_modules/@dsh-mobile/protocol` 是**软链**指向它 |
| 数据目录 | `/opt/dsh-gateway/data`（`gateway.sqlite` / `gateway.cert` / `gateway.key` / `admin.token` / `worker.credential`） |
| 更新发布目录 | `/opt/dsh-gateway/data/updates`（公开只读，**不要放凭据**） |

所以更新网关代码的正确姿势是：**本地 `pnpm --filter @dsh-mobile/gateway build` 后上传 `lib/`**，
而不是在服务器上跑 `src/*.ts`。

> 正常重启会**复用有效的 `admin.token` 与 `worker.credential`**；缺失或格式无效时才生成。若主动轮换凭据，调用方需重新读取并同步更新配置。
> 重启会中断现有连接；bridge 随后自动重连并重新同步。2026-10-22 原环境记录中 uplink 恢复为 2，不代表所有部署均能无中断恢复。

---

## 11. 公网中继排查（2026-10-22 实测口径）

先分清三层，不要从「手机连不上」直接改 Gateway：

| 检查 | 命令 / 入口 | 健康值 |
|---|---|---|
| Gateway 进程与端口 | `systemctl status dsh-gateway`；`ss -lntp \| grep 8443` | `active (running)`；`0.0.0.0:8443` + `127.0.0.1:8444` |
| 防火墙 | `sudo ufw status` | 含 `8443/tcp ALLOW Anywhere` |
| Gateway 在线数 | `curl -H "Authorization: Bearer $(sudo cat /opt/dsh-gateway/data/admin.token)" http://127.0.0.1:8444/admin/status` | `uplinks` ≥ 1（电脑在线）、`links` 为当前手机中继数 |
| 电脑 uplink | DSH 终端或 bridge `/admin/info` 的 `gateway` 块 | `connected:true`、`authSynced:true` |
| 公网 WSS | 手机/电脑外网执行 `wss://<IP>:8443/v1/connect` 握手 | 收到 `relay/challenge`，证书 SPKI 与 `gatewayPin` 一致 |
| 手机是否真的到达 | bridge 日志（重启后）`relay link opened` + `phone authenticated … transport=relay` | 出现即手机已到电脑；没有则停在手机/运营商/Gateway 之前 |

DSH Web 登录后可直接打开 `http://127.0.0.1:<dsh 端口>/mobile-bridge/info` 看 bridge 的 `gateway` 状态块；
未配置时会列出 `missing: gatewayUrl|gatewayPin|gatewayWorkerCredential`，不会再静默重连。

> **`/mobile-bridge/pair` 返回 404 时先查运行进程，不要重装插件。** 该路由是 10-22 的
> `web-pages.ts` 才加入的；如果 DSH 进程启动早于当前 `lib/` 的构建时间，仍会走旧的
> 「read it from the loopback admin API」逻辑。重启 `dsh web` 后路由才会出现。重启前用
> `/admin/pair?format=html&token=<admin.token>` 仍可扫码。

> 2026-10-22 实测：Gateway 自 10-20 起持续在线、公网 TCP/WSS 可达、电脑 uplink 自 10:03:58 起
> `synchronized 1 bindings`；手机 11:47:44 拿到过 Gateway session，11:48:20 断线后未再到达 bridge。
> 因此该次「切流量连不上」的故障域在手机侧，不在 Gateway。详见
> [docs/archive/handoff/2026-10-22-public-relay-diagnosis.md](../docs/archive/handoff/2026-10-22-public-relay-diagnosis.md)。
