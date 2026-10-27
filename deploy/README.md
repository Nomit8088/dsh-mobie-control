# DSH Mobile Gateway 部署手册

状态：当前部署操作参考，归属 Gateway；模块入口见[网关运维](../docs/gateway/operations.md)。§3.1 是原环境部署记录，其他机器应使用自己的路径与配置。

自托管 **Node.js + SQLite** Gateway：公网只开 **8443/tcp**（WSS/HTTPS）。
管理面是 **loopback `127.0.0.1:8444` + 强制 Bearer**，fail-closed；公网 `:8443` **不再**提供 `/admin/*`。

本轮**未做**：小米推送、真机 4G 验收。通道与安全加固已落地；经验项见 [`docs/archive/design/p3-selfhost-gateway.md`](../docs/archive/design/p3-selfhost-gateway.md) §14（仍全部 ⏳）。

要求：**Node.js ≥ 22.18**（直接跑 `src/cli.ts` 的类型剥离）。参考主机为 Ubuntu 24.04 + Node 22.23.1。

---

## 1. 防火墙

```bash
sudo ufw allow 8443/tcp
sudo ufw status
```

不要放行 8444。云厂商安全组同样只开 8443。

---

## 2. 数据目录（0700）

数据目录里同时有库、证书和密钥文件，必须 **0700**：

| 文件 | 作用 | 权限 |
|---|---|---|
| `gateway.sqlite`（及 `-wal`/`-shm`） | 绑定 / session / 审计 | 0600 级 |
| `gateway.cert` / `gateway.key` | 自签 TLS；SPKI pin 由此导出 | 私钥 0600 |
| `admin.token` | loopback 管理面 Bearer | 0600 |
| `worker.credential` | 电脑 uplink 共享密钥 | 0600 |

```bash
sudo install -d -m 0700 /var/lib/dsh-gateway
# systemd 专用用户时：
# sudo useradd --system --home-dir /var/lib/dsh-gateway --create-home --shell /usr/sbin/nologin dsh-gateway
# sudo chown -R dsh-gateway:dsh-gateway /var/lib/dsh-gateway
```

首次 `start` 会在缺省时生成证书、admin token、worker credential，并在 stdout 打印：
`gatewayId`、**SPKI pin**、**worker credential**、admin loopback URL、admin token。
把 pin 与 worker credential 抄到安全位置；**不要**写进世界可读的日志归档。

---

## 3. systemd

1. 把仓库放到 `/opt/dsh-mobie-control`（或改 unit 里的路径）。
2. 在 `packages/gateway` 装好依赖（仓库根目录 `pnpm install`，并 `pnpm --filter @dsh-mobile/protocol build`）。
3. 编辑 [`dsh-gateway.service`](./dsh-gateway.service)：把 `--public-ip <SETME>` 换成公网 IPv4；需要时取消注释 `User=` / `Group=`。
4. 安装并启动：

```bash
sudo cp deploy/dsh-gateway.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now dsh-gateway
sudo journalctl -u dsh-gateway -e
```

确认监听 `0.0.0.0:8443`。Admin 只应出现在 `127.0.0.1:8444`。

### 3.1 现有生产机的**实际**形态（与上面不同，以此为准）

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

## 4. Docker / Compose

在**仓库根目录**：

```bash
# 先把 deploy/docker-compose.yml 里的 PUBLIC_IP 换成公网 IP
docker compose -f deploy/docker-compose.yml up -d --build
docker compose -f deploy/docker-compose.yml logs -f gateway
```

只映射 **8443**。容器内 admin 仍是 `127.0.0.1:8444`，不发布。运维走 CLI：

```bash
docker compose -f deploy/docker-compose.yml exec gateway \
  node src/cli.ts join-code --purpose host-enroll --data-dir /var/lib/dsh-gateway
```

---

## 5. 生成接入码并把凭据写入 bridge

一次性 host 注册码（默认 10 分钟、原子核销）：

