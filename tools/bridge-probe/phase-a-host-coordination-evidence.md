# A05 bridge provider 协调隔离证据

2026-11-17，Windows / Node `v24.14.1` / 磁盘 DSH `0.2.2-rc.1`。结论：**已找到并实际执行正式插件组合入口，本轮无需提出 DSH 最小扩展；A05 生产启用仍 blocked。** 缺少现成一体 API 不等于无扩展点。此报告只记录本轮独立的 [host coordination 探针](phase-a-host-coordination.test.mjs)；不接生产 bridge，不修改安装包、真实 profile、配置、服务或主要 docs。

## 复现与归属

从仓库根目录运行，替换安装根即可。使用直接 `node` 命令：Node 的 `--test` runner 会把脚本后的自定义参数误识别为待运行文件，故不使用 `node --test <file> --runtime-root ...`。

```powershell
$runtimeRoot = 'C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh'
node tools/bridge-probe/phase-a-host-coordination.test.mjs --runtime-root $runtimeRoot
node tools/bridge-probe/phase-a-host.mjs --runtime-root $runtimeRoot
node tools/bridge-probe/phase-a-plugin-hooks.test.mjs --runtime-root $runtimeRoot
```

本轮最终：coordination **12/12**，host **18/18**，用户已有 hooks **7/7**。coordination 完整可移植输出见 [本轮结果](phase-a-host-coordination-results.txt)，host 汇总见 [host 结果](phase-a-host-results.json)。coordination 每次只在自身 `phase-a-host-runs/coordination-*` 生成合成 JSONL、意图日志和 source manifest；子进程退出码 `86` 为有意注入。无 HTTP/WS、模型请求、工具执行、审批调用或真实会话读取。用户已有 [hooks 文件](phase-a-plugin-hooks.test.mjs) 未编辑。

现场发现其他会话/外部编辑者新增或覆盖了 `phase-a-coordination*`、`phase-a-coordinator*`、`phase-a-jsonl*`、`phase-a-agent-provider*` 文件。本轮停止写这些路径，转用独占的 `phase-a-host-coordination*`。这些外部原型的结果不纳入本报告，也未用它们充当依赖。本报告不依赖此前被覆盖的 9/9 原型；上述 12/12 已从独立文件重跑。

## 实际组件与替身范围

直接导入安装根下真实 Cordis Context/Service、`createScope`、SessionStore、SessionPersistence、官方 JSONL plugin、SessionQueryEngine、SessionProjectionRegistry、AgentRegistry 和 AgentLoop。正向 Agent 用例实际执行 createAgent、initializeAgent、SessionStore.enter/announce、AgentRegistry.enter、dispose、resume；只创建 idle Agent，不给 Agent 投递消息。

正向用例的 `llm`、`tools`、`systemPrompt` 是最小替身：`llm.invoke` 如被调用即抛 `NO_MODEL`；`tools` 为空；`systemPrompt.variable` 为空注册函数。断言模型调用数为零。负向配置启动用例另使用 projection 替身，`readerFor` 如被调用即抛 `NO_AGENT_CONSTRUCTION`；因此该项仅证明在 Agent 构造前拒绝，不证明正常配置启动成功。真实 controller 的 18 项仍采用其原有 Agent/workspace/persistence 外围夹具，不能把两个独立套件拼称完整 controller→Agent→workspace→ACL 链路。

## 正式装载路线

1. 在 bridge 包内提供组合插件与 SessionStore 子类。公共 `sessions` 的 provider 使用该子类；它覆写同步 `prepare` 和 `enter`，不靠异步 `session/created` listener 做准入。正式 row 替换需要新的用户授权阶段执行，当前只在内存 scope 装载。
2. 通过 Cordis 文档化 `ctx.isolate('sessionPersistence')` 创建私有 service 解析域，在域内 `ctx.plugin(jsonlPlugin, isolatedConfig)` 并 await 官方 apply。无需导入未导出的 JSONL 私有类。
3. 在公共域发布继承 SessionPersistence 的 facade。消费者 `inject: ['sessions','sessionPersistence']` 实测取得 facade，而非私有 raw backend。创建时先记录关联意图，再调用 raw create，强制 `handle.flush()` 物化空 header，最后发出 Store 专用准入凭据；未获凭据的同步 direct create/enter 一律拒绝。
4. 宿主基础 bundle 的 `session` 与 `session-persistence-jsonl` 稳定 row 应由组合插件替换/禁用，不能在已有默认公共 provider 后随便注册同名 service。base patch 明确 row 顺序不代表激活顺序；消费者依赖决定激活。组合插件应先就绪私有 JSONL，再 facade，再 Store；boot/reload 时 coordinator 初始 fenced，完成库存/账本对账才开放。
5. 这属于正式插件服务组合/部署装载方案，**不是现有生产 bridge 已可直接取得完整协调能力**。本轮既未改 profile，也未验证所有 mode bundle、HMR 或同名 provider 冲突的实际部署行为。

