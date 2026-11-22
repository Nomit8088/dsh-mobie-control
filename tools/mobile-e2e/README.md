# 移动端验证辅助库

Bridge、TLS 和运行时探针复用这些模块。

| 文件 | 用途 |
| --- | --- |
| `lib/tailnet.mjs` | `resolveTailnetHost`、`isTailnetHost`、`tailnetWsUrl`、`pairClaimUrl`；被 `tools/bridge-probe`、`tools/tls-lab`、`tools/mobile-spikes` 使用 |
| `lib/dsh.mjs` | DSH 进程启动/等待、`extractDshWebUrl`；被 `tools/bridge-probe` 使用 |
| `lib/evidence.mjs` | 日志脱敏与进度输出 |

自测：

```powershell
node --test tools/mobile-e2e/*.test.mjs
```

App 现状验证改用托管版路径：`node --test apps/mobile/test/*.test.mjs` 与 App 类型检查；bridge 侧真实进程验证使用 `pnpm probe:bridge`，真机与公网平台接入按 [App 使用说明](../../docs/app/usage.md) 和 [生产准入与验收](../../docs/shared/platform.md#生产准入与验收) 做现场验收。
