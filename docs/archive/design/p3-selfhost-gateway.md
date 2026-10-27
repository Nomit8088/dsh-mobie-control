# P3 自托管 Gateway 设计（Node.js + SQLite · 纯公网 IP）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 状态：**P3a 通道 + 安全加固已落地**（`packages/gateway` + bridge uplink；进程级验证）。
> 本文仍是方案与验收口径；实现见 [handoff/2026-10-20-p3-gateway-impl.md](../handoff/2026-10-20-p3-gateway-impl.md)，
> 部署见 [../deploy/README.md](../../../deploy/README.md)。
> **未做**：小米推送（P3c / A2 / A8 / N2 / N4）、App 经 Gateway 的真机 4G。
> **§14 经验项仍全部 ⏳**，不得写成已实现。
> 标记沿用 [protocol.md](../../shared/protocol.md) §0.1：`✅源码确认` / `✅已运行验证` / `⏳待验证` / `【协议定义】`。
>
> 关系与边界：
> - 本文**修订** [native-mobile-remote-design.md](./native-mobile-remote-design.md) §4.8 的「Cloudflare 优先」结论：
>   P3 主方案改为**自托管 Node.js Gateway + SQLite + 自签证书（纯公网 IP）**，
>   **Cloudflare Workers + DO 降为备选**，**不使用 Quick Tunnel**。
> - 业务协议不变：手机 ↔ bridge 仍走 [protocol.md](../../shared/protocol.md) 的 `mobile/v1`；
>   Gateway 只增加准入、路由与吊销传播（§2.7 的 relay 预置握手）。
> - 安全模型见 [security.md](./security-v1-draft.md)；DSH 源码事实见 [implementation-facts.md](../../shared/implementation-facts.md)。
> - 决策日期：**2026-10-19**；实现落地：**2026-10-20**。

---

## 0. 决策摘要

| # | 决策 | 内容 | 依据 |
|---|---|---|---|
| D1 | **部署形态** | 自托管 **Node.js 单进程 Gateway + SQLite**，跑在用户自有服务器 | 要求「绑定一次后按在线状态选电脑」，需要**稳定寻址**；自有服务器无平台配额与休眠语义，排障直接 |
| D2 | **不用 Quick Tunnel** | 明确排除 `trycloudflare` 临时域名 | 每次隧道重建域名变化，手机无法稳定找到电脑；要补齐就得再加地址登记服务，复杂度反而更高 |
| D3 | **不用域名** | 端点固定为 `wss://<gateway-ip>:8443` | 用户明确要求；省去证书签发与续期 |
| D4 | **TLS 方案** | **自签证书 + SPKI 指纹固定（pin）** | 纯 IP 无法用常规域名证书；Let's Encrypt IP 证书有效期仅 160 小时，续期运维成本高（§11.3） |
| D5 | **独立端口** | Gateway 监听 **8443**，不动现有 443/Caddy | 服务器 443 已被 Caddy 服务 `timonstack.cloud` 占用（§2 实测），8443 空闲 |
| D6 | **寻址与身份分离** | 地址是 IP，身份是 `hostId` + 主机公钥 + 绑定证书 | IP 变化不影响绑定语义；只要身份与绑定未吊销就不需要重扫（§4） |
| D7 | **凭据模型** | **短期 session token（设备签名续期）** 取代原设计的 JWT + refresh | 单用户自托管场景下 refresh 轮换收益低、实现面大；设备 Ed25519 签名已能表达「持有私钥」 |
| D8 | **v1 不做 E2EE** | Gateway 是可信中继，可读明文 | 与 [security.md](./security-v1-draft.md) 既有结论一致，不改变 |

---

## 1. 目标与验收口径

### 1.1 核心目标（用户明示）

> **绑定一次之后，只要电脑在线，手机就能在设备列表里选中它并连接，不再需要扫码。**

拆成可验收的三条：

1. **一次绑定**：扫码只在「首次把某台电脑绑到某台手机」时发生。
2. **稳定可达**：电脑重启、DSH 重启、换 Wi-Fi、手机切 4G、App 重启后，仍能从列表重连。
3. **在线可见**：列表展示每台已绑定电脑的在线/离线，离线时说明原因，而不是报错。

