# 2026-10-22 · 「每次打开 App 都要认证」：冷启动先拨不可达 LAN 地址

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 标记：✅源码确认 / ✅已运行验证 / ⏳待验证。

## 1. 问题与结论

用户问：「为什么每次打开 app 都要认证？这一步可以跳过吗？」

**结论：设备认证不是瓶颈，也不该跳过；真正白等的是「冷启动先拨一个公网不可达的 LAN 地址」。**

- 「认证」= 每次 WSS 连接的 Ed25519 挑战-响应（`challenge` → `hello(签名)` → `hello_ok`），
  用于证明"我是那台已配对的手机"。它替代 cookie/密码，私钥永不离开 Android Keystore
  （见 [security.md](../design/security-v1-draft.md) §设备身份）。**跳过等于取消设备鉴权。**
- 实测认证耗时 **63–258 ms**（§2.1），不可能造成"卡一两秒"的观感。

## 2. 证据

### 2.1 ✅已运行验证：认证本身很快

本机运行中的 bridge `/admin/debug`，配对 `relay link opened` → `phone authenticated`：

```
handshake:  80 ms (relay)    handshake:  88 ms (relay)
handshake:  83 ms (relay)    handshake: 152 ms (relay)
handshake:  63 ms (relay)    handshake: 258 ms (relay)
handshake:  82 ms (relay)
```

### 2.2 ✅源码确认：冷启动一定先拨 LAN

`apps/mobile/src/protocol/app-client.ts`（修复前）：

```ts
private chooseTransport(host, mode) {
  if (host.preferredTransport === "relay" && hostHasGateway(host)) return "relay";
  if (host.preferredTransport === "lan") return "lan";
  if (mode === "reconnect" && this.lastTransportByHost.get(host.hostId) === "relay" && ...) return "relay";
  return "lan";   // ← mode === "initial" 永远走到这里
}
```

两个叠加缺陷：
1. `lastTransportByHost` 是**内存 Map**，进程重启即空；
2. 它**只在 `reconnect` 时被读**，`initial` 根本不查。

`connectHost()` 冷启动传的正是 `mode = "initial"`（`beginConnect(token, "initial")`）。

### 2.3 ✅源码确认：等待时长 = connect timeout

- LAN 地址是私有网段：`/admin/info` 的 `wsUrl` = `wss://10.10.41.210:3780/mobile/v1`，
  蜂窝下 SYN 无去处，只能等超时；
- Android 侧 `PinnedTls.kt`: `CONNECT_TIMEOUT_SECONDS = 10L`；
- ⏳**「等约 10 秒」由此推导，尚未真机蜂窝实测计时**。

### 2.4 ✅源码确认：为什么这段等待看起来像「正在认证」

- `dial()` 在 `connection.connect()` **之前**就 `setPhase({ kind: "handshaking" })`，
  于是超时等待也被标成认证中；
- UI 文案：`store/logic.ts` `handshaking → "正在进行设备认证…"`、`phaseLabel → "认证中"`；
  `CodexControlScreen.tsx` 同样按 `handshaking` 渲染「正在与电脑进行安全认证…」；
- 会话列表是硬门禁：`{hosts.length > 0 && online ? … : null}`，`online = phase.kind === "ready"`，
  等待期间**整块不渲染**，所以界面既慢又空。

## 3. 改动

| 位置 | 改动 |
|---|---|
| `app-client.ts` `chooseTransport()` | 两条路径都尊重 `lastTransportByHost`；去掉已无意义的 `mode` 参数 |
| `app-client.ts` `beginConnect()` | 选路前 `await loadTransportMemory(hostId)`（每进程每 host 只读一次） |
| `app-client.ts` `dial()` 成功后 | `void persistTransportMemory(...)` 写 `client/<hostId>/lastTransport` |
| `app-client.ts` 回退逻辑 | 按来源区分，见 §3.1 |
| `resetRuntimeState()` | 有意**不**清 `lastTransportByHost`：换电脑不该忘记记忆 |

### 3.1 回退规则（本次最需要小心的语义）

| 首个通道怎么来的 | 它失败了 | 行为 |
|---|---|---|
| LAN（默认或记忆） | 可重试网络错 | **回退 relay**（原有行为不变） |
| relay（**记忆**） | 可重试网络错 | **回退 LAN** —— 否则网关重启会把用户锁死在刚失败的通道上，比修复前更糟 |
| relay（**显式偏好**） | 任意 | **不回退**，快速失败 —— 那是用户在设置里的决定，不该再烧一个 connect timeout 去撞他明确拒绝的 LAN 地址 |

