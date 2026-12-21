# Bot–Bridge–DSH A2A P7 真实环境验收清单

状态：已有一条本机 Bot–Bridge–DSH 只读 Timeline 在线成功记录，完整 R1–R10 仍未完成，当前实现还不能作为通用安全放行结论。本文把本地回环、真实通过、未执行、代码复核缺口和环境阻塞分开记录。合成结果不能替代任一真实环境证据。

## 使用规则

每项验收都必须保存原始命令、环境标识、版本、时间、日志摘要和结果。通过条件需要同时满足 Timeline 事实、执行证据、审批/提问证据、交付证据和授权状态。任何单项缺失都保持 `review-required` 或 `unknown`。

只读在线预检可从仓库根目录运行 `pnpm probe:a2a-real`。如需验证 Bot WebSocket 的 fail-closed 行为，设置 `A2A_BOT_WS=wss://bot.timonstack.cloud/bot/v1`。如需验证 Gateway origin 隔离，额外设置 `A2A_GATEWAY_WS=wss://www.timonstack.cloud/bot/v1`。该脚本不会读取私钥、签发 lease、创建 DSH session 或发送写请求。

| 编号 | 环境与目标 | 建议入口 | 通过条件 | 当前状态 |
| --- | --- | --- | --- | --- |
| R1 | Mac 安装版 DSH 宿主 | 安装目标 DSH 与当前 Bridge，记录版本和实际加载产物 | Bridge 读取 `timeline.stateOf(agent.session).view`，summary digest 稳定，审批/提问仍进入工作台 | 部分执行，本机 preflight 通过，生产装配已接入 authority，仍需新 lease 下重跑 summary |
| R2 | Windows 安装版 DSH 宿主 | 与 R1 相同，使用 Windows 工作区和会话 | 与 R1 相同，另核对工作区路径、重启和目录别名 | 未执行，缺 Windows 宿主 |
| R3 | Tailnet 直连 | 配置真实 MagicDNS、SPKI pin 和独立测试账号 | 只显示授权 host，原 task/attempt/session/request 读取成功，断线不重发写操作 | 未执行，缺 Tailnet 目标 |
| R4 | Tailnet relay | 使用现有 relay 模式和独立端口/数据目录 | relay 只转发已授权只读请求，撤权后观察停止，未知结果保持 unknown | 未执行，缺真实 relay 环境 |
| R5 | Gateway 授权与撤权 | 使用生产副本或隔离部署的 Gateway SQLite | 账号、Bot、node、host grant、grant epoch、policy revision 一致，撤权后 Timeline read fail-closed | 本机 lease/authority 通过，主动撤权未执行 |
| R6 | 签名 APK | 使用正式签名配置构建、校验并安装 APK | 版本、签名、capability 降级、任务中心、工作台跳转和通知在真机可用 | 未执行，当前仅 Android JS export |
| R7 | Android 真机 | 安装 R6 APK，使用真实账号和设备登记 | Timeline 摘要、阻塞、新鲜度、人工介入、审批/提问跳转和断线恢复符合本地模型 | 未执行，缺真机和账号 |
| R8 | 端到端成功 | R1/R2 + R3/R5 + R7 | Timeline、执行、测试、审批和交付证据齐全后才显示 completed | 未执行 |
| R9 | 阻塞/审批/提问 | 使用真实宿主制造 pending/blocked/question | Bot 只提醒和跳转，不能代答，用户处理后仍沿原 task 坐标观察 | 未执行 |
| R10 | 断线/重启/撤权 | 在 R8/R9 中断开 Bridge、Runtime 或 Gateway | 恢复只查原坐标，未知结果不自动重发，撤权清除观察授权 | lease 到期断线通过，主动撤权未执行 |

## 当前本地证据

- Protocol build、typecheck、Timeline schema tests 已通过。
- Bridge build、typecheck、Bridge tests 已通过。
- Runtime build、typecheck、observer/recovery/watch tests 已通过。
- App typecheck、Timeline card tests、Android JS export 已通过。`pnpm test:app` 当前为 1946 通过、1 跳过，未失败。
- Gateway build、typecheck、capability projection test 已通过。
- 合成闭环测试 [a2a-loopback.test.mjs](../../packages/bot-runtime/test/a2a-loopback.test.mjs) 已通过。
- `pnpm docs:check` 和 `git diff --check` 已通过。
- `pnpm test:docs` 已通过 3/3。
- `pnpm test:deploy` 已通过 59 项，Caddy 真实 TLS 用例因当前 PATH 没有 Caddy 2 而跳过 1 项。
- `pnpm release:check` 已通过，Bridge/App/Gateway 发布元数据一致。

