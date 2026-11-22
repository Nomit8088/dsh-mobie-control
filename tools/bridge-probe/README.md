# Bridge 验证工具

## 隔离宿主与托管链路

```powershell
node tools/bridge-probe/phase-a-host.mjs --runtime-root <DSH-安装目录>
node --test tools/bridge-probe/phase-*.test.mjs
```

宿主探针检查已安装 DSH 的 controller 行为，测试夹具覆盖库存、控制协调、原操作、恢复与固定 owner 链路。生成证据留在忽略的运行目录。生产启用按[准入与验收](../../docs/shared/platform.md#生产准入与验收)核对实际部署及宿主能力。

## 独立 Bridge 真进程验收

探针为每次运行生成临时主机密钥、TLS 材料和预授权的 Ed25519 设备绑定，将其写入隔离的 Bridge 数据目录。随后启动带 `dsh-mobile-bridge` 插件 patch 的临时 `dsh --profile web`，在固定 SPKI 的 WSS 上验证已授权 mobile/v2 客户端与真实 DSH 会话的交互。

运行前宿主必须已登录系统 Tailscale，并用 `--tailnet-host <IP>` 或 `CETUS_TAILNET_HOST` 传入本机已分配的 tailnet IP。工具检查本机网卡，业务 listener 只绑定该 IP，admin 和官方 DSH owner 仍监听 loopback。Node 探针使用宿主的 Tailscale 网络。Android、模拟器和平台注册各有独立验收流程。

## 用法

```powershell
pnpm install --frozen-lockfile
$env:CETUS_TAILNET_HOST = '<本机Tailscale IP>'
node tools/bridge-probe/bridge-probe.mjs            # 全部场景
node tools/bridge-probe/bridge-probe.mjs --only r1,r4 # 只跑指定场景
node tools/bridge-probe/bridge-probe.mjs --keep       # 保留临时 dsh 实例（调试）
```

默认端口：dsh web `3999`、bridge `3780`、loopback admin `3781`（可用 `--port/--bridge-port/--admin-port` 覆盖）。
脚本在 `.tmp/bridge-probe/` 下创建 patch、workspace 和每次运行独用的 Bridge 数据目录。默认结束时停止临时 DSH，确认端口释放后清理该次运行的 Bridge 数据。`--keep` 保留临时实例及其数据。

## 场景

| id | 覆盖 |
|---|---|
| basic | SPKI 固定的 WSS → 已授权绑定 challenge/hello → host/info、session/list |
| r1 | 流式输出中断网重连：snapshot cursor、seq 连续、assistant revision/index/end.index、最终消息不丢不重 |
| r2 | 同 requestId 并发只入队一次；同 requestId 不同内容被拒（bridge 在途+近期幂等） |
| r3 | 审批 pending 在手机断开后仍可 pending/list + 重投恢复，答复后有 durable 证据才 settled |
| r4 | 桌面先答（必须 durable settled）与手机先答（桌面收 cancel；手机 settled）；eventId 映射断言；重复/冲突答复 |
| q1-open | 开放提问：waterfall 回答 → interaction/closed settled + durable answers，pending/list 清空 |
| q1-continued | timed 提问（1s）：open → continued 迁移（同 pendingId）→ userQuestions.answer → durable settled |
| multi-device | 多设备 pending 广播、一方答复双方 settled；吊销设备收 interaction/closed revoked、其他设备仍可答 |
| q1-nosub | 无会话订阅时，bridge 用 userQuestions 投影轮询完成 open→continued 迁移与 durable settled |
| device-revoke | device 级吊销：绑定记录 revoked+epoch、binding/revoked(device-revoked)、4001、重连拒绝、其他设备不受影响 |
| r5 | DSH 重启：TLS/设备身份持久、hostBootId 换代、旧 pendingId 失效 |
| r6 | tailnet 吊销：binding/revoked 带 authEpoch、逐请求拒绝、pending 撤销/interaction/revoked、active WS 4001、重连被拒、其他设备不受影响 |

## 本机绑定管理检查（无需启动 DSH）

```powershell
pnpm test:unit
node tools/bridge-probe/admin-api-check.mjs
node tools/bridge-probe/admin-page-render.mjs
```

API 探针覆盖 loopback 鉴权、绑定列表、HTML 转义和吊销确认。页面探针使用 Chromium 检查绑定列表、空列表、未授权页和吊销确认交互。QR 页面视觉对比、`pair-race` 场景及 `stress:pairing` 命令随 Bridge QR 签发与领取接口一同退役。

## 测试实例说明

probe 会在临时 dsh 的 profile patch 中把 shipped `standard` agent preset 的 `tool-ask-user` 覆盖为
`mode: timed`（其余 preset 配置原样复制），以便用真实 DSH 触发 `timeout: 1` 的 timed 提问，验证
open→continued 迁移与 `userQuestions.answer` 路径。该覆盖只作用于 probe 拉起的临时实例，不改用户 profile。

## 产物

- `.tmp/bridge-probe/progress.log`：逐步进度
- `.tmp/bridge-probe/evidence.log`：关键帧/响应证据（token 已脱敏）
- `.tmp/bridge-probe/result.json`：机器可读的场景矩阵与清理结果
