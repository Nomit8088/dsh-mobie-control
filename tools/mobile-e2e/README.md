# mobile-e2e（P2 真实进程 e2e 验收）

对**真实进程**做脚本化验收：临时启动真实 `dsh --profile web`（加载真实
`packages/dsh-mobile-bridge/src/index.ts` 插件）、真实 bridge TLS/WSS + loopback admin，
再用 **App 真实协议客户端**（`apps/mobile/src/protocol/**` + `apps/mobile/src/transport/node.ts`）
做配对、握手、订阅、发送、审批/提问、吊销与多电脑切换。

> 与 `tools/bridge-probe` 的关系：进程编排（patch、启动、等 admin、kill tree、端口释放、
> DesktopOwner）从 P1 已验证的 probe **复刻**，端口/路径全部参数化；**不修改 probe 文件**。
> 关键区别：P1 probe 是另写的「假手机」，本目录跑的是 **App 客户端代码路径**（Node 传输/Node 设备密钥）。

## 真实 vs 模拟（如实标注）

| 维度 | 本工具 | 说明 |
|---|---|---|
| DSH 进程 | ✅ 真实 `dsh --profile web` + 真实 LLM 回合 | 每轮自己拉起/清理；与 P1 probe 相同机制 |
| bridge | ✅ 真实插件、真实自签 TLS/SPKI pin、真实 WSS、真实 loopback admin | patch 写到 run 目录，不改用户 profile |
| 手机端 | ✅ 真实 App 协议客户端（Node 传输） | 不是 Android App：Node `tls/https/ws` + Node WebCrypto DeviceCrypto |
| 桌面端 | ◐ 官方 owner 客户端（v1 cookie + `/api/remote.mux` `$events`） | 与桌面浏览器同类、同一条广播抢答链；不是真实浏览器 UI |
| R3 的「后台」 | ◐ 关闭 WS（不是 Android Doze/进程冻结） | Android 后台行为不在本工具范围 |
| Android 端 | ❌ 未覆盖 | Keystore/Hermes/原生 pin 传输由 Lead 的模拟器/真机自检提供；本工具不声称 Android 已验证 |

## 用法

协议为 `mobile/v2`，配对 QR 为严格 `dshmobile://pair/v2`。宿主必须已登录系统 Tailscale；使用 `--tailnet-host <本机Tailscale IP>` 或 `CETUS_TAILNET_HOST` 显式选择业务监听地址。工具只通过本机网卡离线校验该 IP，不允许 loopback/LAN/公网回退。两个临时宿主使用相同 tailnetIP、不同端口；admin 与官方 owner 保持 loopback。没有 tailnet 时本轮真实验收不可运行。

```powershell
$env:CETUS_TAILNET_HOST = '<本机Tailscale IP>'
# 全部可用场景（protocol client 缺失时 app 场景 SKIP，不会假 PASS）
node tools/mobile-e2e/run.mjs

# 场景矩阵/选择
node tools/mobile-e2e/run.mjs --list
node tools/mobile-e2e/run.mjs --only basic,r2,r1
node tools/mobile-e2e/run.mjs --stage 1          # 只跑进程编排 smoke
node tools/mobile-e2e/run.mjs --only smoke --keep # 保留临时 dsh（调试）
```

端口（默认第一组属于 probe/Lead，可用第二/三组并行）：

```powershell
# 第一组（默认）：dsh 3999 / bridge 3780 / admin 3781
node tools/mobile-e2e/run.mjs
# 第二组：dsh 3998 / bridge 3788 / admin 3789；R7 需要第二实例，可再给第三组
node tools/mobile-e2e/run.mjs --port 3998 --bridge-port 3788 --admin-port 3789 `
  --only r2,r1,r3,r4,r5,r6 `--llm-timeout 420000`
node tools/mobile-e2e/run.mjs --only r7 `
  --port 3998 --bridge-port 3788 --admin-port 3789 `
  --port2 3997 --bridge-port2 3787 --admin-port2 3786
