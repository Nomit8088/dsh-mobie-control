# 移动端验证辅助库

Bridge、TLS 和运行时探针复用这些模块。

| 文件 | 用途 |
| --- | --- |
| `lib/tailnet.mjs` | `resolveTailnetHost`、`isTailnetHost`、`tailnetWsUrl`（统一使用 `/mobile/v3`）；被 `tools/tls-lab`、`tools/mobile-spikes` 使用 |
| `lib/dsh.mjs` | DSH 进程启动/等待、`extractDshWebUrl` |
| `lib/evidence.mjs` | 日志脱敏与进度输出 |

自测：

```powershell
node --test tools/mobile-e2e/*.test.mjs
```

App 现状验证使用：`pnpm test:app` 与 `pnpm typecheck:app`；Bridge 宿主探针验证见 [tools/bridge-probe/README.md](../bridge-probe/README.md)。
