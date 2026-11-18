# bridge-probe（P1 假手机验收客户端）

阶段 A 的[宿主 controller 隔离证据](phase-a-host-evidence.md)和[bridge provider 组合实验](phase-a-host-coordination-evidence.md)单独记录实际导入、夹具及 blocked 边界；不等于以下真实进程/桌面/Tailnet 验收，也不启用平台模式转换。

另有 [A-05 provider/JSONL/崩溃追加实验](../../docs/gateway/plans/unified-platform-user-permissions/phase-a-evidence.md#9-a-05-真实-provider--jsonl--崩溃窗口追加实验)，包含独立临时数据根、普通 live 事件绕过 facade 的反例及尚未证明的生命周期边界；按该节独立命令执行，不启动下面的真实进程验收。

后续 [A-05 事件域、严格库存与跨进程门实验](../../docs/gateway/plans/unified-platform-user-permissions/phase-a-evidence.md#11-a-05-事件域严格库存与跨进程门追加验证)继续检查 live 路由旁路与枚举边界；仅使用独立临时 root，不启用模式转换。

[A-05 持久同链实验](../../docs/gateway/plans/unified-platform-user-permissions/phase-a-evidence.md#12-a-05-持久接纳原操作与发布边界的同链实验)将原操作/事件账本、真实 provider、跨进程门及发布前 CAS 串联，包含退出窗口和原 ID 对账；仍不提供完整宿主库存或可用的模式转换。

[A-05 真实 controller 与正式 bundle 实验](../../docs/gateway/plans/unified-platform-user-permissions/phase-a-evidence.md#13-a-05-真实-controller-与正式-bundle-加载验证)实际执行 AgentLoop/controller create、fork、空复用、最终结果及九个退出窗口，另用正式 loader 验证 provider patch 和配置入口拒绝。两者尚未组成 fullHost 全入口协调服务；命令只操作独立临时 root，不启动当前宿主或下面的真实进程验收。

[A-05 同载协调、库存并集与真实卸载实验](../../docs/gateway/plans/unified-platform-user-permissions/phase-a-evidence.md#14-a-05-同载协调库存并集与真实卸载验证)在同一个正式加载隔离组合中接入原账本/门、实际 controller/AgentLoop、事件持久化和 union，并直接测试 framework scope.dispose。库存和全入口覆盖标志继续为 false，不提供模式启用许可。

最终 [A-05 插件整体可行性判定](../../docs/gateway/plans/unified-platform-user-permissions/phase-a-evidence.md#15-a-05-插件整体可行性最终判定)采用 bridge 包内协调 provider 和受控 home/持久域：公开 home 层有同 home profile 分发入口，Loader 依赖失效/复挂与持久恢复门已有隔离正控；未经协调的正常共享根 writer 仍有反例。新增共享根/依赖恢复测试连同前节联合 121/121 通过，不等于 fullHost 或模式能力验收，不修改当前服务/profile。当前[路线复核与逐项关闭条件](../../docs/gateway/plans/unified-platform-user-permissions/phase-a-route-review.md)区分宿主接口边界、插件未实现能力和部署前提，并单列返回后 pending→flush、依赖 stop/drain/close 和权威恢复门的验收。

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
