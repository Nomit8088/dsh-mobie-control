# P2 独立验收复核（2026-10-19）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

## 结论与基线

**当前 P2 不建议正式验收。** Android LAN MVP 的主要结构已实现，已有自动化基线可以运行，但发现安全授权、主机隔离、订阅/重连与待审批对账方面的具体缺陷；原设计要求的真机验收也未完成。可记录为“实现初步完成，待整改与真机验收”。

- 代码基线：HEAD 0e32734；P2 实现提交 f2a9842。初始工作区无未提交变更。
- 环境：Windows、Node v24.14.1、pnpm 11.7.0、DSH 0.2.1-rc.2。昨晚报告用 Node v24.18.0，路径和设备证据不在当前工作区。
- 范围：只读业务源码审查、三路独立审查、现有测试复跑、内存定向复现；不实施产品修复。
- 本轮未运行 Android APK、模拟器、相机、真机 Wi-Fi/Doze、release/R8；当前没有 Android SDK/JDK 或昨晚 APK/原始设备日志。
- 知识库未找到本项目记录，当前实现事实以仓库代码为准。

原验收门仍然有效：[设计 §5.4](../design/native-mobile-remote-design.md#L647) 要求 R1–R5/R7 真机通过、R6 LAN 通过；[阶段完成标志](../design/native-mobile-remote-design.md#L706) 要求真机完整操作链、两电脑 LAN 切换和视觉走查。[昨晚报告](p2-report.md#L28) 已明确真机和 release 未验证，不能用模拟器或 Node 协议测试替代该验收门。

## 项目结构与实现判断

- [协议包](../../../packages/mobile-protocol/src/index.ts)：mobile/v1 帧、方法、签名上下文、证书与二维码。
- [Host bridge](../../../packages/dsh-mobile-bridge/src/index.ts)：DSH 插件，适配 sessionController，持久事件/assistant 流与官方 owner 审批通道，提供 LAN TLS/配对/吊销。
- [移动端装配](../../../apps/mobile/src/bootstrap.ts)：原生网络与身份、安全存储、协议客户端、聊天 reducer 和 UI store 的实际接线。
- [AppClient](../../../apps/mobile/src/protocol/app-client.ts)、[connection](../../../apps/mobile/src/protocol/connection.ts)：连接、握手、RPC、订阅与恢复。
- [聊天 reducer](../../../apps/mobile/src/chat/reducer.ts)、[界面 store](../../../apps/mobile/src/store/store.ts)：展示与界面状态。
- [Android 原生模块](../../../apps/mobile/modules/dsh-mobile-native/index.ts)：独立 OkHttp/SPKI pin 与原生 Ed25519 签名；软件 seed 由 Keystore AES-GCM 包装，不能称为硬件 Ed25519。

这些主链路已经落地。Gateway/推送属于 P3，不作为本次缺功能问题。

## 本轮检查结果

| 检查 | 本轮结果 | 边界 |
|---|---|---|
| frozen-lockfile 安装 | 通过 | 未变更依赖声明或 lockfile |
| 根类型检查与 mobile 类型检查 | 均通过 | pnpm typecheck / pnpm typecheck:mobile |
| bridge + mobile 现有单测 | 173 通过、0 失败、1 跳过，exit 0 | 单进程模式，使用下述 Windows 路径兼容；真实夹具缺失时跳过 |
| reducer 夹具对拍 | 8/8 通过，exit 0 | 6 合成 + 本轮重新捕获的 r1/s29 两个真实夹具；昨晚 mid-attempt/truncated 两个真实夹具本轮未补录 |
| Node TLS pin 参考实验 | 9/9 通过，exit 0 | 不是 Android 原生/重定向测试 |
| 新增内存 UI 定向复现 | 4/4 问题确认，exit 0 | 真实 store/selftest + 内存客户端，发送方法主动阻断，无真实主机操作 |
| 新增协议定向复现 | 2/2 问题确认，exit 0 | 真实 connection/reducer + 仓库 FakeTransport；订阅首帧丢弃、工具跨页重复 |
| 真实 DSH + bridge + App 协议客户端 | 10/10 通过，exit 0；processErrors=[] | smoke/basic/r2/r1/r3/r4/r5/r6/r7/s29；Node 传输，不是 Android UI |
| Android 真机/模拟器与 release | 未执行 | 工具链/设备/历史产物均不在当前工作区 |

10/10 的覆盖边界：现有 [R1 场景](../../../tools/mobile-e2e/scenarios/30-r1.mjs#L65) 使用 ProtocolConnection 手动 close/connect/subscribe，并未跑 AppClient.runRecovery 与正式 UI store 的恢复交接；[R2 场景](../../../tools/mobile-e2e/scenarios/20-r2.mjs#L35) 验证并发 requestId 幂等/冲突，没有模拟仅发送响应丢失。故这些 PASS 与上述定向缺陷同时成立，不能据此勾选所有产品验收项。

Windows 环境问题已单独定位：默认 fs.realpathSync 对 pnpm 的 Global 前缀 junction 返回别名路径，原生 realpathSync.native 返回真实目标。前者导致 workspace TypeScript 被当作 node_modules 内源码拒绝剥离，也导致 selfsigned 找不到间接依赖。仅在本轮测试进程用 .tmp 兼容文件（历史本地证据：`.tmp/p2-acceptance/native-realpath.cjs`，未随仓库保存） 调整路径解析，不修改应用源码或依赖内容。Node 默认测试子进程还被沙箱 spawn EPERM 拒绝，单测用 --test-isolation=none；真实进程测试按原命令扩大权限运行。

可重放命令（仓库根目录）：

```powershell
pnpm typecheck
pnpm typecheck:mobile
node --require ./.tmp/p2-acceptance/native-realpath.cjs --test --test-isolation=none packages/dsh-mobile-bridge/test/*.test.mjs apps/mobile/test/*.test.mjs
node --require ./.tmp/p2-acceptance/native-realpath.cjs .tmp/p2-acceptance/reproduce-ui.mjs
node --require ./.tmp/p2-acceptance/native-realpath.cjs .tmp/p2-acceptance/reproduce-protocol.mjs
```

本轮 UI 复现脚本（历史本地证据：`.tmp/p2-acceptance/reproduce-ui.mjs`，未随仓库保存）、UI 结果（历史本地证据：`.tmp/p2-acceptance/ui-reproductions.json`，未随仓库保存）、协议复现脚本（历史本地证据：`.tmp/p2-acceptance/reproduce-protocol.mjs`，未随仓库保存）、TLS 实验结果（历史本地证据：`.tmp/p2-acceptance/pin-lab-report.json`，未随仓库保存） 保存在本地临时目录，未纳入 git；本文件保留不依赖临时目录的触发步骤与源码位置。

## 优先整改项

### A1 高：公开自检深链可使用现有绑定发送外部指定文本

证据：[App 入口](../../../apps/mobile/App.tsx#L135)、[深链解析](../../../apps/mobile/src/selftest.ts#L138)、[使用既有绑定](../../../apps/mobile/src/selftest.ts#L240)、[新建会话](../../../apps/mobile/src/selftest.ts#L309)、[发送](../../../apps/mobile/src/selftest.ts#L468)。

触发：App 已配对且主机可达，第三方 App 发出 VIEW intent 或用户打开 dshmobile://selftest?marker=外部文本。入口没有开发构建限制、可信来源校验或本地确认，选择现有绑定后自动创建会话并发送；cfg 中传入有效 pairUri 还可以绕过正常配对页的指纹确认。createSession 失败时会复用既有会话。

真实 selftest + 内存依赖定向运行已观察到含外部标记的 sendMessage，未传 pairUri。本轮主动阻断实际发送；未宣称已在 Android 上触发 intent，或能绕过 Host 审批直接执行任意 shell。

整改：验收入口限定开发构建；产品深链只导航，在本地明确授权后才能配对、切换和发送，并校验 cfg/marker。

### A2 高：新增配对 B 绕过主机切换清理，保留 A 的聊天与 pending

证据：[confirmPairing](../../../apps/mobile/src/store/store.ts#L850) 与已有的 [清理函数](../../../apps/mobile/src/store/store.ts#L319)。

触发：A 已连接，有聊天及待审批卡 → 返回电脑页，扫码并确认 B → 查看待处理中心。confirmPairing 直接设置 currentHostId=B 并 connectHost(B)，未复用 selectHost 的 transient 清理。

本轮复现：currentHost=B、activeSession=s_A、pendingIds=[p_A]。最直接的正常 UI 影响是 A 的卡出现在 B 上下文；B 没有新 pending 推送时也不会顺带触发对账。

整改：所有主机变更统一清理 reducer/订阅、pending、发送尝试与列表；异步返回以 host/generation 隔离。

### A3 高：订阅响应后紧跟的首个增量会被丢弃

证据：[等待 RPC 后才注册订阅](../../../apps/mobile/src/protocol/connection.ts#L1397)、[未知订阅直接丢帧](../../../apps/mobile/src/protocol/connection.ts#L1142)。

触发：服务器合法地连续发送 subscribe 响应、event(seq=cursor+1)，第二帧在 subscribe 的 await continuation 安装 subs 前被处理。首帧被当作 unknown subscription 丢弃；随后 seq=cursor+2 引发错误 gap/resync。现有测试均在 await subscribe 完成后才发事件，未覆盖这一边界。

整改：在响应分发边界建立订阅/缓冲首批事件，保证 snapshot 交付与 live 激活连续且有序。设备/真实网络上的触发频率没有量化，不能由普通场景 PASS 排除该竞态。

### A4 高：恢复快照延迟应用会覆盖期间收到的有效增量

证据：[恢复 subscribe 后缓存 snapshot](../../../apps/mobile/src/protocol/app-client.ts#L710)、[随后等待 session/list](../../../apps/mobile/src/protocol/app-client.ts#L727)、[直接转发增量](../../../apps/mobile/src/protocol/app-client.ts#L604)、[最终把旧快照交给 store](../../../apps/mobile/src/protocol/app-client.ts#L889)。

独立审查定向复现：恢复 snapshot cursor=0 后阻塞 session/list，注入 event seq=1，onEvent 已收到；恢复完成后 openSession 返回 cursor=0 的旧快照，store 重建覆盖之前的有效事件。assistant 帧有同类窗口。属于 R1 的不丢消息要求缺口。

整改：先安装恢复快照再放行 live，或将恢复期间的 event/assistant 缓冲并在快照后按序回放；避免把等待列表查询与聊天恢复耦合。

### A5 高：离线完成的 pending 不失效，重启后的 revision 又不能换代

证据：[恢复仅调用 applyPendingList](../../../apps/mobile/src/protocol/app-client.ts#L696)、[只增加列表内条目、不处理缺失项](../../../apps/mobile/src/protocol/app-client.ts#L741)、[UI ready 处理](../../../apps/mobile/src/store/store.ts#L418)。

独立审查真实 AppClient+store 内存复现：断线前 old 卡为 pending/revision5；桌面离线期间处理后，恢复 pending/list 返回 revision6/items=[]；UI 卡仍 pending/answerable=true，storeRevision=5，clientRevision=6。界面只有收到新的 approval/question 推送才顺带 refreshPending，空列表没有触发对账。

另一独立复现：Host 重启后 revision50→1 被当作旧列表丢弃，新的待批项不被恢复分发。pending revision 缺少 hostBootId 作用域。两者分别影响 R3/R4、R5。

整改：权威 pending/list 的新增、消失和换代必须进入 UI 的一次完整对账；先按 boot/generation 重置旧 revision/句柄，不能伪造 settled 结果。

### A6 高：旧连接尝试的失败会污染新 host 的重连状态

证据：[beginConnect 成功分支有 token 检查，catch/finally 没有](../../../apps/mobile/src/protocol/app-client.ts#L433)、[错误处理](../../../apps/mobile/src/protocol/app-client.ts#L468)。

独立审查复现：A 握手未结束时切换 B，A 的迟到 catch 仍执行 handleConnectFailure 并把 stopped 设为 true；B 随后虽 ready，断开后却变 offline 且不再重连。旧连接的 onClose 有隔离，connect promise 的失败路径没有同等隔离。

整改：成功、失败、finally 与恢复的每个异步阶段均检查当前连接 token；旧尝试不得更新新连接的全局控制标志。

## 其余应在验收前处理的问题

以下“定向复现”均指真实业务函数配内存依赖，不等于设备实测。

| ID / 严重性 | 触发与影响 | 证据 / 验证程度 |
|---|---|---|
| A7 中：设置自检越过发送选择 | includeSend=false 仍进入默认 basic 验收，新建会话、发送并最终断连 | [设置](../../../apps/mobile/src/screens/SettingsScreen.tsx#L49)、[无条件高级自检](../../../apps/mobile/src/store/store.ts#L1310)、[真实装配](../../../apps/mobile/src/bootstrap.ts#L110)；本轮定向确认 sendAttempts=1 |
| A8 中：审批/提问瞬时失败后不能重试 | 一次网络超时令卡变 failed；即使 pending/list 仍 answerable=true，刷新也不会恢复按钮，默认 active 筛选还隐藏该卡 | [答复入口](../../../apps/mobile/src/store/store.ts#L1055)、[合并跳过 failed](../../../apps/mobile/src/store/logic.ts#L774)、[提问同类](../../../apps/mobile/src/store/logic.ts#L809)；独立定向复现 |
| A9 中：仅 RPC 响应丢失时发送不能及时恢复 | WS 仍 ready 时 session/send 超时只进 outbox，flush 仅恢复时触发，Promise 等到队列超时或下一次重连；R2 现有用例只验证服务端幂等 | [sendMessage](../../../apps/mobile/src/protocol/app-client.ts#L964)、[恢复 flush](../../../apps/mobile/src/protocol/app-client.ts#L732)；独立定向缩短 RPC deadline 后确认 ready/请求1/队列1/Promise未决 |
| A10 中：工具执行时可能没有停止入口 | 有 running 工具卡但无 assistant 临时流，唯一停止按钮随 streaming 行消失 | [ChatScreen](../../../apps/mobile/src/screens/ChatScreen.tsx#L194)；真实 reducer 状态与静态 UI 条件确认，未设备点击 |
| A11 中：安全存储更新先毁旧值 | 超过1800字节的分块绑定更新先删旧chunks；新值中途写失败会丢旧绑定 | [writeValue](../../../apps/mobile/src/storage/secure-store.ts#L116)；独立 mock 写入失败后 get=null |
| A12 中：删除失败假成功与分块残留 | 底层删除异常被吞，索引仍移除；正常删除大值也遗留chunks，UI还显示已忘记 | [safeDelete](../../../apps/mobile/src/storage/secure-store.ts#L80)、[delete](../../../apps/mobile/src/storage/secure-store.ts#L173)、[UI](../../../apps/mobile/src/store/store.ts#L713)；独立 mock get仍有值而keys为空；残留仍加密，不宣称明文泄露 |
| A13 中：初始化重试保留旧错误壳 | 初次存储失败后恢复，再 init 成功仍带 bootError，导航继续错误页 | [init](../../../apps/mobile/src/store/store.ts#L568)、[错误壳](../../../apps/mobile/src/screens/AppNavigator.tsx#L50)；本轮定向 ready 但 bootError 仍在 |
| A14 中：工具跨页重复/永远执行中 | 结果在当前页、call在上一页；加载旧页后生成同callId的done占位和running卡 | [call](../../../apps/mobile/src/chat/reducer.ts#L773)、[孤立结果](../../../apps/mobile/src/chat/reducer.ts#L818)；独立定向复现，建议按callId合并占位 |
| A15 中：审批正文进入 App 日志 | showToast 展示完整 reason/displayReason 后无条件 console.log，可能记录命令/路径/业务内容 | [审批toast](../../../apps/mobile/src/store/store.ts#L483)、[日志](../../../apps/mobile/src/store/store.ts#L624)；独立注入标记并在stdout观察到 |

## 有条件的安全与工具链缺口

- **重定向约束（中）**：[PinnedTls](../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PinnedTls.kt#L89) 保留 OkHttp 默认自动重定向，[PinnedTransport](../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PinnedTransport.kt#L55) 只验证初始 HTTPS。只有已通过 pin 的端点返回 HTTPS→HTTP 的3xx，且 Android 策略允许明文，才会触发潜在降级。普通 LAN MITM 无法直接利用；当前 bridge 未见正常重定向，POST遇302通常变GET并丢body，不能宣称凭据已泄露。建议关闭重定向或逐跳复核 HTTPS、pin与实际TLS；Android实测尚缺。
- **构建引导（中）**：[setup 默认](../../../tools/android-env/setup-android-sdk.ps1#L11) 仅 API36/build-tools36，实际 SDK58 需要 compileSdk37/build-tools37/NDK；Gradle 可能自动补装，未证明所有干净机必失败。[报告所述短路径/Ninja步骤](p2-report.md#L115) 未完整落入脚本，release/R8仍待验。应补齐可复制的工具链与构建记录。
- **验收日志脱敏（低）**：[模拟器验收脚本](../../../tools/android-env/run-emulator-acceptance.ps1#L135) 记录 pair.code，启动输出还可能带可解码的 cfg 配对URI，与“日志无配对码”声明不一致。仅本机临时短期单次码；应脱敏，不扩大为长期凭据泄露。
- **测试进程清理（工具缺陷）**：一次 Host 插件导入失败时，临时 DSH 启动成功但 admin 未 ready，编排未登记该实例，结果错误地显示 cleanup ports released；本轮人工核对发现端口仍占用，已按记录的本轮 PID 清理。正常成功路径的清理需另看最终结果，不能仅信失败报告中的 cleanup 标记。

## 验收关闭条件

1. 先修 A1–A6，并以订阅响应紧跟live、恢复中live、空pending、boot换代、旧连接迟到失败、新配对切换等定向回归证明整改。
2. 处理 A7–A15；若某项后置，需明确记录产品范围、用户影响与接受理由，不能直接继续勾全通过。
3. 同一最终代码基线上复跑类型检查、单测、真实 DSH AppClient 矩阵与真实夹具；给出产物及原始证据入口。
4. 按原设计完成真机“扫码/手填配对→列表→流式→发送→工具执行中停止→审批/提问→断网/后台恢复”，验证两台实际电脑 LAN 隔离和视觉/安全存储重装语义。release/R8及真实Wi-Fi仍应明确验证状态。

## 收尾记录

最终真实进程 runId：2026-10-19T02-34-17-921Z（2026-10-19 10:34–10:39，Asia/Shanghai）。10 场景全部通过，processErrors=[]，cleanup.ok=true。原始矩阵与日志见 [result](../../../.tmp/mobile-e2e/result.json)、[progress](../../../.tmp/mobile-e2e/progress.log)、[evidence](../../../.tmp/mobile-e2e/evidence.log)；夹具最终 8/8 对拍见 verification（历史本地证据：`.tmp/p2-acceptance/fixture-verification.json`，未随仓库保存）。

收尾独立 TCP 核对：3998/3788/3789/3997/3787/3786 全部关闭，原 GUI 3080 仍可连接；所有本轮后台任务均已收集完成。早期失败运行遗留进程也已清理。

应用源码与依赖声明未改；git 最终仅新增本验收文档。本地临时验证脚本、两份新捕获真实夹具与证据未纳入 git；昨晚已提交的 TLS 实验报告已恢复。没有更新昨晚历史验收结论，没有自动提交。
## 独立复核结论（2026-10-19 二次复核，实施方独立验证）

本节由实施团队在**不代表原作者**的前提下逐条独立复核本文档的缺陷声明，并已在同一基线上完成整改。结论分三类：**属实**、**需修正**、**不成立**。

### 1. 属实并已修复（11 项）

| ID | 复核判定 | 关键证据（修复前基线 HEAD 0e32734） | 整改落点 |
|---|---|---|---|
| A1 | **属实**，高 | `App.tsx:124` 无条件挂载 + `selftest.ts:140` 前缀解析过宽 + `:243` 直接 claim。补充两点文档未写：攻击者 host 会被持久化为 currentHostId；`dshmobile://selftestXYZ` 也命中 | `App.tsx` 增 dev 构建闸门 + 本地确认；`selftest.ts` 严格 URL 解析 + 字段白名单 + **深链一律拒绝配对 URI** |
| A2 | **属实**，高 | `store.ts:850` confirmPairing 未复用 `clearTransientForHostSwitch`。主影响是 pending/pendingRevision 跨主机残留；聊天残留仅在会话未关时成立 | `store.ts` claim 成功后先清理再切 host |
| A4 | **属实，且比文档更重** | `app-client.ts:710/727/889` 恢复期 live event 直达 store，旧快照覆盖后 reducer lastSeq 回退，**后续增量全部 seq-gap 且视图长期冻结**（文档只写了「丢一条」） | 协议侧恢复窗口缓冲 + `openSession.bufferedEvents`；store 侧先 applySnapshot 再按序回放 |
| A6 | **属实，且比文档更重** | `app-client.ts:449-457` catch/finally 无 token 守卫。补充后果：迟到的旧失败会把**已 ready 的新连接改写为 fatal**，并 reject pendingSends、清空恢复快照 | catch/finally 增 token 守卫；旧尝试不得触碰全局态 |
| A7 | **属实**，中 | `store.ts:1310` 第 7 步无条件跑 basic 自检 | 仅 `includeSend` 为真才跑，否则输出 SKIP 行（也因此不再意外断连） |
| A8 | **属实**，中 | `store.ts:1055` + `logic.ts:774/809`，failed 卡不可复活、默认筛选隐藏 | failed 且 remote answerable 可复活；卡片增重试入口；筛选含可重试失败卡 |
| A9 | **属实**，中 | `app-client.ts:964/732`，outbox 仅重连时 flush（120s 才诚实失败） | ready 下 3~5s 抖动的有界重试（同 requestId） |
| A10 | **属实，触发面比文档窄** | 仅在「无 streaming 行」时丢失（重连/重开中工具）；普通前台流程 `retainedUntilStepEnd` 仍保留按钮 | 停止入口移至顶部，由 `chatTurnActive`（streaming 或 running 工具卡）驱动 |
| A13 | **属实**，中 | `store.ts:568` init 成功不清 bootError，`AppNavigator.tsx:50` 永久错误页 | init 入口与成功分支均清 bootError |
| A14 | **属实**，顺序需修正 | `reducer.ts:790-830/773`：**done 占位先于加载旧页生成**，旧页补的是 running 卡（文档顺序写反） | handleToolCall 命中既有占位时原地补齐，不新增 running 卡 |
| A15 | **属实**，中 | `store.ts:483` + `:627`（文档写 624，偏 3 行） | showToast 增安全摘要，审批正文不再落日志（toast 展示不变） |

### 2. 需修正后成立（3 项）

- **A3 订阅首帧丢弃：代码窗口真实，但产品可达性证据不足，建议由「高」降为「中/低」。** `connection.ts:1397/1410` 的窗口与 `:1142` 的丢帧确实存在；但本文档的复现依赖 `FakeTransport` 逐帧 `queueMicrotask`（`protocol.fake-peer.mjs:123-132`）。Android 真实路径（Expo 每帧一次 `invokeAsync`、RN 0.88 每 task 后 drain microtasks）会结构性避开该交错；Node e2e 的 ws 传输能复现合包。**已按防御性加固处理**（有界缓冲 + 严格保留 seq-gap 语义），但不作为产品高危阻塞项。
- **A5 有一条结论不成立。** 文档称「恢复后新的待批项不被恢复分发」——不成立：bridge 在手机认证成功即重投 live pending（`bridge.ts:217-220` → `pending.ts:520-525`，`protocol.md:1277` 亦如此规定）。真正成立的伤害是相反方向且更严重：**换代后旧卡无法经 pending/list 清除**，且 store 侧 revision 卡死后**手动刷新也会被 merge 拒绝**。已按此修正整改（boot 作用域 + 权威对账 + scopeReset 绕过小 revision）。
- **A11 / A12 的「分块绑定」前提不成立。** `secure-store.ts:23` 分块阈值 1800 字节，而用产品证书代码实测真实 HostBinding 仅 **1061–1073 字节**（hostName 需约 379 个 ASCII 字符才跨阈值）。故分块相关的「先毁旧值」「分块残留」当前调用方**不可达**，应标为休眠缺陷；已按正确语义一并加固（先写后删 + 先读回再判定删除成功）。A12 的「删除假成功」是**当前可达**的诚实性缺陷（已修：失败不再移除索引、不再弹成功 toast）。

### 3. 工具链四项：均属实，已静态整改

- **重定向**：`PinnedTls.kt` 未关 OkHttp 默认重定向属实；但「凭据已泄露」不成立——需已 pin 的对端自行返回 3xx，普通 MITM 无法注入。行号需修正：文档 `PinnedTransport.kt#L55` 实为 `validatePin`，scheme 校验在 `:58-64/:115-121`。已关闭自动重定向并对 3xx 直接报错。
- **构建引导**：属实且已独立核实——RN 0.88 默认 `compileSdk=37 / buildTools=37.0.0 / ndk=27.1.12297006`（`react-native/gradle/libs.versions.toml`），而脚本只装 36。已更新默认值并改为安装后硬校验、缺失即非零退出。
- **日志脱敏**：属实（`:135` 记 `pair.code`、`:279-280` 记含配对 URI 的 `am start`）。已脱敏。
- **进程清理**：属实（host 仅在 `launch()` 成功后登记，admin 未 ready 即孤儿）。已改为 spawn 即登记、cleanup 遍历全部句柄、失败路径如实报告。

### 4. 本轮额外发现（原文未列出）

- **测试基线不成立**：本文档声称「173 通过、0 失败」，实为**真实夹具不存在时**的结果。收尾时重新捕获的两份真实夹具（`.gitignore` 忽略，未入库）会让同一基线变成 **177/175/2 失败**——因为 `chat.fixtures.test.mjs:153/170` 把**绝对 seq 号与错误状态写死**，而新捕获的夹具 seq 与 `isError` 均已变化（实测 s29 的 user 消息由 seq10→8、tool/result `isError:false`）。这与「同一最终基线复跑 0 失败」直接冲突。**已将两处断言改为结构性不变量**（顺序/去重/配对/结算状态与记录一致），现全量 **177/177 通过、0 失败**。
- **流式文本重复显示**（不在 A1–A15 内）：`ChatScreen` 直接渲染 `chat.streaming`，未用 reducer 的 `isStreamingVisible/streamingDisplayText`，导致结算到 step/end 窗口内 assistant 文本重复，且停止按钮挂在已结算文本上（违反设计 §5.3）。已改为走 `buildChatRows` 纯函数。
- **A10 明确保留的边界**：停止入口由「streaming 存在或存在 running 工具卡」驱动；若回合刚开始、尚未落下任何 reducer 可见事件即断线，则无停止入口（不在无证据时凭空给按钮）。不使用 `sessions[].running`（列表缓存陈旧会让空闲会话常驻停止按钮），也不使用 pendingTotal（残留已结算卡）。
- **A15 带来的日志形态变化**：adb logcat 中审批 toast 由正文变为 `收到审批请求（toolName，callId …）`。若验收脚本 grep 旧形态需同步。

### 5. 整改后验证（同一基线上）

| 项 | 结果 |
|---|---|
| `pnpm typecheck` / `pnpm typecheck:mobile` | 均 exit 0 |
| 全量单测（含两份真实夹具） | **177 tests / 177 pass / 0 fail** |
| 协议层定向回归 | A6（含 1.5s fallback 迟到失败）、A4（恢复缓冲 + 溢出）、A3（缓冲有序 + gap 语义保持）、A9（ready 下重试）全 PASS |
| store 层定向回归 | A2/A5/A7/A8/A13/A15 + A4 回放 15/15 PASS；A5 真实 AppClient 端到端 2/2 PASS |
| 渲染层定向回归 | A14 跨页单卡 done、A10 顶部停止入口、结算窗口 assistant 不再重复，全 PASS |
| 存储层 | A11 写失败旧值仍在、A12 删除失败抛错且索引不变、分块删除无残留，16/16 PASS；A12-3 UI 假成功已修 |
| 工具链脚本 | A1 深链 11/11、harness 清理 7/7、日志脱敏 8/8、SDK 校验 9/9 PASS |

### 6. 仍未关闭的边界（必须写进验收结论）

- **真机/模拟器未跑**：本文档与本轮整改都**没有**运行 Android APK、相机扫码、真机 Wi-Fi/Doze、release/R8。A1 的 intent 可达性、A10 的点击、重定向与构建修复均只做静态修正与脚本级断言，需在具备 Android SDK 的机器上补验。
- **A4 的 assistant 临时流帧**：契约仅定义 durable event 缓冲；恢复窗口内的 assistant 帧依赖 §6.5 rebaseline 重新对齐，若窗口内恰有一帧瞬时流式输出且其后无帧，需等下一次交互刷新。
- **分块键名带 generation**：升级后降级到旧版会读不到分块值（旧版只认 `_c<i>`）。
- **A1 的连带影响**：深链不再携带配对 URI，故 `pin-negative` 与 `dual-host` 的 R7 切换不再能全自动，改为人工配对后继续/预期 SKIP。若要恢复自动化，需为 e2e 提供不经过公开深链的注入通道。
- **验收关闭条件第 4 条（真机完整链路）仍未满足**，本文档的「不建议正式验收」结论在真机项上继续有效。

