# 公网控制面与平台代发 overlay 入网

状态：已实现（2026-11-20 源码落地，待公网与真机现场验收）。Gateway 控制面 origin/Host/CSRF、手机 overlay 表与 `/api/v1/overlay/enroll|nodes`、Tailscale Cloud OAuth 代发与撤销 outbox、bridge origin 校验、protocol 解析器、App 系统网络平台传输与强制登录门禁均已按本文件改造；自动化验证见[实现与验收状态](#实现与验收状态2026-11-20)。真实公网 DNS/证书、可打 `tag:phone` 的 Tailscale 套餐 OAuth client 与双机真机组合仍待现场验收。本文件替代[统一管理平台主设计](unified-platform-user-permissions.md)表「平台接入」一行，以及阶段 A 契约中「origin 只能是 `https://host.tailnet.ts.net`、禁止公网与 Funnel」的控制面口径。账号、审核、独享/共享、租约、失权、版本与「新版本重新登记」等其余已确认规则不变。

所属模块：Gateway 主责；App、bridge、mobile-protocol 协作。

日期：2026-11-20。

适用范围：把平台控制面（登录、用户、登记审核、权限分发、版本管理）放到公网 HTTPS；把 Tailnet 收成 App↔Bridge 业务 overlay；由平台在手机审核通过后签发一次性 tagged auth key，手机不再走 `login.tailscale.com`。电脑继续官方 Tailscale 客户端。不恢复已删除的公网业务中继（`/v1/join`、uplink、WSS）。

确认状态：2026-11-20 用户确认下列产品决定。实现前仍须按本文件验收清单落地工程契约；本文件不是已交付能力。

| 领域 | 确认结果 |
| --- | --- |
| 控制面入口 | 公网 HTTPS：管理 Web 与 App/Bridge 平台 API 共用一个 origin；先登录公网，再由管理端分配 DSH 实例 |
| 业务面 | App↔Bridge 仍经 Tailnet 直连 WSS；Gateway 不转发会话、文件或执行流量 |
| 手机入网时机 | 该安装的手机登记**审核通过后**自动入网；未审核不进 overlay、不拿业务租约，只在公网看自身登记进度 |
| 电脑入网 | 继续官方 Tailscale 客户端；平台不为电脑签发 `tag:host`，不踢电脑节点 |
| 停用手机 | `registration.status.set` 为 `disabled` / `revoked` 时**立即**吊销该手机的 Tailscale 节点；同时走现有 epoch / 租约失权 |
| 电脑换 overlay 地址 | 保持 `dataDir` 则不是新实例；换 100.x 后重启 DSH，省略 `config.host` 绑定，bridge 上报新 `socketUrl`；App 下次 `getBusinessBinding` 自动改连，不必重配 |
| 禁止项 | APK 预置共享 auth key；Funnel；把当前 `platform-start` 直接绑 `0.0.0.0` 当公网控制面；平台账号代替 overlay 入网 |

首期默认（与主设计「不依赖邮件、短信或第三方登录」一致，避免与「公网管理端」目标冲突；若要改须另开需求）：

- 管理端与 App 登录只靠现有平台账号 + CSRF / session / Bearer；**不做** IP 允许名单、**不做** TOTP/短信 2FA。
- overlay 仍用 Tailscale Cloud，不用 Headscale。
- Gateway **不必**加入 Tailnet；控制面走公网，业务面走 overlay。
- origin 是单一公网 DNS FQDN、HTTPS、默认 443、公网 CA；禁止 IP origin 与非 443 公网端口。

相关入口：[Gateway 文档](../README.md) · [主设计](unified-platform-user-permissions.md) · [阶段 B 契约](unified-platform-user-permissions/phase-b-contracts.md) · [Tailscale 多设备规划](../../bridge/plans/tailscale-multi-device-isolation.md) · [安全模型](../../shared/security.md)。

源码核对基线（设计时）：工作区 `dsh-mobie-control` 当时树。下文「现状」与「关键模块」改前对照均按该基线；2026-11-20 已按本文件落地，落地清单与验证证据见文末[实现与验收状态](#实现与验收状态2026-11-20)。本轮未部署、未构建 APK、未做真机验收。

## 需求功能简述

当前控制面把「谁能登录平台」和「谁能进 overlay」绑在一起：App 平台 HTTP 走内嵌 Tailnet socket，Gateway origin 只认 `https://<label>.<label>.ts.net`，进程只听 `127.0.0.1` 且要求 `Host` 为该 MagicDNS 名。结果是：管理端不能用公网打开，登录前必须先有 Tailscale 身份，每台手机还要走一次交互式 `Login()`。交互式登录在 `Logout()` 时清掉 `cetus-tailnet` 状态目录，下次变成新节点。

本设计把两件事拆开：

1. **控制面**是公网管理中枢。浏览器和 App 用系统网络访问同一 HTTPS origin，完成登录、用户、审核、授权、版本。
2. **数据面**仍是 Tailnet。电脑用官方客户端入网一次；手机在**平台审核通过后**由 Gateway 向 Tailscale API 申请一次性 tagged auth key，内嵌 tsnet 用 `AuthKey` 入网，用户不再打开 Tailscale 登录页。

价值：管理员和用户按「先账号、后实例」使用平台；overlay 变成实现细节，而不是入场券。

## 详细设计

### 为什么不能只改部署

下列硬限制证明「公网 IP 反代一下现网」不够，必须改契约：

| 位置 | 现状 | 本设计 |
| --- | --- | --- |
| `packages/gateway/src/platform-http-wire.ts` `originCheck` | 只接受 `https://x.y.ts.net` | 接受单一公网 HTTPS DNS FQDN（见下） |
| `packages/gateway/src/platform-server.ts` | `listen(port, '127.0.0.1')`；`remoteAddress === '127.0.0.1'` **且** `Host` 为期望 ts.net；忽略 `X-Forwarded-*` | **仍**只听 loopback、**仍**忽略 `X-Forwarded-*`（防伪造客户端 IP）；`Host` / CSRF Origin 改为公网 FQDN；TLS 由本机反代终止 |
| `packages/gateway/src/platform-cli.ts` | `--origin https://host.tailnet.ts.net` | `--origin https://<公网 FQDN>` |
| `packages/dsh-mobile-bridge/src/platform-trust.ts` `ORIGIN_PATTERN` | 同上 ts.net | 与 Gateway 同一公网 origin 规则 |
| `apps/mobile/.../PlatformApiTransport.kt` | OkHttp `TailnetSocketFactory`；DNS 桩成 `127.0.0.1`；`route(host)` 为空则 `platform origin is not on the embedded Tailnet` | 平台 HTTP **改走系统网络 + 系统 CA + 主机名校验**；业务 WSS **仍**走内嵌 Tailnet + SPKI pin |
| `apps/mobile/src/bootstrap.ts` | `EXPO_PUBLIC_PLATFORM_ORIGIN` 文档化为单个 `*.ts.net` | 改为公网 origin；仍无运行时覆盖、无第二 origin |
| `apps/mobile/modules/cetus-tailnet-go/tailnet.go` | `Login()` → `StartLoginInteractive`；`Start()` 拒绝环境变量 `TS_AUTHKEY`；backend 无 `AuthKey` | 产品路径改为 `AuthKey` 入网；**继续拒绝**环境变量 / APK 预置共享 key |
| Funnel | 阶段 A 禁止 | 仍禁止。公网入口是反代 + 公网证书，不是把 loopback 打到 Funnel |

App JS `resolvePlatformOrigin` 已接受任意 HTTPS DNS FQDN；阻塞在原生 socket 与 Gateway/Bridge 的 ts.net 校验。业务 `validEndpoint` / `isTailnetHost`（`100.64/10`、`fd7a:115c:a1e0:`、`.ts.net`）不变。

### 部署形态

```
[浏览器 / App 系统网络] --HTTPS:443--> [反代 公网证书]
                                           |
                                           | Host=平台 FQDN, 上游 127.0.0.1:<platform-port>
                                           v
                                    [platform-start loopback]
                                           |
                    管理 Web + /api/v1/* （Cookie 或 Bearer）
                                           |
                    停用手机时 --> Tailscale Cloud API（OAuth）
                                           |
[电脑官方 Tailscale] <---- overlay ----> [App 内嵌 tsnet]
        |                                      |
        +---- wss://<Tailscale IP>:3780/mobile/v3 ----+
```

- APK 只读分发可继续用现有公网 HTTPS（历史独立端口），与控制面 origin **可以同机、必须分清路径/证书**；更新真实性仍是离线签名 + App 内置公钥，不经平台账号。
- 反代只转发到 loopback。不把 Node 直接 bind 公网，不信任 `X-Forwarded-For` 做鉴权。
- CSRF：Web Cookie 保持 `Secure; HttpOnly; SameSite=Strict`，`Origin` 精确等于配置 origin（[阶段 B 契约](unified-platform-user-permissions/phase-b-contracts.md)）。公网 HTTPS 才能发 `Secure` Cookie。
- Gateway 进程不加入 Tailnet。Bridge 用系统 CA 访问公网 origin 做 `registerHost` / control poll（`createNodePlatformTransport` 已是系统 HTTPS，只需放开 origin 模式）。

### origin 规则（替换 ts.net 专用正则）

`originCheck` / `isTrustedServeOrigin` 改为与 App `resolvePlatformOrigin` 对齐的**单一**规则：

- `https:` only（测试夹具仍可显式 loopback `http://127.0.0.1:<port>`）。
- host 为 DNS FQDN（至少一段点分标签），小写，无 userinfo / path / query / fragment。
- 禁止 IPv4/IPv6 字面量。
- 公网部署省略端口（默认 443）；非 443 公网端口拒绝。
- 不再要求 `.ts.net`，也不再接受 Funnel 的 `*.ts.net` 作为「已经是 HTTPS」的借口。

`--origin`、App `EXPO_PUBLIC_PLATFORM_ORIGIN`、Bridge 配置必须是**同一个**字符串（规范化后相等）。换 origin 视为新平台世代：按主设计「新版本启用：重新登记」，不迁移旧 Serve 世代的账号会话。

### 关键模块

#### 1. 传输拆分（App）

| 通道 | 路径 | 传输 | 信任 |
| --- | --- | --- | --- |
| 平台控制面 | `/api/v1/auth/*`、`/registrations/phones`、`/app/instances`、`/app/registrations`、overlay 入网、`/business-leases`、`/business-bindings`、版本上报 | 系统网络 HTTPS | 系统 CA + 主机名校验；无 Tailnet socket |
| 业务会话 | `wss://<isTailnetHost>:3780/mobile/v3` | 内嵌 tsnet | 平台签发的 binding + SPKI pin（`PinnedTls` 不按 SAN IP 卡死，证书指纹仍必须匹配） |

`getBusinessBinding` 仍每次连接现读；`socketUrl` 以 Gateway 当前 `platform_fixed_hosts.endpoint` 为准。

未审核手机：可以登录公网、登记、看进度；`overlay/enroll` 与租约/binding 拒绝（已有 `device/not-approved` 等）。

平台登出：**不清** tsnet 状态目录（避免再制造「每次登录新节点」）。管理员停用/吊销才会删远端节点并让本机 overlay 失效。卸载或「忘记设备」仍可擦本地网络凭据。

#### 2. 平台代发手机 overlay

与「APK 预置共享 auth key」的差别：key 在**已登录且该登记已审核**之后按次签发，一次性、短 TTL、带 `tag:phone`、写审计；APK 内零凭据。

审核通过后的自动入网（用户无 Tailscale 页面）：

1. 管理员 `registration.approval.set` `approved=true`（现有操作）。
2. App 轮询已有 `GET /api/v1/app/registrations`，见 `approved` 后自动 `POST /api/v1/overlay/enroll`。
3. Gateway 调 Tailscale Cloud `POST /api/v2/tailnet/{tailnet}/keys`，属性：`reusable=false`、`ephemeral=false`、`preauthorized=true`、`tags=["tag:phone"]`、`expirySeconds` 短（建议 300）、description 含 `registrationId`。响应里的 secret **只回这一次**，不落库、不写普通日志。
4. 若该登记已有仍有效的 overlay 节点，enroll 返回 `overlay/already-enrolled`，App `Start()` 已有状态目录即可。
5. App 把 key 交给 tsnet backend `AuthKey`（新增产品路径；**禁止**读环境变量 `TS_AUTHKEY`）。hostname 使用 `cetus-phone-<registrationId 前 8 位小写>`，不用通用 `cetus-android`。
6. 入网成功后 `POST /api/v1/overlay/nodes` 上报 Tailscale device id / hostname；Gateway 用 OAuth `devices:core` 核对标签与节点仍存在。
7. 此后 App 重启：有状态目录则 `Start()` 复用同一 node key（官方客户端同理）；不要每次 mint 新 key。

停用 / 吊销：

1. 现有 `registration.status.set` 立刻升 `registrationEpoch`、停租约与新 binding（已实现）。
2. **同步**对已记录的 `tailscale_device_id` 调 `DELETE /api/v2/device/{id}`。
3. API 失败：本地失权仍提交；overlay 删除进 outbox 重试。管理端区分「业务已停」和「节点待踢」。
4. 再启用：视为新 overlay 节点，重新 enroll（远端节点已删，本地旧状态会失败，App 应停节点并重新走 AuthKey）。

电脑节点：平台不创建、不删除。电脑 overlay 身份仍是操作员的官方 Tailscale 账号。

#### 3. Tailscale 侧（运维，非 Cetus 账号）

Gateway 持有 **OAuth client**（不要用不可过期的个人 API token 长期跑公网）：client 自身打 `tag:gateway`，scope 至少能建 auth key 与删设备（实现时按当时 [Auth keys](https://tailscale.com/docs/features/access-control/auth-keys)、[OAuth clients](https://tailscale.com/docs/features/oauth-clients)、[API](https://tailscale.com/docs/api) 核对；草案按 `auth_keys` + `devices:core`）。密钥放文件或环境变量，不进 SQLite、不进审计正文。

tailnet policy 草案（电脑 = 人工成员，手机 = `tag:phone`）：

```json
{
  "tagOwners": {
    "tag:gateway": ["autogroup:admin"],
    "tag:phone": ["tag:gateway"]
  },
  "grants": [
    {
      "src": ["tag:phone"],
      "dst": ["autogroup:member"],
      "ip": ["3780"]
    }
  ]
}
```

- 手机只允许访问成员设备上的 bridge 默认端口 **3780**，不能做 exit node / subnet router，不必互访。
- Gateway 不在 Tailnet 里，不必给 `tag:phone` 开到控制面的 grant。
- `preauthorized=true` 避免手机再在 Tailscale admin 里点一次 Approve（否则「平台分配」仍要人肉）。

电脑 ACL 仍由该 tailnet 的人类成员关系决定；Cetus 实例授权（`instance.member.set` / `instance.phone-grant.set`）是**另一层**，不能用 Tailscale ACL 代替。

#### 4. 电脑换 Tailscale IP（已确认的恢复规则）

事实（现状即可，本设计把它写成运维约束）：

- 实例身份是 `hostId` + `publicKey`，不是 100.x。[`registerHost`](../../../packages/gateway/src/platform-control.ts) 同 key 原地更新并保留审核；换 key → `permission/denied`。
- `platform_fixed_hosts.endpoint` `ON CONFLICT` 更新 `socketUrl`。[`businessBinding`](../../../packages/gateway/src/platform-control.ts) 每次读当前 endpoint。
- 广告 URL 来自实际 bind：`wss://<bindHost>:<port>/mobile/v3`（[`transport.ts`](../../../packages/dsh-mobile-bridge/src/transport.ts)）。`config.host` 若钉死旧 100.x 且该地址已不在本机 Tailscale 地址表，会抛 `bridge host must be a local Tailscale IP address`。
- 活着的 WSS 在对端 IP 变化时断开；授权仍挂在 `hostId`。App 连接路径已是先 binding 再拨号。

运维规则：

1. 电脑 overlay **重启**（同一 node key）：IP 通常不变，不必动 Cetus。
2. 电脑 Tailscale **登出/重装/在 admin 删机器**：新节点、新 100.x。保持 DSH `dataDir` → **同一实例**，不是新登记。
3. 换地址后**重启 DSH / bridge**，配置**省略** `host`（选当前本机 Tailscale IP）。bridge 重新 `registerHost` + 上报 endpoint。
4. App 不必重新配对或重新授予实例；下一次连接拉新 binding。旧 socket 会失败，属预期。
5. 若 wipe `dataDir` 或换成新 host key：这是新实例，走审核。不要把「换 IP」和「换实例密钥」混为一谈。

#### 5. 模型设计（增量，不改现有账号/登记主键）

现有 `platform_control_phones` / `platform_control_hosts` / grants / sessions 保留。新增：

**`platform_overlay_nodes`**

| 列 | 含义 |
| --- | --- |
| `registration_id` | PK，对应已审核手机登记 |
| `tailscale_device_id` | Cloud 设备 id，未上报前空 |
| `hostname` | 平台指定的 `cetus-phone-…` |
| `status` | `pending` / `enrolled` / `revoke_pending` / `revoked` |
| `last_key_id` | Tailscale auth key **id**（不是 secret） |
| `last_error` | 最近一次 Cloud API 失败，可空 |
| `updated_at` | 毫秒时间 |

**`platform_overlay_outbox`**

| 列 | 含义 |
| --- | --- |
| `outbox_id` | PK |
| `kind` | 首期仅 `device.delete` |
| `tailscale_device_id` | 目标 |
| `registration_id` | 关联 |
| `attempts` / `next_attempt_at` / `last_error` | 重试 |

Auth key secret 禁止入库。OAuth 刷新令牌若必须持久化，放 data-dir 外的密钥文件，权限与 signing key 同级。

#### 6. 流程图

```mermaid
sequenceDiagram
  actor User
  participant App
  participant GW as Gateway
  participant TS as Tailscale API
  participant Host as Bridge
  User->>App: 公网登录
  App->>GW: POST /api/v1/auth/login
  App->>GW: POST /api/v1/registrations/phones
  Note over GW: 管理员 registration.approval.set
  App->>GW: GET /api/v1/app/registrations
  App->>GW: POST /api/v1/overlay/enroll
  GW->>TS: POST /tailnet/{tailnet}/keys
  TS-->>GW: 一次性 auth key
  GW-->>App: authKey（仅此一次）
  App->>App: tsnet AuthKey Start
  App->>GW: POST /api/v1/overlay/nodes
  User->>App: 连接已授权实例
  App->>GW: POST /api/v1/business-bindings
  App->>Host: WSS /mobile/v3（Tailnet）
```

```mermaid
sequenceDiagram
  actor Admin
  participant GW as Gateway
  participant TS as Tailscale API
  participant App
  Admin->>GW: registration.status.set disabled/revoked
  GW->>GW: epoch++ 停租约
  GW->>TS: DELETE /device/{id}
  alt 删除失败
    GW->>GW: overlay outbox 重试
  end
  App->>GW: 后续平台 API
  GW-->>App: 登记已停用
  App->>App: Stop overlay（本地旧 node 失效）
```

### 升级方案

- 换 origin = 新平台世代。已有 Serve / `*.ts.net` 实验室数据不迁移；`platform-init` 用新 origin 重建，电脑/手机重新登记审核。
- App 必须发含「系统网络平台传输 + AuthKey 入网」的新 APK；旧 APK 无法登录公网 origin（会继续走 Tailnet socket 失败）。符合主设计「新版本重新登记」。
- Bridge 只需升级 origin 校验与省略钉死 `host` 的运维说明；业务 WSS 不变。
- 不恢复旧 Gateway 公网 join/uplink。
- APK 分发通道与 SPKI pin 独立，不要求与控制面同证书。

### 伪代码参考

Gateway mint（secret 不落盘）：

```
function enrollOverlay(accountId, registrationId, deviceId):
  phone = requireApprovedEnabledPhone(accountId, registrationId, deviceId)
  if node(registrationId).status == enrolled and cloudDeviceStillTaggedPhone(node):
    raise overlay/already-enrolled
  key = tailscale.CreateAuthKey({ reusable:false, ephemeral:false, preauthorized:true,
                                  tags:["tag:phone"], expirySeconds:300,
                                  description: registrationId })
  upsert node (status=pending, last_key_id=key.id, hostname=cetus-phone-<id8>)
  audit("overlay.enroll", accountId, registrationId, key.id)  // 禁止写 key.secret
  return { authKey: key.secret, hostname, expiresAt: now+300s, keyId: key.id }
```

App 产品入网：

```
if registration.approved and overlay not enrolled:
  creds = api.overlayEnroll()
  tailnet.startWithAuthKey(creds.authKey, hostname=creds.hostname)  // 不是 Login()
  api.overlayReport({ tailscaleDeviceId, hostname })
else:
  tailnet.startExistingState()  // 禁止环境变量 TS_AUTHKEY
```

电脑换 IP：

```
# 省略 host，让 pickTailnetAddress() 选当前本机 Tailscale IP
dsh-mobile-bridge  # 重启后 report 新 wss://100.x:3780/mobile/v3
```

### 接口改动

现有 App 登录 / 登记 / 实例列表 / binding / 租约路径保持。**新增**（实现时写入 protocol 解析器，名称可在工程契约微调，语义不可改成「预置共享 key」）：

#### `POST /api/v1/overlay/enroll`

- 鉴权：与 `POST /api/v1/registrations/phones` 相同的 App 登录态（`app-register`）。
- 请求：`{ "registrationId", "deviceId" }`，必须等于登录主体。
- 成功：`{ "authKey", "hostname", "expiresAt", "keyId" }`。`authKey` 仅此响应出现。
- 错误：`device/not-approved`、`auth/invalid`、`overlay/already-enrolled`、`overlay/unavailable`（Cloud API 失败，不暴露上游细节）。

#### `POST /api/v1/overlay/nodes`

- 鉴权：同上。
- 请求：`{ "registrationId", "deviceId", "tailscaleDeviceId", "hostname" }`。
- 成功：`{ "status": "enrolled" }`。hostname 必须与 enroll 指定值一致；device 必须仍带 `tag:phone`。
- 错误：`overlay/mismatch`、`resource/not-found`。

`GET /api/v1/app/registrations` 增量字段（草案）：`overlayStatus`、`overlayHostname`。**禁止**把 auth key 放进 GET。

管理 Web：手机登记详情展示 overlay 状态与「节点待踢」；不提供「为电脑签发 auth key」。

`registration.status.set`：语义增加 overlay 吊销；HTTP 形状不变。

### 其他

- 日志与诊断包：auth key、OAuth secret、Cookie、Bearer 按现有敏感字段规则剔除。
- 平台 HTTP 超时保持现有量级；enroll 依赖 Cloud API，失败要可重试且不能在 UI 上变成「请去 login.tailscale.com」。
- 首期不做：Headscale、平台签发电脑节点、Funnel、自定义非 443 origin、控制面 IP 白名单、2FA。

## 验收check_list

自动化已覆盖打 `[x]`，只有现场/真机才能确认的留 `[ ]`；证据见下节。

- [x] `platform-start --origin https://<公网FQDN>` 通过 originCheck；`*.ts.net`、IP、http 公网、带路径的 origin 拒绝。（protocol 解析器测试 + gateway 测试使用公网 origin）
- [x] 进程仍听 `127.0.0.1`；反代 HTTPS 后浏览器可打开 `/console` 并完成管理员登录；直连公网 IP:platform-port 失败或无法通过 Host/CSRF。（本地真实 Caddy 2.10.2 回归；公网直连待现场）
- [x] 忽略 `X-Forwarded-*` 不能用来伪造会话。（`packages/gateway/test/platform-http.test.mjs:251-286`，含 `Host: <host>:443` + `X-Forwarded-Host` 403）
- [ ] App 在**未加入 Tailnet** 时能登录公网平台、提交手机登记、看到待审核。（App 逻辑与夹具覆盖，真机待验）
- [x] 未审核：`overlay/enroll` 与 business-bindings/leases 失败；审核通过后 App **无** Tailscale 登录页即可入网。（`platform-http.test.mjs:167,614-629`；App overlay 状态机测试）
- [x] 抓包/日志看不到第二次 enroll 返回同一 secret；APK / 环境变量不能带入共享 key。（`overlay/already-enrolled` 409；`tailnet.go:104` 拒绝 `TS_AUTHKEY`/`TS_AUTH_KEY`/环境 OAuth 覆盖；日志剔除 auth key）
- [x] 同一安装 Stop/Start 复用同一 Tailscale 节点；平台登出不删 `cetus-tailnet`。（Go `TestPlatformEnrollmentAndStateReuse`、`TestLogoutRemovesOnlyDedicatedNetworkState`；App 登出只停节点，不调用原生 Logout）
- [x] `registration.status.set disabled`：立即不能拿租约；Cloud 上该 `tag:phone` 设备被删或进入 outbox 并最终删掉。（`platform-http.test.mjs:144-189` 用假 Cloud 验证 revoke_pending→revoked；真实 Cloud 待现场）
- [ ] 电脑官方客户端登出再登录导致新 100.x：保持 dataDir、省略 `host`、重启 bridge 后，已授权手机下次连接成功且不必重新审核实例。（需真机；`docs/gateway/operations.md` 已写明规则）
- [x] 钉死旧 100.x 的 `config.host` 在地址变更后失败，文档写明应省略。（bridge 文档与运维说明已更新；行为为运行时地址不匹配失败）
- [x] 业务 WSS 仍拒绝非 `isTailnetHost` endpoint；Gateway 仍拒绝 WS upgrade。（bridge 测试 + `deploy/platform.test.mjs` 公网 Upgrade 404）
- [x] Funnel 不是支持的公网入口。（`parsePublicPlatformOrigin` 只接受公网 CA FQDN，`*.ts.net` 拒绝）
- [x] `pnpm test:gateway` / `test:app` / `test:bridge` / `test:protocol` 覆盖 origin、enroll 一次性和停用吊销；真机 + 公网反代另验。（本轮实跑计数见下节）

## 实现与验收状态（2026-11-20）

### 已落地（源码）

- protocol：`packages/mobile-protocol/src/platform.ts` 新增 `parsePublicPlatformOrigin`、`PLATFORM_OVERLAY_ENROLL_PATH`/`PLATFORM_OVERLAY_NODES_PATH` 与 overlay enroll/nodes 请求响应解析；`docs/shared/protocol.md` 已同步。
- Gateway：`platform-server.ts`（仅 `127.0.0.1` + 精确 Host，不信任 `X-Forwarded-*`）、`platform-overlay.ts`（`platform_overlay_nodes`/`platform_overlay_outbox`、hostname、330s key 窗口、15s drain）、`platform-overlay-cloud.ts`（Cloud OAuth 代发、capability 校验、撤销）、`platform-api.ts`（`/api/v1/overlay/enroll`、`/api/v1/overlay/nodes`）、`platform-store.ts`（`user_version` 7）、`platform-web.ts`（CSRF + Host）。
- bridge：`src/platform-trust.ts:81` 的 `isTrustedServeOrigin` 改为委托 `isPublicPlatformOrigin`；运维默认不钉 `host`。
- App：`App.tsx` 强制登录门禁（未登录不可进入任何页面）；`src/agent/platform-overlay.ts` 状态机；`src/screens/PlatformLoginScreen.tsx`；`src/ui/PlatformAdmission.tsx`；`src/screens/PlatformHomeScreen.tsx`；`src/ui/codex/PlatformAccountCard.tsx`；原生 `PlatformApiTransport.kt`（Android 系统网络 DNS/CA）与 `tailnet.go` 的 `StartWithAuthKey`。托管版导航只保留登录页、手机接入、首页（实例与会话面板）、本地助手、设备控制与设置；旧的独立电脑配对、电脑管理、旧聊天页、定时计划、插件与语音界面已在源码删除（2026-11-20），bridge / 协议 / Host 扩展实现保留（见 `docs/app/usage.md`）。
- deploy：`deploy/Caddyfile`、`deploy/platform.mjs`、`deploy/docker-compose.yml`、`deploy/dsh-gateway.service`、`deploy/.env.example`、`deploy/README.md`；运维细则在 `docs/gateway/operations.md`。

### 自动化验证（本轮实跑）

- gateway 154 个测试（150 通过、4 跳过、0 失败）；bridge 587（585/2/0）；protocol 136/136；App 1982/1982。App 与 gateway 类型检查通过；bridge 类型检查走 `tsc -p tsconfig.build.json --noEmit`（裸 `tsconfig.json` 不存在）。
- `node --test deploy/platform.test.mjs` 2/2，对真实 Caddy 2.10.2：bootstrap→CSRF→激活→登录→Cookie→`/console` 200；错误 Origin 403；错误 Host 403；公网 Upgrade 404。Compose 配置可解析（本机 Docker 引擎未运行）。
- 原生：Go 13/13、Android 适配器 8/8、Release Kotlin 编译成功、AAR 与 16 KiB ELF 校验通过（本轮由子代理执行，主代理未重跑）。
- `node tools/docs/check-links.mjs` 128 个 Markdown、2028 条本地链接、0 错误；`git diff --check` 干净。

### 仅现场可验（本轮未做）

- 真实公网 DNS 与 CA 证书、可打 `tag:phone` 的 Tailscale 套餐 OAuth client、两台真实设备的 Tailnet 组合、地址变更后重连、120s 设备离线；本轮未构建 APK、未部署、未做真机联调。

## 影响范围

| 模块 | 影响 |
| --- | --- |
| Gateway | origin、Host/CSRF、enroll/nodes API、OAuth、outbox、管理 Web 展示 |
| App | 平台 HTTP 改系统网络；tsnet AuthKey；审核后自动 enroll；停用后 Stop overlay |
| bridge | origin 模式；运维默认不钉 `host` |
| protocol | overlay 请求/响应解析与错误码 |
| 安全 | 控制面从 Tailnet 准入改为公网账号；overlay 改为平台代发 tagged 节点 |
| 许可 / 第三方 | 依赖 Tailscale Cloud OAuth 与可打 tag 的套餐；实现前核对当前商业条款 |
| 不在范围 | NAS/OpenFilm、会话中继、把管理员角色当业务授权、迁移旧 Serve 世代身份 |

主设计其余冻结表（账号、角色、审核、独享/共享、失权 24h、版本）不被本文件打开。

## 工作项拆分

| 项 | 内容 | 预估 |
| --- | --- | --- |
| G1 | originCheck / CLI / server Host+CSRF 改为公网 FQDN；loopback + 反代说明 | 1 天 |
| G2 | `platform_overlay_*` 表、enroll/nodes API、secret 不落盘、审计 | 1 天 |
| G3 | Tailscale OAuth 客户端封装、mint key、delete device、outbox 重试 | 1 天 |
| G4 | `registration.status.set` 串联 overlay 吊销；管理 Web 状态 | 0.5 天 |
| A1 | PlatformApiTransport 系统网络 HTTPS；去掉平台调用对 Tailnet socket 的硬绑定 | 1 天 |
| A2 | tsnet `AuthKey` 产品路径；拒绝环境变量共享 key；hostname 规则 | 1 天 |
| A3 | 审核后自动 enroll / 上报；平台登出不清节点；停用后 Stop | 1 天 |
| B1 | Bridge origin 与公网 FQDN 对齐；默认省略 bind host 的文档 | 0.5 天 |
| P1 | protocol 解析器与错误码 | 0.5 天 |
| T1 | 三端单测 + 文档索引；公网反代/真机列为独立验收，不计入本项完成 | 1 天 |

单独立项（不阻塞编码，但阻塞生产）：Tailscale 套餐与 OAuth 客户端、公网 DNS 与证书、ACL 落地、真机双机联调。

## 主要功能场景&自测场景check_list

1. 新用户受邀 → 公网登录 → 装 APK → 登记手机 → 未审核只能看进度 → 管理员审核 → App 自动入网 → 管理员把该手机授给已审核电脑 → 连接会话。
2. 管理员停用该手机 → 立即不能续租约 → overlay 节点消失 → 再启用需重新 enroll，节点 id 可变。
3. 电脑 Tailscale 重登导致新 IP → 重启 DSH（省略 host）→ 手机重连同一 `hostId` 成功。
4. 电脑 wipe dataDir → 新 `hostId` 待审核；已授权手机看不到它。
5. 攻击者把 APK 里塞共享 auth key 或设 `TS_AUTHKEY` → 启动拒绝。
6. 攻击者对 loopback 平台端口带随意 `X-Forwarded-For` / 错误 `Host` → 拒绝。
7. 未入 Tailnet 的浏览器打开公网 `/console` → 能登录管理端。
8. 关闭 APK 分发端口不影响已登录控制面；关闭控制面不影响**已建立**的 App↔Bridge WSS，直到租约到期或失权。

测试注意：不要在 CI 打真实 Tailscale API；OAuth 与 delete 用夹具。真机验收单独记录，不把单测当 A-04 关闭。

## 接口文档

控制面已有接口仍以[阶段 B 契约](unified-platform-user-permissions/phase-b-contracts.md)为准（登录、登记、实例列表、binding、租约、bridge register/poll）。本设计新增如下。

### `POST /api/v1/overlay/enroll`

请求：

```json
{ "registrationId": "<registration>", "deviceId": "<device>" }
```

成功 `200`：

```json
{
  "authKey": "tskey-auth-…",
  "hostname": "cetus-phone-<8>",
  "expiresAt": 1730000000000,
  "keyId": "<tailscale-key-id>"
}
```

失败：`401` `auth/invalid`；`403` `device/not-approved`；`409` `overlay/already-enrolled`；`503` `overlay/unavailable`。

### `POST /api/v1/overlay/nodes`

请求：

```json
{
  "registrationId": "<registration>",
  "deviceId": "<device>",
  "tailscaleDeviceId": "<id>",
  "hostname": "cetus-phone-<8>"
}
```

成功 `200`：`{ "status": "enrolled" }`。失败：`409` `overlay/mismatch`；`404` `resource/not-found`。

Tailscale Cloud（Gateway 出站，非 App 协议）：

- `POST https://api.tailscale.com/api/v2/tailnet/{tailnet}/keys`
- `DELETE https://api.tailscale.com/api/v2/device/{deviceId}`

字段以实现时官方 OpenAPI 为准；Cetus 只依赖「一次性 tagged preauthorized key」和「按 device id 删除」。