## 已执行的真实只读检查

本轮使用当前机器上运行的真实 Gateway 配置和 Bot Runtime，不使用 fixture Gateway。

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| Bridge 真实平台预检 | 通过 | `pnpm preflight:bridge`，真实 origin 为 `https://www.timonstack.cloud`，DSH `0.3.0-rc.4`、Cordis `4.2.1`、session persistence 和历史目录检查通过 |
| Gateway trust health | 通过 | `GET https://www.timonstack.cloud/healthz/trust` 返回 HTTP 200，`status: green` |
| Gateway trust keys | 通过 | `GET https://www.timonstack.cloud/api/v1/trust/keys` 返回 HTTP 200，issuer 为 `platform_4spjQBTmxT8VthzsdJigYA` |
| Bot Runtime local health | 通过 | `GET http://127.0.0.1:8788/healthz` 返回 HTTP 200，nodeId 为 `bn_8d9e1e90e3c01cad00a71629cc1d087a`，protocol 为 `bot/v1` |
| Bot public metadata route | 通过 | `GET https://bot.timonstack.cloud/oauth/mcp/client-metadata.json` 返回 HTTP 200 |
| Bot handshake fail-closed | 通过 | 对 `wss://bot.timonstack.cloud/bot/v1` 发送空对象，真实 Bot 返回 `protocol/bad-frame`，未建立未授权会话 |
| Gateway Bot path isolation | 通过 | 对 `wss://www.timonstack.cloud/bot/v1` 的 WebSocket upgrade 返回 HTTP 404，Gateway origin 未暴露 Bot 业务通道 |

可重复探针 `A2A_BOT_WS=wss://bot.timonstack.cloud/bot/v1 A2A_GATEWAY_WS=wss://www.timonstack.cloud/bot/v1 pnpm probe:a2a-real` 已再次取得 Gateway trust/keys、Bot metadata/health、Bot fail-closed handshake 和 Gateway WebSocket 404 隔离证据。真实 Bridge preflight 当前 catalogRevision=370，`/admin/debug` 为 `reason=ok` 且 `/mobile/v3` authorized and serving。探针和 preflight 均不读取私钥、不签发 lease、不创建 session。

本轮也探测了当前 DSH Web 的未认证 HTTP 入口。`/` 和 `/api/sessions` 返回 HTTP 401，不能在没有登录授权的情况下取得 session inventory。尝试读取浏览器现有页面时，Computer Use 的 Chrome 访问审批超时，未重试，也没有通过 UI 创建或修改会话。

用户随后明确授权创建隔离临时 DSH profile。`a2a-temp` 从 shipped `web` 模板初始化并在随机本地端口启动，没有修改现有 `web` profile。为该 profile 挂载官方已安装的 `@deepseek-ai/dsh-timeline` bundle 后，通过 DSH Web RPC 创建了真实 workspace 和 session，并运行了只读 Timeline 工具流程。取得的坐标如下：

- workspaceId `ee576811-43bb-4f8c-b701-0de0438bf465`
- sessionId `session-01974f1b-2b0f-4d0f-99eb-22b0debdc206`
- treeId `tree-a85b814aae638dd2`
- taskId `read-only-timeline-probe`
- task 状态 `active`
- attemptId 未返回

`session/projections` 返回的真实 Timeline projection 也包含上述 tree/task、`activeTreeId`、`done=[0,1]`、`timeShare=1` 和 `asOfSeq`。这证明临时 DSH 能提供真实 Timeline 坐标。Bot Runtime 仍然缺少可安全复用的 authenticated Bot session、signed `bot-dsh-lease` 和 host endpoint，因此本轮没有把临时 DSH 直接当成 Bridge Timeline RPC 已通过。