### 1.2 明确不做（P3 v1）

- 账号体系、云端会话历史、跨用户共享。
- 端到端加密（E2EE 留 P4）。
- ~~附件/图片传输~~ **2026-10-21 起已支持**：`mobile/v1` 的 `attachment/begin|chunk|commit`（§5.10）
  走 WS 分片，Gateway 原样转发；不再需要独立 HTTP 路由。图片/文件经中继的带宽与超时见 §10.6。
- 域名与自动证书签发（D3/D4）。
- Quick Tunnel 入口（D2）。

### 1.3 验收门（追加到 §7.2 的 R1–R8）

| 编号 | 场景 | 通过条件 |
|---|---|---|
| **R9 免重扫** | 电脑重启、DSH 重启、手机 App 重启、手机 Wi-Fi↔4G 切换、电脑换局域网 | 全程**不需要重新扫码**；从设备列表选中即可连上；绑定记录与凭据保留 |
| **R6-gw 吊销** | 服务器侧吊销单 binding / 整机 | 存量 WS 被关闭；重连被拒（`4001`）；其他 binding 不受影响 |
| **R7-gw 多电脑** | 手机绑定 ≥2 台电脑并切换 | 凭据、缓存、流式状态、pending 不串 |
| **R8-gw 网关重启** | Gateway 进程重启、uplink 重连 | 电脑自动重连并先 `auth/sync`；手机重连后拿到正确在线状态；不产生重复绑定 |

---

## 2. 部署环境（2026-10-19 只读实测）

> 采集方式：以 `ubuntu` 账户 SSH 登录后执行只读命令（`ss`/`ufw`/`free`/`df`/`docker ps` 等），
> **未修改任何配置、未部署任何服务**。密码不记录在仓库中。

| 项目 | 实测值 | 对 Gateway 的意义 |
|---|---|---|
| 系统 | Ubuntu 24.04.4 LTS，内核 6.8.0-124，x86_64 | 满足 |
| CPU | 4 vCPU（Xeon Platinum 8255C） | 单进程中继足够 |
| 内存 | 总计 3.6 GiB，可用约 2.3 GiB | 有充足余量 |
| 磁盘 | 59 GB，已用 35 GB，**可用 23 GB** | 存绑定/审计足够；聊天历史不落服务器 |
| 负载 | `0.09 / 0.04 / 0.01`，已连续运行 46 天 | 空闲 |
| 运行时 | Node.js **22.23.1**、Docker 29.6.2、Caddy 2.11.4 | 可直接跑 Node 进程 |
| 公网监听 | 22（sshd）、80/443（**Caddy**） | 443 已被占用，**不可复用** |
| **8443** | `ss -lnt` 无监听 | **选定为 Gateway 端口** |
| 防火墙 | UFW active；放行 22/80/443/18000 | **需新增 8443**（尚未操作） |
| 现有容器 | `xiaozhi-esp32-server`、`redink-web`、`redink-worker`、`mysql` | 与 Gateway 无冲突，但共享带宽 |
| 网卡出流量 | `eth0` TX 累计 3.73 GB / 46 天 ≈ **2.5 GB/月** | 现有业务基线很低 |
| 域名 | `timonstack.cloud` → `114.132.184.78`，Caddy 自动证书至 2026-12-18 | **本方案不使用**（D3） |

**结论**：该主机**具备**作为个人 Gateway 主机的条件；真实并发与线路质量仍需 P3 实测（§14）。

---

## 3. 组件与进程模型

```text
 手机 App ──WSS/TLS(自签 + pin)──▶ ┌──────────────────────────────┐
                                    │  Node.js Gateway :8443       │
 电脑 bridge ──WSS/TLS(自签 + pin)─▶│   ├ HTTP: 鉴权/设备列表/配对 │
                                    │   ├ WS  : /v1/connect (relay)│
                                    │   ├ WS  : /v1/uplink  (电脑) │
                                    │   └ 路由表 hostId → uplink   │
                                    └───────────┬──────────────────┘
                                                │
                                          SQLite (WAL)
                                     hosts/devices/bindings/...
```