Cordis isolate 的正式入口在 `cordis` 安装产物 1784–1798；Service 注册与生命周期在 1842–1855。base patch 1–13 说明后层按 row id 覆盖、整行 config 替换与激活顺序；session row 40–41，JSONL row 138–141。官方 JSONL apply 3634–3647 负责 tracker 和私有具体类装载。以上定位基于下列哈希，其他版本需重新核查。

## 12 项实测与反例

| 项目 | 正向 / 负向实际结果 | 限定 |
| --- | --- | --- |
| 正式组合与物化先于发布 | 私有官方 JSONL + 公共 facade + Store 子类装载成功；另一个真实 JSONL 实例在 Store.enter 前可读到物化 ID；consumer 注入取得 facade identity | 同进程隔离 scope，不是当前服务内存证明 |
| 无 durable admission 的 direct create/enter | fence 仍开放时，两条直接调用均抛 `PHASE_A_NO_DURABLE_ADMISSION`；经 facade.create+flush 的同一个 prepared 对象才可 enter | 凭据为原型内 WeakSet；恢复凭据为私有一次性集合，并非生产安全 capability |
| 在途排空与冻结 | create 已进入 facade 后阻塞；freeze 不提前返回，拒绝新的 prepare/create、此前 prepared 的 enter、cold write open；放行在途后库存含其 cold ID | 只是本进程 admitted call drain，不是全数据根互斥 |
| 原始 JSONL pending 反例 | raw create 返回后 in-process list 有 ID，文件还不存在；flush 后才存在 | `created` 同步观察不能代替持久提交 |
| live/cold no-cwd 与损坏库存 | 真实 Query 返回 live-no-cwd 与 cold-no-cwd；4 个物理 JSONL 仅 2 个逻辑项，坏 JSON 与 v999 记录被省略 | 不能把逻辑 list 长度等于完整历史库存；原型只诊断简单未压缩 v4/v999，不是完整审计器 |
| 外部 provider 绕过 | freeze 后，同根另一个真实 JSONL provider 仍可 create+flush 新异 ID，随后公共 list 看得见 | 确证进程内 facade fence 不覆盖旧 provider / 另一进程 / 外部导入 |
| 插件移除边界 | freeze 后卸载公共 facade，公共 service 消失，无私有 backend 静默回落；私有历史仍存在，Store 持续拒绝 | 未测生产 HMR/完整组合插件卸载/重新启用 |
| Registry/Loop 全部配置启动拒绝 | 实际 AgentRegistry create、带 seed create、resume 与 Loop 的 exact/random/resume 配置均被 gate 拒绝，零 Agent 构造 | projection 替身用于前置拒绝证明，不是完整生产依赖 |
| Registry/Loop 正向生命周期 | 实际普通 create、带空 seed 与 parent metadata 的 child create、Store 发布、JSONL 可见、dispose、cold resume 成功；真实 ProjectionRegistry；零模型调用 | 不是完整 controller fork：controller 真正 buildForkSeed 在 host 套件单独执行；无真实 workspace/ACL |
| 同一正向用例的 operation 关联 | AsyncLocalStorage 的两个不同 operationId 经真实 Registry→Loop 到 facade，fsync 意图日志精确记录 ordinary/seeded 的 native ID，写意图发生在 raw create 前 | 此处 caller 直接调用 Registry；controller 随机 ID、reuse 分支与请求签名集成尚未联合验证 |
| 进程 crash：intent / raw pending | 各 child `exit(86)`，恢复均有 operation→exact-attempted-id 的 pending 意图，但真实 JSONL 无该 ID | 不自动判断成功/失败；unknown/quarantine，无重放 |
| 进程 crash：materialized | child 在 flush 后 `exit(86)`；恢复精确意图和同 ID JSONL；依然无成功/ACL 提交记录 | 不把“有关联 ID / 有宿主文件”当业务完成；不代表掉电、目录持久性或 ACL 原子提交 |

## 入口、库存和写路径追踪

下表行号均为相应安装包 `lib/index.js`，除特别标明的 client/base patch。主测试只对表中明确标注的路径实际执行，其余为当前哈希下的静态调用链。