```bash
# systemd
cd /opt/dsh-mobie-control/packages/gateway
node src/cli.ts join-code --purpose host-enroll --data-dir /var/lib/dsh-gateway

# 或 loopback admin（必须带 Bearer；公网 8443 没有这条路径）
curl -sS -H "Authorization: Bearer $(sudo cat /var/lib/dsh-gateway/admin.token)" \
  -H "Content-Type: application/json" \
  -d '{"purpose":"host-enroll"}' \
  http://127.0.0.1:8444/admin/join-code
```

电脑上的 `dsh-mobile-bridge` 配置（Plugins / 配置页）：

| 字段 | 值 |
|---|---|
| `gatewayEnabled` | `true` |
| `gatewayUrl` | `wss://<公网IP>:8443` |
| `gatewayPin` | start 打印的 SPKI pin（base64url） |
| `gatewayWorkerCredential` | `worker.credential` 全文 |
| `gatewayEnrollCode` | 上一步的一次性 host-enroll 码（**仅首次注册**） |

规则：

- `/v1/uplink` **必须**带 `workerCredential`。
- **第一次**登记该 `hostId` 还要 `enrollCode`。
- **已存在**的 host：公钥不匹配直接拒绝，**没有**轮换通道。要换钥就当新 host 重新 enroll。
- 配对 QR 可带 `gu` / `gp`（Gateway URL + pin）；`host/info` 可带 `{gateway:{url,pin}}`。
- ⚠️ **`gatewayWorkerCredential` 漏填不会报"缺配置"**：bridge 会照常启动 uplink，hello 帧带空字符串，
  Gateway 因**字段存在性检查先于凭证比对**而回 `4003 malformed-hello`，客户端随后无限重连。
  现在的 bridge 会在启动时直接点名缺失字段并拒绝发起连接；看到这条错误就补配置再重启 DSH。
- ⚠️ 只填 `gatewayEnabled` 而不填 `gatewayUrl` / `gatewayPin` 时，uplink **不会启动**（同样会输出缺失清单）。

---

## 6. 备份（三类分开）

不要把下面三类打进同一个未加密包：

1. **SQLite**：`gateway.sqlite`（备份时若进程在跑，一并拷 `-wal`/`-shm`，或先停服务）。
2. **证书**：`gateway.cert` + `gateway.key`（单独加密存放）。
3. **Token 文件**：`admin.token` + `worker.credential`（再单独存放）。

建议：变更后立刻备份 + 每周；至少留 4 份；备份加密。恢复后绑定关系仍在（R9 的一部分），但：

- 只恢复库、不恢复 worker credential → 电脑 uplink 会失败。
- 只恢复库、不恢复证书 → pin 对不上，手机和电脑都连不上。

---

## 7. 更换公网 IP

寻址和身份是分开的：**换 IP 不等于换绑定**，但端点要改。

1. 停 Gateway。
2. 改 systemd `--public-ip` / Compose `PUBLIC_IP` / bridge 的 `gatewayUrl`。
3. **不要**为了换 IP 而删证书。沿用现有 `gateway.cert`/`gateway.key` 则 **pin 不变**，手机不必因 pin 重配。
   （身份靠 pin + `hostPubKey`，不靠主机名校验；新 IP 可以不在旧 SAN 里。）
4. 启动 Gateway。电脑改 `gatewayUrl` 后会自动重连 uplink。
5. 手机端更新 Gateway URL（新 QR 的 `gu`，或 `host/info.gateway.url`）。**不必重新扫绑定身份**，除非你同时轮换了证书。

若旧 IP 已写进某处缓存，只改 URL，不要重新 enroll（已登记 host 再交 enroll 码也没用；pubkey 不匹配会被拒）。

---

## 8. 证书轮换 = 重新 pin

轮换 Gateway 证书会改变 SPKI，**所有**手机和电脑必须改 `gatewayPin` / QR `gp`。这和「换证要重配对」同类。