| 组件 | 职责 | 实现建议 |
|---|---|---|
| **HTTP 入口** | `/v1/auth/challenge`、`/v1/auth/session`、`/v1/hosts`、`/v1/join` | 原生 `node:http` + 路由表，或 Fastify |
| **WS 入口** | `/v1/connect`（手机）、`/v1/uplink`（电脑） | `ws`（已在仓库依赖中） |
| **路由表** | `hostId → uplink socket`、`linkId → (phone socket, host socket)` | **纯内存**，不落库 |
| **存储** | 设备/绑定/会话/接入码/审计 | SQLite，WAL 模式，单写入连接 |
| **管理面** | 生成接入码、吊销、查看状态 | **仅 127.0.0.1:8444**，或服务器本地 CLI |
| **证书** | 自签证书 + 固定 SPKI | 首次启动生成并持久化；指纹打印到日志 |

**进程托管**：systemd unit（`Restart=always`）或单容器 + `--restart unless-stopped`。
**不引入** Redis/K8s/消息队列——单机单用户场景无必要。

---

## 4. 寻址与身份（本方案的核心）

### 4.1 三个不同的 pin，不许混用

| pin | 保护的对端 | 谁持有 | 何时使用 |
|---|---|---|---|
| **gateway pin** | Gateway 的 TLS 证书 | 手机 + 每台电脑 | relay 路径（`transport.kind = "relay"`） |
| **host tlsFp** | 电脑 bridge 的 LAN 自签证书 | 手机 | **仅 LAN 路径**（`transport.kind = "lan"`） |
| **hostPubKey** | 电脑的 Ed25519 主机身份 | 手机（绑定记录内） | 两条路径都校验 `hostProof` |

【协议定义】relay 路径下手机 TLS 对端是 **Gateway**，因此：

- 必须校验 **gateway pin**；
- **禁止**拿绑定记录里的 `tlsFp` 去比 Gateway 证书（这是既有设计已修正过的错误，见 `protocol.md` §3.3.1）；
- 主机身份仍由 `hostPubKey` + `hostProof` + 绑定证书保证。

### 4.2 地址只是入口，不是身份

```text
端点：wss://114.132.184.78:8443/v1/connect     ← 可变的「门牌号」
身份：hostId + hostPubKey + bindingId          ← 不变的身份
```

- 手机只持久化**一个** Gateway 端点 + gateway pin（每台手机一条）。
- 每台电脑的绑定记录持久化 `hostId / hostPubKey / bindingId / tlsFp(LAN) / 角色`。
- **换 IP 的代价**：端点写死在手机与电脑配置里，服务器换 IP 需要**手动更新端点**（App 设置页 + 插件配置）。
  这是不用域名的**唯一实质代价**，必须在 UI 上给出明确入口。用域名可避免，但用户已明确不要（D3）。

### 4.3 首次绑定要建立什么

首次扫码（电脑插件展示 QR）必须一次性携带：

```jsonc
{
  "proto": "mobile/v1",
  "gateway": { "url": "wss://114.132.184.78:8443", "pin": "<base64url sha256(SPKI)>", "gatewayId": "gw_01" },
  "host":    { "hostId": "h_...", "hostName": "书房 PC", "hostPubKey": "<base64url>",
               "tlsFp": "<base64url sha256(SPKI)>" },
  "pairCode": "<一次性码>"
}
```

绑定成功后，手机保存 `gateway.pin`（全机一份）与 `host.*`（每台电脑一份）；**之后不再需要 QR**。

---

## 5. 连接流程

### 5.1 手机登录（拿 session token）

```text
手机                                         Gateway
 │ GET  /v1/auth/challenge {deviceId} ────────▶│
 │ ◀──────────── {nonce, expiresAt} ───────────│
 │ POST /v1/auth/session {deviceId, nonce, sig}▶│  验签 + 查 device 未吊销
 │ ◀──────── {sessionToken, expiresAt} ────────│  默认 12h，可续期
```