| 入口/对象 | 当前真实路径 | 本轮能证明的边界 |
| --- | --- | --- |
| 桌面 UI | controller client 3336–3353 调用 `session.create`；controller 421–430 调 `agents.create` | host 用例只是一 controller 两次并发；没有第二 controller 或 desktop UI 测试 |
| controller fork | controller 756–816；779 buildForkSeed、786 native random child ID、790 agents.create；后置 workspace attach | host 套件跑真实 seed/错误传播；独立协调套件跑实际 Registry seed admission；未将两者接成一条生产链 |
| CLI 配置启动 | base patch `agent-loop` row 517–520；Loop 1347–1377，fresh/config restore/resume；create 1616 prepare | 三个实际配置分支在 fenced 状态均拒绝；CLI launcher/preferred preset 全生命周期未测 |
| 直接插件/自定义 Agent | SessionStore 1781 create→prepare，1808 prepare，1869 enter，1918 announce；AgentRegistry 582 create→factory，595 resume；620 register→enter | Store direct entry 已实际 fail closed；恶意同进程插件可自行装 raw provider/写文件，不构成安全隔离边界 |
| 后台/子 Agent | schedule 1495–1507 controller.create；subagent 1815 resume / 1821 create；ACP 650 create / 667 resume；SDK JSONRPC 773 resume / 782 create | 这些实现共享 controller/Registry 下层；仅静态追踪，未执行 schedule/ACP/SDK/subagent 请求 |
| 冷记录恢复 | Loop 1733 persistence.open(write)，1741 sessions.prepare(eventState)，1759 initializeAgent→1571 enter | 正向实际 resume 已通过；凭据由私有 write-open receipt 与 prepare 消费，需生产补 handle 关闭/失败/代次撤销 |
| read-only observation | Query 370 prepare detached，无 Store.enter；Query 95–118 先 persisted 再 live | 围栏内读历史仍可能被当前原型 prepare 拒绝；若需只读可用，应明确 detached 观察能力，不让它拿 publication token |
| 历史存储 | JSONL 2465 create pending、2488 open、2560 flush、2607 list；单 session lease 与 revision | 每 ID lease 不等于 global inventory lease；存储历史迁移还会产生新 generation，不得仅以 create 列表判断全写入 |
| 已有 raw writer | JSONL tracker 409–441 直接把 session/event 送原 handle，flush/drain/disposed 都在私有后台 | facade 不自动拦截既有 handle.append/tracker.enqueueLive。若迁移只改身份 ACL，应定义哪些事件写允许继续；若库存快照要求文件 revision 稳定，需 wrap handles/先 drain 并覆盖 tracker |
| live/cold 隐藏与归档 | workspace 379–395 恢复持久 domain+header/live 索引；454 list 是过滤投影；506 archived 集合；526 archive / 553 unarchive；entity 的 sessionIds 也按 cwd 索引过滤 | 本轮未实际装 WorkspaceRegistry/storageDomain。create fence 不拦这些 metadata 变更，不能宣称全入口 fence。原始 domain table/global、丢失归属槽、orphan、archive membership 都须纳库存 |
| 外部导入/恢复文件 | JSONL 物理目录可被另一 provider/进程直接写；migration open 有发布路径 | 已用第二真实 provider 作异 ID 反例；未测外部 import CLI 或历史压缩迁移。必须统一受控 importer/写者 lease，或停用期间导入且 re-enable 强制对账 |

## bridge 内仍可继续实现的路径与 blocked 条件