用户随后授权直接更新本机 Bot Runtime。由于 Docker 构建容器无法访问 npm registry，采用离线叠加方式复用现有 `cetus-bot-runtime:local` 依赖层，只替换当前工作树构建出的 `packages/mobile-protocol/lib` 和 `packages/bot-runtime/lib`。旧容器保留为 `cetus-bot-runtime-pre-a2a-20261220212313` 并停止，新容器使用镜像 digest `sha256:ae1095332e447fdb9ba3af56252280610218b27936615533af16648cbbb246e2`，健康检查返回 Bot node `bn_8d9e1e90e3c01cad00a71629cc1d087a`。

真实只读 Bot–Bridge 验收结果如下：

- Gateway 正常签发 `bot-dsh-lease`
- `/mobile/bot-v1` 完成 `platform/bot-challenge` 和 `platform/bot-accepted`
- accepted frame 明确包含 `timeline: bot/v1/dsh-timeline-read`
- 发送真实 `session/timeline/summary` 请求时，Bridge 返回 `permission/denied`，消息为 `current authority does not allow this action`
- 没有创建、修改或重发任何 DSH 任务

因此新 Bot 代码、signed lease、Bridge capability negotiation 已有真实证据，Timeline summary 仍未通过当前 Bridge authority 的最终授权门禁。聚焦回归 16 项全部通过。全量 Bot Runtime 测试仍有 5 项环境相关失败，原因是宿主缺少 Playwright Chromium，另有 1 项浏览器 E2E 超时。

后续定位发现拒绝来自 Bridge 绑定校验的实现错误，不是 Gateway authority 真的拒绝了该 lease。`DshTimelineBinding` 的协议字段只包含 `sessionId`、`treeId` 和工作区/主体绑定字段，`taskId` 与 `attemptId` 位于请求顶层。Bridge 原实现错误地读取 `binding.taskId` 和 `binding.attemptId`，导致所有带完整 binding 的真实 summary 都被拒绝。现已删除这两个错误比较，并新增回归测试验证顶层 `attemptId` 的请求可以通过绑定校验。`pnpm typecheck:bridge` 通过，Bridge 全量测试为 1341 passed、0 failed、7 skipped。当前运行中的 DSH Web 进程尚未重启，因此真实在线 summary 需要在重启 Bridge plugin 后再复测。

真实 Bridge authority 文件还显示一个当前有效的 Bot host grant，节点为 `bn_8d9e1e90e3c01cad00a71629cc1d087a`，host 为 `h_6a14fc66e6dd3ea4fbbf7b934cc9b4eb`，策略状态为 enabled/approved。当前会话没有可安全复用的 Bot Runtime session、workspace、thread、tree 和 signed lease，因此没有伪造 Timeline RPC 请求。这个 grant 证据只能证明控制面授权存在，不能替代一次真实 Timeline read。

本轮又核对了本地真实 Bot Runtime 的配置目录。只发现健康入口和节点公开身份，没有找到可安全读取的 node private key、运行中的目标 DSH workspace/session 坐标或可复用 lease。为避免绕过正常 Gateway challenge/签名流程，没有直接拼装 lease 或调用宿主 Timeline。

这些检查证明真实 Gateway 与 Bot Runtime 当前在线且信任入口可读。下方新增的本机在线证据已经覆盖真实 DSH host lease、Timeline summary 和 lease 到期断线。审批/提问、主动撤权和 Android 真机验收仍未完成，R1–R10 不能整体结算为完成。

## 当前代码复核的残余缺口

- `bot/v1/dsh-timeline-read` 已进入 offer/accepted 和 HTTP capability header。Bridge handler 现在显式要求当前 connection 带有 `timelineScope`，并重新计算 lease、auth epoch、Bot/space/thread、host grant 和 Gateway policy 的 scope digest。observe 与 timeline 仍独立协商。
- Bridge 现在复核 account、node、host、grantEpoch、policyRevision 和 workspace owner。`botId`、`spaceId`、`threadId`、`bindingRevision` 只有在可信 `timelineBindingVerifier` 注入时放行。workspace registry 缺失、owner 不明确或 verifier 未装配均 fail-closed。
- Runtime observer 只接受已登记的 `session/timeline/summary` projection 坐标，并严格核对 task、attempt、sourceRef、session、tree。生产装配现在默认使用 BotLedger 的持久化 projection registry，未登记坐标仍会拒绝。

