# 2026-10-22 · 公网中继不可用排查（Gateway 侧健康，问题在手机侧）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 状态标记：✅源码确认 / ✅服务器实测（只读） / ✅公开探测 / ⏳手机蜂窝复现。
> 触发：用户反馈「公网连接好像还是不可用，手机 App 只有局域网能用，切流量连不上」，并要求更新当前项目的 DSH 插件。

## 1. 结论（先看这里）

**Gateway、电脑端 bridge uplink、公网端口、证书 pin、worker credential、host 登记与 binding 同步都正常。**
手机 App 也确实拿到了 Gateway session（11:47:44 两次，来自该手机的 deviceId），说明它**已经持久化了 gatewayUrl/gatewayPin 并成功访问过 Gateway HTTPS**。

因此「切流量连不上」不是 DSH 插件没装/没编译，也不是 Gateway 没起、端口没放行、host 没登记。剩余故障域只有两个：

1. **手机蜂窝网络到 `114.132.184.78:8443` 的路径**（运营商/网络）；
2. **手机 App 从 LAN 切到蜂窝后的中继拨号/回退**（需要 App 侧日志或界面的关闭码确认）。

本轮没有手机可复现（用户手机不在身边），所以不把任何一项写成已确认；下一轮按 §6 做一次蜂窝复现即可收敛。

## 2. 实测证据（2026-10-22 13:0x–13:2x）

### 2.1 服务器 Gateway

- `systemctl status dsh-gateway`：`active (running)`，启动于 **2026-10-20 18:03:09**，PID 1492759；
- `ss -lntp`：`0.0.0.0:8443` + `127.0.0.1:8444`；
- `ufw status`：`8443/tcp ALLOW Anywhere`；
- 启动 banner 的 `SPKI Pin` 与 profile 的 `gatewayPin` 一致：
  `0EdLNe1wtrfaUVFmXm0fo_4A-E0vDHNVTeuIZhsda4o`；
- 启动 banner 的 `Worker credential` 与 profile 的 `gatewayWorkerCredential` 一致（不在此记录明文）；
- 数据库（`/opt/dsh-gateway/data/gateway.sqlite`，只读）：
  - `hosts` 1 行：`h_ca3f0b001210ac1a3a24a80bdba394d9`，`last_seen_at=1792634638176`（=10:03:58 uplink 连接时刻），未吊销；
  - `devices` 1 行：`d_12c2029c4911682140a7168de9c4fe2f`（android），未吊销；
  - `bindings` 1 行：`b_ca283abdc1a21213eb6b1a7f01810add`，host/device 对上，未吊销；
  - 最新的 `device_sessions` 两条：`1792640864015`、`1792640864081`（=**11:47:44**），与该手机 11:47:44.133 的 bridge 认证时间吻合。

### 2.2 电脑端 bridge

- DSH `web` 进程 PID 6784，启动于 **10:01:35**；bridge 启动日志 **10:03:58**；
- `/admin/debug` 日志：
  - `10:03:58.416 [gateway-uplink] connected to gateway wss://114.132.184.78:8443`
  - `10:03:58.584 [gateway-uplink] synchronized 1 bindings with gateway`
  - `11:47:44.133 phone authenticated: device=d_12c… binding=b_ca28…`
  - `11:48:20.213 phone disconnected: … code=1006`
- Gateway 侧 `/admin/status`（13:13–13:24 每 2s 采样，300 次）：
  `uplinks=1`、`links=0` 恒定；唯一的 8443 established 连接是电脑 uplink（183.6.50.123:2444）。
- 说明：**电脑 uplink 一直在线，手机在 11:47 完成过一次连接，11:48 网络中断后没有再次到达 bridge。**

### 2.3 公网与 WSS 端点

- 从 HK/SG/JP/Iran 的第三方节点 TCP 连 `114.132.184.78:8443` 均成功（check-host.net）；
- 本机 Node `ws` 直连 `wss://114.132.184.78:8443/v1/connect`：
  TLS 通过、SPKI **MATCH**、收到 `{"t":"relay/challenge", "gatewayId":"gw_31f9f263a3dd2d2a", …}`。
- 结论：公网 TCP/TLS/WSS 与 pin 都不是问题。

### 2.4 手机侧已有 Gateway 配置的依据

App 的 `refreshGatewayPresence()` 只对 `hostHasGateway()` 为真的 host 发 `/v1/auth/*`；11:47 的两条
`device_sessions` 只能来自该手机。并且 `applyPhase(ready)` 会用 `deps.client.currentHost` 回写
`hostStore.upsert(binding)`，因此从 `host/info.gateway` 学到的 URL/pin 会被持久化。
**结论：不是「手机没扫码拿到 gateway」，旧配对缺 gateway 的假设可以被排除。**

## 3. 为什么不是「DSH 插件没更新」

- profile `package.json` 的依赖是 `@dsh-mobile/bridge: link:D:/dev/agent_dev/dsh-mobie-control/packages/dsh-mobile-bridge`；
- 运行中的 bridge 是 10:03:58 加载的；`lib/` 内容在 10:06 重建后与源码语义一致（重建前后只差换行；
  `git diff --ignore-cr-at-eol` 为空）；
- `admin/info` 的 caps 已包含 `workspace/create|rename|remove`、`session/activity` 等最近能力；
- 本轮重新执行 `pnpm --filter @dsh-mobile/protocol build`、`pnpm --filter @dsh-mobile/bridge build` 均成功，
  根 `tsc` 0 error，bridge 187/187、protocol 5/5。