- **全数据根协调仍未实现。** 为所有合作进程/导入工具选择同一 root-wide lease，覆盖 mode epoch、inventory scan、持久 ACL/mode commit；进程内 Store/persistence/registry/provider 共用协调器。旧 raw provider 不能同时对外公开；无法证明写者清单或合作锁时继续禁用平台业务。无需假定宿主原生支持此锁；可先由 bridge sidecar/provider 实现并作双进程 crash 实验。
- **严格库存与水位仍未实现。** 受控写者暂停并排空后，合并 live Store、原始 workspace domain/global/archive、所有允许路径下的历史 generation/压缩产物、bridge ACL/operation 索引。坏头、未知格式、IO/权限失败、重复身份、root 不可枚举必须产生 diagnostics 并阻断，不能静默 skip。watermark 可由 bridge 在同一持久事务/互斥下维护 epoch + 索引 generation，并保存物理见证；不能用“两次 list 一致”充当原子证明。
- **operation 关联仅验证了必要环节。** 当前证明请求 context 可经真实 Registry/Loop 传到 facade，native ID 可先于持久宿主创建关联到 fsync 意图；没有生产 operation/result/ACL/mode 一体事务。后续应以同一可靠 sidecar transaction 持久记录 request hash、principal/device、epoch、actual ID、状态与 ACL。Store.enter 前要求已完成的 durable receipt，而不是仅判断 raw header 已 flush；本探针 WeakSet 仅表示 raw identity materialized，不宣称 ACL 已提交。
- **reuse 与返回丢失仍需专门验证。** controller 可复用 live/cold 空 ID，某些成功路径不会调用 persistence.create；需在 controller adapter 的 operation wrapper 中记录可信返回/已知宿主对象并经过同一授权事务。随机 mint/fork 可在 facade 读取 header 的真实 ID 关联。unknown 不重试，不用差集猜 ID，已有文件不自动归 principal。
- **加载、停用、重新启用仍需实现。** boot/reload 先 fenced，撤销旧 receipt/epoch，验证唯一 provider 与所有持久写者，恢复 pending intent、strict physical inventory 与 ACL 差异；任何未知/损坏/未合作写者存在都保持停用。不能因曾经一次成功安装 provider 就允许绕过重新对账。
- **可靠持久化仍有未证部分。** file.sync + abrupt process exit 的三点实测通过；未证明 Windows 断电/命名空间持久性、目录 fsync、SQLite/WAL 原子 ACL/mode 事务、跨进程 lease ownership 崩溃接管、写入失败及多卷路径边界。应选择并测试 bridge 可用的可靠存储策略，不能从 Windows directory fsync 能力不足直接推导 DSH 缺接口。

这些条件任一未满足，A05 所有模式初始启用/转换均继续 blocked。当前反例证明的是原型覆盖范围不足；正式 Store/provider、storage-domain/registry provider 组合与 sidecar 协调仍有可用实施路线，因此 **没有确证必须修改 DSH 核心的缺口，本轮不提交接口提案**。若后续某必须写入口确证无法接入合作锁且无法通过停用/对账安全处理，再只针对该入口提出最小可选契约。

## 源码见证

完整 17 项安装根相对路径和 SHA-256 在 [结果首行 manifest](phase-a-host-coordination-results.txt)。这里列出关键直接执行产物；哈希是磁盘安装字节，不能证明正在运行服务的内存模块相同。

| 安装包（默认位置为安装根下 node_modules/@deepseek-ai/包名/lib/index.js） | SHA-256 |
| --- | --- |
| cordis | `627409afa06a265f7253200d3bc4648e88805c39fd3768568eb9b9518a31fe8f` |
| dsh-scope | `2829df71d76e08941457d4dd173eac60783e55354921137c8b75e8b5c0d2ecca` |
| dsh-session | `6fad466aa1f7aa64bfa038681ead5721f66c88e9891e25d357d2b8edbccd5494` |
| dsh-session-persistence | `cc0b6d3a224133af611b428d5a49020e300f86c3b4ba28037aeb219029bde3eb` |
| dsh-session-persistence-jsonl | `69efef5f84dddf947032bc1425067878fa610416c8885acde2ded9b01230c9b7` |
| dsh-agent | `8673b5cfadfbb6e6ce0bcb341d0ea2877adc2986eab1c2b6c8baf32726534c92` |
| dsh-agent-loop | `a6fa8e0c7c90191caf5f4a3bb5c624a86e9845cf3c79d020b71420d0e20ae4c1` |
| dsh-session-projection | `6ed6c37be5e1bea75b0e8b01c4a58fa819297d25158107a6e051d4048c8f601b` |
| dsh-base（cordis.patch.yml） | `b65a86e55f02d863286bb6faac8ae292c18fffca3c8aa4491b600fa4dd6b48d0` |

## 检查与未执行项

最终用例记录见上面的两个结果文件。开发中修正过命令行参数遗漏、错误测试 runner 命令、fork origin 误用（仅 `subagent` 合法）和 root scope 监听器不能观察 agent scope 的夹具断言；这些不是宿主失败。未运行产品 build/typecheck：没有改产品源文件、协议或 lib。未执行生产 bridge、真实 desktop/CLI 服务、profile 热重载、真实工具/审批/模型、Android/macOS/Linux、真实导入、全局持久库存与 ACL/mode 提交验收。本轮 `pnpm docs:check` 通过：110 Markdown、1224 本地链接、0 错误（不校验外部 URL 与标题 anchor）；`git diff --check` 通过，输出仅有其他协作者生成文件的 LF/CRLF 提示。本轮文件为 untracked，另对自身源码/Markdown/结果做尾随空白核对；全仓最终检查由 lead 汇总。
