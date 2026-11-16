# bridge-probe（P1 假手机验收客户端）

真实进程验收：启动临时 `dsh --profile web`（带 `dsh-mobile-bridge` 插件 patch），用 Ed25519 设备密钥配对，
在固定 SPKI 的 WSS 上跑 mobile/v2 全链路，并输出 R1–R6 的 tailnet 验收矩阵。

运行前宿主必须已登录系统 Tailscale，显式传入本机已分配的 tailnetIP：`--tailnet-host <IP>` 或 `CETUS_TAILNET_HOST`。工具离线检查本机网卡，不解析 DNS；未配置或地址非本机 tailnetIP 时直接失败。业务 listener 只绑定该 IP，QR 为严格 `dshmobile://pair/v2`；admin 和官方 DSH owner 仍为 loopback。Node 探针使用宿主系统 tailnet，不代表 Android/模拟器已验证。

## 用法

```powershell
pnpm install --frozen-lockfile
$env:CETUS_TAILNET_HOST = '<本机Tailscale IP>'
node tools/bridge-probe/bridge-probe.mjs            # 全部场景
node tools/bridge-probe/bridge-probe.mjs --only r1,r4 # 只跑指定场景
node tools/bridge-probe/bridge-probe.mjs --keep       # 保留临时 dsh 实例（调试）
```

默认端口：dsh web `3999`、bridge `3780`、loopback admin `3781`（可用 `--port/--bridge-port/--admin-port` 覆盖）。
脚本会自行创建/清理 `.tmp/bridge-probe/` 下的 patch、bridge 数据与 workspace，并在结束时 kill 临时 dsh、确认端口释放。

## 场景

| id | 覆盖 |
|---|---|
| basic | pinned TLS 配对 → challenge/hello → host/info、session/list |
| r1 | 流式输出中断网重连：snapshot cursor、seq 连续、assistant revision/index/end.index、最终消息不丢不重 |
| r2 | 同 requestId 并发只入队一次；同 requestId 不同内容被拒（bridge 在途+近期幂等） |
| r3 | 审批 pending 在手机断开后仍可 pending/list + 重投恢复，答复后有 durable 证据才 settled |
| r4 | 桌面先答（必须 durable settled）与手机先答（桌面收 cancel；手机 settled）；eventId 映射断言；重复/冲突答复 |
| q1-open | 开放提问：waterfall 回答 → interaction/closed settled + durable answers，pending/list 清空 |
| q1-continued | timed 提问（1s）：open → continued 迁移（同 pendingId）→ userQuestions.answer → durable settled |
| pair-race | 并发配对：8 路同设备同码 → 1 binding/同证书；两设备并发 → 仅一个成功 |
| multi-device | 多设备 pending 广播、一方答复双方 settled；吊销设备收 interaction/closed revoked、其他设备仍可答 |
| q1-nosub | 无会话订阅时，bridge 用 userQuestions 投影轮询完成 open→continued 迁移与 durable settled |
| device-revoke | device 级吊销：绑定记录 revoked+epoch、binding/revoked(device-revoked)、4001、重连拒绝、其他设备不受影响 |
| r5 | DSH 重启：TLS/设备身份持久、hostBootId 换代、旧 pendingId 失效 |
| r6 | tailnet 吊销：binding/revoked 带 authEpoch、逐请求拒绝、pending 撤销/interaction/revoked、active WS 4001、重连被拒、其他设备不受影响 |

## 单元测试（无需启动 DSH）

```powershell
pnpm test:unit          # 25 个用例：并发配对/限速/过期、握手鉴权、提问结算/continued、吊销撤销、seq 缺口
pnpm stress:pairing     # 配对并发压测（100×2 / 100×8 + 双设备 100 轮）
```

## 测试实例说明

probe 会在临时 dsh 的 profile patch 中把 shipped `standard` agent preset 的 `tool-ask-user` 覆盖为
`mode: timed`（其余 preset 配置原样复制），以便用真实 DSH 触发 `timeout: 1` 的 timed 提问，验证
open→continued 迁移与 `userQuestions.answer` 路径。该覆盖只作用于 probe 拉起的临时实例，不改用户 profile。

## 产物

- `.tmp/bridge-probe/progress.log`：逐步进度
- `.tmp/bridge-probe/evidence.log`：关键帧/响应证据（token 已脱敏）
- `.tmp/bridge-probe/result.json`：机器可读的场景矩阵与清理结果

报告：[docs/archive/reports/p1-bridge-report.md](../../docs/archive/reports/p1-bridge-report.md)。