```

其它参数：`--scenario-timeout`（默认 240s）、`--llm-timeout`（默认 300s）、
`--boot-timeout`（dsh 启动，默认 120s）、`--timed-ask-user`（给提问场景用的 preset 覆盖，
默认关闭）、`--platform`、`--app-version`、`--run-id`。

**端口纪律**：启动前 preflight 检查所有将要使用的端口，被占用即失败（不会去抢 probe/Lead 的实例）；
结束时 kill tree 并断言 dsh/bridge/admin 三个端口全部释放，`result.cleanup.ok` 为 false 时退出码非 0。
不要与 Lead 的 probe/模拟器验收同时占用第一组端口。

## 审批回答与 Cordis 重载回归

```powershell
node --test --test-isolation=none tools/mobile-e2e/approval-lifecycle.test.mjs
```

该用例加载本机已安装 DSH 自带的 `@deepseek-ai/cordis`，实际启动 bridge TLS/admin/owner socket，调用 `Fiber.restart()` 后确认旧 bridge 已停止、旧 owner socket 与 admin 端口释放，再验证新实例第一次提问回答确实发到上游并由持久事件结算。它使用随机端口和独立 `.tmp/approval-lifecycle-*` 数据目录，不启动 GUI 或调用模型。owner HTTP/WS 上游及持久事件由夹具提供，因此它证明真实 Cordis 生命周期与生产 bridge 转发，完整 DSH Gateway/LLM 链路仍由 r3/r4 验证。`DSH_BIN` 可指定安装位置。

## 历史验收结果（mobile/v1，2026-10-18）

以下表格和调用方式是旧版本的历史记录；当前 tailnet/mobile-v2 迁移仅执行离线单元测试和语法检查，尚未运行真实 DSH、TLS/WS 或 Android 联调。后续重跑必须使用上面的显式 tailnet 环境。

运行：`node tools/mobile-e2e/run.mjs --port 3998 --bridge-port 3788 --admin-port 3789 --port2 3997 --bridge-port2 3787 --admin-port2 3786 --llm-timeout 420000`
（runId `2026-10-18T15-51-52-753Z`；**10/10 PASS，退出码 0**；host-a+host-b 三端口均释放；
`result.json.processErrors` 为空——Node 传输 ECONNRESET 修复已在真实 bridge 上验证）。

| 场景 | 结果 | 关键证据摘要（见 `.tmp/mobile-e2e/result.json`/`evidence.log`） |
|---|---|---|
| smoke | ✅ PASS | 三端口释放、二次 kill 后无孤儿监听、重启后 tlsFp/hostId 持久 |
| basic | ✅ PASS | hello_ok 匹配绑定、caps 15、maxFrameBytes=1MiB、phase ready、subscribe/history 一致 |
| r2 | ✅ PASS | 同 id 并发 2/2 accepted（1 duplicate）、durable user/message=1；异内容 1 ok+1 conflict、落库=1 |
| r1 | ✅ PASS | 重连 cursor=21、live seq 22..26 连续、assistant revision+1/dense index/end.index、最终消息 1 条含 DONE、无 resync/rebaseline 信号 |
| r3 | ✅ PASS | 断线后 pending/list=1、重投帧、answer 后 durable settled+outcome |
| r4 | ✅ PASS | 两轮 eventId 映射一致；桌面先答→手机 settled；手机先答→桌面 cancel+settled；重复 idempotent、异值 conflict；asked/decided 各 2 |
| r5 | ✅ PASS | tlsFp 持久、hostBootId 换代、旧 pending 消失且答复 unknown-pending、session/list 可用 |
| r6 | ✅ PASS | binding/revoked authEpoch 1→2、interaction/revoked、server 4001、重连 binding-revoked、另一设备 settled |
| r7 | ✅ PASS | 双 host 凭据/binding store 隔离、switch A→B→A、pending/assistant 不跨 host、切回后 pending 恢复并 settled |
| s29 | ✅ PASS | 工具调用 1 call/1 result 配对、seq 3..38 连续、assistant revision/index 合法、长文本含 ENDFIXTURE、2 条 durable assistant/message |

真实夹具（reducer-dev 的 verifier 与 `apps/mobile/test/chat.fixtures.test.mjs` 均 PASS；哈希为**磁盘文件完整字节** sha256，与 `Get-FileHash`/`sha256sum` 一致）：

| 文件 | 大小 / sha256 | 内容 |
|---|---|---|
| `tools/reducer-fixtures/real/s29-tool-long-text.json` | 4,260,581 B / `894b5a30…cca191` | 1158 steps；工具调用 1 对 + 长文本，raw assistantMessages=2（visible 1） |
| `tools/reducer-fixtures/real/r1-reconnect-mid-stream.json` | 3,711,218 B / `13c3e053…4e8f62` | 25 steps；断线重连（重连时 attempt 已结算，activeAttempt=null） |
| `tools/reducer-fixtures/real/r1-mid-attempt-reconnect.json` | 3,960,296 B / `411e9a85…ef1b0` | 681 steps；**mid-attempt** 重连：第二个 snapshot `assistantStream.activeAttempt.nextIndex=1>0`，之后 chunk 从 baseline+1/nextIndex 续接 |
| `tools/reducer-fixtures/real/user-message-truncated.json` | 1,970,369 B / `a7e2e563…0eeaf` | 21 steps；visible `user/message` 帧 `truncated:true`，叶子长度 131,084=128 KiB+marker，`data.role/content` 结构保留 |

> 夹具较大（最大 ~4.3 MB）是因为真实会话的 `request/header`（系统上下文）单事件 ~610 KB；为保持 seq/结构原样未截断。
> 默认完整矩阵会重写 r1/s29 两个文件（哈希随真实会话变化）；两个 opt-in 捕获场景只按需运行。

## 场景矩阵

| id | stage | 依赖 | 覆盖 |
|---|---|---|---|
| `smoke` | 1 | — | 进程编排：起 dsh → admin/info + /pair/new 契约 → kill tree → 三端口释放 → 重启后 TLS 身份持久 → 再 kill |
| `basic` | 2 | App client | 真实配对（pinned TLS claim）+ AppClient 握手 hello_ok/caps/limits/phase + host/info + session/list + createSession + subscribe snapshot + RPC history + disconnect |
| `r2` | 2 | App client, LLM | R2 发送幂等：同 requestId 并发只落一条 durable user/message；同 id 异内容 1 ok + 1 `session/request-id-conflict` |
| `r1` | 2 | App client, LLM | R1 流式中断网重连：重连 snapshot cursor≥断前 seq、live seq 从 cursor+1 连续无重复、snapshot/live 边界、assistant revision+1/dense index/end.index、最终消息恰好一次含 DONE；同时产出 reducer 夹具 |
| `r3` | 2 | App client, LLM | R3 断线 pending：重连 pending/list 仍列出、重投帧、答复后 durable settled（不只 submitted） |
| `r4` | 2 | App client, DesktopOwner, LLM | R4 审批竞争：桌面先答→手机 durable settled（admin/debug eventId 映射）；手机先答→桌面收 cancel+手机 settled；重复幂等、异值 conflict、durable audit 对 |
| `r5` | 2 | App client, LLM | R5 DSH 重启：TLS/设备身份持久、hostBootId 换代、旧 pendingId 失效（unknown-pending）、session/list 可用 |
| `r6` | 2 | App client, LLM | R6-tailnet 吊销：`binding/revoked{authEpoch}`→逐请求 `interaction/revoked`→4001 服务端关闭→重连 `auth/binding-revoked`→store 记录 revoked+epoch；另一设备 pending 不受影响并可结算 |
| `r7` | 2 | App client, 2×host, LLM | R7 双真实 bridge：凭据/binding store 隔离、switchHost A→B→A、pending 与 assistant/event 不跨 host 泄漏、切回后 pending 可答并 settled |
| `s29` | 2 | App client, LLM | S29 真实夹具：含 shell 工具调用 + 长文本的真实回合，抓 snapshot.records + 全部 event/assistant 帧 + 最终 durable snapshot |
| `r1-mid` | 3（opt-in） | App client, LLM | 捕获 mid-attempt 重连夹具：收首 chunk 后立即断开并**立即**重连，要求第二 snapshot 的 `assistantStream.activeAttempt.nextIndex>0`，验证 reducer baseline 重建 |
| `s29-truncated` | 3（opt-in） | App client, LLM | 捕获截断夹具：`session/send` 携带 >128 KiB 文本 → 真实 `user/message` 事件帧 `truncated:true` + `…[truncated]` 且结构字段保留 |

opt-in 捕获场景默认不跑（不影响 10 场景矩阵），按需执行：

```powershell
node tools/mobile-e2e/run.mjs --only r1-mid --port 3998 --bridge-port 3788 --admin-port 3789
node tools/mobile-e2e/run.mjs --only s29-truncated --port 3998 --bridge-port 3788 --admin-port 3789
# 或 --stage 3 只跑捕获场景
```

场景内对失败可重试的 LLM 前置（审批/提问 frame 未出现）会**再发一次明确的重试 prompt**（与 P1 probe 同策略），
重试记录在 evidence.log；断言失败一律如实 FAIL。

## 产物

- `.tmp/mobile-e2e/progress.log`：逐步进度（含启动/清理时间戳）
- `.tmp/mobile-e2e/evidence.log`：关键帧/响应证据；token、pairing URI、cookie、私钥均已脱敏
- `.tmp/mobile-e2e/result.json`：机器可读矩阵（scenarios/steps/cleanup/fixtures/processErrors/ok）
- `.tmp/mobile-e2e/<runId>/host-a|host-b/`：每次运行的 bridge patch、dsh stdout/stderr、bridge data（`--keep` 时保留现场）
- `tools/reducer-fixtures/real/*.json`：真实会话夹具（schema 见 `tools/reducer-fixtures/README.md`，与 reducer-dev 约定）

## 真实夹具

| 文件 | 内容 |
|---|---|
| `tools/reducer-fixtures/real/r1-reconnect-mid-stream.json` | r1 真实断线重连：断前 snapshot + 断前 event/assistant 帧 + 重连 snapshot（assistantStream baseline）+ 重连后帧；expect 含 appliedEventSeqs/duplicateSeqs/assistantMessages |
| `tools/reducer-fixtures/real/s29-tool-long-text.json` | s29 真实回合：工具调用/结果 + 长 assistant 文本；initial snapshot + 全部 live 帧 + 最终 durable snapshot；expect 含 toolCalls/assistantMessages |
| `tools/reducer-fixtures/real/r1-mid-attempt-reconnect.json` | opt-in `r1-mid`：重连发生在 attempt **仍在流式输出时**，第二 snapshot 带 `activeAttempt(nextIndex=1)`，之后 chunk/end/durable 消息在录制窗口内；用于 reducer 的 baseline 重建 + 文本不重不漏 |
| `tools/reducer-fixtures/real/user-message-truncated.json` | opt-in `s29-truncated`：visible `user/message` 帧 `truncated:true`，长文本叶子被 bridge 截到 128 KiB + `…[truncated]`，`data.role/data.content` 结构保留；不含后续 raw snapshot（避免覆盖截断帧） |

夹具由真实网络帧原样序列化（seq/revision/index/type/surfaceOp/data.* 不改），文本过长时由 bridge 截断并保留结构字段；
不含 token/私钥/cookie（已扫描）。对拍命令（reducer-dev 提供）：

```powershell
node tools/reducer-fixtures/verify.mjs tools/reducer-fixtures/real
node --test apps/mobile/test/chat.fixtures.test.mjs
```

### 截断 / 压缩的真实覆盖边界（实测结论）

- **tool/result 截断在 standard preset 下不可达**：bridge 阈值是「单字符串叶子 >128 KiB」
  （`packages/dsh-mobile-bridge/src/sessions.ts: truncateEventLeaves(..., 128*1024)`），而 standard preset
  里所有工具输出上限都低于它：`dsh-tool-pwsh` 服务 `maxOutputBytes=64 KB`、`dsh-tool-fs` `readMaxBytes=50 KB`、
  persistent pwsh `maxOutputChars=16 KB`、web fetch 同类。因此把 shell 输出做大会被工具自身截断/落盘，先于 bridge 阈值。
  `dsh-tool-terminal`（默认 `maxResultBytes=256 KB`）只在 `minimal` preset 出现，且 Windows 需要 `terminal-pwsh`
  PTY 后端；如需「tool result 截断」真实夹具，需要给临时实例额外启用 terminal 工具链（本轮未做，避免改动非标准 profile）。
- 因此截断夹具用 **可见 user/message**（`session/send` 携带 135 KiB 文本）确定性地触发同一 bridge 截断路径，
  验证 `truncated:true` + `…[truncated]` + 结构保留；reducer 对 visible item 的 `item.truncated` 展示同样适用。
- **compaction 未覆盖**：上述历史矩阵没有主动压缩场景，compact 事件由 reducer 的 synthetic fixtures 覆盖。当前可用方法以 mobile/v2 协议与 bridge 源码为准；若需真实压缩 capture，应另行增加场景并记录实际执行结果。

## 实现要点（真实联调踩过的坑，断言含义）

- **真实 App = 一个设备身份配多台电脑**：R7 的两台 bridge 必须用同一个 `DeviceCrypto` 配对，
  否则 `switchHost` 会在 challenge 阶段 `auth/bad-proof（device-mismatch）`——这是真实产品语义，不是 bug。
- **ProtocolConnection.close() 的 closeInfo 是异步收敛的**（客户端 close 后等 socket/bye 收敛），
  断言 `closeInfo.source==='client'` 前要轮询等待（r1 已处理）；服务端主动 4001 时
  `source:'server'` 且 `wireError.code==='auth/binding-revoked'`（r6 断言）。
- **Gateway 会把仍 live 的 pending 重投给新连接/新 owner**（B4/J7）：桌面 owner 的 waterfall 必须按
  `agentId(sessionId)` + 观测起点过滤，否则会拿到上一个回合/上一个会话的 waterfall（r4 已处理）。
  这也意味着**失败的场景可能留下 live pending**，后续场景必须做 session 级隔离，不能依赖全局干净。
- **回合在审批未答时会暂停**：assistant chunk 可能在 approval/request 之前就已到达；断言"审批后仍有新
  assistant 帧"是错的（r7 已修正为观察整个 sink）。
- **session/send 的 requestId 必须是 8–128 URL-safe 字符**（bridge 校验）；e2e 的 `newRequestId`
  会把前缀清洗为 URL-safe。
- 带工具调用的一轮通常产生 **2 个 durable `assistant/message`**（工具调用消息 + 最终答复消息），
  S29 夹具按真实条数记录（reducer 对拍时会按 surfaceOp/seq 处理）。
- Node 传输层修复前，连接关闭后偶发 `read ECONNRESET` uncaughtException；protocol-dev 修复后
  完整矩阵 `result.json.processErrors=[]`（已在真实 bridge 验证，回归用例在 `apps/mobile/test/protocol.node-transport.test.mjs`）。

## 已知限制 / flake（不得当成 PASS）

- **真实 LLM 不确定性**：模型是否调用工具/发起审批可能波动；场景内置一次重试 prompt，仍失败则 FAIL。
- **P1 遗留 flake**：q1-* 提问结算在高负载下偶发 `closed-unconfirmed`（`docs/archive/reports/p1-bridge-report.md` §7）。
  本矩阵**不跑 q1 场景**；如手工跑，须如实标 flake。
- **R4 依赖真实审批**：机器繁忙时 LLM 首轮可能超时；用 `--llm-timeout` 放宽，超时即 FAIL（不伪造）。
- **Node 传输层的 late socket 错误已修复**（protocol-dev：socket error 常驻监听 + request 结束 destroy + 去 IP servername）：
  修复后完整矩阵 `processErrors=[]`；harness 仍保留 `process.on('uncaughtException')` 兜底并记录，未来若再现会明示。
- **R7 pending settle 的负载竞态（偶发）**：完整矩阵中曾出现一次「切回 host A 后答复 pending，12s 宽限内未等到
  durable settled → closed-unconfirmed」（与 P1 q1-* 同类负载竞态）。独立重跑与随后完整矩阵均 PASS；
  失败时如实 FAIL，不伪造成 PASS。高负载时请给 `--llm-timeout` 留足并重跑。
- **DSH_HOME 共享**：两个临时 dsh 实例共享本机 `DSH_HOME`（复用凭据/模型配置，同 P1 probe），因此 R7 **不**断言
  session/list 互相隔离；断言的是设备凭据、binding store、pending、assistant/event 路由的隔离。
- **会话列表污染**：同 P1 probe，会在本机用户会话列表创建测试会话（未做独立 DSH_HOME 隔离）。
- 当前管理 API 要求 loopback peer 加 admin token；JSON 请求使用 Bearer，页面使用带 token 的管理 URL。
