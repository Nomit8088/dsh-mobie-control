# DSH Mobile Gateway 部署手册

本文适用于当前 Gateway 部署资产。`platform-start` 运行公网账号控制面、管理台和发布目录。现有旧 APK 快照可按需经 `start` 只读提供，并继续使用已安装 App 信任的地址与 SPKI。[运行入口与数据迁移](../docs/gateway/operations.md)

## 公网 HTTPS 与平台配置

为控制面保留稳定的公网 DNS 名。A/AAAA 指向可达的反代，放通 TCP 443，并按 ACME/HTTP 重定向需要放通 80。[Caddyfile](Caddyfile)在域名终止公网 CA TLS，保留请求 `Host`，移除转发来源头，仅在 `/api/v1/bridge/control-stream` 放行 WebSocket 升级。Node 只监听同机 loopback。App 内嵌的 Tailscale 与电脑的 Tailscale 直接承载业务，Gateway 可在 tailnet 外运行。

更新 Gateway 和反代时保留子协议与主机证明请求头，禁止记录证明内容。`/mobile/v3` 和 Bot 业务路径仍拒绝升级。运行 `pnpm test:deploy` 验证 Caddy TLS、控制升级和业务路径隔离，详见[控制通道诊断](../docs/gateway/operations.md#控制通道诊断)。

公网 APK 下载限流使用标准 Caddy 的 `{http.request.remote.host}`。反代在 `GET/HEAD /v1/updates/apk/*` 上用连接对端 IP 覆盖 `X-Cetus-Apk-Rate-Client`，在其他路由移除该头。Gateway 只在平台回环入口读取该头，且只接受一个合法 IP。此头仅用于匿名下载限流，全部客户端仍受该入口的聚合预算约束。使用其他反代时按同一契约配置，以保留逐客户端配额。[APK 分发预算](../docs/gateway/operations.md#apk-分发与旧快照)

用[环境模板](.env.example)生成 `/etc/cetus/platform.env`，权限 0600。`CETUS_PLATFORM_ORIGIN`、App 构建变量 `EXPO_PUBLIC_PLATFORM_ORIGIN` 和 Bridge `platformOrigin` 使用同一个小写公网 HTTPS DNS origin，例如 `https://platform.example.com`，省略端口、路径与末尾斜杠。平台仅支持标准 HTTPS 端口以及公网 DNS 名，排除 IP、`.ts.net`、Serve 和 Funnel。更换 origin 使用新平台身份、authority 和见证，重新登记手机和电脑。

| 环境变量 | 配置 |
| --- | --- |
| `CETUS_PLATFORM_DATA_DIR`、`CETUS_PLATFORM_WITNESS` | authority 的绝对目录与独立恢复域的见证文件，服务账号可写。 |
| `CETUS_PLATFORM_SIGNING_KEY_FILE` | 服务账号可读的 Ed25519 平台签名私钥 PEM，独立于 APK 发布私钥。 |
| `CETUS_PLATFORM_PORT` | loopback HTTP 上游，默认 8444，反代使用相同值。与旧快照管理监听并存时选用不同端口。 |
| `CETUS_PLATFORM_HEADERS_TIMEOUT_MS`、`CETUS_PLATFORM_REQUEST_TIMEOUT_MS`、`CETUS_PLATFORM_UPLOAD_TIMEOUT_MS`、`CETUS_PLATFORM_DOWNLOAD_TIMEOUT_MS` | 可选。以正整数毫秒配置请求头、普通请求、APK 上传和下载预算。[默认值和 CLI 参数](../docs/gateway/operations.md#平台-http-超时) |
| `CETUS_TAILSCALE_CLIENT_ID`、`CETUS_TAILSCALE_CLIENT_SECRET_FILE` | OAuth client ID 与只含 secret 的文件。也可用 `CETUS_TAILSCALE_CLIENT_SECRET` 替代 secret 文件。 |
| `CETUS_TAILSCALE_TAILNET` | Cloud API 目标网络，默认 `-`，表示 OAuth client 所属 tailnet。 |
| `CETUS_SECRETS_DIR`、`CETUS_WITNESS_DIR` | Compose 使用相同绝对路径挂载，只读密钥目录和可写见证目录。 |
| `CETUS_APK_UPLOAD_KEY_FILE` | 可选。服务账号可读的 APK 上传密钥文件绝对路径，Compose 中放在只读密钥挂载内。[配置与请求样例](../docs/gateway/operations.md#用密钥上传-apk) |
| `CETUS_APP_RELEASE_KEY_FILE` | 可选。独立的 App 自动发布密钥文件，内容为单个 base64url 编码的 32 字节值，必须与 APK 暂存密钥不同。仅允许 App 清单上传、校验发布和原操作查询。[自动发布](../docs/gateway/operations.md#会话自动发布-app) |
| `CETUS_APK_JAVA_PATH`、`CETUS_APK_APKSIGNER_JAR`、`CETUS_APK_CERTIFICATE_SHA256`、`CETUS_DISTRIBUTION_*`、`CETUS_UPDATE_PUBLIC_KEY` | APK 签名准入、可选独立下载监听与更新公钥。[发布和接管配置](../docs/gateway/operations.md#发布写者与下载接管) |

在目标 tailnet 配置 `tagOwners` 中的 `tag:phone`，为 Gateway 创建限定该标签的 OAuth client，授予 `auth_keys` 和 `devices:core`。允许 `tag:phone` 访问获准电脑的业务 TCP 端口（Bridge 默认 3780），检查已有 grants/ACL 的实际生效范围。电脑使用官方客户端加入目标网络。OAuth 密钥只交给 Gateway，启动时读取。只配置一个 secret 来源。无需 overlay 的部署应省略全部 `CETUS_TAILSCALE_*` 配置，此时手机申请入网会返回 `overlay/unavailable`。[手机登记、归属核对和撤销](../docs/gateway/operations.md#手机-overlay-登记与撤销)

## systemd

在服务单元指定的 `/opt/dsh-mobie-control` 检出目录，用 Node.js 24 与锁定的 pnpm 执行 `pnpm install --frozen-lockfile` 和 `pnpm build:gateway`。保留 Gateway 和 protocol 编译产物与运行依赖。创建专用 `dsh-gateway` 账号，为其预建权限 0700 的 authority 与独立见证目录，并提供权限 0600 的平台签名密钥和 OAuth secret 或等效 ACL。新平台可用 `openssl genpkey -algorithm ED25519` 生成 PEM。

从仓库根目录，在受控终端以服务账号初始化并领取首个管理员激活凭据。运行账号须可读环境文件及密钥。若环境文件平时仅供管理员与 systemd 读取，执行本步骤时给服务账号受控的临时读取权限，完成后恢复文件原权限。

```sh
node --env-file=/etc/cetus/platform.env deploy/platform.mjs init
node --env-file=/etc/cetus/platform.env deploy/platform.mjs bootstrap --username admin --display-name Admin
```

安装[服务单元](dsh-gateway.service)并核对 Node 路径。Caddy 单独配置 `CETUS_PLATFORM_ORIGIN` 和 `CETUS_PLATFORM_PORT`，验证并加载 [Caddyfile](Caddyfile) 后，运行 `systemctl daemon-reload` 和 `systemctl enable --now dsh-gateway`。

## Compose

预建 authority、见证和密钥目录，容器的服务 UID/GID 为 `10001:10001`。Gateway 与代理共用网络命名空间。保留 Caddy 的证书卷，默认只发布代理的 80 与 443。在仓库根目录运行，激活凭据仅在受控终端读取。

```sh
docker compose --env-file /etc/cetus/platform.env -f deploy/docker-compose.yml build gateway
docker compose --env-file /etc/cetus/platform.env -f deploy/docker-compose.yml run --rm gateway init
docker compose --env-file /etc/cetus/platform.env -f deploy/docker-compose.yml run --rm gateway bootstrap --username admin --display-name Admin
docker compose --env-file /etc/cetus/platform.env -f deploy/docker-compose.yml up -d
```

使用其他环境文件时，同时把 `CETUS_ENV_FILE` 设为它的绝对路径。提供独立的外部 APK 下载 TLS 监听时，设置分发地址、TLS 和端口，并在 `proxy.ports` 发布分发端口。[Compose 定义](docker-compose.yml)

### 容器 APK 签名准入

[Gateway 镜像](Dockerfile)在构建时安装 Debian Bookworm 的 OpenJDK 17，容器内路径为 `/usr/bin/java`。验证 App 草稿及提供已发布的 App 更新时，保留以下验签配置和只读挂载，确保重建容器后可以继续使用现有更新源。

1. 从官方 Android SDK Build Tools **36.0.0** 取得 `build-tools/36.0.0/lib/apksigner.jar`。可以在 SDK 环境用 `sdkmanager "build-tools;36.0.0"` 安装后拷贝 JAR 到部署主机。将 JAR 安装到 `CETUS_SECRETS_DIR`（模板使用 `/etc/cetus/keys`），由宿主管理员持有，保证容器 UID `10001` 可读。Compose 会将该目录以同路径只读挂载。
2. 在 `/etc/cetus/platform.env` 同时设置以下三项。把证书占位值替换成批准上线的同包名 APK 的签名证书 SHA-256（64 个十六进制字符），可用同版 `apksigner verify --print-certs` 核对。

   ```dotenv
   CETUS_APK_JAVA_PATH=/usr/bin/java
   CETUS_APK_APKSIGNER_JAR=/etc/cetus/keys/apksigner.jar
   CETUS_APK_CERTIFICATE_SHA256=<现有安装版的签名证书摘要>
   ```

3. 按 Compose 步骤构建镜像并启动或重建服务。从仓库根目录在运行中的容器内检查 Java 和 JAR，命令使用与 Gateway 相同的容器账号。

   ```sh
   docker compose --env-file /etc/cetus/platform.env -f deploy/docker-compose.yml \
     exec -T gateway /bin/sh -ec '
       "$CETUS_APK_JAVA_PATH" -version
       test -r "$CETUS_APK_APKSIGNER_JAR"
       "$CETUS_APK_JAVA_PATH" -jar "$CETUS_APK_APKSIGNER_JAR" version
     '
   ```

Build Tools 37.0.0 生成的 APK 可以用上述 36.0.0 验签器校验。37.0.0 的验签器为 v2 签名输出 `V2 Signer:`，当前 Gateway 查找 `Signer #1 certificate SHA-256 digest:`，因此使用 37.0.0 的 JAR 校验这类 APK 时会返回 `release/apk-verifier-unavailable`。更换验签器后，按[管理台发布流程](../docs/gateway/operations.md#管理台发布与撤回)校验 App 草稿。已有 live 版本时，从生产 origin 检查匿名更新清单和实际 APK 下载。

### 线上 Gateway 运维入口

在已配置服务器公钥登录的工作站运行 `ssh tx_server`。线上项目 `dsh-platform` 由 `/opt/dsh-platform/docker-compose.yml` 管理，服务名为 `gateway`，Caddy 由宿主机单独运行。查看网关状态和最近日志可执行以下命令。

```sh
ssh tx_server
sudo docker compose -f /opt/dsh-platform/docker-compose.yml ps gateway
sudo docker compose -f /opt/dsh-platform/docker-compose.yml logs --tail 100 gateway
```

重新部署时，从指定 Git 提交构建并标记候选镜像，先用独立副本验证数据库迁移和 APK 更新入口。切换前备份 authority 数据库和独立见证，再将已验证的镜像标记为 `dsh-gateway-platform:local`，只重建 Gateway 服务。

```sh
sudo docker compose -f /opt/dsh-platform/docker-compose.yml up -d --no-deps --no-build gateway
```

使用下面的检查核对生产服务。数据库已迁移时按[网关恢复与回退约定](../docs/gateway/operations.md#回退前检查)核实镜像和见证兼容性。

## 部署后检查

本地回归从仓库根目录先执行 `pnpm build:gateway`，再执行 `pnpm test:deploy`。测试从 `PATH` 查找 Caddy 2，也可用 `CADDY_BIN` 指定可执行文件的绝对路径。找到 Caddy 后会用临时 TLS 证书、独立数据库和动态 loopback 端口验证账号激活、管理台登录和 APK 下载配额。未安装 Caddy 时仅跳过 TLS 用例。[部署测试](platform.test.mjs)

- 从未入 tailnet 的外网访问 `/console`，核对系统 CA、账号激活和登录。外部直连 Node 上游端口应失败，公网 `/mobile/v3` upgrade 应被拒绝。
- 用目标 App 登录、登记，确认审核前只能查看登记状态。审核后核对 Cloud 节点标签与 hostname，按当前固定所有者准入条件连接获授的实例。停用后核对新租约拒绝、Cloud 节点删除或清理重试，记录版本、域名、时间和脱敏结果。[实例启用条件](../docs/gateway/operations.md#实例业务启用条件)
- 接管下载地址前后，从实际 App 使用的地址核对 TLS/SPKI、更新清单、APK 字节和 Range，确认唯一发布写者并按原 ID 核对发布和撤回。[下载接管](../docs/gateway/operations.md#发布写者与下载接管) · [回退前检查](../docs/gateway/operations.md#回退前检查)