**但**：本轮新增了 bridge 诊断（§4），所以要让新代码生效仍需**重启 DSH web 进程**（profile 无 HMR）。
不重启时现有插件功能不受影响（即公网中继本身不需要这次重启才能用）。

## 4. 本轮代码改动（诊断增强，不是修 Gateway）

`packages/dsh-mobile-bridge/src/gateway-uplink.ts`
- `status()`：`{url, connected, authSynced, reconnectAttempt, lastError, connectedAt, lastCloseAt, activeLinks}`；
- 记录 `connectedAt` / `lastCloseAt` / `lastError`；
- `link/open` 打印 `relay link opened: linkId=… device=… binding=… role=…`（LAN 与 relay 不再在日志里不可区分）。

`packages/dsh-mobile-bridge/src/bridge.ts`
- `phone authenticated` 日志追加 `transport=lan|relay`；
- `adminInfo()` / `adminDebug()` 增加 `gateway` 块；未配置时列出缺失字段（`gatewayUrl`/`gatewayPin`/`gatewayWorkerCredential`），
  不会再把「uplink 没起来」表现成一片平静。

`packages/dsh-mobile-bridge/test/gateway-uplink-status.test.mjs`
- 构造未 `start()` 的 uplink，断言 status 的 endpoint/断开状态/零 activeLinks。

## 5. 重启后的查看方式

> 如果现在打开 `http://127.0.0.1:3080/mobile-bridge/pair` 得到 **404**，不是路由写错，而是**运行中的 DSH 仍是 10:01 启动的旧进程**：
> 旧 bridge 的启动日志还是 `pairing code issued (not logged; read it from the loopback admin API /admin/pair/new)`，
> 而当前源码是 `...open /mobile-bridge/pair in the DSH Web UI...`；`/mobile-bridge/*` 路由是 10-22 02:07
> 那次提交才加入 `lib/` 的，10:01 启动时加载的 `lib` 早于 10:06 的重建。重启 DSH 后路由才会出现。
>
> 重启前仍可用 loopback 管理页（无需重启）查看设备：
>
> ```powershell
> $t = (Get-Content 'D:\dev\agent_dev\dsh-mobie-control\.tmp\bridge-data\admin.token' -Raw).Trim()
> Start-Process "http://127.0.0.1:3781/admin/bindings?format=html&token=$t"
> ```
>
> **但不要在这个旧进程上重新配对手机**：旧进程 `/admin/pair/new` 的 `qr` 只有
> `v,u,h,hn,hk,fp,c,exp`，**没有 `gu/gp`**；新 binding 也要等 uplink 重连（`auth/sync`）才会进 Gateway。
> 现在重扫会得到一个「Gateway 不认识 + 二维码不带网关」的新 binding，反而让公网中继更坏。
> 现有手机的 binding 已经在 Gateway 里，无需重配；重启后再扫码才会同时带上 `gu/gp` 并触发下一次 `auth/sync`。

```powershell
# 1) bridge 自己的 loopback admin
$token = (Get-Content 'D:\dev\agent_dev\dsh-mobie-control\.tmp\bridge-data\admin.token' -Raw).Trim()
Invoke-RestMethod "http://127.0.0.1:3781/admin/info?token=$token" | ConvertTo-Json -Depth 8
# 期望 gateway.connected=true, gateway.authSynced=true

# 2) DSH Web 自己的同源页（浏览器登录后）
# http://127.0.0.1:3080/mobile-bridge/info
```

## 6. 下一次手机蜂窝复现（决定性）

1. 手机设置里进入「我的电脑 → 电脑详情」：
   - 确认「网关地址」「网关证书指纹」有值；
   - 把「优先连接方式」临时切到 **网关中继**（排除 LAN 首连/回退路径）；
2. 手机关 Wi-Fi、只留蜂窝，打开 App 点该电脑，等 20–30 秒；
3. 记录 App「连接状态与诊断」里的 `当前状态`、`最近错误`、`最近关闭原因`；
4. 同时看 bridge（重启后）：
   - 若出现 `relay link opened` + `phone authenticated … transport=relay` ⇒ 中继成功，问题在之前的 LAN 首连/回退或 UI 等待；
   - 若完全没有 `relay link opened`，而 `/mobile-bridge/info` 的 `gateway.connected=true` ⇒ 手机没到达 Gateway（运营商/网络或 App 拨号）；
   - 若 `gateway.connected=false` ⇒ 电脑 uplink 掉了，看 `lastError`。
5. 可选交叉验证：手机蜂窝浏览器打开 `https://114.132.184.78:8443/health`（自签证书，选择继续）；
   能返回 `{"status":"ok","uplinks":1,...}` 即蜂窝到 8443 的 TCP/TLS 通。

## 7. 未完成 / 风险

- 手机蜂窝复现 ⏳；不把 11:47 那次连接判为 4G 成功（无法从现有日志区分 LAN/relay，新增 `transport=` 后才能区分）。
- 本次 bridge 诊断改动需要重启 DSH 生效；本会话不能自我重启（会中断当前 GUI/会话）。
- App 侧尚未改动；若复现证明是 LAN 首连超时后才回退，可再讨论「蜂窝下优先 relay / LAN+relay 竞速」。
- 服务器 `gateway.sqlite` 与 `worker.credential` 等敏感文件只在服务器上读取，未拷回本地。
