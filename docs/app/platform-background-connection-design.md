# App 后台长连接 / 保活 / 连接复用 —— 优化设计讨论稿

状态：**讨论稿（草案）**。用于新会话继续讨论；实施完成后应把有效结论合入 [App 开发指南](development.md)，并删除本文件。
日期：2026-11-23
代码基线：`master @ 640149d`，工作区干净。
适用范围：`apps/mobile`（Android），涉及 `packages/mobile-protocol` 与 `packages/dsh-mobile-bridge` 的握手/心跳约定。
关联：[协议 §2.5 心跳与恢复](../shared/protocol.md)、[公网平台与 mobile/v3](../shared/platform.md)、[App 开发指南](development.md)。

---

## 0. TL;DR

- 目前"后台长连接"只做了**进程保活**（Android 前台服务 + wake lock + Headless JS），缺了**连接保活**（应用层心跳）和**路径保活**（tailnet 直连维持/重打洞）。
- App **从未向 bridge 发送 `ping`**，而 bridge 在 75s 无帧时主动 `transport/idle-timeout` 关闭。于是后台空闲的 socket 每 ≈75s 就被关掉，回到前台往往正好要重连 → 完整握手 → 用户感知 10s+。
- 实测：手机与 bridge 之间直连（IPv6）只要 **26–93ms**；但当前长期骑在高延迟 DERP 中继（**400–1800ms、丢包 40–60%**）上；在 bridge 主机执行 `tailscale debug restun` 后立刻恢复 IPv6 直连 26ms。**说明路径没被维持，是 10s+ 的主因之一，光优化握手 RTT 不够。**
- 首连本身是 ~8 个串行往返（`syncTime → getBusinessBinding → activate → TLS/WS → offer/challenge → hello/accepted`），可压到 ~3–4 个。
- 结论：要分三层设计——**连接复用（已有骨架）+ 连接心跳（缺）+ 路径恢复（缺）**，再叠加**首连 RTT 精简**和**后台策略/耗电取舍**。

---

## 1. 问题陈述与实测证据

现象：手机连接 bridge 基本都要 10s+，偶发失败/掉线。

2026-11-23 在本机（`ymingmac-mini`，bridge 主机）与手机 `cetus-phone-hibf5klw` 上测得：

| 观测 | 结果 | 含义 |
| --- | --- | --- |
| bridge 服务端本机 TLS | 3780 端口握手 5–6ms | 服务端不是瓶颈 |
| gateway HTTPS | `GET /api/v1/trust/keys` 200，~65ms | 网关不是瓶颈 |
| 平台授权 | host/phoneGrant/registration 全 `enabled/approved` | 不是鉴权阻塞 |
| 手机 tailnet（好时） | `direct [2408:…]:42862`，ping 26 / 34 / 37ms | 直连完全可行 |
| 手机 tailnet（坏时） | `relay sfo`/`hkg`，ping 484 / 863 / 1283 / 1750ms，10 次 6–8 次超时 | 卡在高延迟高丢包 DERP |
| 关键实验 | bridge 主机执行 `tailscale debug restun` 后，立刻 IPv6 直连 26ms | 直连可行但未被维持 |
| 手机端点 | 同时出现 `192.168.1.4`(LAN)、`14.145.x`/`183.6.x`/`120.230.x`(蜂窝 CGNAT)、`2409:8a55:…`/`2408:8459:…`(两段 IPv6) | 网络/出口 IP 频繁变化 |
| 手机 HomeDERP | 在 hkg / sfo 之间跳变 | DERP home 也在重选 |

机制推断：手机在 Wi-Fi↔蜂窝之间抖动或公网地址变化时，tsnet 的直连端点失效，长期退回某个已半死的 DERP 中继（高 RTT + 丢包），且不能自动重打洞。叠加 App 连接流程的串行多往返 + 10s 连接超时 + 可能的重试，单次连接被放大到 10s+。

> 备注：这是"路径/保活"层面的证据，不是"带宽/网关"问题，也不是"手机开代理"问题（已排除）。

---

## 2. 目标与非目标