- 签名内容【协议定义】：`"DSHMOBILE-GW-AUTH-V1\n" + nonce + "\n" + deviceId + "\n" + gatewayId`。
- 服务端只存 `sha256(sessionToken)`；**不存明文**。
- 续期：同设备再次签名换新 token；token 过期不影响绑定。

### 5.2 拉设备列表（实现「不重扫」的关键）

```text
GET /v1/hosts   Authorization: Bearer <sessionToken>
→ { items: [ { hostId, name, platform, dshVersion, online, lastSeenAt, bindingId, authEpoch } ] }
```

- 只返回**该设备已绑定且未吊销**的电脑。
- `online` 由 uplink 连接状态实时推导，**不落库**（§8）。
- 手机据此渲染列表；离线项置灰并显示「最后在线」。

### 5.3 连接某台电脑（复用 §2.7 的 relay 预置）

```text
手机 ──WSS /v1/connect──▶ Gateway
  Gateway → 手机 : relay/challenge {nonce, gatewayId, expiresAt}
  手机 → Gateway : relay/hello {sessionToken, hostId, deviceId, bindingId, proof}
  Gateway        : 验 token / 验设备签名 / 查 binding 未吊销 / 查 host 在线
  Gateway → 手机 : relay/hello_ok {route:{hostId, linkId}, gateway:{id, version}}
  Gateway → 电脑 : link/open {linkId, bindingId, deviceId, authEpoch, deviceAuthEpoch, role}
  电脑 → 手机   : challenge → hello → hello_ok        ← **bridge 本地鉴权照旧，不因经 Gateway 而省略**
  之后            : 双向帧原样转发（link/frame 包壳只带路由上下文）
```

【协议定义】与既有 `protocol.md` §2.7 的差异**只有一处**：
`relay/hello` 的 `jwt` 字段替换为 `sessionToken`，其余帧名与语义不变。

### 5.4 电脑上线（uplink）

```text
bridge ──WSS /v1/uplink──▶ Gateway
  bridge → GW : uplink/hello {workerCredential, hostId, dshVersion, bridgeVersion, caps}
  GW → bridge : uplink/hello_ok {gateway}
  GW → bridge : auth/sync req  ← 重连后**先同步授权快照**，再接受 relayed 操作
  bridge → GW : auth/sync res {bindings[], authEpoch, deviceAuthEpoch, revoked[]}
```

- `workerCredential` 在**首次接入**时由一次性接入码换取，之后长期有效（可轮换、可吊销）。
- uplink 断开 ⇒ 该 host 立刻判为**离线**；重连必须先 `auth/sync`，否则拒绝转发（`4010`）。

---

## 6. 与既有协议的差异汇总

| 项 | 既有设计（Cloudflare） | 本方案（自托管） | 影响 |
|---|---|---|---|
| 传输 | 手机↔GW 公网 CA；GW↔bridge 凭据 | **两端都是自签 + pin** | `protocol.md` §2.1/§3.3.1 需按 D4 修订 |
| 手机准入 | 短期 JWT（5–15 min）+ refresh | **session token（12h）+ 设备签名续期** | `relay/hello` 字段名变更 |
| 安全状态权威 | DO 单事务 + D1 单调投影 | **SQLite 单库事务** | 简化：无投影/无版本回退问题 |
| 休眠/恢复 | DO hibernation + attachment 恢复 | **无需**（进程常驻，内存路由表） | R8 语义改为「进程重启 + uplink 重连」 |
| 端口 | 443（Worker 域名） | **8443**（纯 IP） | 需 UFW 放行 |
| 新增 HTTP | 无（全部走 WS/Worker） | `/v1/auth/*`、`/v1/hosts`、`/v1/join` | 手机多两个 HTTP 调用 |
| 业务帧 | `mobile/v1` | **完全相同** | bridge 与 App 的会话逻辑零改动 |

---

## 7. 数据模型（SQLite）

