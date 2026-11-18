# 阶段 A：A-05 路线复核与关闭条件

状态：当前维护（技术路线复核；A-05 未通过）。日期：2026-11-17～18（Asia/Shanghai）。关联：[主设计](../unified-platform-user-permissions.md)、[工程契约第 7 节](phase-a-contracts.md#7-宿主准入与模式能力矩阵)、[实施证据第 15 节](phase-a-evidence.md#15-a-05-插件整体可行性最终判定)。本次只读核对源码、复跑隔离测试并整理文档，不实施阶段 B–E，不修改真实环境。原[独立审查](phase-a-review.md)作为历史记录保留。

## 1. 路线结论

认可“**bridge 插件包内路线可实施，当前生产协调能力未完成**”。本次没有确认必须修改 DSH 内核或另建宿主模块的公开扩展点缺口。正式 boot 的 home patch、provider 替换、公开持久化服务、Loader Entry.update 与插件 effect 已提供构造性入口；实验也包含实际 controller/AgentLoop/Store/JSONL 的组合。不能把实验未实现的 catalog 或全入口协调写成宿主不提供这些能力，也不能用测试全绿代替生产完成证明。

同一 bridge 包交付启动 provider、自有权威 catalog/操作账本、全写入路径与跨进程协调、依赖失效和恢复准入门，是当前实施路线。协调 provider 必须在需要它的业务消费者、配置 Agent 和冷恢复开始前生效；产品 bridge 的业务开关与宿主协调 provider 的生命周期须明确区分。

“同一持久域全部正常参与者共同使用协调后端，否则拒绝模式启用”的部署前提符合主设计，但须满足下列约束：

- 本实例既有历史、归档、隐藏、无 cwd 和桌面会话仍在范围内，不能换空 root 或把遗留数据改称外部数据来获得通过。
- 可以建立新的权限 catalog；不能导入旧身份、绑定、授权或按同名恢复 owner。共享模式中无可信新归属的对象仍隐藏并隔离/首次分配；首次分配不得抢占未知操作候选。独享模式按主设计处理全部既有会话，但仍受库存和协调门槛约束。
- 同一物理根的其他 home/embed/进程必须参与；home 文件存在、管理员声明或一次参与者列表都不能证明这个事实。若实际运行条件无法排除未参与 writer，保持 blocked。
- 这是能力启用条件，不应在日常使用中静默排除桌面、CLI、后台或配置恢复。某个必要入口尚未接线时，应报告具体阻断项，不能宣称全域已覆盖。

初始模式启用、exclusive→shared、shared→exclusive 均继续 **blocked**。明确失败保持原 mode/owner；unknown 按原 operationId 对账且不重放；限制性撤销继续推进。路线可行不改变这些规则。

## 2. 本次复核基线与可执行证据

工作区 HEAD `3a16f2bb9864f167e3c2c1290d1e0b460d39f616` 加既有未提交改动；Windows、Node `24.14.1`、安装 DSH `0.2.2-rc.1`、Cordis `4.1.0`。隔离进程实际导入安装目录产物，不是当前 GUI 内存版本证明。没有启动真实 profile、发消息、运行模型/工具/审批，也没有改 Serve/Tailnet、安装设备或重启服务。

安装目录为 `C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh`。本次核对的产物 SHA-256：

| 安装产物 | SHA-256 |
| --- | --- |
| `lib/profile-boot-e2mS45fC.js` | `25c966fcb5ab8e58e31c2610ccec3360b0cb2069bbef844640d5afdf27aebe5c` |
| `node_modules/@deepseek-ai/dsh-app-boot/lib/index.js` | `346f832224737cd9ab1b5e37d111ae232fdd78b5ab892fa3179c112baf6f0a22` |
| `node_modules/@deepseek-ai/cordis/lib/index.js` | `627409afa06a265f7253200d3bc4648e88805c39fd3768568eb9b9518a31fe8f` |
| `node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js` | `4cf6c66e65cce865d270fa89405b96d048ffa62e493e4ffbd1a826be2207a4cd` |

本次复跑结果：

| 命令/检查 | 实际结果与限界 |
| --- | --- |
| 按[实施证据第 15 节的完整命令](phase-a-evidence.md#实验与复核记录)运行 11 组 `node --test` | **121 pass / 0 fail / 0 skip / 0 cancelled，22855.9657ms，exit 0**；包含正控与成功复现的反例，不是 121 项生产能力 |
| `node --test packages/mobile-protocol/test/*.test.mjs packages/dsh-mobile-bridge/test/device-sdk-prototype.test.mjs` | **131 pass / 0 fail / 0 skip，1654.8624ms，exit 0**；130 个协议测试加 1 个真实 SDK executor 夹具测试 |
| 四个 shared-root/dependency-recovery fixture/test 的 SHA-256 | 与第 15 节四个冻结值完全一致，未修改测试来取得本次结果 |
| Native socket source 与 JVM test 的 SHA-256 | 与[历史 native manifest](../../../../tools/tls-lab/phase-a-platform-native-manifest.json)一致；本轮未重跑 JVM、未查询或操作设备 |

联合运行包含预期的缺失/重复 provider Loader 警告、boot recovery pending 行和 SQLite experimental warning。协议运行包含既有 MODULE_TYPELESS_PACKAGE_JSON warning，均未造成测试失败。本轮未改产品源码，不重跑产品构建、APK 或全部产品回归；此前结果见实施证据历史台账，本次不将其冒充重跑结果。

## 3. 已证实能力与需要收窄的表述

### home 分发与合作门

实际安装的 profile boot 将 `resolveDshHome()` 传给正式 boot；app-boot 拼入 home 级 `cordis.patch.yml`，后置 overlay 在其后。不能只审查 per-profile bundle。最终有效行及服务 identity 必须检查，不能仅检查 patch 文件存在。

[shared-root fixture](../../../../tools/bridge-probe/phase-a-shared-root-fixture.mjs)及[测试](../../../../tools/bridge-probe/phase-a-shared-root.test.mjs)证明同一临时 home 的两个受控 profile 可加载协调行，并使所测 controller.create/fork 在门 busy 时拒绝。profile 为显式空 bundle/fixture factory，并非完整 base/web/CLI 运行组合；其 `allHostWriters=false/fullHost=false` 正确保留。

必须单列一个正常窗口：fixture 的 controller guard 在 `super.create/fork` 返回后 `finally` 释放门；`normalHostWrite` 随后才调用 `sessions.flush()`。所以该正控甚至没有证明 lease 覆盖“controller 返回→pending 物理 flush”，更没有证明扫描→ACL/mode 提交边界。生产实现须把 pending、在途句柄及随后发布纳入持续围栏或等价的可证明登记机制。

另一 Context、另一子进程通过普通 Host API 在同根写入的反例成立：它们实际调用 controller/AgentLoop/flush，并有真实 ID/header/种子，协调 journal 无绑定、合作门仍 busy。该反例证明未参与者不受 SQLite 合作门约束；没有实际运行全部标准桌面/CLI UI，也不证明受控部署路线不可实现。

### 依赖失效和恢复

[dependency-recovery fixture](../../../../tools/bridge-probe/phase-a-dependency-recovery-fixture.mjs)及[测试](../../../../tools/bridge-probe/phase-a-dependency-recovery.test.mjs)确实调用公开 Entry.update、loader.await 和 scope dispose：ready/声明依赖的 consumer 撤下，旧 facade RETIRED，第二代 provider 复挂，持久 recoveryRequired 保持 true。已知事件对账到 pending=0 后仍不开门，是正确的保守行为。

需要收窄 effect 的时序表述：实际 Cordis `lib/index.js:693–706` 对顶层清理使用 `Promise.all`；逆序启动 effect 不等于逐个 await。fixture 的 raw-owning effect 同步 block 并发起 ready 撤下，但现有断言只检查 await dispose 后的终态，不能证明消费者已经全部 drain 后 raw JSONL 才开始 close。生产若需要 stop→drain→flush/close，必须由同一个拥有资源的 effect/provider 显式串联，先关闭同步准入及发布门，并测试中间屏障；公开 effect 足以承载该实现，当前不是宿主缺口。

进程内 `generations.length+1` 也不是持久跨崩溃 fencing token。provider 复挂、pending 清零或构造新对象都不得自动解除 recoveryRequired。

### 库存和提交

[inventory union](../../../../tools/bridge-probe/phase-a-inventory-union.mjs)是受限诊断并集，`complete/atomic/modeEligible/globalParticipantsVerified` 恒 false；历史操作来自调用者给定 ID，不能充当全账本枚举。坏头、未来格式、其他 workspace domain、未知额外事件和跨进程 live/pending 仍需生产 catalog 处理。

[controller operation](../../../../tools/bridge-probe/phase-a-controller-operation.mjs)的 admission、Host 最终结果及 writer 门分库；[admission journal](../../../../tools/bridge-probe/phase-a-admission-journal.mjs)只证明实验 private ACL 与 admission 的局部事务。`admission_committed` 不代表 Host 成功，post-mutation event capture 不是 mutation 前授权门。SQLite FULL 常量与进程退出测试不独立证明目标平台断电耐久性。

## 4. 剩余项分类

| 类别 | 当前判定 | 处理方式 |
| --- | --- | --- |
| 已确认的宿主公开接口缺口 | **本轮未确认必须增补 DSH 的缺口**。公共 list 无完整水位、普通 provider 不约束其他 Context 是已有接口的边界；公开替换入口能承载插件自有 catalog/协调，不构成路线不可行证据 | 继续同包 provider 路线；记录实际未能接管的具体正常入口及最小反例后才升级接口诉求 |
| 插件尚未实现的能力 | 权威全域 catalog/全历史 operation 枚举；全入口及跨进程持久准入；pending/句柄排空；持久 fencing token；operation/ACL/mode/撤销/cursor/outbox 权威提交；依赖失效严格清理与全域恢复准入 | 按下节逐项实现、注入故障和提交可执行证据；未完成保持 blocked |
| 尚未验证的部署/环境条件 | 完整标准 profile 最终行、后置 overlay、同根全部 home/embed/进程、真实 workspace/projection、桌面/CLI/后台、目标文件系统耐久语义及实际加载产物 | 在获准的隔离部署组合中验证；本轮不部署，不把临时空 profile 的正控扩张为实际安装通过 |
| 条件性宿主/共同存储增强 | 若要求未协调 stock writer 继续共享旧根，同时提供扫描→提交强原子保证，当前合作门反例已否定单方 mutex 的保证 | 先评估 bridge 替换公共存储/provider 强制准入；只有必要入口无法由公开扩展覆盖时，才提出共同入口的 root-wide 写准入、代次/水位与原操作证据最小增补。仅 requestId/created 事件不足 |

## 5. A-05 逐项关闭清单

以下是尚需实现和验收的门槛，**当前没有因 121 全绿而标记完成**。每项交付应包括源码/实际产物版本、正控、成功复现的反例、故障注入点、持久结果和未覆盖范围。

| 编号 | 可关闭的必要条件 | 必测反例或恢复观察 |
| --- | --- | --- |
| A05-01 域与参与者 | canonical 物理根、实例/权限 authority、home/profile/embed/process 映射明确；同根全部正常写者使用同一后端和准入协议。已有历史完整纳入 | 根路径别名、两个 home、子进程、后置 overlay 恢复 stock provider、未知/失联参与者均阻断模式；不能靠声明名单、空新根或双扫描通过 |
| A05-02 权威 catalog | 覆盖历史/归档/隐藏/无 cwd/桌面/live/pending、全部历史 operation 与 workspace 原始 domain；持久单调 catalog 水位与同一 writer fence 绑定 | 压缩/重复版本、旧格式、坏头/正文、未来 schema、不可读、孤立 archive、缺 session、超预算均有显式状态并阻断，不静默跳过；逐项核对原始事件内容与已知账本/ACL |
| A05-03 启动与有效组合 | 在完整受控 base/web/CLI/后台组合中正式分发同包 provider；校验最终服务 identity/依赖，消费者和配置恢复在 ready 前不得执行 | profile/home/launcher overlay 覆盖、缺 provider、重复 provider、加载失败和 HMR 不得 fallback；需要提供真实运行组合证据而非空 profile factory |
| A05-04 全部会话入口 | controller create/fork、agents.create/resume/register/enter、Store create/prepare/enter/announce、配置 exactID/cold resume、seed/end-seed 都取得同一持久准入 | 直接调用、过期 prepared、他人空对象、已 reserved/unknown 候选、setup 失败均不能抢 ACL 或未准入发布；实际返回 ID 与请求 ID 分别记录 |
| A05-05 全部持久写者 | create/open(write)/append/flush/close、自动 live 事件、已有 handle、导入/迁移/压缩、归档/workspace 更新和跨进程写者进入同一协议 | 特别覆盖 controller 已返回但 pending 未 flush；冻结时排空已准入工作，prepared 和旧 handle/旧代次迟到拒绝。冻结必须覆盖扫描至权威提交，不能只锁函数调用 |
| A05-06 原操作关联 | actor/规范输入快照/摘要/operationId 在调用前持久；一次派发，可信证据关联实际 ID。fork 默认私有归可信创建者 | 无响应/失败携 ID/返回异 ID/空对象复用/seed 部分写入均查原 ID；同 ID 异参冲突；无关联则 unknown/quarantine，不按差集猜、不重放、不覆盖他人 ACL |
| A05-07 权威提交与 ACK | mode+显式 owner、policy/ACL 修订、代次/撤销、操作最终结果、控制游标及审计 outbox 在可证明的耐久权威提交内；先 commit 后发布/ACK | admission 与 Host return 分开；分库模型不能冒充单提交。持久失败不发布/ACK；ACK 丢失查原结果。Host 副作用先 intent/一次派发/结果证据，再权威提交，无法跨存储原子时保持未知隔离 |
| A05-08 模式并发撤销 | gate 不长期占用撤销 authority；同一协调器提交前重查当前授权/撤销，目标模式只在 applied 时生效 | r7→r8 blocked/unknown→r9 撤销保留原 mode/owner；r9 推进不把 r8 标 applied；目标模式依赖的增权拒绝。shared→exclusive 不清外账号 owner，exclusive→shared 完整回填 |
| A05-09 依赖失效与代次 | 丢依赖立即关同步准入/发布门并持久 block；显式 stop→drain→flush/close；root/domain/provider/authority 各代次及旧引用失效可证明 | 阻塞 raw.close/consumer drain 测中间顺序；block 自身写失败、服务卸载、inflight setup、晚到事件/回调和 provider 复挂均失败闭合。持久 fencing token 与进程内计数区分 |
| A05-10 启动与恢复解封 | 启动先恢复 block；全域 catalog/operation/ACL/实际事件对账，当前授权复核和持久 CAS 新代次完成后，由明确恢复操作开门 | pending=0、已知 suffix 相等、第二代 provider ready 均不足；未知 extra/prefix、未登记 operation、stock writer 新事件或冲突必须归账/隔离，不能自动解封 |
| A05-11 崩溃和耐久矩阵 | 对 intent/派发/seed/flush/mark/ACL/Host 返回/权威 commit/发布/ACK 每个窗口注入进程退出及存储错误，重复启动结果一致 | 覆盖 fsync/replace/目录持久化或数据库相应保证、磁盘满、block/mark 写失败、跨进程/HMR/raw loss；进程 exit 不冒充断电。目标平台不能支持所需耐久语义则保持 blocked |
| A05-12 实际组合与交接 | 在获准环境验证标准桌面/CLI/后台/配置恢复/已有历史、真实 WorkspaceRegistry/projection、部署参与者审计、安装升级与恢复切换；冻结版本/产物 hash | 当前 GUI 实际加载版本需单独证据；临时隔离组合不替代。输出能力报告逐项通过/失败/未执行，模式开关只读取消费完整权威门槛 |

A-05 **真实能力关闭**须同时具备这些实现与证据，不能先开放再用事后扫描弥补泄漏。以上 12 项不全部作为 B 编码的前置：2026-11-18 用户已授权按[研发准入与能力门分离](phase-b-entry.md)安排 B/C/D 的生产支撑实现，避免 A 等待后续实现、后续又等待 A 的循环。本文作为当时路线复核保留原实测范围；完整 A 能力、初始平台模式和模式转换仍不得标通过。后续生产接线和实际启用继续受能力门及授权约束。

## 6. 其他 A 项的独立状态

| 项目 | 本次核验 | 结论限界 |
| --- | --- | --- |
| A-01 模式 owner | 当前 payload 强制 exclusive owner/shared null；摘要查重、恢复和 r9 保留 owner 回归通过 | 共享基础修复有证据；生产模式事务未实现，不随 A-05 路线关闭 |
| A-02 签名时间 | 具体签名载体、用途/请求/origin/audience、同 boot RTT、回放和回拨回归通过 | 可信 HTTPS 根引导及锚点/消费高水位的耐久接线仍是消费者验收项 |
| A-03 密钥寿命 | key/keyset 覆盖已接受对象完整窗口；轮换水位、不可提前移除和缺失历史拒绝回归通过 | 生产签发全局 maxSignedExpiresAt 与防回滚存储尚待消费者证明 |
| A-04 Serve/Android | 历史 Node 15 项、JVM 31 项的证据层次不变；本轮只核对 native 源码 hash 与 manifest | **真实 Serve、Android 系统 CA/内嵌 Go 网络/设备生命周期仍未执行**；不因宿主测试关闭 |
| A-06 严格解析 | descriptor snapshot 仅复制自有 data descriptor；Proxy Get/toJSON=0、返回快照隔离回归通过 | 当前共享基础缺陷已修复，不能把内存对象陷阱回归当成生产全链路验收 |
| A-07 proof 容差 | +5000ms 接受/+5001ms 拒绝、绝对到期拒绝、真实 authority key 不提前激活回归通过 | 不延长已确认绝对到期 |
| A-08 共享回执 | 专属签名用途、op/session/owner/名单摘要/ACL 修订/nonce、跨作用域拒绝及原 ID 查重回归通过 | CAS callback 是接口和内存夹具，不能冒充生产原子事务/审计 |
| A-09 SDK 夹具 | 真 NativeToolExecutor + ToolRuntime 的定向测试本次通过，保留 owner/Host policy/跨目标断言 | 本次没有重跑全部 bridge；此前 449 pass 是历史结果 |
| A-10 证据准确性 | 原宿主说明已准确为“同一 controller 两次并发”；本轮 shared-root 另有独立 Context/子进程实证 | 后者不升级为全部真实桌面入口覆盖 |

这些结果分别支持相应工程整改，不改写原独立审查的历史结论，也不自动宣布 A-01～A-10 整体验收通过。设备缺口、生产事务和实际部署条件继续单列。

## 7. 文档交付检查

本轮新增本文，并同步实施证据第 16 节、工程契约第 7 节、主设计及 bridge-probe 入口；修正实施证据头部的旧整改状态和 SDK 判断，保留历史运行结果。`pnpm docs:check`：111 Markdown、1293 个本地链接、0 errors；检查器不校验标题 anchor，新增引用已按实际标题核对。`git diff --check` exit 0，仅既有 LF/CRLF 提示；新增本文另行读取审阅并检查空白/冲突标记，不以 tracked diff 代替新文件检查。未修改产品源码、测试或 lib，未 commit/tag、推送、部署或操作真实环境。