**目标**
1. 后台保持的 host 连接在**空闲时不因 idle 超时被关**，通知/审批等推送能及时到达。
2. 从后台回到前台、或网络切换后，**优先复用/快速恢复直连**，把"连接可用"体感压到亚秒级。
3. 网络抖动时**不频繁重连**（迟滞/退避），但一旦路径劣化能主动重打洞回直连。
4. 优化可**量化验收**（连接耗时、直连率、掉线率、心跳 RTT）。

**非目标**
- 不改 wire protocol 的帧格式（心跳帧已存在：`ping`/`pong`，见 [frames.ts](../../packages/mobile-protocol/src/frames.ts#L71)）。
- 不做跨账号常驻；不改平台鉴权模型。
- 不追求"永久锁屏秒连"到牺牲电池到不可接受（作为可配置策略，见 §8）。

---

## 3. 现状架构（已成形：三层 + tailnet）

| 层 | 关键文件 | 职责 |
| --- | --- | --- |
| 连接复用 | [platform-connections.ts](../../apps/mobile/src/transport/platform-connections.ts#L66) | 每个 subject 一条已认证 socket + RPC 序列；`holders` 引用计数，前台业务/后台 hold/overview 共享；`invalidate(matches)` 按代际失效；lease 到期定时关闭 |
| 前台业务 | [platform-business.ts](../../apps/mobile/src/store/platform-business.ts#L453) | 持有 `PlatformConnections`；`connect()` 通过 `acquire` 取前台 holder；`holdBackground()` 取后台 holder 并 `bindScope` 通知 |
| 后台编排 | [platform-background.ts](../../apps/mobile/src/store/platform-background.ts#L102) | 按 host 偏好决定后台常驻；`hold()` 拿连接；驱动前台服务；admission/OS 约束；指数退避（`maxConcurrentDials=2`，[L84](../../apps/mobile/src/store/platform-background.ts#L84)） |
| Android 保活 | [CetusBackgroundService.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusBackgroundService.kt#L66) | 前台服务 + partial wake lock（10min 续，[L69](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusBackgroundService.kt#L69)）+ `HeadlessJsTask`（[DshMobileNativeModule.kt:102](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DshMobileNativeModule.kt#L102)）+ platform fence |
| 节点/编排 | [platform-overlay.ts](../../apps/mobile/src/agent/platform-overlay.ts#L69) | tailnet 节点生命周期；`setBackgroundRetention` 让后台时仍轮询 |
| 网络事实 | [TailnetNetworkFeed.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/TailnetNetworkFeed.kt#L20) | Android 网络变化 → Go netmon（触发 rebind 尝试） |

**这个分层方向是对的**，下面的缺口都在"细节没补齐"。

---

## 4. 关键缺口（按影响排序）

**G1｜没有应用层心跳（连接保活缺失）**
- 协议：`ping 25s / pong 10s / idle 75s`（[constants.ts:11](../../packages/mobile-protocol/src/constants.ts#L11)）；bridge 75s 无帧即 `transport/idle-timeout` 关闭（[transport.ts:607](../../packages/dsh-mobile-bridge/src/transport.ts#L607)）。
- 客户端只有 `makePong`，**没有发 `ping` 的调度**（[frames.ts:440](../../packages/mobile-protocol/src/frames.ts#L440)；全仓无 `makePing`/客户端 ping 定时器）。
- 结果：后台/空闲 socket 每 ≈75s 被 bridge 关；诊断 `roundTripMs` 永远为空（[diagnostics.ts:7](../../apps/mobile/src/contracts/diagnostics.ts#L7)）。

**G2｜网络变化不失效连接、不重打洞**
- `TailnetNetworkFeed` 只喂 netmon；**App 侧没有监听网络变化去 `bumpConnection + invalidateConnections + rebind`**。
- 结果：Wi-Fi↔蜂窝、IPv6 前缀变化后，业务 socket 继续骑在旧/坏路径上（本次 10s+ 直接相关）。

**G3｜缺少路径健康判定与主动重打洞（rebind/restun）**
- 没有暴露给 JS 的 rebind/restun；`cetus-tailnet-go` 无对应方法。
- 结果：停在 400–1800ms、丢包 50–60% 的 DERP 上无法自愈（实测需 `restun` 才回直连 26ms）。

**G4｜首连串行 RTT 偏多**
- `openHost`：`syncTime → getBusinessBinding → activate → TLS/WS → offer/challenge → hello/accepted` ≈ 8 个串行往返（[platform-business.ts:574](../../apps/mobile/src/store/platform-business.ts#L574)）。
- `syncTime` 每次连接都做一次 `POST /trust/time`（可本地推进），binding 可缓存。

**G5｜Doze/厂商 ROM 下"进程保活"的边界未验证**
- partial wake lock 只保 CPU 不保网络；后台受限/省电策略可能裁网。缺真机矩阵验证与"恢复时立即探活"。

**G6｜可观测性不足**
- 缺：`path(direct/derp)`、`derpRegion`、`connectStageDurations`、`heartbeatLoss`、`reconnectCount`、`lastCloseCode/reason`、`backgroundServiceState`。

---

## 5. 设计提案

### 5.1 连接复用语义与失效矩阵（复用已有 `PlatformConnections`）

明确并测试以下语义：
- 最后一个 holder 释放才关 socket；`AbortSignal.abort()` 即释放该 holder；后台 `hold.release()` 释放后台 holder。
- 前台 `connect()/disconnect()` **只影响前台 holder**，不得关闭后台 holder（当前靠各自 signal 实现，建议补测试固定）。
- 统一失效触发（都走 `connections.invalidate(matches)`）：
  | 触发 | 动作 |
  | --- | --- |
  | 账号/登录/注册 epoch 变化 | invalidate 全量（已有） |
  | lease/policy 到期 | entry 定时关闭（已有） |
  | **网络变化（防抖后）** | `account.bumpConnection()` + `business.invalidateConnections()` + `tailnet.rebind()`（新增） |
  | **心跳判死（连续 miss）** | 关闭该 entry，holders 重新 acquire（新增） |
  | tailnet generation 变化 | 关 socket + JS generation bump（补齐） |

### 5.2 应用层心跳与健康判定（G1）

- 在 [PlatformBusinessRpc](../../apps/mobile/src/protocol/platform-client.ts#L68) 内做**单 socket 单 owner** 的 ping 调度：
  - 每 `min(limits.pingIntervalMs, 25s)` 发 `{t:"ping", at}`；`pongTimeoutMs=10s` 内未回记 1 次 miss。
  - 连续 N 次 miss（建议 N=2）且/或 RTT 连续超阈值 → 判定"半死"，回调上层，由 `PlatformConnections` 关闭并让 holders 重拨。
  - 记录 `roundTripMs`、`loss`、`lastPongAt` 供诊断；恢复前台/网络变化时**立即补发一次探活**。
- 迟滞：单次 miss 不重连；避免抖动导致频繁重拨（结合退避）。
- 讨论：心跳计时放 JS（简单，依赖 Headless JS 运行）还是 native 定时器（抗 Doze，但复杂度高）。建议先 JS，真机验证后再决定是否下沉。

### 5.3 网络变化与路径恢复（G2/G3）

- 新增 **network/lifecycle 协调器**（App 侧）：监听 Android 网络变化（`TailnetNetworkFeed` 已有事件；可在 native 抛 `onNetworkChanged`）与 `AppState` 恢复。
  - 事件**防抖**（例如稳定 1–2s）后：`account.bumpConnection()` → `business.invalidateConnections()` → `tailnet.rebind()`。
- `cetus-tailnet-go` 增加 `Rebind()/Restun()`（走 LocalAPI/magicsock restun），native 暴露 `tailnetRebind()`；JS `TailnetRuntime` 增加可选 `rebind()`。
- 路径策略：**优先直连（同 LAN 或 IPv6），DERP 兜底**。当处于 DERP 且 RTT/loss 超阈值 → 先 rebind 再决定是否重拨；持续无法直连时降级提示（不影响基本可用）。
- 直连可达性：同 LAN 时应尽量走 LAN（`192.168.x` 端点）；蜂窝 IPv4 多为 CGNAT，靠 IPv6 直连或就近 DERP。

### 5.4 首连 RTT 精简（G4）

- trusted time：同一 boot 内用 [advancePlatformTime](../../packages/mobile-protocol/src/platform-time.ts) 本地推进；仅越界/重启才 `syncTime`（注意 `PLATFORM_TIME_MAX_ROUND_TRIP_MS=10s` 的安全边界）。
- binding：在 lease 有效期内缓存，避免每次重取。
- 评估 `activate` 与后续 WS 建连的流水线/并行。
- 目标：冷重连从 ~8 RTT 降到 ~3–4 RTT。

### 5.5 后台保活分层与 Android 约束（G5）

三层要分清：
1. **进程保活**：前台服务 + wake lock + Headless JS（已有）。需真机矩阵验证（小米/华为/OPPO 等）；`VendorBackgroundSettings` 引导已有入口。
2. **连接保活**：§5.2 心跳。
3. **路径保活**：§5.3 rebind。

补充策略：
- 从 Doze/后台恢复时**立即探活**（不等下一个心跳周期）。
- 通知权限撤销不应停服务（现有代码已容错）。
- 讨论 partial wake lock 是否足够保网络；必要时对"关键 host"在充电/前台时启用更强保活，否则省电优先。

### 5.6 状态机与 UI 投影

建议单 host 状态：`off → connecting → connected → degraded → retrying → restricted`。
- `degraded`：心跳 RTT/loss 超阈值或仅 DERP 劣化；触发 rebind，不直接断。
- `restricted`：系统后台受限/用户停止/无权限（对应 `PlatformBackgroundHostStatus` 已有 `restricted/notAuthorized/unsupported`，[platform-background.ts:7](../../apps/mobile/src/store/platform-background.ts#L7)）。
- UI 已用 `PlatformComputersScreen` 展示"已连接/正在连接/后台连接受限"，保持投影一致。

### 5.7 可观测性（G6）

在 `ConnectionDiagnostics`（[diagnostics.ts](../../apps/mobile/src/contracts/diagnostics.ts)）扩展：`path`、`derpRegion`、`connectDurationMs`、`connectStageDurations{syncTime,binding,activate,ws,handshake}`、`roundTripMs`、`heartbeatLoss`、`reconnectCount`、`lastCloseCode/reason`、`backgroundServiceState`。
验收指标：连接耗时 P50/P95、直连率、掉线率、误重连率。

---

## 6. 建议改动清单（按文件）

| 文件 | 改动 |
| --- | --- |
| `packages/mobile-protocol/src/frames.ts` | 新增 `makePing(at)`（`PingFrame` 已有） |
| `apps/mobile/src/protocol/platform-client.ts` | `PlatformBusinessRpc` 增加心跳调度、RTT/loss 统计、健康回调；`close()` 清理计时器 |
| `apps/mobile/src/transport/platform-connections.ts` | 消费健康回调；判死后 `close` 并触发 holders 重拨；暴露连接诊断 |
| `apps/mobile/src/store/platform-business.ts` | 网络变化/心跳失败时 `invalidateConnections()`；保持前台/后台 holder 隔离 |
| `apps/mobile/src/store/platform-background.ts` | 接健康状态到 host status（degraded）；恢复时立即 schedule |
| `apps/mobile/src/agent/platform-overlay.ts` | 与网络协调器联动；必要时 restart/rebind |
| `apps/mobile/modules/cetus-tailnet-go/tailnet.go` | 新增 `Rebind()/Restun()` |
| `apps/mobile/modules/dsh-mobile-native/*` | 暴露 `tailnetRebind`、`onNetworkChanged`；`TailnetRuntime.rebind?()` |
| `apps/mobile/src/bootstrap.ts` | 接线 network/lifecycle 协调器、心跳健康、诊断 |
| `apps/mobile/src/contracts/diagnostics.ts` / `sanitize.ts` | 扩展诊断字段 |
| 测试 | 见 §7 |

---

## 7. 分阶段计划 / 测试 / 验收

**Phase 1｜连接心跳（收益最直接）**
- `makePing` + `PlatformBusinessRpc` 心跳 + 判死回调 + `roundTripMs` 诊断。
- 单测：心跳间隔、pong 超时、连续 miss 判死、close 清理；bridge 侧 idle 不再误关。
- 验收：后台 idle 连接 >5min 不断；诊断能看到 RTT。

**Phase 2｜网络变化 + 路径恢复**
- network/lifecycle 协调器（防抖）+ `tailnet.rebind` + 失效矩阵。
- 单测/integration：网络切换触发 bump+invalidate+rebind；重连后回到直连。
- 真机：Wi-Fi↔蜂窝切换、锁屏恢复，连接耗时与直连率。

**Phase 3｜首连精简**
- trusted time 本地推进、binding 缓存、并行化。
- 验收：冷重连 RTT 数下降、连接耗时 P95 明显下降。

**Phase 4｜后台真机矩阵**
- 多厂商 Doze/省电验证；必要时加固保活。

**测试入口**（仓库根）：`pnpm typecheck:app`、`pnpm test:app`；协议改动先 `pnpm --filter @dsh-mobile/protocol build` + `pnpm test:protocol`；`pnpm docs:check`、`git diff --check`。

---

## 8. 待决问题（需要先拍板）

1. **后台常驻默认策略**：默认对所有 host 开，还是**仅用户显式开启**（省电，建议后者）？
2. **前台是否复用后台同一条 socket**（建议复用），还是前台独立连接（隔离但双握手）？
3. **是否允许改 native Go 模块暴露 `rebind/restun`**（需重建 AAR）；还是先只做 JS 侧 `bump+重拨`，rebind 后置？
4. **首连是否允许缓存 trusted time / binding**（有安全有效期约束，需严谨 fence）？
5. **保活强度/耗电目标**：锁屏秒连优先，还是省电优先、接受几秒？
6. **心跳实现位置**：JS 定时器优先，还是直接做 native 定时器抗 Doze？

---

## 9. 风险与回滚

- **误判重连**：丢包环境心跳可能误判半死 → 用迟滞 + 退避，必要时把"2 次 miss"调宽。
- **网络抖动导致连接风暴**：协调器必须防抖 + 与 `PlatformBackground` 退避共用。
- **native rebind 的 SDK 版本敏感性**：`cetus-tailnet-go` 依赖 tsnet `Sys()` 内部 API（见 `tailnet.go` 注释），升级 Tailscale 需重建并复验；rebind 走 LocalAPI 更稳。
- **耗电**：更强保活要可开关，默认保守。
- 回滚：心跳/rebind 均可独立开关；关闭后回到现有"idle 断线重连"行为。

---

## 10. 附录：复现与观测命令（供新会话参考）

```bash
# tailnet 现状与路径
tailscale status
tailscale status --json | ...            # 看 Peer CurAddr / Relay / Online
tailscale ping -c 10 cetus-phone-hibf5klw
tailscale debug netmap | ...             # 看手机 Endpoints / HomeDERP
tailscale debug restun                    # 强制重打洞（观察是否回到 direct）

# 网关与 bridge 服务端健康
curl -s -o /dev/null -w '%{http_code} %{time_total}\n' https://www.timonstack.cloud/api/v1/trust/keys
curl -sk -o /dev/null -w '%{time_total}\n' https://100.102.47.126:3780/
```

> 说明：以上数值是 2026-11-23 单次环境实测，用于证明"直连可行但未被维持"；实现后应用诊断指标（§5.7）持续验证。

---

## 11. 关键参考

- 心跳/恢复协议：[protocol.md §2.5](../shared/protocol.md)
- 协议常量：[constants.ts](../../packages/mobile-protocol/src/constants.ts#L11)
- bridge idle 关闭：[transport.ts](../../packages/dsh-mobile-bridge/src/transport.ts#L607)
- 连接池：[platform-connections.ts](../../apps/mobile/src/transport/platform-connections.ts#L66)
- 后台编排：[platform-background.ts](../../apps/mobile/src/store/platform-background.ts#L102)
- 前台业务接线：[platform-business.ts](../../apps/mobile/src/store/platform-business.ts#L453)
- Android 保活：[CetusBackgroundService.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusBackgroundService.kt#L66)
- tailnet 节点：[tailnet.go](../../apps/mobile/modules/cetus-tailnet-go/tailnet.go)
- 网络事实：[TailnetNetworkFeed.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/TailnetNetworkFeed.kt#L20)