```sql
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;

CREATE TABLE gateway_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE hosts (
  host_id        TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  platform       TEXT NOT NULL,
  host_pubkey    TEXT NOT NULL,
  dsh_version    TEXT,
  bridge_version TEXT,
  created_at     INTEGER NOT NULL,
  last_seen_at   INTEGER,
  revoked_at     INTEGER
);

CREATE TABLE devices (
  device_id     TEXT PRIMARY KEY,
  name          TEXT,
  platform      TEXT,
  device_pubkey TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  revoked_at    INTEGER
);

CREATE TABLE bindings (
  binding_id TEXT PRIMARY KEY,
  host_id    TEXT NOT NULL REFERENCES hosts(host_id),
  device_id  TEXT NOT NULL REFERENCES devices(device_id),
  role       TEXT NOT NULL DEFAULT 'operator',
  auth_epoch INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX bindings_by_device ON bindings(device_id, revoked_at);
CREATE INDEX bindings_by_host   ON bindings(host_id, revoked_at);

CREATE TABLE device_sessions (
  token_hash TEXT PRIMARY KEY,          -- sha256(token)，不存明文
  device_id  TEXT NOT NULL REFERENCES devices(device_id),
  issued_at  INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE TABLE join_codes (
  code_hash  TEXT PRIMARY KEY,
  purpose    TEXT NOT NULL,             -- 'host-enroll' | 'device-enroll'
  expires_at INTEGER NOT NULL,
  claimed_at INTEGER,
  claimed_by TEXT
);

CREATE TABLE audit (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  at      INTEGER NOT NULL,
  kind    TEXT NOT NULL,
  actor   TEXT,
  subject TEXT,
  detail  TEXT
);
```

**不入库的内容**：会话消息、工具输出、审批正文、presence。前四类留在电脑上的 DSH，
presence 由连接状态推导。这是流量与隐私双重要求（§10、§11）。

---

## 8. 在线状态、重连与幂等

### 8.1 presence 不落库

- `online(hostId) = 存在该 hostId 的已认证 uplink socket`。
- 手机拉 `/v1/hosts` 时实时计算；`lastSeenAt` 在 uplink 断开时写一次库（低频写，可接受）。
- **不**用心跳表、不写每 25 秒一行——避免 SQLite 写放大。

### 8.2 重连矩阵

| 事件 | 电脑侧 | 手机侧 |
|---|---|---|
| 电脑进程重启 | 重连 uplink → `auth/sync` → 恢复可路由 | 列表短暂显示离线后恢复；已打开会话走既有 §6.6 重同步 |
| Gateway 重启 | 自动重连（指数退避） | 重连 + 重新拉 `/v1/hosts` |
| 手机切网 | — | 重连后重新 `session`（token 仍有效则复用）+ 重新 subscribe |
| session token 过期 | — | 用设备签名静默续期，**不打扰用户** |
| IP 变更 | 插件配置更新端点 | App 设置页更新端点（**唯一需要人工介入的场景**） |

### 8.3 幂等

- `relay/hello` 带 `linkId` 由 Gateway 生成；重复 `link/open` 同 `bindingId` 以最新为准（supersede，沿用 `4005`）。
- `session/send` 的 `requestId` 幂等由 bridge 负责，Gateway **不参与**（保持透明转发）。

---

## 9. 吊销

与 `protocol.md` §8 语义一致，只是权威存储从 DO 换成 SQLite：

| 操作 | 事务内动作 | 连接动作 |
|---|---|---|
| 吊销单 binding | `bindings.revoked_at` 置位 + `auth_epoch + 1` | 关闭该 link；向 bridge 发 `link/close` |
| 吊销整台手机 | `devices.revoked_at` 置位 + 所有 binding 失效 + `device_sessions` 全撤销 | 关闭该设备所有 link 与 session |
| 吊销某台电脑 | `hosts.revoked_at` 置位 | 关闭 uplink，拒绝重连 |

**可验证条件**（沿用 §8.5）：事务提交成功 → 存量 WS 被主动关闭 → 后续重连返回 `4001` / `auth/binding-revoked`。

---

## 10. 容量与流量预算

### 10.1 计费口径（官方）