历史本机在线记录可以证明当时配置下的一条成功样本和 lease 到期断线行为，不能证明当前代码已在真实部署重跑，也不能证明 R1–R10 全部完成。当前 `session/timeline/summary` 的通用真实通过状态保持 `review-required`。

## 2026-12-21 本机 Bot–Bridge–DSH 在线验收

用户授权更新本机 Bot Runtime，并在每次 Bridge 代码变更后手动重启 DSH Web。最终在线请求使用 Gateway 正常签发的短期 `bot-dsh-lease`，通过 `/mobile/bot-v1` 完成 challenge/accepted 和 Timeline capability 协商。

真实 `session/timeline/summary` 返回 `ok: true`，关键值如下：

```text
sessionId=session-0f2d14e1-a5b8-4f49-b1b6-1a88b429ca28
treeId=tree-838ce81565e53cf7
taskId=p7
attemptId=attempt-a2a-live-1
status=blocked
completedUnits=13
totalUnits=14
weightedProgress=9333
blockedItems=["p7"]
freshness=fresh
truncated=false
snapshotDigest=68423cc04bd437bf80872f70bac27d4c06c48781b0c5eba33f34d8ff929da74f
```

同一条真实连接在 lease 有效期结束后自动关闭，观察到：

```text
close code=4001 reason=auth/expired
```

本轮没有创建、修改或重发 DSH 任务。在线验收过程中修复了 Bridge 的三处适配问题：请求顶层的 `taskId`/`attemptId` 被错误当成 binding 字段比较，内部 session list 记录没有 `workspaceId` 却被拿来做 workspace 比较，以及 digest 直接处理 DSH 内部对象导致 `Invalid platform data`。最终 workspace 校验在可用的 `workspaceRegistry` 中按 session owner 复核，digest 使用归一化后的公开 Timeline 投影。

## 2026-12-21 重启后本机验收复核

用户已重启本机 DSH。重启后的证据如下：

- `pnpm preflight:bridge` 通过，实际加载 DSH `0.3.0-rc.4`、Cordis `4.2.1`，session history root 为 `/Users/chan/.dsh/sessions`，528 个 session 目录扫描通过。
- 本机 `dsh web` 进程正在运行，Bot Runtime `GET http://127.0.0.1:8788/healthz` 返回 `ok: true`，nodeId 为 `bn_8d9e1e90e3c01cad00a71629cc1d087a`，protocol 为 `bot/v1`。
- 只读 A2A 探针再次取得 Gateway trust/keys、Bot metadata、Bot health、空帧 fail-closed handshake 和 Gateway Bot path 404 隔离证据。
- 发现本机 Bot Runtime 由 Colima 容器 `cetus-bot-runtime:local` 提供，旧容器创建于 `2026-12-20T13:28:12Z`，没有挂载当前工作树。已用旧镜像做离线 lib 叠加，生成镜像 `sha256:553959d63f973011f943ad4b72cd0363dd4b8f3c941ae4e0b995c070b1324ed0`，替换 `mobile-protocol/lib` 与 `bot-runtime/lib` 后重建容器。容器内三个关键产物与当前工作树摘要一致，健康检查通过。
- 本轮仍未执行真实 `session/timeline/summary`。当前没有可在不绕过认证的情况下复用的已登记 task/attempt projection 坐标。Chrome 页面访问审批超时，未重试，也没有通过 UI 伪造或创建坐标。

因此，重启证明新装配可加载且基础信任链在线，但不能单独证明真实 Timeline summary 已通过。下一步需要在已认证 Bot session 中登记真实 projection，再执行 summary、撤权和重启恢复三步验收。

## 2026-12-21 Gateway 登录与最终闭环阻塞

用户授权使用现有 Gateway 管理账号后，已通过 `https://www.timonstack.cloud/login` 建立管理会话并核对：

- 当前 Bot 节点 `bn_8d9e1e90e3c01cad00a71629cc1d087a` 为 `enabled/approved/online`，`dshDispatch` 能力开启，`appliedRevision=94`。
- 当前账号 `admin` 为 active admin，现有 Bot 节点分配两个账号。
- 本机 Mac host `h_6a14fc66e6dd3ea4fbbf7b934cc9b4eb` 为 `enabled/approved`，模式为 `exclusive`，owner 为当前 admin 账号。
- Gateway 现有两个 admin 账号的 phone registration 均为 `enabled/approved`。这些 registration 的设备私钥不在当前工作环境中。
- 使用临时生成的 App Ed25519 key 可以完成 Gateway `app-login`，但访问 `/api/v1/app/bots` 和 `/api/v1/app/bot-dsh/hosts` 时返回 `request/invalid`，因为该临时设备没有现有 phone registration 和 host grant。未创建额外设备、未修改现有 policy、未伪造 lease。