### 3.2 安全边界（刻意保留的部分）

- 记忆是**纯性能提示**，键名与 `lastSeenAt` 同在一个 KV store，**永不参与授权**
  （对齐 [security.md](../design/security-v1-draft.md)「KV 不得用于安全判定」）。它可能陈旧：走回公司 LAN 又通了
  → 下次 LAN 成功会把它覆盖回来。
- **未**持久化 Gateway session token：省 1 个 RTT 的收益不值得换来凭据落盘。
- 忘记电脑时不清理该键（与 `lastSeenAt` 一致），残留无害。

### 3.3 并发与失败路径（自查结论）

- `loadTransportMemory()` 在 **await 之前**就把 hostId 记进 `transportMemoryLoaded`。
  这与"并发第二次 beginConnect 读到空记忆"看似有关，实际不会发生：`beginConnect()` 在
  **await 之前**就用 `if (this.attemptInFlight) throw protocol/already-connected` 拦住并发尝试，
  紧接着才 `attemptInFlight = true`，所以同一时刻只有一个 `beginConnect` 能走到这一行
  （核实于 `app-client.ts` 的 `beginConnect()` 开头）。
- `loadTransportMemory()` 内部 `try/catch` 全包，读失败只 `log`，**绝不会让一次连接失败**；
  脏值（非 `"lan"|"relay"`）直接忽略，行为退回修复前的 LAN 优先。
- `persistTransportMemory()` 只在 `dial()` **成功路径**上 fire-and-forget；失败/被取代路径
  完全不写（有专门用例锁住：「a failed relay dial is NOT remembered」）。

## 4. 验证

```powershell
# 类型检查按仓库惯例跑两条：根 `pnpm typecheck` 的 include 只有 packages/*/src + tools/*，
# 不含 apps/mobile（本轮改动全在 App 侧），漏掉第二条等于没检查。
pnpm typecheck                                            # exit 0（bridge/protocol/gateway）
pnpm typecheck:mobile                                     # exit 0（App：更严，带 noUncheckedIndexedAccess）
node --test apps/mobile/test/protocol.gateway.test.mjs    # 11/11（原 3 条 + 新增 8 条）
node --test apps/mobile/test/*.test.mjs                   # 391/391
node --test packages/dsh-mobile-bridge/test/*.test.mjs    # 190/190
node --test packages/mobile-protocol/test/*.test.mjs packages/gateway/test/*.test.mjs  # 10/10
```

覆盖确认：在 `apps/mobile` 下 `npx tsc --noEmit --listFiles` 实测包含
`src/protocol/app-client.ts`、`src/store/store.ts`、
`src/ui/codex/session-organization.ts`、`src/screens/CodexControlScreen.tsx`。

新增用例覆盖：冷启动走记忆 / 无记忆仍 LAN 优先 / 成功拨号被持久化 / **失败拨号不写记忆** /
显式偏好覆盖记忆 / 每进程只读一次且脏值忽略 / 记忆 relay 失败可回退 LAN / 显式 relay 失败**不**回退。

**反向验证**（还原成旧实现必须变红）：
- 恢复 `mode === "reconnect"` 门控 → 3 条变红；
- 改成「永远回退」→ 显式偏好那条变红。

原有 `protocol.gateway` 用例（显式 relay 时 `sockets.length === 1`）继续通过，
证明未破坏旧语义。

## 5. 起手 / 下一步

1. **真机蜂窝实测**：记录打开 App 到会话列表可见的耗时，验证 §2.3 推导的 ~10s 与修复后的实际值；
2. 若仍慢，按顺序排查：`refreshGatewayPresence()` 是否在关键路径上、
   `applyHostInfo()` 的 `host/info` 是否该并行；
3. 想彻底不等：设置里「优先连接方式」= 网关中继（本次让「不设置」也正确，但显式设置更快）；
4. 断连（非卡顿）根因仍在网络侧，见
   [2026-10-22-public-relay-diagnosis.md](./2026-10-22-public-relay-diagnosis.md) §6。

## 6. 未完成

- ⏳ 真机蜂窝计时（§5.1）；
- ⏳ 未做 LAN/relay 竞速拨号（方案 B）与「缓存列表先渲染」（方案 C）—— 用户本轮只选做 A；
- 未提交（工作区改动）。