腾讯云轻量应用服务器：**流量包仅统计实例的出流量**，按自然月重置；超出按量计费。✅源码/文档确认
（[计费概述](https://cloud.tencent.com/document/product/1207/44368)）

对本方案的含义：

- **电脑 → 服务器**（上行）：**不计费**。
- **服务器 → 手机**（下行）：**计费**，也是主要消耗。
- **服务器 → 电脑**（下发用户消息/审批）：**计费**，但量极小。

### 10.2 带宽换算

```text
5 Mbps ÷ 8 ≈ 625 KB/s（十进制）≈ 610 KiB/s
```

### 10.3 单路开销估算

| 场景 | 下行速率 | 说明 |
|---|---:|---|
| 流式文本（常态） | 3–8 KB/s | token 增量 + 事件帧 |
| 工具输出/长 diff | 30–80 KB/s | 突发，持续数秒 |
| 空闲保持 | ≈ 0 | 心跳极小（25s 一次） |

### 10.4 月流量估算（按活跃流式 5 KB/s 计）

| 使用强度 | 每日下行 | 每月 | 占 500 GB |
|---|---:|---:|---:|
| 0.5 小时/天（看结果+审批） | ≈ 9 MB | ≈ 0.3 GB | <0.1% |
| 2 小时/天（常态使用） | ≈ 36 MB | ≈ 1.1 GB | ≈0.2% |
| 8 小时/天（重度挂机） | ≈ 144 MB | ≈ 4.4 GB | ≈0.9% |

加上现有业务基线 ≈ 2.5 GB/月 与 10% 协议开销，**重度使用仍在 8 GB/月 量级**，相对 500 GB 余量充足。

### 10.5 并发上限（受 5 Mbps 约束）

| 并发形态 | 单路速率 | 理论并发 | 建议上限（留 50% 余量） |
|---|---:|---:|---:|
| 常态流式 | 5 KB/s | ≈ 122 | **≤ 60** |
| 大输出突发 | 50 KB/s | ≈ 12 | **≤ 6** |
| 个人实际场景 | — | — | **≤ 10 路同时活跃** |

> 5 Mbps 是**实例公共出口峰值**，且与现有 `xiaozhi` 语音、`redink` 等容器**共享**。
> 若语音占用明显，实际可用带宽会低于标称值，需 P3 实测（§14）。

### 10.6 明确会吃紧的场景

- 附件/图片/语音消息：附件已支持（WS 分片，2026-10-21）；大图/大文件经 5 Mbps 出口会明显吃紧，
  chunk 超时/续传需要真机与公网实测；语音 v1 不做。
- 多手机同时看同一长输出。
- 大文件 diff 直接下发（应改为「折叠 + 按需展开」）。

---

## 11. 安全

### 11.1 暴露面

| 端口 | 绑定 | 用途 | 公网 |
|---|---|---|---|
| **8443** | `0.0.0.0` | 手机 WS / 电脑 uplink | ✅ 必须 |
| **8444** | `127.0.0.1` | 管理 API（接入码、吊销） | ❌ **绝不** |

- 管理面也可完全不开 HTTP，改为服务器本地 CLI（推荐）。
- 现有 443/80 的 Caddy **不改动**。

### 11.2 必做的防护

- 所有 WS/HTTP 在**认证前**限制：帧 ≤ 1 MiB（沿用协议上限）、连接数上限、握手超时 10s、认证超时 30s。
- 每 IP 限速：`/v1/auth/*` 5 次/分钟；接入码错误 5 次/分钟（沿用 §5.3 的限速口径）。
- 接入码：一次性、10 分钟有效、原子核销。
- 审计：设备接入/断开、binding 吊销、接入码签发。
- **不记录**会话内容、token 明文、设备私钥。

### 11.3 为什么不用 Let's Encrypt IP 证书

Let's Encrypt 自 2026-01 起支持 IP 地址证书，但**必须是短有效期**（160 小时，约 6.7 天），
需要全自动续期与 Caddy/Nginx 集成（[官方公告](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability)）。

对比：

| 方案 | 运维成本 | 安全等价性 |
|---|---|---|
| 自签 + pin | 极低（一次生成） | **等价**（pin 固定 SPKI，MITM 需先攻破 pin 分发） |
| LE IP 证书 | 高（6.7 天一轮，失败即断服） | 等价，且多一条 CA 信任链 |

→ 选择**自签 + pin**（D4）。

### 11.4 纯 IP 的残余风险

- **IP 变更**：需人工更新端点（§4.2）。
- **无 SNI 隔离**：同 IP 其他端口服务可被扫描识别，靠「不开放多余端口 + 认证前置」缓解。
- **可信中继**：Gateway 可读明文内容，与既有 `security.md` §9 结论一致，不得宣称 E2EE。

---

## 12. 运维

### 12.1 首次部署

1. 放行端口：`ufw allow 8443/tcp`（**当前未做**）。
2. 生成自签证书与 gateway pin，**把 pin 记录到安全位置**。
3. 启动 Gateway（systemd 或容器），确认监听 `0.0.0.0:8443`。
4. 服务器侧生成一次性 `host-enroll` 接入码。
5. 电脑插件填入端点 + gateway pin + **worker credential** + 接入码（仅首次）→ 完成 uplink 注册。详见 [../deploy/README.md](../../../deploy/README.md)。
6. 插件展示 QR（含 gateway pin / hostId / hostPubKey / pairCode）→ 手机扫码绑定。
7. 手机拉 `/v1/hosts` 验证能看到该电脑且 `online=true`。

### 12.2 备份

- 备份对象：**SQLite 数据库**（`bindings/devices/hosts`）+ **Gateway 证书与私钥** + **`admin.token` / `worker.credential`（与库、证书分开存放）**。
- 频率：变更后 + 每周；保留 ≥4 份。
- 备份加密；**证书私钥与数据库分开存放**。
- 恢复后**绑定关系仍有效**，无需重新扫码（这是 R9 的一部分）。

### 12.3 升级

- 升级 Gateway 进程 → 自动重连，不失效绑定。
- **轮换 Gateway 证书 = 所有手机需要重新 pin**（与「换证需重配对」同性质），必须提供明确迁移提示，
  且**默认不自动轮换**。

### 12.4 日志与监控

- 日志：连接/断开/认证失败/吊销，**不含内容**。保留 7–14 天。
- 监控：uplink 数量、活跃 link 数、内存 RSS、SQLite 大小、出流量（可用 `vnstat`，当前**未安装**）。

---

## 13. 分期

| 阶段 | 范围 | 完成标志 |
|---|---|---|
| **P3a · 通道打通** | Gateway 骨架（TLS/自签/pin）、uplink、relay 转发、session 鉴权、`/v1/hosts` | 手机经公网 IP 连上家里电脑；能发消息、收流式、答审批。**2026-10-20：源码 + 进程级已落地**；真机 4G ⏳ |
| **P3b · 可用性闭环** | presence、吊销、重连、多电脑切换、审计、备份 | 通过 R6-gw / R7-gw / R8-gw / **R9**。进程级 R8-gw / 审计 / loopback admin 已落地；R7-gw 真机与 R9 真机 4G ⏳ |
| **P3c · 推送（可选）** | 小米推送 provider | 锁屏收到审批提醒。**未做** |

---

## 14. 待验证（不得写成已实现）

1. 手机蜂窝网络、公司网络到该服务器的**实际 RTT 与丢包**（国内跨网质量未测）。
2. 5 Mbps 与现有 `xiaozhi` 语音容器**共存**时的实际可用带宽。
3. 单进程 Node + `ws` 在目标并发下的内存与 GC 表现。
4. 自签 + pin 在 **Android 真实网络**下的握手成功率（P2 已验证 LAN 场景，公网未验）。
5. SQLite 在长连接高频小写入（`lastSeenAt`/`audit`）下的写放大。
6. 服务器**续费/到期**与 IP 是否会变化。
7. 现有 UFW 规则与云厂商安全组是否**双层**限制（本次只看到 UFW）。

---

## 15. 参考

- 既有架构与协议：[native-mobile-remote-design.md](./native-mobile-remote-design.md)、[protocol.md](../../shared/protocol.md)、[security.md](./security-v1-draft.md)
- 功能取舍：[feature-matrix.md](./feature-matrix.md)
- 腾讯云轻量计费（流量包仅计出流量）：<https://cloud.tencent.com/document/product/1207/44368>
- Let's Encrypt IP 证书（160 小时短有效期）：<https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability>
