# Gateway 开发与运维

状态为当前开发源码指南，适用于旧 APK 快照只读服务和 `platform-start` 独立平台控制面、管理台与发布目录。隔离验证和现场启用的边界分别见[阶段 E 交接](plans/unified-platform-user-permissions/phase-e-evidence.md)。历史生产记录和部署资产见[部署手册](../../deploy/README.md)。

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

旧 CLI 的 `--port` 只修改公开读端口。旧管理地址/端口由 `GatewayServer` 的 `adminHost/adminPort` 配置，保持 loopback。新发布由 `platform-start` 下的 `/console/releases` 完成。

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

## 平台备份与整机迁移

托管平台的状态全部落在 `/var/lib` 与 `/etc`，规模很小，可整机平滑迁移。按下列清单原样带走：

| 路径 | 内容 |
| --- | --- |
| `/var/lib/cetus/authority/platform.sqlite`（连同 `-wal`、`-shm`） | 平台身份 meta、账号、手机登记、overlay 节点、控制操作、发布目录与审计；以停服一致备份或 `sqlite3 .backup` 取得 |
| `/var/lib/cetus/authority/release-catalog/` | 已发布 APK 与精确 manifest 等发布产物 |
| `/var/lib/cetus-witness/witness.sqlite` | 授权见证；留在 authority 的备份恢复域之外，不与 `platform.sqlite` 一起进退 |
| `/etc/cetus/keys/platform-ed25519.pem` | 平台签名私钥，即身份根，决定 issuer / 平台 id 及与 App 更新公钥的对应关系；丢失则旧 APK 校不准发布 |
| `/etc/cetus/keys/tailscale-oauth.secret` | Tailscale OAuth client secret，迁移后继续用同一 client 现签手机 key |
| `/etc/cetus/platform.env` | `CETUS_PLATFORM_ORIGIN`、端口、数据/见证目录、超时预算与 `CETUS_TAILSCALE_*` 三行 |

必须保持不变的是 `CETUS_PLATFORM_ORIGIN`：换域名、换非 443 公网端口或改用 `.ts.net` 都等于新平台世代，需要新 authority、新见证、新平台身份并重新登记手机与电脑（见[部署手册](../../deploy/README.md)）。同一 origin 下整机迁移则 App、已装 APK 和已批准登记都无需改动。

切换顺序：停旧容器 → 一致备份并 checkpoint → 传输后逐文件核对 sha256 → 起新容器 → 装同域 Caddy TLS 并加载 → 用 `GET /login` 与平台 API 冒烟 → 抽查 `platform_meta`、手机登记与 overlay 节点。迁移窗口内不要让新旧两台同时运行：同一 OAuth client 双写会让 key 签发与撤销互相干扰。已入网手机节点是 tailnet 持久设备（非 ephemeral），换机后仍按 hostname + `tag:phone` 核实，登记库保存的 `tailscale_device_id` 可继续用于撤销。

## APK 分发入口

旧默认 `start` 模式继续从旧目录读取已发布字节。管理 Bearer 只可查询 `GET /admin/updates`、`GET /admin/updates/artifact?name=<name>`、状态和审计。认证后的 `stage`、`activate`、`deactivate`、`remove` 写请求返回 410。发布脚本的静态 token 写入口已退役。新发布只通过 `platform-start` 的 `/console/releases` 执行，详见下方启用步骤。

