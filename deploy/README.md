# DSH Mobile Gateway 部署手册

状态：当前开发源码的 APK 分发部署参考；本轮未部署、重启或运行生产数据迁移。历史生产路径及中继排查事实见 §3.1 和历史章节，不能作为当前新版已上线的证据。模块接口与迁移定义以[网关运维](../docs/gateway/operations.md)为准。

## 1. 网络与运行环境

Gateway 为独立 Node.js + SQLite APK 服务，公开仅 HTTPS 8443 的 GET /health 与 GET/HEAD /v1/updates/apk/*；其他 HTTP 及所有 WS upgrade 返回 404。管理面默认 loopback 127.0.0.1:8444，全部 Bearer；防火墙与安全组只开放需要的 8443，不开放管理端口。业务连接经内嵌 tailnet 直接到 bridge，本服务无 join-code/uplink/connect/session/revoke 职责。

推荐 Node.js 24，与仓库锁定 pnpm 配套；历史 Ubuntu/Node22 记录不等于新版全部环境验收。优先构建并部署编译产物，核对 protocol 的运行时包解析关系、绝对数据目录与实际启动命令。

## 2. 数据保护与迁移

数据目录权限 0700，库、私钥和 token 按 0600/等效 ACL。保留 gateway.sqlite 与 WAL 一致备份、gateway.cert/key、admin.token 及 updates。公开 updates 目录仅存 APK/manifest，不存凭据。

新程序首次打开旧 SQLite 会事务删除 devices/hosts/bindings/device_sessions/join_codes、旧中继审计和额外 meta，保留 gateway_id、精确签名 manifest 的 update_releases 账本及更新审计，写入 distribution_schema=1。固定 worker.credential 与 worker.credential.tmp 普通文件会清理，不递归、不跟随软链；现有 TLS、管理 token 和更新产物不轮换。该不兼容迁移不提供旧业务恢复或授权导入；启动或 CLI 打开旧库前先备份一致数据库和发布文件。

新启动仅在缺失/无效时生成 TLS/admin token，不生成 worker credential。SPKI 与 admin token 仍属敏感运维信息，避免公开日志。SQLite 正在运行时使用可靠在线备份或停服备份，不能只拷主库。

## 3. systemd / Docker

1. 从根目录安装 frozen lockfile、构建 protocol 和 Gateway，准备编译产物、protocol 包和运行依赖。
2. 核对[systemd 模板](dsh-gateway.service)、[Dockerfile](Dockerfile)及 [Compose](docker-compose.yml)中的实际入口、工作目录、用户、公开 IP、挂载和依赖解析；本任务只改 README，不能据此假设部署资产已重建或新代码已运行。
3. 迁移前停止旧实例或建立一致备份，再按目标环境的维护流程替换产物和启动；保持原 data-dir、TLS/admin/updates 路径，管理端口不对外映射。
4. 实际部署后验证 health.service=apk-distribution、公开匿名清单/Range、管理 Bearer、旧 HTTP/全部 WS 为404，以及已有 manifest/APK 字节、SPKI 与管理凭据保持。没有部署时记录未执行。

编译产物本地验证示例：

```powershell
pnpm build:gateway
pnpm typecheck:gateway
pnpm test:gateway
node packages/gateway/lib/cli.js start --host 127.0.0.1 --port 8443 --data-dir .tmp/gateway-local
node packages/gateway/lib/cli.js status --data-dir .tmp/gateway-local
node packages/gateway/lib/cli.js audit --data-dir .tmp/gateway-local --limit 50
```

CLI 仅 start/status/audit/help；旧 join-code/revoke/业务 credential rotation 已删除。旧管理认证路由经过 Bearer 后404。更新公钥配置、APK 签名、上传/激活与 App 验签另验。
## 4. 更新源、证书与验收

更换公开 IP 时修改分发 URL 与实际证书参数，保留现有 TLS 材料即可保留 SPKI；App 独立更新配置须使用新 URL。轮换 TLS 身份时重新核实更新 pin，不通过业务 QR gu/gp 传播。bridge 本地业务配对、吊销与该服务无关。

生产升级分别验数据库迁移、已发布字节/签名/TLS/admin 保留、隧道上传及原子激活、匿名下载/Range、App 验签与系统安装。不要把 health、受控测试或旧中继记录写成真实手机连通。MiPush 等独立推送仍未开发；双手机、Clash、Mac、Wi-Fi/蜂窝和锁屏属于新版 tailnet 业务的独立现场验收。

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


---

## App 在线更新（APK）的服务器侧

更新分发复用本 Gateway，**不需要额外端口、不需要额外域名、不需要证书**（沿用 8443 的 SPKI pin）。

### 目录

```bash
# systemd 形态（本手册 §3）：与库/证书同数据目录
sudo install -d -m 0755 /var/lib/dsh-gateway/updates
# 原生产环境记录形态（§3.1，编译产物部署）—— 以此为准
sudo install -d -m 0755 /opt/dsh-gateway/data/updates
```

网关默认从 `<data-dir>/updates` 读写：

| 部署形态 | 发布目录 |
|---|---|
| systemd（§3，`--data-dir /var/lib/dsh-gateway`） | `/var/lib/dsh-gateway/updates` |
| **原生产环境记录** `114.132.184.78`（§3.1，`--data-dir /opt/dsh-gateway/data`） | `/opt/dsh-gateway/data/updates`（属主 `ubuntu`，免 sudo 可写） |

目录里只有两类文件：

| 文件 | 说明 |
|---|---|
| `manifest` | 已签名的更新清单（由 `tools/release/publish.mjs` 生成，**不要手改**） |
| `<name>.apk` | 与清单 `fileUrl`/`sha256`/`sizeBytes` 对应的安装包 |

> 权限 **0755/0644**：这两个文件是**公开**的（任何人可下载），不是密钥。目录里**绝不能**放
> `admin.token` / `worker.credential` / `gateway.key` —— 它们必须留在 0700 的数据目录根下。

### 发布（在发布机上）

```powershell
node tools/release/publish.mjs --apk <release.apk> --secrets <密钥目录> --version-name <实际版本> --notes "…"
```

产物在 `dist/updates/`（或 `--out`）：`dsh-mobile-<N>.apk` + `manifest`。

**推荐路径：走 loopback 管理面（上传 → 校验 → 原子激活）**

管理面只监听**服务器本机**的 `127.0.0.1:8444`（不放行 8444），所以跨机发布要先开人工隧道
（**没有**内置隧道，`ssh -L` 就是全部）：

```bash
ssh -L 8444:127.0.0.1:8444 <user>@<gw> -N
```

另开一个终端，按**两步 HTTP 序列**发布（这是规范路径；`tools/release/upload.mjs` 只是同一套调用的
封装，参数见 `--help`）。顺序就是安全顺序：① 先 stage **APK 原始字节**；② 再 activate **清单原始字节**。

> 下面的 `bash` 段要用**真正的 curl**。在 Windows PowerShell 里 `curl` 是 `Invoke-WebRequest` 的别名，
> **不支持** `-X` / `--data-binary`（会静默变成另一回事）——那种情况请直接用紧随其后的 PowerShell 写法。

```bash
TOKEN=$(sudo cat /opt/dsh-gateway/data/admin.token)   # 经隧道发布时改成你取回的本地 token

# 1) stage：body 必须是 APK 原始字节（用 --data-binary；-d 的字符串语义会改动字节）
curl -sS -X POST -H "Authorization: Bearer $TOKEN" \
  --data-binary @dist/updates/dsh-mobile-4.apk \
  "http://127.0.0.1:8444/admin/updates/stage?artifact=dsh-mobile-4.apk"
# → {"artifact":"dsh-mobile-4.apk","sha256":"…","sizeBytes":…,"alreadyPresent":false}

# 2) activate：body 必须是清单原始字节（逐字节，含末尾换行；不要重新格式化 JSON）
curl -sS -X POST -H "Authorization: Bearer $TOKEN" \
  --data-binary @dist/updates/manifest \
  http://127.0.0.1:8444/admin/updates/activate
# → {"ok":true,"versionCode":4,"previousVersionCode":null,"manifestSha256":"…",…}
```

PowerShell 等价（`Invoke-RestMethod -InFile` 按原始字节发送）：

```powershell
$token = (Get-Content -Raw <本地 token 文件>).Trim()
$h = @{ Authorization = "Bearer $token" }
Invoke-RestMethod -Method Post -Headers $h -InFile dist/updates/dsh-mobile-4.apk `
  -Uri "http://127.0.0.1:8444/admin/updates/stage?artifact=dsh-mobile-4.apk"
Invoke-RestMethod -Method Post -Headers $h -InFile dist/updates/manifest `
  -Uri "http://127.0.0.1:8444/admin/updates/activate"
```

要点：

- `artifact=` 必须是**清单自己 `fileUrl` 里的那个名字**（activate 拿它和清单对账）；名字规则与公开路由一致：
  单段 `[A-Za-z0-9][A-Za-z0-9._-]{0,127}`，且不能是 `manifest`。
- 服务器把 body 流式写入隐藏 `.tmp-*` 临时名、`fsync` 后原子 `rename`，然后用**与 App 同一份**
  `verifyApkUpdate` + **同一把** pin 公钥校验清单，通过才原子成为 live。半成品永远不可能被按名下载。
- `activate` 默认要求 `versionCode` **严格大于**当前 live；给落后手机发上一版（或同版本续期）才加
  `?allowDowngrade=1`。

**应急/手工路径：`scp`（绕过全部校验）**

```bash
# 原生产环境记录路径；systemd 形态换成 /var/lib/dsh-gateway/updates
scp dsh-mobile-<N>.apk  root@<gw>:/opt/dsh-gateway/data/updates/
scp manifest            root@<gw>:/opt/dsh-gateway/data/updates/manifest
```

顺序必须是**先 APK、后 manifest**。这条路径**不经过管理面，因此不受任何校验**：顺序错、清单与 APK 的
`sha256`/`sizeBytes` 对不上、`versionCode` 没递增、清单过期或签名不对，**都不会被拦住** —— 错误只在用户
那里才可见（全部 404 / 白下载几十 MB / 更新对已升级手机不可见）。只在管理面不可用时手工使用。

manifest 每次请求现读，**无需重启** Gateway。

### 管理面端点与错误码

全部端点只在 `127.0.0.1:<adminPort>`（默认 **8444**）、强制 `Authorization: Bearer <admin.token>`；
公网 `:8443` **不提供** `/admin/*`。错误体统一为 `{"error":"<code>","message":"…"}`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/admin/updates` | 库存：当前 live、目录内产物、激活账本 |
| GET | `/admin/updates/artifact?name=<name>` | 单个产物的 `sizeBytes`/`mtime`/`sha256`（按需完整哈希） |
| POST | `/admin/updates/stage?artifact=<name>[&overwrite=1]` | body = **APK 原始字节** |
| POST | `/admin/updates/activate[?allowDowngrade=1]` | body = **清单原始字节** |
| POST | `/admin/updates/deactivate` | 撤回 live 清单（幂等） |
| POST | `/admin/updates/remove` | JSON `{"artifact":"x.apk"}`，删除**未被 live 引用**的产物 |

| 码 | HTTP | 含义 |
|---|---|---|
| `updates-disabled` | 409 | 本网关没配置 `updatesDir` |
| `invalid-artifact-name` | 400 | 名字不是单段平面文件名（或等于 `manifest`） |
| `artifact-too-large` | 413 | 超过 256 MiB 上限 |
| `artifact-exists` | 409 | 同名但内容不同；需 `overwrite=1` |
| `empty-body` | 400 | body 为零字节 |
| `manifest-too-large` | 400 | 清单超过 64 KiB |
| `manifest-invalid` | 400 | 不是 JSON 对象 / 有未知字段 / 判别符或字段形状不对 |
| `artifact-missing` | 409 | 清单引用的产物不在发布目录 |
| `artifact-mismatch` | 409 | 清单的 `sizeBytes`/`sha256` 与磁盘字节不符 |
| `signature` `expired` `not-yet-valid` `not-newer` `malformed` | 409 | **手机端判据原样透出**（同一份校验器） |
| `verification-unavailable` | 409 | 本网关没有可用的校验公钥（fail-closed） |
| `artifact-not-found` | 404 | 该名字未发布 |
| `artifact-live` | 409 | 该产物被 live 清单引用，必须先 `deactivate` |
| `invalid-arguments` / `body-too-large` | 400 | remove（非 JSON 对象 / body > 8 KiB） |
| `method-not-allowed` | 405 | 方法不匹配 |
| `not-found` | 404 | 未知的 `/admin/updates/<子路径>` |
| `internal-error` | 500 | 本地文件系统 / SQLite 故障 |

自检（在服务器本机跑）：

```bash
curl -sS -H "Authorization: Bearer $(sudo cat /opt/dsh-gateway/data/admin.token)" \
  http://127.0.0.1:8444/admin/updates | head -c 400; echo
```

返回的 `live.manifest` 是**逐字节**的清单原文（可直接与本地那份比对），`live.versionCode`/`versionName`
解析不出时为 `null`；`artifacts[]` **故意不含 `sha256`**（否则每次自检都要哈希所有 ~90 MB 产物），
需要当下确认某个产物的字节用 `GET /admin/updates/artifact?name=<name>`。

审计事件：`update-staged` / `update-activated` / `update-deactivated` / `update-removed`；拒绝路径为
`update-rejected`（`subject` 是上面的错误码）。用 `GET /admin/audit` 或 CLI `audit` 查看（当前 CLI audit）。
完整端点/错误码语义见 [`docs/shared/protocol.md`](../docs/shared/protocol.md) §15.4。

### 验证

```bash
# 清单必须是"原始字节"（含末尾换行），不是重新格式化的 JSON
curl -s https://<gw>:8443/v1/updates/apk/manifest | head -c 200; echo
# 安装包可下载且大小与清单一致
curl -sI https://<gw>:8443/v1/updates/apk/<name>.apk | grep -i 'content-length\|content-type'
```

- 未部署新版本时返回 404 `{"error":"not-published"}`，App 显示「已是最新」。
- **本路由和管理面都需要重新部署 gateway 代码后才存在**（`packages/gateway/src/updates.ts`、
  `update-admin.ts`）；生产机是编译产物部署，记得本地 build 后上传 `lib/`（§3.1）。

### 撤回与补救

发错版本时**唯一**的补救是撤回（或发更高的 `versionCode`）：

```bash
TOKEN=$(sudo cat /opt/dsh-gateway/data/admin.token)

# 撤回：删除对外 manifest，公开路由随即 404 not-published；幂等
curl -sS -X POST -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8444/admin/updates/deactivate
# → {"ok":true,"removed":true,"previousVersionCode":4}

# 删除未被 live 引用的产物
curl -sS -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"artifact":"dsh-mobile-3.apk"}' http://127.0.0.1:8444/admin/updates/remove
```

（`tools/release/upload.mjs` 把上面这些调用封装成了 `--status` / `--deactivate` / `--remove` 等参数。）

- **未使用的产物**可以删；**被 live 清单引用的会被拒**（`409 artifact-live`），必须先 `deactivate`。
- **不要**发一份 `versionCode` 更低的清单来"降级"：Android 不允许用低版本覆盖安装，App 也判 `not-newer`，
  所以对**已经装上更高版本**的手机**无法回退**；把 live 换成更低的清单只会让它对所有人变成空操作。
- `deactivate` 只停止新的下载，**不会**通知已经装上坏版本的手机。
- 账本（`GET /admin/updates` 的 `releases[]`）保存每份已激活清单的**原文**，因此撤回后仍可用原文重新 activate
  —— 这是"回到上一版"唯一可用的动作，且只对还没更新的手机有效。
