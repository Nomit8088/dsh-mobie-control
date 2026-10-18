# 阶段 0 验证报告：DSH 官方协议直连（v1 cookie + /api + /api/remote.mux）

- 日期：2026-10-18
- DSH 版本：`0.2.1-rc.2`（本机全局安装）
- 验证脚本：`tools/protocol-probe/probe.mjs`
- 被测实例：本机临时 `dsh --profile web --port 3999 --no-open`（独立进程，验证完即终止）
- 结论：**通过**。官方浏览器协议可以被原生端直接消费，`mobile/v1` 的桥接设计成立。

## 1. 运行方式

```powershell
pnpm install
# 另起一个 DSH web（勿占用正在用的 3080）
dsh --profile web --port 3999 --no-open
# 复制终端打印的 <http://127.0.0.1:3999/?token=...>
node tools/protocol-probe/probe.mjs "<URL>"
```

## 2. 实际结果

```
[probe] token exchange: 303 | authority: 127.0.0.1:3999 | cookie: dsh-auth-…
[probe] session/list ok: 44 sessions
[probe] WS connected: ws://127.0.0.1:3999/api/remote.mux
[probe] $events ready frame: {"clientId":"a155…","host":{"home":"C:\\Users\\nomit"}}
[probe] session/follow snapshot: cursor=2086 records=735 hasMore=true projections=2
[probe] follow stream frames: snapshot×1
[probe] session/control baseline: {"sessions":0}
[probe] probe OK
```

## 3. 验证到的协议事实（与本机代码一致）

| # | 事实 | 证据 |
|---|---|---|
| 1 | `GET /?token=...` 返回 **303 + Set-Cookie**，不跟随重定向即可拿到 v1 cookie（30 天、按 authority 绑定） | probe 第 1 步；DSH `dsh-client-connection/lib/index.js` |
| 2 | unary RPC：`POST /api/session/list`，信封 `{type:'client-request', rpcId, method, payload:{args}}`，返回 `{type:'server-response', rpcId, result:{ok,value}}`；`payload` 只能用 `args`，arg 名要精确（`session/list` 是 `_request`） | probe 第 2 步；`dsh-api-gateway/lib/index.js` |
| 3 | 单条 WS `/api/remote.mux` 多路复用；`$events` 首帧必须是 `{type:'ready', clientId, host}`，才算连接就绪 | probe 第 3 步；`dsh-api-gateway/lib/types/stream-protocol.d.ts` |
| 4 | `session/follow {request:{address:{kind:'session',sessionId}, assistantStream:true}}` 首帧是 `snapshot`（含 `cursor`/`records`/`hasMore`/`projections`），之后是 `event` / `assistant-stream`；断点可用 `session/page {throughSeq: cursor}` | probe 第 4 步；`dsh-api-session-controller/lib/types/types.d.ts:539-550` |
| 5 | `session/control` 每代先发 `baseline`（仅含 live 会话 projections），本机空闲时为空 | probe 第 5 步 |
| 6 | 原生客户端**不需要 `Origin` 头**；只需 `Cookie` + 正确 `Host`（loopback/LAN/trustedHosts） | 连接成功；`dsh-client-connection` 信任围栏 |

## 4. 注意事项 / 下一步验证

- 本次跟随的是**空闲会话**，只观察到 snapshot；`assistant-stream` 增量需要在有运行中回合时验证
  （下一步：探针加 `--prompt` 选项，触发一次小回合并观察 `text-delta` 等帧）。
- `session/control` 的 baseline 只列 live 会话；会话列表以 `session/list` 为准。
- 探针仅用于验证，不进入 App 产物；正式客户端会实现为 `packages/mobile-protocol` 的 TypeScript 薄客户端。
- 该验证也确认：**P1 不需要 Gateway/Host 插件**——局域网内可直接用 v1 cookie 连官方协议，作为 MVP 起点的可行性已成立。
