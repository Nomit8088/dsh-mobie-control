# DSH Mobile Gateway 部署手册

自托管 **Node.js + SQLite** Gateway：公网只开 **8443/tcp**（WSS/HTTPS）。
管理面是 **loopback `127.0.0.1:8444` + 强制 Bearer**，fail-closed；公网 `:8443` **不再**提供 `/admin/*`。

本轮**未做**：小米推送、真机 4G 验收。通道与安全加固已落地；经验项见 [`docs/p3-selfhost-gateway.md`](../docs/p3-selfhost-gateway.md) §14（仍全部 ⏳）。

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

> ⚠️ 重启会**重新生成 `admin.token`**（`/opt/dsh-gateway/data/admin.token`）；缓存旧 token 的本地脚本需重新读取。
> **重启不会断开电脑 uplink**：bridge 会自动重连（2026-10-22 实测重启后 `uplinks` 立即恢复为 2）。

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
> [docs/handoff/2026-10-22-public-relay-diagnosis.md](../docs/handoff/2026-10-22-public-relay-diagnosis.md)。


---

## App 在线更新（APK）的服务器侧

更新分发复用本 Gateway，**不需要额外端口、不需要额外域名、不需要证书**（沿用 8443 的 SPKI pin）。

### 目录

```bash
sudo install -d -m 0755 /var/lib/dsh-gateway/updates     # 与库/证书同数据目录
```

网关默认从 `<data-dir>/updates` 读取（`--data-dir` 已指向 `/var/lib/dsh-gateway`）。目录里只有两类文件：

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

产物在 `dist/updates/`（或 `--out`）。**先传 APK，再传 manifest**：

```bash
scp dsh-mobile-<N>.apk  root@<gw>:/var/lib/dsh-gateway/updates/
scp manifest            root@<gw>:/var/lib/dsh-gateway/updates/manifest
```

manifest 每次请求现读，**无需重启** Gateway。

### 验证

```bash
# 清单必须是"原始字节"（含末尾换行），不是重新格式化的 JSON
curl -s https://<gw>:8443/v1/updates/apk/manifest | head -c 200; echo
# 安装包可下载且大小与清单一致
curl -sI https://<gw>:8443/v1/updates/apk/<name>.apk | grep -i 'content-length\|content-type'
```

- 未部署新版本时返回 404 `{"error":"not-published"}`，App 显示「已是最新」。
- **本路由需要重新部署 gateway 代码后才存在**（`packages/gateway/src/updates.ts`）。

### 回滚

删掉 / 换回旧 `manifest` 即可（旧 APK 保留在目录里）。**不要**发一份 `versionCode` 更低的清单来"降级"：
Android 不允许用低版本覆盖安装，App 也会判 `not-newer`。