默认**不要**自动轮换。若必须轮换：

1. 停服务，移走 `gateway.cert` 与 `gateway.key`（保留备份）。
2. 用正确的 `--public-ip` 启动，生成新证和新 pin。
3. 把新 pin 写入每台电脑的 `gatewayPin`。
4. 每台手机重新固定 pin（新 QR 或手填 `gp`）。旧 pin 会在 TLS 层失败，不会发设备身份帧。

---

## 9. 吊销与审计

立即切断存量中继（WS 4001）走**正在运行的进程**的 loopback admin：

```bash
curl -sS -H "Authorization: Bearer $(sudo cat /var/lib/dsh-gateway/admin.token)" \
  -H "Content-Type: application/json" \
  -d '{"bindingId":"<id>"}' \
  http://127.0.0.1:8444/admin/revoke-binding
```

CLI `revoke` 只写 SQLite（另开一个 db 句柄），**不会**立刻关掉运行中进程的 socket。存量链路靠 `link/revalidate`（约 60s）或下一次握手失败收敛。要即时断流，用上面的 admin HTTP，或让电脑 `auth/sync` 带上 `revokedBindings`。

```bash
node src/cli.ts audit --data-dir /var/lib/dsh-gateway --limit 50
# 或 GET http://127.0.0.1:8444/admin/audit  （同样要 Bearer）
```

启动时会按 30 天修剪审计。审计不记会话内容、token 明文、设备私钥。

其它防护（已落地，无需另配）：`/v1/join`、`/v1/auth/challenge`、`/v1/auth/session` 每 IP 5 次/分钟；WS `maxPayload` 1 MiB；uplink 45s ping 超时回收；`link/revalidate` 每 60s。

---

## 10. 还没做的

- 小米推送（A2 / A8 / N2 / N4）未做。
- App 经 Gateway 的**真机 4G**未验收；不要把进程级 R8-gw 说成真机外网通过。
- 公网 RTT/丢包、与其它容器抢带宽等见设计文档 §14，全部 ⏳。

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
# 现网生产机形态（§3.1，编译产物部署）—— 以此为准
sudo install -d -m 0755 /opt/dsh-gateway/data/updates
```

网关默认从 `<data-dir>/updates` 读写：

| 部署形态 | 发布目录 |
|---|---|
| systemd（§3，`--data-dir /var/lib/dsh-gateway`） | `/var/lib/dsh-gateway/updates` |
| **现网生产机** `114.132.184.78`（§3.1，`--data-dir /opt/dsh-gateway/data`） | `/opt/dsh-gateway/data/updates`（属主 `ubuntu`，免 sudo 可写） |

目录里只有两类文件：

| 文件 | 说明 |
|---|---|
| `manifest` | 已签名的更新清单（由 `tools/release/publish.mjs` 生成，**不要手改**） |
| `<name>.apk` | 与清单 `fileUrl`/`sha256`/`sizeBytes` 对应的安装包 |

> 权限 **0755/0644**：这两个文件是**公开**的（任何人可下载），不是密钥。目录里**绝不能**放
> `admin.token` / `worker.credential` / `gateway.key` —— 它们必须留在 0700 的数据目录根下。

### 发布（在发布机上）

```powershell
node tools/release/publish.mjs --apk <release.apk> --secrets <密钥目录> --version-name 0.2.0 --notes "…"
```

产物在 `dist/updates/`（或 `--out`）：`dsh-mobile-<N>.apk` + `manifest`。

**推荐路径：走 loopback 管理面（上传 → 校验 → 原子激活）**

管理面只监听**服务器本机**的 `127.0.0.1:8444`（§1 不放行 8444），所以跨机发布要先开人工隧道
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
# 现网生产机路径；systemd 形态换成 /var/lib/dsh-gateway/updates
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
`update-rejected`（`subject` 是上面的错误码）。用 `GET /admin/audit` 或 CLI `audit` 查看（§9）。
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
