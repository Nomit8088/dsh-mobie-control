# mobile-e2e 辅助模块（原 App 真实进程 e2e 已移除）

原 `tools/mobile-e2e` 通过 Node 加载 App 的独立 bridge 客户端源码（配对、AppClient、通知运行时等），对真实 DSH + bridge 进程跑 `mobile/v2` 场景矩阵。2026-11-20 删除 App 旧独立 bridge 实现后，这一入口不再成立，`run.mjs`、`harness.mjs`、`lib/app.mjs`、`lib/admin.mjs`、`lib/owner-desktop.mjs`、`lib/prompts.mjs`、`lib/wire.mjs` 与 `scenarios/` 一并删除。

当前保留的是其他工具仍在复用的通用辅助：

| 文件 | 用途 |
| --- | --- |
| `lib/tailnet.mjs` | `resolveTailnetHost`、`isTailnetHost`、`tailnetWsUrl`、`pairClaimUrl`；被 `tools/bridge-probe`、`tools/tls-lab`、`tools/mobile-spikes` 使用 |
| `lib/dsh.mjs` | DSH 进程启动/等待、`extractDshWebUrl`；被 `tools/bridge-probe` 使用 |
| `lib/evidence.mjs` | 日志脱敏与进度输出 |

自测：

```powershell
node --test tools/mobile-e2e/*.test.mjs
```

App 现状验证改用托管版路径：`node --test apps/mobile/test/*.test.mjs` 与 App 类型检查；bridge 侧真实进程验证使用 `pnpm probe:bridge`，真机与公网平台接入按 [App 使用说明](../../docs/app/usage.md) 和 [实现状态](../../docs/gateway/plans/public-control-plane.md) 做现场验收。