新服务从独立目录提供 `GET/HEAD /v1/updates/apk/manifest` 和 `/v1/updates/apk/<artifact>`，仅返回当前 live 选择的 APK，GET 支持单段 Range。APK 上限 256 MiB，清单上限 64 KiB。Android 包签名在构建端完成，使用[离线签名工具](../../tools/release/publish.mjs)对实际 APK 生成更新清单。Gateway 验证更新签名、摘要和二进制清单中必需的 `android:versionCode`，并调用配置的 Android SDK `apksigner` 验证 APK 包签名与唯一预期证书。服务配置只需公钥和签名证书摘要。App 独立验签，系统仍负责实际安装。分发与业务准入独立。字段见[协议 §15](../shared/protocol.md#15-app-在线更新apk2026-10-22)。

<a id="阶段-b-隔离平台控制面"></a>

## 公网平台控制面

平台使用独立 `platform.sqlite` 和明确指定的稳定 HTTPS origin，进程固定监听 `127.0.0.1` 的 HTTP 上游并校验 `Host` 与配置的 origin 主机名一致。在同机反向代理终止公网 CA 签发的 HTTPS，监听公网域名的 443 端口，将原始 `Host` 转发至平台的 loopback 端口。控制面域名不可使用 IP、`*.ts.net`、Funnel、自定义端口或路径。Web CSRF 使用完整配置 origin。转发头不作为来源或身份凭证。隔离研发仅使用专用数据目录、本机端口和测试凭据。平台协议及中心实现范围见[阶段 B 契约](plans/unified-platform-user-permissions/phase-b-contracts.md)。

从仓库根执行，先构建 Gateway。以下示例为新的测试平台初始化数据库与首个管理员。预先准备测试用 Ed25519 私钥 PEM。各写命令使用同一 origin 和同一见证文件。

```powershell
pnpm build:gateway

$authority = '.tmp/platform-b-authority'
$witness = '.tmp/platform-b-witness/witness.sqlite'
$origin = 'https://platform.example.com'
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

## 手机 overlay 登记与撤销

在目标 tailnet 为 Gateway 建立限定 `tag:phone` 的 OAuth client，授予 `auth_keys` 与 `devices:core`。将 `CETUS_TAILSCALE_CLIENT_ID` 和 `CETUS_TAILSCALE_CLIENT_SECRET_FILE` 传给 `platform-start`，文件仅对服务账号可读；也支持通过 `CETUS_TAILSCALE_CLIENT_SECRET` 提供密钥，两种方式只选一种。`CETUS_TAILSCALE_TAILNET` 默认 `-`，对应 OAuth client 所属网络。全部省略时平台仍可启动，登记返回 `overlay/unavailable`。

管理员批准已启用的手机登记后，App 凭账号访问令牌和设备签名向 `/api/v1/overlay/enroll` 申请一次性预授权 key。key 有效期五分钟、节点持久化，仅在签发响应中交付一次。Gateway 按登记 id 派生唯一 hostname `cetus-phone-<suffix>`，以仅含 `tag:phone` 的预授权 key 签发；收到 `/api/v1/overlay/nodes` 上报时，核对目标 tailnet 的设备 ID、非外部设备、唯一 `tag:phone` 标签，以及 hostname 与登记一致。不使用云端姿态属性：`custom:cetusEnrollment` 这类自定义属性属于付费 Tailscale 套餐，Free 网络建 key 会返回 `feature not available on current billing plan`，此时归属可信边界是本 OAuth client 与该 tailnet 的管理员。

overlay 两个路径沿用 `app-register` 签名用途但属于手机自身范围，不涉及宿主：App 在挑战的身份上下文中会带上自己的 `registrationId`，Gateway 允许该字段存在（其它 `app-register` 接口仍要求 `registrationId` 为空）。登记是否属于该账号、设备是否已批准仍由处理函数按账号与设备指纹复核，身份里的 `registrationId` 只加强绑定，不构成授权来源。

在管理台手机详情查看 hostname 与状态。`pending` 表示等待加入或归属核实；丢失签发响应时，在本轮 key 过期和保护窗口结束后重试。`enrolled` 表示云端已确认归属。停用、撤销登记或停用账号时，平台立即拒绝新授权，并在同一事务持久化撤销任务。`revoke_pending` 表示云端清理仍待确认，已有网络路径可能继续可用。Gateway 先撤销 key，再核实并删除已归属节点；未上报节点按 hostname 查找。失败时检查云端连通性、凭据和设备标签，服务每 15 秒处理到期任务，重启也会继续。`revoked` 表示清理完成。审计仅记录 key ID 或设备 ID，排查时勿收集 auth key、OAuth secret 或访问令牌。

## 阶段 D 隔离共享控制

共享实例注册、租约、短回执和首次分配的正向验证使用隔离夹具。Gateway 的夹具证明绑定实例 ID 和宿主公钥，普通 `platform-start` 没有启用共享夹具的开关。共享短回执由已授权 Bridge 在线申请，由 Bridge 在本机完成 ACL 提交。接口、签名用途和重试约束见[阶段 D 契约](plans/unified-platform-user-permissions/phase-d-contracts.md)。

Bridge 在认证控制轮询发现更高的待处理限制修订时，先持久化准入围栏，再重试早先的 ACK。围栏可跨重启保持，直至相应限制落盘。调查停用或注销时同时核对本机限制修订与 Gateway 原操作状态，尤其是旧 ACK 仍未确认时。

D24 的管理员接口仅返回最近一次报告的未分配或未知会话元数据。管理员只能以新鲜 `unassigned` 项的 ACL 修订和中心实例期望修订提交 `session.owner.assign`。报告满 60 秒、实例修订变化、策略过期或进程重启后，应等待 Bridge 重新报告。`unknown` 项须由 Bridge 按原业务操作 ID 核验。首次分配须等 Bridge 完成本机 CAS 并 ACK，再按原控制操作 ID 查询确认。内容访问依旧要求管理员账号具备相应的实例授权与会话 ACL。管理接口见[阶段 D 契约](plans/unified-platform-user-permissions/phase-d-contracts.md)。

## 管理设备与账号

管理员登录 `/console` 后，可在概览查看待审核设备与实例连接状态。从「设备」按名称、登记编号或关联账号查找手机，在「账号」按显示名称、用户名或账号 ID 查找账号。列表和详情均有「重命名」入口。

- 手机显示名称按登记保存，清空后用设备编号的末八位显示。保存会写入 `registration.alias.set` 审计。审核、设备身份与授权沿用原登记。
- 电脑显示名称按实例保存，清空后恢复 Bridge 最近上报的名称。同一台电脑上的多套 DSH 可以分别命名。
- 账号的显示名称可通过资料表单修改，登录继续使用原用户名。操作结果可从「操作与审计」查阅。

## 管理实例与扩展接入

从「DSH 实例」打开对应的 DSH。每一行对应一个独立登记的 `hostId`，遇到同名实例时用实例 ID 和公钥指纹核对目标。在「成员与手机」管理 DSH 业务准入，在「扩展接入」选择该电脑登记的具体资源，再按账号授权或撤销。账号详情可以反查其关联实例与资源。

资源由电脑端接入程序登记。即使名称相同，每次新登记也有独立身份。一个有效账号可以单独获授某个资源，无需加入 DSH 实例。核对访问变更时，按原操作 ID 查看电脑端确认结果。临时离线会保留授权；电脑明确移除该登记后，其授权结束。再次登记同名资源需要重新授权。NAS 提供端及 App 中浏览 NAS 内容的入口属于后续接入。

共享实例的工作区由电脑端登记，成员使用现有工作区。会话列表按账号可见范围过滤；初次分配未归属会话的操作见上节。

## 阶段 E 启用与回退

### 隔离启用与复查

1. 用新数据根、独立见证和测试 Ed25519 信任材料执行上文 `platform-init` 和 `platform-bootstrap`。配置公网 DNS、证书与同机反代。由旧 Serve 切换时使用新平台数据目录，App 与 Bridge 配置同一新 origin 并重新登记审核。确认可信 Host、HTTPS origin、issuer 与 keyset；确认现有 DSH 工程与会话目录可读且保留一致备份。
2. `platform-start` 默认创建 `<data-dir>/release-catalog`。以平台管理员登录，重新登记每台实例与每个账号手机，按总设计核对身份和指纹，再颁发授权。保留 DSH 工程和会话内容；先按主机证据核对未归属清单，以当前修订逐项首次分配。旧 owner、绑定、登录与租约不导入。逐机核对精确 ACK，再让测试账号建立业务连接。真实初始模式、转换和共享的开放条件见阶段 E 交接。
3. 在 `/console` 用待处理列表定位审核、策略、同步和未知操作。用 `/me` 验证普通用户自身范围，用 `/console/versions` 对照发布与上报。主机在线与控制页共用 60 秒签名联系窗口，重启后等待重新联系。库存保留上次联系和版本上报各自的时间。检查错凭据、旧 schema、逐登录撤销、外部共享接收人失权和在途模式期间的限制修订。
4. 从停止运行的副本备份主库、见证、日志和制品；见证置于独立故障恢复域。启用前先保留一个实际下载检查基准，记录证书 SPKI、清单原文摘要、APK 摘要与 HEAD/Range。工程证据和真实组合见[阶段 E 交接](plans/unified-platform-user-permissions/phase-e-evidence.md)。

### 从管理台选择当前版本

在「版本管理 → 发布目录」选择产品和版本，打开已校验的草稿，点击「发布版本」。App 与 Bridge 分别维护自己的当前发布。App 发布的 `versionCode` 必须高于历史已发布值。配置了该分发源的手机可在设置中检查、下载更新，交由 Android 安装。Bridge 发布登记的软件包引用、摘要和升级说明，管理员按说明在目标电脑升级。可在「版本清单」核对各端最近上报的实际版本。

「撤回版本」停止对应的分发，保留发布与审计历史；已安装的客户端保留其本地版本。未校验的 App 草稿可移除暂存文件。当前页面没有删除历史版本、清理正式制品或批量触发各台电脑安装的操作。

### 用密钥上传 APK

在 `platform-start` 的运行环境设置 `CETUS_APK_UPLOAD_KEY_FILE` 指向服务账号可读的密钥文件。文件仅存放一个 32 字节随机值的无填充 base64url 编码（43 个字符），可用 `node -p "require('node:crypto').randomBytes(32).toString('base64url')"` 生成。生产可放在部署密钥目录中，文件权限设为 `0600` 或等效 ACL。Gateway 在启动时读取文件，轮换后重启服务。省略该环境变量时上传端点关闭。

在已配置 Android SDK 和 Release 签名的 Windows 环境中，从仓库根目录构建并上传。`&&` 仅在构建成功后执行上传。已有签名 APK 时可单独运行 `pnpm release:upload`。CLI 从 APK 读取版本和构建号，计算 SHA-256，通过平台 HTTPS origin 上传原始字节。Gateway 在字节校验通过后自动创建或复用 App 草稿。

```powershell
$env:DSH_REQUIRE_RELEASE_SIGNING = '1'
pnpm build:app && pnpm release:upload --origin https://platform.example.com --apk apps/mobile/android/app/build/outputs/apk/release/app-release.apk
```

CI 从密钥库注入 `CETUS_APK_UPLOAD_KEY`。Windows 本机也可复用当前用户通过 `ConvertFrom-SecureString` 加密的凭据，默认读取 `%LOCALAPPDATA%\Cetus\Credentials\CETUS_APK_UPLOAD_KEY.dpapi`，可用 `--key-file` 覆盖。找不到 Android SDK 的 `aapt2` 时用 `--aapt <可执行文件路径>` 指定。命令核对 Gateway 回执中的版本、构建号、SHA-256 和字节数，再输出草稿 ID。

同一 APK 可安全重试。版本相同但构建号、文件不同，或版本已发布或撤回时，服务返回 `409`。管理员可在未校验的草稿中移除旧 APK 后重传。暂存后的清单上传、校验、发布仍按[管理台流程](#从管理台选择当前版本)执行。草稿和 APK 暂存审计使用 `service:apk-upload-key`。旧 CI 可以继续使用按草稿 ID 上传的接口。[上传协议](../shared/protocol.md#154-平台发布管理)

### 发布写者与下载接管

1. 停止旧写任务、退役旧 token 入口，核对进程管理器、容器卷、脚本、SSH/scp 账号和旧实例配置。撤销旧服务账号对新发布根的写权限，确保其他实例、直接文件投递和恢复工具无法写入该根。用历史只读服务和新版发布域分别测试，确认旧 token 无法变更 live 或 APK 字节。
2. 在独立发布根预先上传、校验并发布经批准的签名 APK。若需要延续旧通道，且旧 APK 与原清单可复验并未过期，以旧发布记录核对既有最高 versionCode，再决定保留同一精确制品作为首个 live 或使用递增版本。不要复制旧 live 目录进新发布根，也不要共用数据卷。旧版本历史保留在原库。
3. `platform-start --distribution-port <PORT> --distribution-host <ADDRESS> --distribution-cert-file <PEM> --distribution-key-file <PEM>` 提供独立只读 HTTPS，默认地址为 `127.0.0.1`。接管既有 App 源时延续原 HTTPS 地址与 SPKI，或事先按 App 信任流程重新配置。Gateway 以现有 App 更新公钥为默认值，隔离验证用 `--update-public-key` 指定测试公钥。发布根持久绑定更新公钥指纹，重启需保持原配置。Android 包签名校验另需 `--apk-java-path <绝对路径>`、`--apk-apksigner-jar <绝对路径>`、`--apk-certificate-sha256 <64 位十六进制摘要>`，三项同时提供。执行文件和 JAR 由运维安装，服务进程只读。使用支持识别 APK Signature Scheme v3.1 的 SDK Build Tools，隔离复跑使用 36.0.0。证书摘要从已批准的同包名安装基线核对。当前门禁仅接受唯一签名者，含证书轮换谱系的 APK 需另行完成信任交接。公开监听只接收分发路径。多设备分发使用保留客户端套接字地址的监听。经同一反代转发的只读下载共享代理地址的每分钟 30 请求额度。
4. 停掉旧监听前记录实际 origin 和字节。切换路由或端口后，用既有 App 配置访问目标入口，比对清单及 APK 摘要、签名、Range。新写者全程只有一个。旧监听从实际下载地址摘除后，再确认撤回能让同一地址的新 GET 返回 404。签名、下载或账本核对异常时暂停流量切换，保留两个目录与操作证据。
5. 预先校验过的草稿需要按当前 APK 证书配置重新校验。若旧 App live 或已切换的在途操作缺包签名准入记录，保持新 App feed 隔离，保留原根和操作现场。验收需要时使用单独的旧只读监听提供经批准的快照，按本节准备新可信发布域。更新签名公钥或 APK 证书变更要先完成显式信任交接，并核对已安装 App 的信任与覆盖安装要求。

### 回退前检查

1. 关闭远端业务准入并隔离 Web 发布写流量；保留本机 DSH 工程、会话文件、平台 SQLite、见证和发布根副本。暂停有故障 feed 的对外流量用监听/路由隔离。保持文件现场可供读盘对账。
2. 对停机副本只读核对 SQLite `PRAGMA user_version`、各主机已应用修订、控制游标、撤销高水位、独立见证和签名 issuer。本版平台 schema 为 8。启动能向前迁移受支持的 1–7 版，回退程序必须能读当前 schema 并通过见证校验。保留当前库与发布根的备份。校验失败或高水位无法证明时维持远程关闭，再建立新信任、重新登记并重新授权。旧租约及控制状态由旧信任域留档。
3. 在主机和中心按原操作 ID 查询未知副作用，记录 pending、blocked、failed 与确切 ACK，核对本地围栏、ACL 和会话产物。发布操作按实际 live 摘要与原 ID 对账。live 暂时不可读时下载返回 503，待存储恢复后重查原 ID，保留操作与现场。实际摘要可确定且与 previous、target 均不符时冻结该 feed，等待核实。详见[阶段 E 交接](plans/unified-platform-user-permissions/phase-e-evidence.md)。
4. 回退旧分发监听只允许提供经批准且实际摘要明确的历史快照。若该版本曾撤回或已超过签名有效期，维持分发暂停或发布更高 versionCode 的修复版本。Android 已安装版本按系统规则保留。恢复前重复只读下载和权限检查。

## 验收

按[阶段 E 交接](plans/unified-platform-user-permissions/phase-e-evidence.md)的矩阵逐项登记来源和环境。旧分发兼容验证覆盖 SQLite 迁移、TLS/admin、已发布字节和匿名 Range。平台真实接入、初始模式、双向转换和业务授权须在 A-04/A-05、C20、D23–28 的开放条件满足后启用。历史资料见[阶段 B](plans/unified-platform-user-permissions/phase-b-evidence.md)、[阶段 C](plans/unified-platform-user-permissions/phase-c-evidence.md)和[阶段 D](plans/unified-platform-user-permissions/phase-d-review.md)。