因此最终阻塞不是 Gateway 管理授权，也不是 Bot 节点重建。要完成真实 summary，必须在当前环境提供一个已批准 phone registration 对应的设备私钥，或让已认证的现有 App/Bot 客户端在页面中执行一次真实 session。随后才能使用真实 task/attempt/session/tree binding 登记 projection，再执行 summary、撤权和重启恢复。

## 2026-12-21 Mobile 在线消息后的复核

用户随后让 Mobile 上线并向当前 Bot 发送消息。该动作已在本机 Bot Runtime ledger 产生新的真实记录：

```text
taskId=task_fcd2324ad4c9beae2ba28635d41d085e
sessionId=s_b4e0645d4fbebc5efe5312f933154e79
accountId=acc_zBbDibuzU6FcOhLyIgvUCg
botId=personal_td0JZw-o2tDGeMgTo0gAkw
hostId=h_6c9f1bad466d6d2bb89b5ab1214dd00b
```

Bot Runtime health 仍为 `ok: true`，thread 的消息数已增加，任务 bind/message command 记录已写入。这个真实消息证明现有 Mobile/Bot session 已经能产生 task 和 DSH session。

复核结果仍显示：

- Mobile 页面没有 host 选择器，用户只能选择 Bot。host 由 Bot 的 DSH grant 和 Gateway 目标目录决定。
- Mobile 对「肉包」的只读回复明确显示 `Mac mini（DSH Host）` 为离线，因此没有创建任务。
- 本机 Bridge 进程仍在运行，admin health 返回 200，hostId 为 `h_6a14fc66e6dd3ea4fbbf7b934cc9b4eb`，3780 WebSocket 端口可从 Bot 容器建立连接。
- Gateway host 记录仍为 `enabled/approved`，这表示管理策略有效，不等于 Bot 的 DSH 探测已经在线。
- `bot_dsh_timeline_projections` 行数为 0。
- task records 没有独立 `attemptId`。
- task bind/message 记录没有可供 Runtime authority 使用的 `treeId`。
- 当前不能把 taskId、commandId、requestId 或 turnId 冒充 attemptId，也不能把当前 Harness treeId 冒充 DSH host treeId。

因此设备私钥阻塞已经由真实 Mobile 消息部分解除，最终代码阻塞收敛为真实 task/attempt/tree projection 尚未接线。必须在 task bind 成功后由生产流程产生独立 attempt、读取并确认 DSH tree 坐标，再原子登记 projection，才能执行当前代码要求的 summary、撤权和重启恢复验收。

## Mac Host probe 超时修复

复核 Bot Runtime 的 `list_hosts` 后确认，完整 host probe 依次包含 Gateway lease 请求、TLS/SPKI 校验和 Bot DSH signed challenge。原先批次 deadline 为 `2500ms`，小于 lease HTTP transport 的 `4000ms` timeout，健康 host 可能在完成握手前被误报为 offline。

本轮已将 `PROBE_MS` 和单次 setup budget 调整为 `15000ms`，仍保留 lease、TLS pin、Bot proof、Bridge admission 和 policy fence。新增回归测试使用 `3000ms` lease 延迟，确认 probe 返回 `online=true`。聚焦测试 `14/14` 通过，Bot Runtime build/typecheck 通过。

新 lib 已装入 `cetus-bot-runtime:probe-timeout` 镜像并重启容器。容器 healthcheck 返回 `ok: true`。这修复了代码级误报，但仍需通过 Mobile 重新触发一次 host directory 查询，才能获得当前 Gateway endpoint/pin 与完整握手的现场证据。

## 2026-12-21 Mobile 模型目录与容器映射复核

