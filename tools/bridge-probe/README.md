# bridge-probe（P1 假手机验收客户端）

真实进程验收：启动临时 `dsh --profile web`（带 `dsh-mobile-bridge` 插件 patch），用 Ed25519 设备密钥配对，
在固定 SPKI 的 WSS 上跑 mobile/v1 全链路，并输出 R1–R6（LAN 部分）验收矩阵。

## 用法

```powershell
pnpm install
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
| r4 | 桌面先答（settled/durable）与手机先答（桌面收 cancel；手机 settled）；重复/冲突答复 |
| r5 | DSH 重启：TLS/设备身份持久、hostBootId 换代、旧 pendingId 失效 |
| r6 | LAN 吊销：active WS 4001 关闭、重连被拒、其他设备不受影响 |

## 产物

- `.tmp/bridge-probe/progress.log`：逐步进度
- `.tmp/bridge-probe/evidence.log`：关键帧/响应证据（token 已脱敏）
- `.tmp/bridge-probe/result.json`：机器可读的场景矩阵与清理结果

报告：[docs/p1-bridge-report.md](../../docs/p1-bridge-report.md)。