Mobile 截图显示 Bot 只提供 `gpt-6.2-astra`。本机 Magpie `/v1/models` 实际返回 `codex/gpt-6.3-astra`，但 Bot 配置的 `models` allowlist 原来只列出 `magpie/codex/gpt-6.2-sol` 和 `magpie/codex/gpt-6.2-astra`。已在 `/Volumes/EXT-1TB/docker/bot-runtime/config/bots.json` 增加 `magpie/codex/gpt-6.3-astra`，并确认 Magpie 返回 `200`。

重建 Bot Runtime 时发现原容器的 `host.docker.internal:host-gateway` 映射没有被复现，导致日志出现 `model-discovery:magpie fetch failed`。已恢复该映射并重启 `cetus-bot-runtime:probe-timeout`。容器内 DNS 解析到 `192.168.5.2`，从容器访问 Magpie `/v1/models` 返回 `200`，其中包含 `codex/gpt-6.3-astra`。

这次模型目录修复与 Mac DSH host probe 修复分开验证。Mobile 需要重新打开 Bot 会话或发送一条消息，让它重新读取模型目录和 host directory。当前仍不能把 Mobile 之前缓存的 offline 文本当作重启后的新 probe 结果。

## 当前环境阻塞

- 当前没有可用的真实 Tailnet 测试目标。
- 本机 Mac DSH `0.3.0-rc.4` 已通过 `pnpm preflight:bridge`，Windows 安装版 DSH 仍缺失。
- 当前没有正式签名 APK 和 Android 真机证据。
- 完整 `pnpm verify` 中的 Gateway Chromium 用例需要 Playwright headless shell。
- APK signing 用例需要 Android `apksigner`。

## 结算规则

在 R1–R10 证据齐全前，不得把第一期汇报为真实环境完成。P7 的状态只能是 `passed`、`not-run` 或 `blocked`，不能把本地回环标记为真实通过。

## 2026-12-20 本地复核结果

本次复核不使用 Orca，也没有创建 worker 或独立 worktree。检查直接在当前工作区执行，保留已有用户改动。

| 检查 | 结果 | 说明 |
| --- | --- | --- |
| `pnpm --filter @dsh-mobile/protocol build` | 通过 | 共享协议成功构建，Timeline digest 保持 Hermes 可移植 |
| `pnpm test:protocol` | 通过 | 342 项通过，0 失败 |
| Bridge build/typecheck/tests | 通过 | 1342 项通过，7 项跳过 |
| Bot Runtime build/typecheck | 通过 | TypeScript 检查成功 |
| App typecheck/Timeline tests | 通过 | 类型检查成功，Timeline 聚焦测试 3 项通过 |
| Android JS export | 未在本轮重跑 | 仅证明 JS bundle 可导出，不代表 APK 或真机 |
| A2A 聚焦测试 | 通过 | 20 项通过，覆盖 capability、binding、observer、loopback、App、Gateway helper |
| `pnpm docs:check` | 通过 | 74 个 Markdown、2499 个本地链接、0 错误 |
| `git diff --check` | 通过 | 无空白差异错误 |
| `pnpm test:docs` | 通过 | 3 项通过 |
| `pnpm test:deploy` | 通过 | 59 项通过，Caddy 1 项跳过 |
| `pnpm release:check` | 通过 | 三个产品版本和构建顺序一致 |
| `pnpm verify` | 未全绿 | Gateway Chromium 缺失导致 5 项失败，未继续到完整后续链路 |

完整 Gateway 测试失败的原因是缺少 Playwright Chromium headless shell。Bot Runtime 完整测试还包含依赖同一浏览器的 egress/browser 测试，并有一个传输 E2E 超时。这些是环境阻塞，不能记为 A2A 新增聚焦测试失败，也不能记为完整仓库通过。

## 当前仍未覆盖的验收范围

以下范围仍没有真实证据，因此完整闭环仍保持 `review-required`：

1. Android 真机、正式签名 APK 和手机工作台跳转。
2. 人在环审批、提问、冲突解决和用户处理后的原 task 坐标恢复。
3. 主动撤权、Gateway policy 变化和 Bridge 重启后的 fail-closed 观察停止。
4. Windows 安装版 DSH、Tailnet relay 和独立生产隔离部署。

历史本机只读 Timeline RPC 样本仍保留为证据，但代码门禁更新后需要重新执行真实 summary、撤权和重启验收。P7 仍不能代表 R1–R10 全部完成。
