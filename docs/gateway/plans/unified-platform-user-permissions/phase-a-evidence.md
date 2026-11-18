# 阶段 A：实施证据与交接

状态：当前维护（实施与复核记录）。所属模块：mobile-protocol、跨模块探针。更新：2026-11-18。对应[主设计工作项 1–6](../unified-platform-user-permissions.md#工作项拆分)、[契约材料](phase-a-contracts.md)与[独立验收](phase-a-review.md)。独立验收第 9 节为限协议与隔离研发准备的条件通过，历史不通过及受限运行结果保留。用户已授权调整研发前置；A-11/A-12/A-13 后续修复、复跑和准入结果见[第 17 节](#17-阶段-b-研发准入整改与复跑2026-11-18)与[阶段 B 隔离准入](phase-b-entry.md)。阶段 B–E 代码尚未开始。A-05 插件路线可实施、生产能力未完成；A-04 真实 Serve/Android 与 A-05 整体验收仍未关闭。下文历史实验不能替代完整能力验收。

## 1. 基线与授权边界

仓库基线 `3a16f2bb9864f167e3c2c1290d1e0b460d39f616`，工作目录为 `D:\dev\agent_dev\dsh-mobie-control`。Windows x64，Node `v24.14.1`，pnpm `11.7.0`，现有 TypeScript `5.9.3`。按根/文档 AGENTS、根 README、文档规范、共享架构/协议/兼容/安全及 bridge/App/Gateway 当前指南核对。

开始时已有 README、文档中心、Gateway 索引、功能矩阵和 Tailnet 旧计划改动，以及未跟踪的 Gateway plans；这些属于此前设计工作，未清理或回退。本阶段只在其基础上添加 A 的引用/范围修正。主设计已确认产品规则不重议。

本次授权包括独立协议基础、探针和测试；不包括生产消费者、平台服务、设备安装、Tailnet/Serve 配置、当前服务重启、部署、commit/tag 或推送。没有使用用户真实会话进行消息、工具或审批测试。APK 离线签名和现有 v1 行为不变。

## 2. 变更与证据入口

| 内容 | 实现或材料 | 范围 |
| --- | --- | --- |
| 协议冻结 | [契约](phase-a-contracts.md) | 类型、签名字节、challenge、时间/keyset、拒绝顺序、控制/撤销/未知恢复、后续接口 |
| 共享基础 | [协议包入口](../../../../packages/mobile-protocol/src/index.ts) | 新版独立导出；当前 v1 消费者未接线 |
| 宿主实验 | [隔离探针](../../../../tools/bridge-probe/phase-a-host.mjs) | 直接导入已安装 controller/query 产物；Agent、存储等外围为夹具，无真实会话或模型执行 |
| 网络实验 | [TLS 反例测试](../../../../tools/tls-lab/phase-a-platform.test.mjs)、[网络设备复现材料](../../../../tools/tls-lab/phase-a-platform-evidence.md) | Node 本地独立 CA 与 loopback，Android/Serve 仍待真实设备 |
| 同步说明 | [主设计](../unified-platform-user-permissions.md)、[协议参考](../../../shared/protocol.md)、[兼容](../../../shared/compatibility.md)、[权限](../../../shared/security.md) | 区分 A 已实现基础与 B–E 未接线，保留当前产品职责 |

不保存真实 token、私钥或不可移植临时日志。探针运行目录只作本机夹具，正式结果以本文和可复现源代码定位；重跑产生随机 ID/时间，不要求逐字相同。

## 3. 宿主版本、隔离结果与阻断

已只读核对运行进程命令行指向已安装 `@deepseek-ai/dsh` 的 `lib/bin.js web`；包版本为 `0.2.2-rc.1`。安装根为 `C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh`。controller/query/session/workspace 均 `0.2.2-rc.1`，Cordis `4.1.0`；精确加载路径、8 项 SHA-256 及案例见[宿主证据](../../../../tools/bridge-probe/phase-a-host-evidence.md)和[可移植 JSON 摘要](../../../../tools/bridge-probe/phase-a-host-results.json)。controller 磁盘 SHA-256 为 `4cf6c66e65cce865d270fa89405b96d048ffa62e493e4ffbd1a826be2207a4cd`。运行进程命令行不证明其内存 controller 与磁盘逐字相同；没有重启或热替换当前宿主。

探针只写自身唯一运行目录；真实导入的 controller/query 使用合成 Agent、持久层、workspace/projection 等外围依赖，不实例化真实 Agent、不加载插件或请求模型。超时是调用方 `Promise.race`；崩溃在独立子进程注入，不能写作完整宿主磁盘持久化验证。

最终隔离运行 `2026-11-17T06:40:52.202Z`：18/18 通过。live/cold 空对象可复用，已开始/归档对象返回不同 ID；无 ID 重复 create 生成两个对象。create/fork 的 workspace 挂接失败携 `details.sessionId`，普通发布后错误为 `gateway/internal` 且 `details={}`；caller 超时不取消宿主完成。独立子进程在合成发布后 exit 86，调用端无结果，不能据旁路夹具文件自动认领。真实 query 合并 3 条合成持久记录，controller 公共 list 仅返回 2 条，遗漏 cold 无 cwd；同 ID 的局部串行化与**同一个 controller 的两次并发随机 ID 创建**都不提供全局围栏。此处按独立审查 A-10 更正；原探针没有第二个 controller，也没有真实桌面入口。

已确认需要保持 blocked 的能力边界：公共完整历史/隐藏枚举与水位、桌面/CLI/插件全入口全局创建围栏、响应丢失后的可靠 operation 关联均不能从当前接口推导。列表差集、双扫描、指定 sessionId、空对象重用均不足以建立模式转换可用性。初始模式启用同受门槛约束。后续宿主依赖是完整带水位 inventory 与覆盖全部创建入口的 crash-safe creation fence；没有这些能力时返回 blocked，不改变原模式，撤销继续推进。

## 4. 网络实际结果与设备缺口

已运行 `node --test tools/tls-lab/phase-a-platform.test.mjs`：15 pass、0 fail（父测试 1、子测试 14）。正向控制保持原 DNS 的 SNI/HTTP Host；未知 CA、已过期可信证书、错误 SAN 分别观察到 `UNABLE_TO_VERIFY_LEAF_SIGNATURE`、`CERT_HAS_EXPIRED`、`ERR_TLS_CERT_ALTNAME_INVALID`，均 1 TCP/0 HTTP。301/302/303/307/308、跨端口/域名/降级/同 origin 全拒绝；可达 sink 仅收到一次无凭据控制请求，重定向未增加其连接数。

此结果只证明探针所用 Node TLS 栈和策略。当前 Android bridge client 采用 SPKI pin 和自定义 hostname verifier；它不能直接复用为平台 HTTPS。内嵌节点源码保留 FQDN 经认证 SOCKS 到 network map/Netstack，未见产品平台独立 client。此前只查 PATH/常规环境变量而写“未发现 SDK”不准确：整改已按仓库环境指南确认 `D:\dev\android-sdk`、`D:\dev\jdk-17` 和 adb 存在，先前设备枚举为 0；本次路线复核没有重复设备查询。仍缺受控 Mac Serve origin、可用 Android 设备及独立平台原生入口，设备 DNS/路由/SNI/系统 CA/hostname/redirect/generation 项全部未执行。后续离线 JVM 原型及其边界见[原生实验](../../../../tools/tls-lab/phase-a-platform-native-evidence.md)；具体只读采集命令、所需输入和设备反例预期见[网络材料](../../../../tools/tls-lab/phase-a-platform-evidence.md)。

没有关闭 TLS 校验、安装 CA、走公网、修改业务配对白名单、修改真实 Serve/Funnel/Tailnet 配置来消除缺口。真实验证须使用独立实验环境和平台原生入口；普通 fetch、系统浏览器或 Node 结果都不能替代。

## 5. 验证台账

全部从仓库根执行；最终协议测试包含新握手、wire 入口与固定公开向量的构建产物校验。App 导出仅 JS/Hermes，不是 APK 或设备验收。

| 命令/检查 | 实际结果 | 限界或后续 |
| --- | --- | --- |
| `pnpm exec tsc -p packages/mobile-protocol/tsconfig.build.json --noEmit`（最初尝试） | 失败于 pnpm 自动依赖预检，未执行 tsc | `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`；未设 CI、未安装/更新依赖 |
| 直接现有 `node node_modules/typescript/bin/tsc -p packages/mobile-protocol/tsconfig.build.json --noEmit`（协议初稿） | 通过 | 最终以完整 build/test 为准 |
| `node --test tools/tls-lab/phase-a-platform.test.mjs` | 通过：15 pass / 0 fail | 不等于 Android/Serve |
| `node tools/bridge-probe/phase-a-host.mjs --runtime-root <安装根>` | 通过：18 pass / 0 fail | 外围夹具；完整宿主/真实桌面未验证 |
| `pnpm --filter @dsh-mobile/protocol build`、`pnpm test:protocol` | 通过：116 pass / 0 fail / 0 skip | 跟踪 lib 已重建；旧 v1 回归仍在同一套测试中 |
| `pnpm build:bridge`、`pnpm build:gateway` | 通过 | consumer lib 重建，未接线平台协议 |
| `pnpm typecheck:bridge`、`pnpm typecheck:app`、`pnpm typecheck:gateway` | 全通过 | 使用现有依赖 |
| `pnpm test:bridge` | **失败**：449 tests，448 pass / 1 fail / 0 skip | 见下方已安装宿主执行器夹具失配；没有隐藏或改写失败 |
| `node --test packages/dsh-mobile-bridge/test/device-sdk-prototype.test.mjs` | 同一失败单独复现：0 pass / 1 fail | 测试未修改 |
| `pnpm test:app` | 通过：1853 pass / 0 fail / 0 skip | 设计母图缺失时 identity 子断言跳过，见下方限制 |
| `pnpm test:gateway` | 通过：72 tests，70 pass / 0 fail / 2 skip | Windows EPERM，无法创建文件符号链接的两项显式跳过 |
| `pnpm --filter @dsh-mobile/mobile export:android` | 通过 | 888 modules；Hermes bundle + assets 导出至忽略目录；不生成 APK、不证明设备 |
| `pnpm docs:check`、`git diff --check`、新增/未跟踪文件审阅 | 通过：107 Markdown / 1102 本地链接 / 0 错误；33 新文件无尾空白或冲突标记 | 人工审阅新 src/lib/test/probe/证据、公开向量与运行目录忽略规则；外链与 heading anchor 不在检查器覆盖内 |

pnpm 11 的 `verifyDepsBeforeRun` 默认尝试自动 install；本次为保留已有依赖，在最终验证进程中使用 `pnpm_config_verify_deps_before_run=warn`，保留过期状态警告并实跑既有工具，不写仓库配置、不自动 purge。若实际运行暴露缺失依赖，将分别记录失败/未执行，不能把预检警告改写成测试通过。

bridge 的单项失败位于[既有 device SDK 测试](../../../../packages/dsh-mobile-bridge/test/device-sdk-prototype.test.mjs)第 42 行：`ToolExecutorUnavailableError: The selected tool executor is unavailable. Load an executor in this composition before running the agent.`，code=`TOOL_EXECUTOR_UNAVAILABLE`。测试只创建 ToolRuntime；已安装 `@deepseek-ai/dsh-tools/lib/index.js` 第 624–642 行的 selectExecutor/execute 要求显式 executor contribution。单独重跑仍失败，发生在该测试实际工具断言前；本阶段未改此测试、执行器或宿主，故整套 bridge 回归不能记为通过。后续须在隔离测试 composition 对齐安装 SDK，不能靠修改真实运行宿主消除失败。

App 的设计资源测试在母图 `D:\dev\agent_env\coucou\design\avatars\bundle\png\whale-maid-1024.png` 缺失时打印 skip identity assertions，该父测试仍 pass，Node skip 计数不含这个内部跳过。SQLite experimental、MODULE_TYPELESS_PACKAGE_JSON 和 NO_COLOR/FORCE_COLOR 警告不导致本轮命令失败；不把警告自动当验收失败或清理已有环境。

## 6. 不变量与尚未执行的故障

[契约 §9](phase-a-contracts.md#9-故障注入与后续验收矩阵)是完整注入点/未来验收预期。已执行反例定位于[平台契约测试](../../../../packages/mobile-protocol/test/platform.test.mjs)、[实体测试](../../../../packages/mobile-protocol/test/platform-entities.test.mjs)、[wire 测试](../../../../packages/mobile-protocol/test/platform-wire.test.mjs)、[握手帧测试](../../../../packages/mobile-protocol/test/platform-handshake.test.mjs)及[握手真实签名测试](../../../../packages/mobile-protocol/test/platform-handshake-crypto.test.mjs)。最终审阅复现了非标准数组原型继承 `toJSON` 可在对象校验后替换返回数据的问题；已要求标准数组原型、逐项可枚举数据描述符，并回归继承钩子不执行、隐藏项/稀疏项拒绝。规范 wire 入口与直接对象解析均有独立测试：

| 项 | 已执行并通过的范围 | 不得外推的能力 |
| --- | --- | --- |
| A01 | L1 拒绝，L2/其他 host 不误伤；retainUntil 前不清理；登录实体 15min token 与绝对登录期限分开 | 签发/logout 的 DB 串行事务未执行 |
| A02 | r8 blocked/unknown 恢复保留原模式；r9 撤销通过；依赖目标模式的增权拒绝；策略修订/epoch 不回退 | 全入口模式提交协调与持久覆盖层未执行 |
| A03 | 同 ID 同参复用、异参冲突；旧 expectedRevision 拒绝；终结不重放 | 跨进程唯一调度与持久账本未执行 |
| A04 | 真实 Ed25519 用途/audience/issuer/未知 kid/钥用途/旧 keyset/同 kid 换钥拒绝；到期零容差；挑战绑定字段/回放；重复键/UTF-8/别名拒绝；公开固定向量逐字验证 | 首钥 HTTPS、持久挑战 CAS、重启时钟和 keyset 墓碑存储未执行 |
| A05 | unknown create/fork 不重放，不覆盖已有/他人空 ACL，不认领未知候选；宿主探针超时/失败携 ID/子进程退出边界 | 完整宿主磁盘链路、实际 ACL/result 原子提交未执行 |
| 新旧协议 | v1-only/缺必需能力/schema 错/错证明方向的帧解析拒绝；握手判定覆盖禁用/旧 epoch/过期策略 | 真实 ready/supersede/snapshot 顺序和移动端旧新互通未接线，须 C 集成证明 |

尚无业务存储/ACK/消费者的 B01–B04、C01、D01、E01 全部未执行。

持久化失败不发布、不 ACK、commit 后崩溃恢复和 ACK 丢失按原 ID 对账已冻结为接口边界；在尚无后续持久 store 的本阶段，任何内存 decision helper 都不能证明 fsync/SQLite/进程恢复。不能把矩阵本身当作测试通过。

## 7. 阶段门槛与 B 的输入

A 可交接部分是可复用的契约/严格解析/签名/纯判定、可重跑隔离探针及明确 blocked 路径。A 的真实 Android/Serve 和完整宿主协调门槛尚未满足，不能宣布全部 A 验收通过或宣称模式转换可用。

B 的候选输入为现有实体/签名/keyset/时间/撤销/CAS/ACK 材料，及中心存储/密钥/时钟/长轮询依赖；必须先按独立审查补齐契约缺口和回归，不能将其当作已完整冻结。模式能力继续 blocked，直至 bridge 所提供的宿主侧能力或必要的正式扩展补齐可靠关联、严格库存和全入口围栏；真实平台网络证据另补。本次不自动开始 B。

独立验收优先检查：签名期望上下文是否由调用方固定；旧 kid/修订/时间高水位是否持久防回放；禁用与逐登录撤销是否分别检查；r8 blocked/unknown 是否污染 r9；空对象/丢响应是否被误当幂等；提交/发布/ACK 是否真为单提交边界；Node/夹具证据是否被误写为真实设备/完整宿主能力。

## 8. A-05 追加核查：bridge 插件优先路线

2026-11-17 16:09 起按用户确认路线继续：优先在 bridge 包内提供库存、协调与恢复能力；只有证实正式扩展点不足，才提出 DSH 最小接口补充。代码归属不能替代能力证据，也不因为现有业务插件缺少接口就断言必须修改 DSH 核心。未改当前宿主安装产物、profile 或运行服务，未读取真实会话。本节不关闭 A-05。

### 新的隔离运行结果

从仓库根执行，安装根为本机实际路径，换机应替换参数：

```powershell
node tools/bridge-probe/phase-a-plugin-hooks.test.mjs --runtime-root C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh
```

[新增探针](../../../../tools/bridge-probe/phase-a-plugin-hooks.test.mjs)直接导入实际安装的 Cordis `Context`、`SessionStore` 与 `createScope`，通过正式 `ctx.plugin(...).await()` 加载 provider。所有会话仅在独立内存 context 内，未使用 Agent、真实持久层、模型、网络、工具或审批。最终 **7 pass / 0 fail / 0 skip，exit 0**。安装 DSH `0.2.2-rc.1`、Cordis `4.1.0`、Node `v24.14.1`；探针在 stdout 输出相对安装路径和 SHA-256：

| 实际导入产物（相对安装根） | SHA-256 |
| --- | --- |
| `node_modules/@deepseek-ai/dsh-session/lib/index.js` | `6fad466aa1f7aa64bfa038681ead5721f66c88e9891e25d357d2b8edbccd5494` |
| `node_modules/@deepseek-ai/cordis/lib/index.js` | `627409afa06a265f7253200d3bc4648e88805c39fd3768568eb9b9518a31fe8f` |
| `node_modules/@deepseek-ai/dsh-scope/lib/index.js` | `2829df71d76e08941457d4dd173eac60783e55354921137c8b75e8b5c0d2ecca` |

观察到：事件同步派发；异步监听的保存尚未完成时，后续发布监听和 create 返回都已发生；异步拒绝仅 warning；同步否决虽回滚 store，却不能收回此前监听器看到的 ID；只包 bridge create 会被直接 store 调用绕开；额外 `meta.bridgeOperationId` 不进入当前 header。正向原型为 **bridge 提供自定义 SessionStore provider**：同步 fence 同时拦住 `create`、直接 `prepare` 及“围栏前 prepare、围栏后 enter”，释放后可正常发布。它证明插件可以承载该接入点，**没有实现持久水位、异步准入排空、完整磁盘扫描或崩溃恢复，不能当作完整 creation fence**。

首次开发运行误用了本 Cordis 不存在的 `ctx.start/stop`（0/5，`TypeError: ctx.start is not a function`）；改为真实 scope/fiber 生命周期后 5/5，再通过正式插件 provider 扩展到最终 7/7。这是探针适配错误，未计入宿主能力失败；没有安装依赖或更改宿主。

### 静态核查的进一步边界

以下均为上述安装根内的源码/类型证据，属于静态核查，未运行完整宿主生命周期：

- `node_modules/@deepseek-ai/cordis/lib/index.js:1366–1400`：跨 fiber 改写既有 service 被拒绝，同 scope 重复 provide 被拒绝；其 `ctx.intercept` 是配置合并，不是任意方法拦截。不能在已经加载的默认 service 旁再注册一个协调器就宣称全入口覆盖。仓库现有 [bundle patch](../../../../packages/dsh-mobile-bridge/cordis.patch.yml)只有业务插件 insert，尚未替换宿主 provider。
- `node_modules/@deepseek-ai/dsh-session-query/lib/index.js:95–118`：公开 `sessionQuery.listSessions` 合并有效持久记录与 live，没有 controller 的 cwd 过滤；它可作为 bridge 库存起点。持久服务可选，缺失时只列 live；不能把这种结果当完整库存。归档另合并 workspace registry 全局 ID，并显式报告孤儿记录。
- `node_modules/@deepseek-ai/dsh-session-persistence-jsonl/lib/index.js:2607–2649,3110–3145`：pending、磁盘和 live 并非一个原子快照；坏头/未知格式可能被跳过。即使扫描两次一致，也不能以逻辑列表为空证明物理历史为空。后续严格 inventory 必须报告这些异常，禁止静默忽略后启用模式。
- `node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js:1569–1574`：seed 持久化在 Session enter/announce 之前，setup 在其后；setup 追加关联标记覆盖不了前面的 fork 崩溃窗口。`node_modules/@deepseek-ai/dsh-session/lib/types/index.d.ts:95–108` 的 plugin records 属 experimental、迁移 best-effort 且随 fork 继承，不能冒充稳定的创建来源凭据。关联需在第一次持久副作用前建立并能重启查询；尚未验证 bridge 自有持久层 facade/provider 能否完整实现。

静态可行的下一原型：bridge 拆出不依赖 controller 的协调入口，通过正式 bundle row 替换/组合公开 `SessionStore` 与 `AgentRegistry` provider，公共 `sessionPersistence` 提供 facade，原 JSONL 在隔离 service 域内使用；在 `create/open(write)` 前等待持久准入，并以同步 `enter` 护栏拒绝无许可对象。该候选可覆盖仅包装 `agents.create` 会遗漏的配置启动私有恢复路径，无需覆写 `initializeAgent/resumeWith` 私有方法。依据为 `node_modules/@deepseek-ai/dsh-base/cordis.patch.yml:1–13` 的 row 替换规则、`node_modules/@deepseek-ai/dsh-agent-loop/lib/types/index.d.ts:116,159` 的私有边界及 agent-loop 的持久化/enter 顺序。**完整组合未加载验证**，JSONL 具体类不是公开导出，不能把私有方法调用当成正式扩展点。直接同步 create/register 没有可信许可时须拒绝；空 live 复用不重新经过创建门禁，另查已有 ACL 与实际操作关联。共享同一数据根的 CLI/profile 和外部导入需要共同的跨进程边界，进程内锁不足。

### 实施分解与退出条件

| 顺序 | bridge 优先的交付范围 | 关闭条件 / 当前状态 |
| --- | --- | --- |
| 1 | 固定安装版本，验证正式 provider 组合；协调模块与移动业务模块可以同包、不同生命周期 | 已有内存 provider 原型 7/7；完整 bundle/Agent/JSONL 组合与依赖启停未执行。不得改运行中服务或 monkey-patch 私有方法 |
| 2 | 在独立工作区/data root 组合真实持久层、query、workspace 与必要 Agent 生命周期；审计 create/fork/恢复/配置启动/直接 store/导入等入口 | 每个入口都能在最早持久或发布副作用前受控，排空已经开始的操作；持久层、库存、归档及 ACL/mode commit 共用可恢复边界。遗漏入口或不支持 service 组合即输出具体最小扩展点，保持 blocked |
| 3 | bridge 自有严格库存、操作账本与恢复证据；账本关联实际返回 ID，不把指定 ID 当幂等 | 空/冷/无 cwd/隐藏/归档/孤儿/坏头/未知格式全有结果或明确异常；同 ID 同参复用、异参冲突，创建到提交各窗口 kill 后仅唯一可信关联或 unknown，无差集猜归属、无重放、无覆盖他人 ACL |
| 4 | 全入口围栏、单提交和生命周期验收 | 两独立 controller 与其他创建来源竞争、跨进程/导入修改、围栏丢失/重启、提交失败、r8 unknown 时 r9 撤销均有实测证据。无法证明完整覆盖则不提交模式。真实桌面 UI 竞争仍须另验，不能用 Node 两次调用替代 |
| 并行 | 整改 A-01/02/03/06/07/08 的契约/签名缺陷与 A-09 隔离 SDK 测试；补 A-04 实验设备证据 | 本轮未修改这些实现。A-10 已按实际“同一 controller 两次并发”收窄措辞，不代表获得多 controller 证据 |

bridge 业务停用期间不为平台权限主动禁止桌面创建；重新启用必须先对账，不能因一次启动扫描就恢复平台授权。协调 provider 本身的卸载/重载、是否影响其他依赖属于下一轮隔离生命周期验证，当前不承诺无感热替换或自动回落。全部 A 问题完成整改并补验后再交独立复验；不自动进入 B–E。

本轮仅新增探针并修正文档，没有改产品源码/跟踪 lib，因此没有重跑三个产品构建或把前表历史回归记作本轮通过。最终复跑插件探针 7/7；`node --check`、`pnpm docs:check`（108 Markdown、1186 本地链接、0 错误）、`git diff --check` 均通过；审阅新增探针，并检查全部 35 个当前未跟踪文件，尾随空白/冲突标记 0。文档检查器不检查 heading anchors，新增链接锚点对应本节标题；旧 lib 的 LF/CRLF 提示未通过清理用户工作区来消除。

## 9. A-05 真实 provider / JSONL / 崩溃窗口追加实验

按用户继续测试的授权，在 2026-11-17 16:26 起将第 8 节路线推进到正式 provider 组合、真实临时 JSONL 和独立 SQLite 协调账本。**结论仍是 A-05 blocked；测试通过包含对已确认缺口的断言，不能等同于功能可用。** 本轮只新增 tools 下的隔离实验并更新证据/契约说明；未改产品接线、安装产物、当前服务/profile、Tailnet 或设备。历史构建/协议回归不当成本轮重新执行。

### 可复现入口与实际边界

全部从仓库根执行；runtime-root 必须显式指定本机安装目录，版本锁定 DSH `0.2.2-rc.1`，Node `v24.14.1`。临时存储均由 `mkdtemp` 建在 OS temp，helper 验证 canonical root 严格位于 temp 下；清理前检查目标，scope 先卸载再删除。没有读取真实会话、请求模型、执行工具、制造审批或网络连接。

```powershell
$env:DSH_PHASE_A_RUNTIME_ROOT='C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh'
node --test tools/bridge-probe/phase-a-jsonl.test.mjs
node --test tools/bridge-probe/phase-a-agent-provider.test.mjs
node tools/bridge-probe/phase-a-coordination.test.mjs --runtime-root $env:DSH_PHASE_A_RUNTIME_ROOT
```

| 入口 / 实际组成 | 最终结果与限制 |
| --- | --- |
| [JSONL helper](../../../../tools/bridge-probe/phase-a-jsonl-fixture.mjs) + [JSONL/库存测试](../../../../tools/bridge-probe/phase-a-jsonl.test.mjs)：真实公开 Config/apply、Context、SessionStore、SessionQueryEngine、storage/json/domain、WorkspaceRegistry；`ctx.isolate/provide` 组合原 JSONL 与公共 facade | lead 复跑 **10/10 pass，0 skip，exit 0**。只覆盖未压缩 v4、临时 root、provider 重载；未实现严格库存或历史格式迁移 |
| [Agent provider 测试](../../../../tools/bridge-probe/phase-a-agent-provider.test.mjs)：真实 SessionStore、AgentRegistry、AgentLoop；显式假的 projection、内存 persistence、systemPrompt，llm/tools 访问直接报错 | 最终 **12/12 pass，0 skip，exit 0**（含真实配置 AgentLoop 卸载/重装；lead 最终复跑见本节末）。不能把真实 AgentLoop + 假外设记为完整宿主或生产 HMR 安全证明 |
| [协调原型](../../../../tools/bridge-probe/phase-a-coordinator.mjs) + [协调/崩溃测试](../../../../tools/bridge-probe/phase-a-coordination.test.mjs)：真实 JSONL + 自定义 SessionStore + facade + SQLite WAL/FULL 临时 sidecar | lead 最终定向复跑 **19/19 pass，0 skip，exit 0**。包括普通 live 事件绕过围栏这一反例；只对参与原型的显式调用成立，不是全宿主协调器 |

每套探针输出实际导入产物的相对路径与 SHA-256。沿用第 8 节三项 hash，并新增以下关键安装入口（路径相对同一 runtime-root）：

| 实际导入产物 | SHA-256 |
| --- | --- |
| `node_modules/@deepseek-ai/dsh-session-persistence-jsonl/lib/index.js` | `69efef5f84dddf947032bc1425067878fa610416c8885acde2ded9b01230c9b7` |
| `node_modules/@deepseek-ai/dsh-session-query/lib/index.js` | `76ce2944e561c12f48b5e240d68cafe54ce6d667b1d20722e6939ed834489939` |
| `node_modules/@deepseek-ai/dsh-workspace/lib/index.js` | `931ca0cb10c5102066c7723690a887f0e6e8e7ab0ffdee1a782686745b0b934f` |
| `node_modules/@deepseek-ai/dsh-agent/lib/index.js` | `8673b5cfadfbb6e6ce0bcb341d0ea2877adc2986eab1c2b6c8baf32726534c92` |
| `node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js` | `a6fa8e0c7c90191caf5f4a3bb5c624a86e9845cf3c79d020b71420d0e20ae4c1` |
| `node_modules/@deepseek-ai/dsh-session-persistence/lib/index.js` | `cc0b6d3a224133af611b428d5a49020e300f86c3b4ba28037aeb219029bde3eb` |

### 已实测的正向能力与反例

1. **持久返回边界。** JSONL `create` 返回 pending，当前 provider 的 list/query 可见，独立 provider 不可见；显式 handle.flush 后才形成可跨 provider 读取的文件。create 后未 append/flush 就 close 会丢弃。真实 write/append/flush 经重载可读；第二 writer 拒绝、read-only flush 拒绝。因此 `create` 返回本身不能当持久操作回执。
2. **物理库存缺口。** 无 cwd 的有效会话在 `_no-cwd` 可列读；坏 JSON 头和未来 v999 文件实际存在，但 backend.list/query 返回空，显式 open 才拒绝并报告格式。有效头配坏正文可列出、query.read 失败。真实 workspace archive 状态可重载，但 raw list/query/open(write) 仍可访问归档会话。归档状态不等于存储层授权，成功的逻辑 list 不证明物理完整。
3. **正式 Agent 入口。** 无 permit 的直接 create/prepare/register/enter 在公布前被拒绝；可信 permit 绑定精确 ID、当前 generation 与同一 live Session。真实 AgentLoop 的 fresh create、permitted resume 均经过公开 provider。未加持久层前置护栏时，resume 已 open(write)/read/追加修复事件，随后才被 SessionStore.prepare 拒绝；加 facade 后在 open 前拒绝。配置恢复绕过公开 agents.resume，但仍经过 persistence facade。有界子进程另验证配置 exact sessionId 首次创建 idle Agent→公开 scope.dispose→两 registry 清空→同配置重装并真实 resume→不同 Agent 对象→再次 dispose，验证 2 次 handle close、startup/resume 来源与 8 个生命周期事件；外设及持久层仍为显式内存夹具。测试未覆盖真实 controller/fork、桌面 UI、ACP、CLI、后台任务与所有 profile 的完整组合。
4. **参与者账本与发布。** 原型先 intent→dispatch 候选 ID→真实 JSONL flush→header 摘要 receipt→同一 SQLite 事务写私有 ACL/准入记录，再 enter/announce。`committed` 在此只表示 ACL 准入提交，不能当完整 BusinessOperation/Agent 已成功返回。相同 ID 同参只查询，异参冲突，已有他人空会话 ACL 不覆盖；exclusive 的选定 owner 会参与准入；跨 operation 借用保留 write handle 被拒绝。mode 与 revision 的事务失败回滚；未解决操作阻止 mode commit。摘要仅实验 JSON 参数，未替代共享协议的规范摘要。
5. **参与者围栏与撤销。** 一次 facade create 在 dispatch 后暂停，围栏可见 inflight=1，第二个同 SQLite 文件连接拒绝新操作，提交 mode 拒绝；恢复 I/O 后只留下 host_recorded，保持无 ACL/无公布，未知项继续阻止 mode commit。围栏期间 L1 撤销仍写入。这里只证明两个连接服从同一账本，不是跨进程/所有数据根写入者的全局 fence。
6. **六个进程退出窗口。** 独立子进程在 intent、dispatch、raw create、flush、receipt、ACL commit 后 `process.exit(86)`，不走 finally；父进程重开 JSONL/SQLite。前三个窗口无持久 session 文件，flush 后文件存在，receipt 后有原 ID 证据，commit 后有私有 ACL。重启默认 boot_blocked；不明结果以原 ID 返回 unknown/host_recorded，不重复调用宿主、不猜测归属。已有 fence 不被通用 reconcile 清掉；reconcile 只允许 boot phase，旧 generation 的 I/O 完成不把重置后的计数减为负值。子进程有 10s watchdog，终止后等待 exit，再清理临时根。此为正常进程终止后的恢复实验，**不是断电/磁盘故障、完整 Agent fork 崩溃或生产 ACK 耐久性证明**。
7. **关键未解决：live 事件旁路。** 保留真实 writer，先发布 Session，再 fence（drained=true/inflight=0），普通 `appendPluginRecord` + `sessions.flush` 仍写入真实 JSONL。安装入口 `dsh-session-persistence-jsonl/lib/index.js:421–431` 直接监听 `session/event`/`session/flush` 并 enqueue/drain/flush；只隔离 `sessionPersistence` service 没有隔离这些事件。因此当前 facade 的显式 handle I/O 排空不能推导 live I/O 排空。原始 backend 被直接调用的绕过也有独立反例，不能把普通 live 事件归入“只是不受支持的 raw 调用”来忽略。

### 失败、修正与仍未执行

开发首跑 JSONL 9/10：fixture 使用 turn=0 被真实 v4 关系校验拒绝，改为 turn=1 后 10/10；协调首跑 11/12：原测试期待 ACL guard，但真实 live SessionStore 更早拒绝同名对象，改为分别验证 raw facade 的 ACL 拒绝与 live 冲突；新增 live 事件反例首跑 17/18：plugin record type 未带 `plugin:`，修正合法 fixture 后通过。只读审查发现的原型句柄未绑定 session、独享 owner 未消费、announce 间隙、create 失败 inflight 未结算及重入 reconcile 计数问题，均补了 guard 和反例后最终 19/19。**真实 live routing 旁路保持为已复现缺口，没有用测试预期改名成已修复。** Node SQLite experimental warning 如实保留。Agent 套件的中间复跑曾 11/12、配置子进程 7s watchdog 到期：探针用额外的 ready 监听器等待已错过的配置事件，清理后出现的事件又被误读为卸载停滞。修正为先让 Cordis init 释放、再以真实 registry 状态确认启动，并验证完整公开卸载/重装。**原“宿主 unload hang/startup stall”判断撤回；该夹具失误不能当作宿主缺陷或已验证的反例。**

下一步仍优先落在 bridge 包：先让自有持久 provider 或正式事件隔离/转发组合同时管住 live event、flush、close 和最早 create/open(write)，证明不再绕过且不会丢事件，再实现严格物理 inventory 与完整生命周期。不能只增加 facade 方法锁。只有正式扩展点实证不足才提出 DSH 最小接口；不覆写私有方法。全入口/跨进程/外部导入、生产账本单事务/ACK、真实桌面并发、fork 返回 ID 关联、模式转换及设备链路尚未获得本轮验收证据，维持原有 blocked/unknown 与撤销可推进规则，不开始 B–E。

本节最终 lead 复跑：JSONL **10/10**、Agent provider **12/12**、协调/崩溃 **19/19**，均 0 fail / 0 skip / exit 0。最后一次 Agent provider 复跑约 1.22s，包含有界配置生命周期子进程；它以 5ms 轮询公开 registry、2s ready deadline 和 7s 总 watchdog 防止失去进展。五个新增实验模块已逐文件读审并通过 `node --check`；`pnpm docs:check` 最终 110 Markdown / 1232 本地链接 / 0 errors，`git diff --check` exit 0，当前 92 个新增文件的尾空白/冲突标记检查为 0。标题锚点与外网不在 docs checker 范围。本节没有重跑产品构建、类型检查或全量产品回归，也不代替第 10 节另一组整改结果。

## 10. 独立审查整改（16:22 起）

本次按用户授权整改 A-01–A-04、A-06–A-10；A-05 先验证 bridge 提供正式宿主 provider 的路线。[独立审查](phase-a-review.md)保留原“不通过”、复现和历史 hash，不用开发自测改写独立结论。本节是新证据，以最终命令状态为准。

| 审查项 | 本次改动与证据 | 当前限制 |
| --- | --- | --- |
| A-01 | mode payload 显式 owner/null；owner 进入去重/CAS/恢复目标，限制性后续操作保持原 owner/mode | 消费者 applied commit 与实际全入口模式转换未接线 |
| A-02 | `platform-time` 签名载体与固定 POST 端点；随机请求全回显、受信 origin、≤10s 单调往返；同 boot 锚点及持久高水位不匹配拒绝 | time/nonce 原子存储、真实 Android 时钟恢复须 B/C |
| A-03 | 首次接受检查 key/keyset 完整覆盖对象寿命；签发 guard、kid 历史端点/最晚签名期限、轮换与删除约束 | 私钥签发事务和 keyset 分发上线未做 |
| A-04 | [真实 socket factory + OkHttp JVM 实验](../../../../tools/tls-lab/phase-a-platform-native-evidence.md)；设备输入/输出闭合 schema 与系统 CA/Serve 验收步骤 | 设备枚举为 0；没有已配置 Mac Serve origin、平台 native 入口；真实链路仍未执行 |
| A-05 | [bridge provider 隔离组合证据](../../../../tools/bridge-probe/phase-a-host-coordination-evidence.md)，12/12；真实官方 JSONL、Store、AgentRegistry/Loop/ProjectionRegistry 的 idle create/seed child/dispose/resume，三个进程退出点；[17 项产物 hash 与结果](../../../../tools/bridge-probe/phase-a-host-coordination-results.txt) | 继续 blocked；仅 llm/tools/systemPrompt 为 idle stubs，配置拒绝负例使用 projection 替身。全局写者 lease、严格物理库存/原始 workspace domain、operation/ACL/mode 单事务及 re-enable 对账未实现。现有正式 provider 路线可组合，尚无需 DSH 扩展提案 |
| A-06 | core/entity/handshake/canonical/signing 统一 descriptor snapshot，对同一快照验证并返回；不 Get/toJSON 原对象 | 对象层防 hook 不代替 wire 重复键拒绝；正常 JSON wire 仍走 canonical 入口 |
| A-07 | identity proof 直接检查挑战窗并验可信绑定钥，不再制造从未来 issuedAt 激活的 synthetic key | 不放宽真实平台 key.notBefore，也不给到期加容差 |
| A-08 | `session-share-receipt` 独立用途，原 ID/host/session/owner/目标摘要/ACL revision/nonce 全绑定；目标规范字节与消费 CAS 接口 | nonce/ACL/result/audit 单提交须消费端实现；unknown 不重放 |
| A-09 | [SDK 测试夹具](../../../../packages/dsh-mobile-bridge/test/device-sdk-prototype.test.mjs)贡献真实 NativeToolExecutor；保留作用域/owner/跨回合/新目标失效并加强 policy 拒绝断言 | 只改隔离测试组合，没有改变实际宿主执行器 |
| A-10 | 宿主源码/JSON 摘要/报告统一为“同一 controller 两次并发”；没有第二 controller 或真实桌面竞争证据 | 新的 provider 实验另列，不追溯改写旧 18 项实验含义 |

### 原生网络补充

独立脚本仅使用已有 JDK/Gradle 缓存，无依赖安装；直接重新编译生产 TailnetSocketFactory，保持默认 hostname verifier、空 pinner、独立 CA client 和原 FQDN SOCKS/SNI。原型限制 origin/path，在加入固定假凭据前拒绝越界；所有 3xx 在响应层拒绝，旧 generation 不复活、在途取消不重放。JDK 默认根负例和内存 CA 正向分开，JVM 系统根不等于 Android 系统 CA。实际数量、依赖版本及先前编译失败见[独立 JVM 证据](../../../../tools/tls-lab/phase-a-platform-native-evidence.md)。这不是 App 原生产品入口，不关闭 A-04。

### 本轮归属与并发文件

保留本轮开始前的 [hooks 探针](../../../../tools/bridge-probe/phase-a-plugin-hooks.test.mjs)与历史材料；其 7/7 复跑与本节独立协调探针分别计数。工作中发现并行写入者产生/替换了 [coordination 测试](../../../../tools/bridge-probe/phase-a-coordination.test.mjs)，为避免覆盖，受委派宿主探针另以 `phase-a-host-coordination*` 保存。本节整改委派套件没有执行或修改 [sidecar 协调器](../../../../tools/bridge-probe/phase-a-coordinator.mjs)、[JSONL helper](../../../../tools/bridge-probe/phase-a-jsonl-fixture.mjs)、[JSONL 测试](../../../../tools/bridge-probe/phase-a-jsonl.test.mjs)、[Agent provider 测试](../../../../tools/bridge-probe/phase-a-agent-provider.test.mjs)及该 coordination 测试。第 9 节并行写入材料属于另一组实验记录，由其记录者复核；不合并其数量，不把 sidecar 示例当成实际全宿主围栏。

### 本轮最终验证

执行环境 Node24.14.1、pnpm11.7.0、DSH SDK0.2.2-rc.1。pnpm 命令仅在进程内设置 `pnpm_config_verify_deps_before_run=warn`，避免自动依赖重装；未改变 lockfile 或持久 pnpm 配置。

| 命令/检查 | 本轮实际结果 |
| --- | --- |
| `pnpm --filter @dsh-mobile/protocol build` + `pnpm test:protocol` | exit 0；130 pass / 0 fail / 0 skip（含 39 项平台测试）；旧 v1 回归保留 |
| `pnpm build:bridge`、`pnpm build:gateway` | 均 exit 0；共享包与消费者跟踪 lib 已重建，产物审阅另记下文 |
| `pnpm typecheck:bridge`、`pnpm typecheck:gateway`、`pnpm typecheck:app` | 均 exit 0 |
| A-09 定向 SDK 测试；`pnpm test:bridge` | 1/1；449 pass / 0 fail / 0 skip，修复前失败保留于第 5 节历史 |
| `pnpm test:app` | 1853 pass / 0 fail，runner 0 skip；缺历史美术母图的 identity 子检查仍在测试内部跳过，不能视作该子检查通过 |
| `pnpm test:gateway` | 70 pass / 0 fail / 2 skip；Windows symlink EPERM/权限导致，未伪造通过 |
| `pnpm --filter @dsh-mobile/mobile export:android` | exit 0；892 modules、11MB Hermes bundle，viewer 6.62MiB/189 assets；仅 JS 导出，无 APK/设备验证 |
| 宿主三组独立探针 | host 18/18；provider coordination 12/12；原有 hooks 7/7，各组边界分别见链接 |
| `pwsh -File tools/tls-lab/phase-a-platform-native.ps1` | 最终 compile/test exit 0，31 pass / 0 fail；115 组合覆盖全部 100 种 3xx。不是 Android 或真实 Serve |
| `pnpm docs:check`、`git diff --check` | exit 0；110 Markdown / 1232 本地链接 / 0 errors，标题锚点和外网不在检查范围；仅既有 LF/CRLF 提示 |
| 跟踪 lib 与新增文件复核 | 独立 outDir 重编译 58 个 protocol 产物，按 LF 规范化与交付 lib 逐个比较：0 mismatch；对构建后的 lib 实际导出执行两个新增固定向量 SHA-256/Ed25519 核验均通过。92 个未跟踪路径中，37 个并行外部文件/原始运行日志保留且未计入交付；本节归属与历史交付共 55 个逐文件格式检查，0 尾随空白/冲突标记 |

生成产物审阅确认新增共享模块与 8 个独立导出；旧 bridge/protocol 的 26 个 lib 状态项只有行尾差异，没有语义 diff，未为清理状态覆盖它们。未改生产消费者源码或 capability 广告。新增源码、声明、公开向量、测试、探针及结果材料已按归属审阅；未在文档保存真实令牌、私钥或临时绝对日志链接。

App 既有 `MODULE_TYPELESS_PACKAGE_JSON`、Metro NO_COLOR/FORCE_COLOR、Gateway SQLite experimental warning 不影响上述退出码。App identity 子检查缺失路径与 Gateway 两项跳过原因沿用第 5 节记录。无存储消费者的 fsync/事务/ACK 故障矩阵、Android 系统 CA/Go netstack/生命周期及 Mac Serve 仍是未执行，不能由本表测试数代替。

## 11. A-05 事件域、严格库存与跨进程门追加验证

2026-11-17 16:59 起按用户继续验证的授权追加。基线仍为同一未提交工作区、DSH 0.2.2-rc.1、Node v24.14.1；保留第 9/10 节及其他并行改动。本节只归属 tools 下六个新实验模块和本节说明，不代表新增生产 provider、完整宿主验收或阶段 B 实施。真实 Mac/Android、桌面、CLI 全组合仍未执行。

### 跨进程门与撤销的独立边界

[临时写入门](../../../../tools/bridge-probe/phase-a-writer-gate.mjs)通过公开 Node SQLite `BEGIN IMMEDIATE` 持有独立 admission DB 的事务，覆盖参与写者的真实 JSONL pending create 至 flush/close；退出时 OS/SQLite 释放事务锁，不靠 TTL/PID 猜测回收。authority 置于另一临时 DB，模式只在短 CAS 事务中提交，不能长期占有 authority 写锁。该实验没有生产 writer 注册、租约、BusinessOperation 账本或 ACL 提交接口。

[跨进程测试](../../../../tools/bridge-probe/phase-a-writer-gate.test.mjs)最终定向 **8/8 pass，0 skip，exit 0**，验证：另一进程持门期间，库存围栏的取门申请立即 busy；持门可覆盖 pending→flush；父进程围栏拒绝参与写者；process.exit(86) 后锁可重新取得但不能据此推导操作成功；围栏期间另一进程仍能提交 L1 撤销/r9、L2 无记录，旧 r7→r8 mode/owner CAS 不得覆盖 r9。两个反例也通过：选择另一 gate 文件或直接调用 raw JSONL 可旁路；长期占有 authority 本身的写锁会阻塞撤销，因而这种粗锁方案不符合契约。新写者取门后仍需重查最新修订，旧 r7 写者在 r9 后被拒绝且无会话文件。额外反例确认：r7 写者已准入/pending 后，r9 撤销仍可推进，写者随后仍可 flush 生成物理候选文件。**最初 revision 检查和锁不等于发布时授权**；本实验没有 ACL/业务结果提交，不能把该候选当成已授权成功，生产准入/发布必须重查撤销并完成原操作的持久对账。

首跑 5/6：额外 SQLite 连接的 cleanup 注册晚于临时 root 删除，Windows 返回 `EBUSY`；调整为所有子进程退出、全部连接关闭后才清理，6/6 通过。失败留下的独立临时目录已核对绝对路径后清除。只读审查又复现初始化 DDL 因争用抛错时未关闭未返回连接，修复为 PRAGMA/DDL 失败立即 close 并重抛；新增真实 exclusive-lock 争用及同进程 Windows unlink 回归通过，最终 8/8。worker finally 改为逐层保证 gate 释放，fixture 在初始化前登记 cleanup，并在个别清理失败时继续关闭其余资源后汇总错误；没有把未执行的所有 close/dispose 故障都记为通过。每个子进程设 10s watchdog、终止后等待 exit，再清理；未改真实宿主进程。SQLite experimental warning 保留。这是参与者锁实验，**不证明所有 profile/外部导入使用同一 gate，也不证明断电耐久性或完整 operationId→实际返回 ID 关联**。

```powershell
$env:DSH_PHASE_A_RUNTIME_ROOT='C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh'
node tools/bridge-probe/phase-a-writer-gate.test.mjs --runtime-root $env:DSH_PHASE_A_RUNTIME_ROOT
```

### 独立事件域的正向证据与关闭窗口

[事件域 provider](../../../../tools/bridge-probe/phase-a-event-provider.mjs)将原 JSONL 通过正式 `ctx.plugin({name,Config,apply})` 装入独立 `Context/createScope`，原有事件订阅全部保留。外层 `ctx.provide` 提供公共 facade，再装载真实 SessionStore；外层 live 事件只入自有队列，经公开 handle append/flush/close 写入 raw，不向 raw Context 转发事件。第 9 节的 service-only 隔离反例仍成立，本节验证的是不同组合。

[事件域测试](../../../../tools/bridge-probe/phase-a-event-provider.test.mjs)由 lead 复跑 **12/12 pass，0 skip，exit 0**：正常 live append/flush/close 后可重载；围栏后等待 250ms（超过原 provider 200ms 批处理窗口）文件未变，原 Context 收不到外侧事件；pending flush 只写准入时捕获的前缀，之后到达的事件保留 dirty 并阻止 mode commit；pending create/open(read/write)、flush/close 失败和 shutdown 期间的新请求不能越过排空；成功 generation 更新后旧 provider 仍可卸载、旧引用拒绝、新 provider 可装载。一次真实 raw append 成功后中止 raw.flush，dirty 可为 0，但未关闭 handle 仍阻止提交。

已验证一个不可自动恢复的关闭窗口：raw.close 最后一个 await 之后消费者继续发布，留下 `pending=1/dirty=1/faults=1/handles=1`，磁盘无该事件，明确拒绝提交、替换 writer 和显式 shutdown。受监督子进程有 7s watchdog；退出后只清理临时 root，**没有把进程退出记为队列恢复**。实验队列仅内存，live 耐久性依赖显式 flush/close，没有实现原后台批处理等价行为、持久 dirty 账本或崩溃恢复。生产组合仍需停消费者/持久接纳与恢复协议。

卸载拒绝只证明 fixture 在 dispose 前显式 `await control.shutdown()` 的顺序；尚未验证真实 Cordis/HMR 直接 scope.dispose 可被否决，或失败后 listener 仍保留。同进程保留 raw Context 的插件及未参与的外部进程仍可旁路，不是安全沙箱。

### 严格物理库存的可执行边界

[物理扫描器](../../../../tools/bridge-probe/phase-a-inventory.mjs)锁定已装 0.2.2-rc.1，以 native 只读目录遍历/stat/hash 记录每个条目，通过公开 sessionFormatCatalog strict/current 对未压缩 v4 的头及全部正文逐行 decode/finish。支持规范三层路径、简单安全 ID、严格 UTF-8 和完整换行；backend.stat 只核对物理路径/identity，不用于枚举。文件/目录变动、坏头坏正文、重复 ID、未知/历史/压缩/临时/workspace 辅助文件、真实 junction/hardlink、不可读与预算上限都产生显式诊断，阻止 cooperativeComplete。默认每遍上限 10000 条目录项、单文件 16MiB、总读 64MiB、深度 8；诊断不是静默丢条目。

[库存测试](../../../../tools/bridge-probe/phase-a-inventory.test.mjs)由 lead 复跑 **17/17 pass，0 skip，exit 0**。真实 workspace archive 辅助文件被诊断为不支持；并未完成归档域对账。EACCES 是明确标注的 IO 注入，非真实 Windows ACL 拒绝。运行时新增格式入口 hash：`node_modules/@deepseek-ai/dsh-session-format-catalog/lib/index.js` SHA256 `836bbb772ab505c299f1a4a246164c50c7c08b67ab0d17f1251d7ea2cd8c1818`；其余加载产物 hash 沿用第 9 节并由测试输出再次记录。

返回值始终 `complete=false/atomic=false/externalWriters=unfenced`；`cooperativeComplete` 只代表当前本进程参与者围栏内受限物理观测成立。真实反例：raw pending create 的 list=1，而磁盘清单为空；两遍目录/hash 一致后 raw writer 仍能新增清单外文件。因此它不涵盖 live/pending 内存，也不能直接传给第 9 节 ProbeCoordinator 的 complete 参数，不能作为全宿主原子库存证明。

```powershell
$env:DSH_PHASE_A_RUNTIME_ROOT='C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh'
node --test tools/bridge-probe/phase-a-event-provider.test.mjs
node --test tools/bridge-probe/phase-a-inventory.test.mjs
```

### 本轮结论与下一验收输入

本轮三个新增测试集共 **37 项通过、0 fail、0 skip**，均由 lead 在最终文件上复跑。只读审查的 in-flight 撤销反例已入测试，初始化连接泄漏已修并验证。本轮只改六个 tools 实验文件与对应文档，未改产品/跟踪 lib，未重复执行其他并行源码的产品构建；不将第 10 节其他人的执行结果算成本轮执行。

本轮末尾验证：`node --check` 六个新模块、`pnpm docs:check`（110 Markdown、1240 本地链接、0 errors）及 `git diff --check` 均 exit 0；文档检查器不检查 heading anchor/外部 URL，未扩大其覆盖范围。全部 98 个未跟踪条目中 72 个受支持文本文件完成尾空白/冲突标记检查，0 errors；其余并行文件保持原状，未把扫描视为其行为验收。本轮源码仅 tools，无跟踪 lib 需重建。保留 Node SQLite experimental warning 和现有 Git LF→CRLF 提示。

A-05 仍 blocked：下一步必须把事件接纳/持久 dirty、物理+内存+归档库存、统一跨进程 gate 和原 operationId 结果账本置于同一可恢复组合，证明所有桌面/CLI/配置启动/插件/import 入口参与，并验证发布前撤销与模式 CAS、真实 unload/HMR 及崩溃恢复。截至本节三个实验尚未集成为该组合；后续同链实验见第 12 节，不回写本节历史测试数。仍不允许初次模式启用/模式转换；不改变原模式、不重放未知操作、撤销继续独立推进。Mac/Android 和真实运行 composition 的缺口没有因本轮 pass 数而消失。

## 12. A-05 持久接纳、原操作与发布边界的同链实验

2026-11-17 17:21 起按用户继续推进的授权实施。仅新增六个 tools 实验模块，使用同一已装 DSH 0.2.2-rc.1（Cordis 4.1.0）、Node v24.14.1 与显式 OS-temp 数据根。当前工作区已有其他并行改动全部保留，本节不替其重新验收；未改产品源码/跟踪 lib、安装产物、真实 profile/会话、服务或 Tailnet。未发模型请求、工具或审批，没有开始 B–E。

### 同链与已验证边界

[持久账本](../../../../tools/bridge-probe/phase-a-admission-journal.mjs)逐连接核验 SQLite WAL、synchronous=FULL(2)、busy_timeout=0。原 operationId 绑定完整参数，intent→dispatched→host_recorded→admission_committed 分离；另有 unknown。查重不发派发许可，异参冲突；候选唯一，不覆盖已存在 ACL。私有 ACL 与 admission 状态在同一短事务中提交，并重查登录撤销、expectedRevision 和 generation。`admission_committed` 只是实验准入，**不是 Host create/fork 业务成功**；初始 revision=7、alice/L1 等均为 fixture 值，不是生产启用规则或新版线协议 ID。

[持久事件 provider](../../../../tools/bridge-probe/phase-a-durable-provider.mjs)仍由正式插件/provider 组合装入独立 raw/outer Context，真实 SessionStore 的 `session/event` 监听器同步把完整事件及 hash 写入账本，然后才可能经同一 [writer gate](../../../../tools/bridge-probe/phase-a-writer-gate.mjs)调用公共 raw handle。writer 关闭后的事件也可持久接纳，显式 shutdown 保留 pending。对账核对完整 public-read header 和每条 seq/内容；只补缺失的连续后缀，成功 raw.flush 后才精确 CAS 标记。相同内容不重复追加，缺前缀或内容冲突明确阻塞；对账不调用 create/fork、不解除 boot block、不发布新 ACL。

[集成入口](../../../../tools/bridge-probe/phase-a-integrated.mjs)将同一账本、独立事件域、独立 gate DB、真实 SessionStore/JSONL 与严格物理扫描器串联：持久 intent/候选→真实 pending create→显式 flush→保存公共 read header 回执→私有 admission CAS→同步 enter/announce。发布处再次核验当前状态，不用较早的准入检查代替。撤销先于回执时仍保存迟到证据，但不授权发布；boot 后迟到回执保持 unknown。发布事务故障无 ACL/Session 发布，原 ID 查询返回原记录不重放。候选落盘不等于已授权成功。

已有 8 个集成 `process.exit(86)` 窗口：after-intent、after-dispatch、after-create、after-receipt、after-admission-commit、after-journal、after-rawappend、before-mark。另有 provider 的三个 `process.exit(42)` 事件窗口，以及 journal 不 close 即 `process.exit(23)` 的 WAL 重载。恢复后新授权始终 blocked，原 ID 可对账；事件在真实 JSONL 中核对后只补一次，原 Session 不自动重新发布。受监督子进程有硬期限，终止后等待 exit 再清理；这证明受控进程退出恢复，**不是断电、磁盘控制器/fsync 或真实 HMR 验证**。

跨进程围栏期间，journal 仍可同步接纳 live 事件，独立 authority 仍可逐登录撤销；L1 访问消失，L2 ACL 保留。公共 `SessionStore.flush` 的门忙拒绝保留 pending，释放后可重试，不能永久置恢复阻塞；普通只读不存在也不阻断后续授权。只允许真实 NotFound 类型和 gate 确定 action 尚未进入时的 `PHASE_A_WRITER_BUSY` 作为这类预期拒绝；未知 IO/捕获/耐久性错误仍持久 block。raw append 可读但 flush 连续失败时不能清 pending 或假称已耐久。

### 执行记录与修正

可复现命令（不启动当前宿主）：

```powershell
$env:DSH_PHASE_A_RUNTIME_ROOT='C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh'
node --test tools/bridge-probe/phase-a-admission-journal.test.mjs tools/bridge-probe/phase-a-durable-provider.test.mjs tools/bridge-probe/phase-a-integrated.test.mjs
```

| 测试 | 最终 lead 结果 | 覆盖层次 |
| --- | --- | --- |
| [账本测试](../../../../tools/bridge-probe/phase-a-admission-journal.test.mjs) | 18/18 pass，0 skip | 跨连接 CAS/撤销、查重/派发许可、迟到证据、事件保存、boot、WAL 退出 |
| [provider 测试](../../../../tools/bridge-probe/phase-a-durable-provider.test.mjs) | 14/14 pass，0 skip | 真实 SessionStore/JSONL、关闭后事件、冲突/失败、临时 writer 关闭重试、三事件退出窗口 |
| [集成测试](../../../../tools/bridge-probe/phase-a-integrated.test.mjs) | 14/14 pass，0 skip | 同链发布 CAS、跨进程门/撤销、库存拒绝、八退出窗口 |

首轮集成为 6/13 pass、7 fail：JSONL public restore 会补 `delegationDepth:0`，create handle 原头未补；以原头作持久回执时完整比较失败。修为显式 flush 后从公共 read 接口保存完整恢复头，未放宽为只比较 ID，也未硬编码默认字段。另一个 fixture 在每个 after-receipt 都撤销 L1，使 L2 也被反复递增修订误伤，已改一次性注入。只读审查另独立复现普通 read-not-found/public SessionStore.flush busy 被一律永久 block，现已按上述明确错误边界修复并加入集成回归。只读审查复跑修后版本 45/45、0 fail/skip。lead 最后又发现 reconcile 临时 writer 在 raw.close 遇忙时可能丢失引用：现纳入 handles 跟踪，只在 close 成功后移除；新增回归验证 pending=0 但 writer 仍被占有、shutdown 遇忙拒绝后可重试，释放门后关闭原 writer 并重新 open(write)。子进程 watchdog 也改为 kill 后等待 exit 再清理。最终 lead 联合复跑 **46/46 pass、0 fail、0 skip，exit 0，8334.7603ms**。只读审查的 45 项针对最后一项修正前版本，不宣称它已验收最终 46 项或 A-05。

最终六个新模块 `node --check` 全通过；`pnpm docs:check` 为 110 Markdown、1249 本地链接、0 errors（不检查外链/heading anchors），本节新 heading 链接另人工核对。`git diff --check` 通过；检查当前 104 项未跟踪路径，其中 78 项受支持文本无尾空白/冲突标记。其余既有/并行文件保持原样；本轮 tools/doc 变更不触产品/lib，未机械重跑产品构建或把并行结果计入上述 46 项。

### 门槛与剩余依赖

集成库存接口同时报告 liveSessionIds、pendingEventCount 和 recoveryRequired，但仍返回 `complete=false/atomic=false/modeEligible=false`。受限 v4 物理观测与当前进程 live 清单并不构成全宿主库存；归档域、未知格式、其他 profile/CLI/import/raw 引用和全入口注册尚未闭合。该事实不会因为账本、门和扫描器放到一条链就改变。

`session/event` 到达监听器前 Session 内存已改变；捕获失败的反例明确观察到 memory 有事件、journal 无该行，只能阻断未来授权，不能撤销已经发生的内存发布。这仍需要正式创建/事件准入扩展点或受验证的消费者停机顺序。显式 fixture shutdown 不证明直接 Cordis/HMR scope.dispose 可被否决。此处也未接入真实 AgentLoop/controller create/fork 的最终返回与失败结果，不把 SessionStore 手工候选变成宿主成功证明。

截至本节，A-05 因完整库存、全入口/跨进程参与、真实生命周期和最终 Host 结果关联仍 blocked；后续真实 controller/AgentLoop 与正式 bundle 的局部补证见第 13 节，不回写本节历史数量。初次模式启用/转换继续不可用。平台 Serve/Android 真链路及阶段 A 其他独立审查项状态不由本节替代。

## 13. A-05 真实 controller 与正式 bundle 加载验证

2026-11-17 17:54 起按用户继续推进的授权实施。运行基线仍为 Windows、Node v24.14.1、DSH 0.2.2-rc.1、Cordis 4.1.0，HEAD 未变；保留既有并行改动。只新增六个 tools 模块、为实验 journal 添加两个账号/当前登录查询接口及回归，并同步材料；未改产品源码/跟踪 lib、安装产物、当前 profile/服务/真实会话或 Tailnet。全部有副作用运行在经过路径校验的独立 OS-temp 根，未发 prompt、模型请求、工具或审批，未开始 B–E。

### 真实调用链与原操作结果

[controller fixture](../../../../tools/bridge-probe/phase-a-controller-fixture.mjs)在 caller-owned persistence/SessionStore 上经正式 `ctx.plugin/await` 挂载实际 SessionQueryEngine、AgentRegistry、AgentLoop、SessionController；真正构造 idle ReactLoopAgent，并执行 controller 的 setup/installModelSelection。外围 projection 为独立 reducer/hydrate（不证明真实缓存或通知），Typert、systemPrompt、默认模型、fileUploads、workspace 等为显式夹具；LLM/tools/approvals 访问即抛错。`boundaries.independentFakes` 和 `forbiddenCalls` 可核对这些边界。artifact 清单表示导入的磁盘入口 hash；storage/workspace 模块被导入不表示本 fixture 已挂载其真实 provider，亦不证明当前运行服务内存相同。

[原操作适配器](../../../../tools/bridge-probe/phase-a-controller-operation.mjs)另存 Host 调用结果，明确区分 `intent/dispatched/completed/failed/unknown` 与 journal 的 `admission_committed`。同一个冻结请求快照用于输入摘要、源 ACL 校验和实际 controller 调用；原 ID 同参只查询，不重复 create/fork，异参冲突。当前调用者身份为可信 fixture 输入，尚未接平台 Principal 验证。执行入口查重前检查当前 login；底层 `result()`/journal 原始读取仅是内部诊断接口，不是公开授权 API。

真实 create/fork 通过 persistence gate 记录实际候选 ID；fork 不假定请求 ID 或请求幂等。非 seeded 记录 flush 后保存公共 read 头；seeded 子会话必须等待真实 AgentLoop append 完整继承前缀/end-seed，再 flush/read 保存回执，才允许 SessionStore enter/announce 和 registry enter/announce 的同步准入。私有 admission 先提交，Host 最终成功还须 setup、agent 发布、workspace attach 及真实 controller return；最后保存 Host 调用 completed。这两个账本是实验分层，**不是生产 ACL/结果/游标/审计的一次提交**，也不消除真实 session 已公布而 attach/setup 尚未完成的窗口。

已验证行为：

- 无 sessionId 的实际 create 返回宿主生成的最终 ID；已开始的指定 sessionId 可返回另一个 ID。live blank 复用不重复 setup，cold blank 经真实 query/JSONL/AgentLoop resume 返回原 ID。复用只引用原账号 ACL，不重新绑定原操作，不覆盖他人所有权。
- 真实 fork 从已完成 turn 的源创建新 seeded 会话，并在公开前持久化完整种子；测试中的 turn/start、turn/end 和 marker 均为合成事件，没有执行模型回合。独立 fixture 同时验证 create/fork attach 失败都带实际 `details.sessionId`。
- setup 抛错时 controller 可返回 `gateway/internal`、`details={}`；实验保留原候选/回执。实测可出现 `call=failed`、`admission=admission_committed`，但 live Session/Agent 已回滚；不称业务成功，也不把所有失败统一称 unknown。普通不明异常为 unknown，已持久 completed 不因后续通知失败而覆写。
- receipt 与 enter 之间撤销 L1，拒绝 Session/Agent 发布；同账号 L2 仍可工作。L1 创建的账号会话 ACL 在 L1 撤销后仍可由 L2 复用。先前 journal.access 是“创建登录过滤视图”，新适配器改用 `accountAccess(sessionId,{owner,loginId})`，账号 ACL 与当前登录撤销分开；旧接口保留仅供第 12 节历史实验，不作为新消费者授权接口。
- caller timeout 不取消真实调用；释放延迟 setup 后按原 ID 读最终 return，Session 数量保持一个。它不是在超时后重新调用 controller。

独立子进程 `process.exit(86)` 验证 create 的 before-host-call、after-dispatch、after-receipt、before-publication、after-host-return、after-result-commit 六个窗口，以及 fork 的 after-receipt、after-host-return、after-result-commit 三个窗口。boot 把未完成 Host 调用置 unknown，已提交 completed 保留；原 ID 查重不重放，registry 保持空，新授权因 recoveryRequired 拒绝。子进程有 10s watchdog，终止后等待 exit 再清理。这里证明受控进程退出，不是断电、真实桌面并发或自动恢复授权。

### 正式 bundle 的加载证据与修正

[bundle fixture](../../../../tools/bridge-probe/phase-a-bundle-fixture.mjs)实际运行公开 `loadProfileDirectory → createRuntimeResolution → PluginPackages → boot → Include`，读取真实 base patch，在新的临时 profile/package 内添加 fixture bundle。消费者真的置于配置首行，仍按 inject 依赖等待 provider；不是仅手工按顺序调用插件。

正式执行纠正了前几节的静态简写：patch 的 `name` 是身份 guard，直接用原 id 改 name 会产生 `patch: name mismatch ... skipping`，三个替代 provider 均未装载。有效路径是**禁用原 base provider 行、用新 id 插入替代 provider 行**。真实缺失/重复 provider、缺 bundle 和后置 profile 禁用均显式 unsafe；不把 loader 的 pending/warn 或空 list 当成成功。重复服务保留原 `service "sessions" has been registered at <BundleSessionStore>` 诊断。

另一个启动依赖必须冻结到后续实现：替代 registry 插件显式 inject `sessionPersistence`，在其 ready 后才提供 agents。实际 AgentLoop 将持久层视为 optional，若 exact-sessionId 配置启动早于持久层，可走 fresh create；不能依赖配置行顺序防止。真实 `resumeSessionId` 与 `sessionId` 配置恢复均绕过公开 agents.resume：早期 persistence open(write) guard 能在 repair 之前拒绝；只到 SessionStore 才拒绝时，真实 JSONL 已接受 turn/end 修复，显式 flush 后可读。仅包装公开 agents.resume 的负例实际启动 idle Agent，不能把该包装称全入口 fence。

本 bundle 实验明确禁用了其他 base 行，只加载目标 provider、query、消费者及所需 AgentLoop；权限为同步 fixture permit，不是持久协调协议。`coverage.fullHost=false`、`inventoryComplete=false`。第 13 节的真实结果适配器与这个最小 bundle 已分别验证，**尚未在完整生产等价 bundle 中组成同一个全入口协调服务**。

### 命令、结果与产物定位

安装根输入仍为 `C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh`。新实测入口相对安装根及 SHA256：

| 入口 | SHA256 |
| --- | --- |
| `node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js` | `4cf6c66e65cce865d270fa89405b96d048ffa62e493e4ffbd1a826be2207a4cd` |
| `node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js` | `a6fa8e0c7c90191caf5f4a3bb5c624a86e9845cf3c79d020b71420d0e20ae4c1` |
| `node_modules/@deepseek-ai/dsh-agent/lib/index.js` | `8673b5cfadfbb6e6ce0bcb341d0ea2877adc2986eab1c2b6c8baf32726534c92` |
| `node_modules/@deepseek-ai/dsh-app-boot/lib/index.js` | `346f832224737cd9ab1b5e37d111ae232fdd78b5ab892fa3179c112baf6f0a22` |
| `node_modules/@deepseek-ai/dsh-base/cordis.patch.yml` | `b65a86e55f02d863286bb6faac8ae292c18fffca3c8aa4491b600fa4dd6b48d0` |

其他入口与版本由测试输出的 artifacts 列表记录，沿用第 12 节 JSONL/Store 产物；不是当前服务的内存证明。复现命令从仓库根执行：

```powershell
$env:DSH_PHASE_A_RUNTIME_ROOT='C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh'
node --test tools/bridge-probe/phase-a-admission-journal.test.mjs tools/bridge-probe/phase-a-durable-provider.test.mjs tools/bridge-probe/phase-a-integrated.test.mjs tools/bridge-probe/phase-a-controller-fixture.test.mjs tools/bridge-probe/phase-a-controller-operation.test.mjs tools/bridge-probe/phase-a-bundle.test.mjs
```

| 测试集 | 最终 lead 联合复跑 | 范围 |
| --- | --- | --- |
| [journal](../../../../tools/bridge-probe/phase-a-admission-journal.test.mjs) | 19/19 pass，0 skip | 增加账号 ACL 与当前登录分离反例 |
| [durable provider](../../../../tools/bridge-probe/phase-a-durable-provider.test.mjs) | 14/14 pass，0 skip | 既有事件/回放/关闭回归 |
| [既有同链](../../../../tools/bridge-probe/phase-a-integrated.test.mjs) | 14/14 pass，0 skip | 既有发布、撤销、库存拒绝与退出窗口 |
| [真实 controller fixture](../../../../tools/bridge-probe/phase-a-controller-fixture.test.mjs) | 7/7 pass，0 skip | 实际 create/fork/reuse/setup/attach/公开卸载 |
| [原操作适配器](../../../../tools/bridge-probe/phase-a-controller-operation.test.mjs) | 20/20 pass，0 skip | 原 ID、账号隔离、输入快照、最终结果、九退出窗口 |
| [正式 bundle](../../../../tools/bridge-probe/phase-a-bundle.test.mjs) | 11/11 pass，0 skip | 真实 loader、依赖、缺/重 provider 与配置入口负例 |

合计 **85/85 pass、0 fail、0 skip，exit 0，17184.7471ms**。2026-11-17 19:06 自动续轮先核对当前文件、目标与任务状态，再按同一完整命令重新执行：仍为 **85/85 pass、0 fail、0 skip，exit 0，17927.9278ms**，实际导入入口指纹与本节一致。本轮真实 controller/原操作/正式 bundle 实验及证据交付目标完成；此处完成不表示 A-05 整项验收通过。stderr 中的缺服务 pending、重复服务错误是明确负例的预期诊断，未抑制或记成真实 fullHost 启动成功。Node SQLite experimental warning 保留。

首轮适配器 11/12：fork fixture 缺 completed turn，被实际 controller 拒绝；补合成完成事件后，14/15 的剩余失败暴露 seeded header 在 end-seed 落盘前被本适配器提前 flush/read，真实 runtime 报 `SessionPersistenceCorruptionError ... seeded Session lacks an inherited end-seed marker`。按真实顺序改为完整种子 append/flush 后读回执，15/15。只读审阅又独立复现 L1 撤销误伤 L2 既有 ACL、撤销后查重缺当前登录检查、以及 await 间修改 request 可把 Alice 源检查变成实际 fork Mallory 源；现均按上述账号/当前登录与同一冻结快照修复并加入真实回归。审阅代理在最终复跑前异常结束，只将其复现作为发现证据，不宣称其独立验收最终 85 项。bundle 初轮 6/11 中还修正了跨 Context proxy 引用比较、query.readSession().session 与 handle.read().events 的测试假设；实际错误加载/恢复写入负例仍保留。

整理本文时曾误清空本文件；从会话原始写入、编辑及文件读取快照逐项回放恢复第 1–12 节，0 未匹配编辑，恢复文件与核对副本 SHA256 一致，再追加本节。未用摘要替换历史原文，临时恢复记录留在被忽略的本机 runtime 目录，不作为交付链接。最终八个新增/修改实验模块 `node --check` 均通过；`pnpm docs:check` 为 110 篇 Markdown、1260 个本地链接、0 errors（外链和 heading anchor 不在自动检查范围，本轮新 heading 另核对）；`git diff --check` exit 0，仅既有 LF/CRLF 提示。110 个未跟踪条目中扫描了 75 个支持后缀的文本，尾空白/冲突标记 0 errors，另外审阅了本轮六个新模块和 journal 的接口差异。未动产品源码/lib，因此本轮没有重复产品构建、类型检查和全套产品测试；其历史结果保留在前节，不将本轮 85 项替代全产品验收。

### A-05 当前判定与下一依赖

真实 controller/AgentLoop 的返回、空复用、失败与原 ID 关联现在已有局部实测；正式 bundle provider 的可装载路径也有实际 loader 证据。**A-05 整项仍未通过**：完整物理/内存/pending/归档及其他存储域库存、所有桌面/CLI/后台/import/profile/共享根进程参与同一 gate、真实卸载/HMR 对消费者/监听器/在途写入的关闭顺序尚未闭合。session/event 同步捕获仍发生在内存改变之后；两个账本和最后的 Host 返回记录不是生产单提交或撤销连接/ACK。初次模式启用/模式转换继续 blocked，不改变原模式、未知原 ID 不自动重放、限制性撤销继续推进。截至第 13 节，下一项是在同一个正式加载的隔离组合中接入持久协调服务并补证生命周期；第 14 节记录后续进展，不回写本节历史 85 项结果。

## 14. A-05 同载协调、库存并集与真实卸载验证

本轮按用户继续推进授权，在同一个临时 profile 的实际 boot/Include 加载组合中构造持久协调 provider、真实 controller/AgentLoop 和消费者，并接入同一账本/门的库存诊断。Windows、Node v24.14.1、DSH 0.2.2-rc.1、Cordis 4.1.0 与 HEAD 沿用第 13 节，实际导入入口指纹相同；全部写入经路径检查的独立 OS-temp 根。没有触及真实服务/profile/会话、安装产物、Tailnet、设备或模型/工具/审批，没有进入 B–E。既有并行源码/lib/文档改动保留；本轮只改实验工具与材料。

### 同一个正式加载组合

[同载 fixture](../../../../tools/bridge-probe/phase-a-loaded-coordinator.mjs)通过正式 profile/resolution/PluginPackages/boot/Include 读取替代行，行的 apply 内真正构造 CoordinatedSessions、durablePersistenceProvider，以及实际 AgentRegistry/AgentLoop/SessionController。journal、writer gate 和 Host 原操作结果库仍是原协调器的唯一实例；消费者等待真实 controller ready 后才激活。原 JSONL 保留自身订阅，位于独立 Context。bundle helper 新增的 sourceOverrides 只允许已知 fixture 文件名和字符串，不修改真实 bundle/profile。

[同载测试](../../../../tools/bridge-probe/phase-a-loaded-coordinator.test.mjs)实测 create、fork 的最终 ID/原 ID 对账、live event 同步 journal 后经公共 sessions.flush 落入真实 JSONL，以及 L1 撤销不抹除账号 ACL、L2 可复用。缺持久 provider、重复 SessionStore、缺 bundle 分别要求精确 `PROVIDER_COUNT(count=0/2)` 或 `SKIPPED_BUNDLE`，不能用任意异常代替正确拒绝。`coverage.fullHost=false`、`inventoryComplete=false` 持续保留；外围仍是第 13 节明确的独立夹具。

[同链库存接线断言](../../../../tools/bridge-probe/phase-a-scope-lifecycle.test.mjs)进一步把这个**正式加载组合自身**的 SessionStore、query、raw/public persistence、journal 和 withGate 交给 union。实际同一 session 的 live=2、journal pending=2、物理 event=0，消费者能取得该 ID；公共 flush 后 pending=0、物理 event=2。该断言覆盖组合接线，不把下一段的普通 controller fixture 与正式加载组合混称同一个实例。

### 库存并集与明确拒绝条件

[诊断 union](../../../../tools/bridge-probe/phase-a-inventory-union.mjs)在一次调用者 gate 与本地 fence 内，顺序读取 live、public/raw persistence、query、journal state/pending、调用者已知 operationIds 和物理清单；归档仅接受实际 WorkspaceRegistry，不信任 controller 的替代 workspace。不会 flush、修复、认领 ACL 或执行模式转换。

[14 项库存测试](../../../../tools/bridge-probe/phase-a-inventory-union.test.mjs)验证 pending-only、live-only、物理孤儿、坏头/未来格式/坏正文、journal-only candidate/boot unknown、真实归档持久重载及归档仍可 query/raw 读取。删除测试根内已核实的归档物理文件后保留 ARCHIVE_ORPHAN；不把归档当访问控制。已知 released-v4 read 把未写的 delegationDepth 补 0，单列 HEADER_RUNTIME_DEFAULT_DIFFERENCE 并保留两侧原值；其他字段差异仍为 HEADER_MISMATCH。

门内 raw 旁路能改变观测；raw 在最后一次观测之后写入可被整个 union 漏过，即便双物理扫描与源观测都一致。journal 没有公开历史 operation 全枚举，显式 operationIds 和全局 pending 不是全部历史；participants 只是调用者声明。并集只做 seq/count 覆盖诊断，不证明每个事件内容相等，恒定返回 EVENT_CONTENT_NOT_COMPARED。**complete、atomic、modeEligible、globalParticipantsVerified 始终 false**，不把局部 union 升为完整库存证明。

### 真实卸载结果与监听 scope 修正

本轮新增真实 controller 事件捕获断言，复现旧 durable fixture 的遗漏：live 已有事件，journal=0、diagnostics=[]、recoveryRequired=false。旧 85 项没有断言 controller-created Session 的正常 live 捕获，不能据其通过排除该缺陷。实际 dsh-scope 按 listener/carrier 标签及父链过滤；旧外侧 provider 放在带标签的 createScope，独立 per-agent carrier 被排除。给 controller 补显式父 scope 后仍复现，单独补父链不是修复。

最终将外侧 standing provider 放到独立 outer Context 的普通、无 scope 标签 owner plugin fiber，以该 fiber 作为资源卸载边界；原 raw JSONL 仍在独立事件 Context，没有设置 global listener 或修改宿主实现。根 Context 的 fiber.dispose 本身不是可卸载的 owner，首次尝试观察到 state=2；改成真实 owner plugin 后才得到 state=4。库存测试保留显式 tagged/unlinked observer 的确定性负例，正常 append 后 journal 仍为空，union 报 LIVE_EVENTS_UNACCOUNTED。修正后正常真实 controller 事件可同步接纳并落盘，既有 85 项也重新执行。

[实际 scope 测试](../../../../tools/bridge-probe/phase-a-scope-lifecycle.test.mjs)与同载测试直接调用实际 framework fiber.dispose，不用 fixture 的显式 shutdown 代替：

- 普通 owner 卸载保留已经提交的 journal pending；保留的旧 Session 追加抛 `cannot append outside a SessionStore`，内存/journal 均不增加。
- setup 在途卸载后，真实 controller 返回 `gateway/internal`，消息含 `agent loop is not active`；调用为 failed、私有 admission 可已提交，Session 已回滚，不宣称 completed。
- 普通 owner 和正式加载组合均在 raw append 暂停时等待卸载；释放后 flush 完成、pending 清零。同载组合还接纳等待期间的第二个 live 事件，journal=2，之后旧 Session 追加被拒绝。
- 单独实际 rawScope.dispose 后，外侧 live 事件仍同步写入 journal=1；flush 抛 SessionHandleClosedError（`append on a closed handle`），物理 event=0、pending=1、recoveryRequired=true。监督子进程不先调用 shutdown，9s watchdog 保证终止边界。这个负例说明仍需依赖失效协调，不能从正常整体卸载推断任意 HMR 顺序都安全。

以上观察限所测 scope 图、公共生命周期与受控在途点，不等于生产 HMR/依赖热替换、断电恢复或所有消费者均已关闭。独立只读复核代理未完成，无其最终审阅结论，不声称独立验收通过。

### 命令与验证状态

从仓库根执行，安装根仅作为导入输入：

```powershell
$env:DSH_PHASE_A_RUNTIME_ROOT='C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh'
node --test tools/bridge-probe/phase-a-admission-journal.test.mjs tools/bridge-probe/phase-a-durable-provider.test.mjs tools/bridge-probe/phase-a-integrated.test.mjs tools/bridge-probe/phase-a-controller-fixture.test.mjs tools/bridge-probe/phase-a-controller-operation.test.mjs tools/bridge-probe/phase-a-bundle.test.mjs tools/bridge-probe/phase-a-loaded-coordinator.test.mjs tools/bridge-probe/phase-a-inventory-union.test.mjs tools/bridge-probe/phase-a-scope-lifecycle.test.mjs
```

| 测试集 | 数量 | 证据范围 |
| --- | ---: | --- |
| journal / durable provider / 原同链 | 19 / 14 / 14 | 原账本、事件耐久性、撤销及退出窗口回归 |
| controller fixture / 原操作 / bundle | 7 / 20 / 11 | 真实 create/fork/reuse、原 ID、正式加载负例 |
| 同载 coordinator | 10 | 原账本/门/结果库同载，正常 live 落盘与真实卸载 |
| 库存 union | 14 | 同链库存差异、真实归档及遗漏/旁路诊断 |
| scope / 正式同载库存接线 | 4 | 直接 framework 卸载三场景与同一正式组合的 union |

最终冻结文件的九组联合复跑为 **113/113 pass、0 fail、0 skip、exit 0，20456.3791ms**。此前九组 112/112 pass（21447.0915ms）后，union 增加 EVENT_CONTENT_NOT_COMPARED 文本诊断，再新增正式同载 union 接线断言；这两项均已纳入本次 113 联合运行。缺 provider/重复 provider 的 stderr 是预期负例，SQLite experimental warning 保留。

本轮五个新增模块和四个调整的 helper 均通过 node --check（9/9）。pnpm docs:check 为 110 篇 Markdown、1268 个本地链接、0 errors；检查器不检查外链和标题锚点，新增锚点另按实际标题人工核对。git diff --check 为 exit 0，仅已有 LF/CRLF 提示；115 个新增/未跟踪文件中 88 个受支持文本均无行尾空白或冲突标记。以上包含保留的并行改动，不表示本轮接管其实现或重做其产品验收。本轮未改产品源码/跟踪 lib，因此不重复产品构建或将实验测试替代全产品验收。

### 当前门槛与下一依赖

同一个正式加载的隔离组合已经串联原操作协调、真实 controller/AgentLoop、事件落盘和库存诊断，真实 scope 卸载也已有正反证据。**A-05 整项仍未通过，初次模式启用/转换继续 blocked**。还需证明完整存储域和历史操作枚举、所有桌面/CLI/后台/import/profile/共享根进程参与同一协调边界，以及 raw/provider 单独失效和真实 HMR 重载的安全关闭/恢复。现有 union 不能认领所有权或解除 boot recovery；session/event 捕获仍在内存改变后，两个账本也未成为生产单提交/ACK。后续优先验证参与者失联和 raw 依赖单独重启时的恢复与准入，而不是增加无关测试。Serve/Android 实机门槛仍按前节待验，不进入 B–E。整体插件路线的最终判定见下一节，不能把本节当作“必须改宿主”的结论。

## 15. A-05 插件整体可行性最终判定

状态：路线决策与隔离验证；不是 A-05 独立验收或生产能力启用。基线、Windows、Node 24.14.1、DSH 0.2.2-rc.1、Cordis 4.1.0 与前节相同，全部新增存储位于独立 OS-temp。未改实际安装、当前服务/profile、用户会话、Tailnet 或设备，未调用模型/工具/审批，未进入 B–E。

### 决策与支持边界

**保留 bridge 包实现，采用受控 DSH 实例/home/持久域的协调 provider；没有证实必须修改 DSH 内核或另建宿主模块。** bridge 的业务插件与启动期宿主协调 provider 可以由同一个包交付。协调 provider 必须在业务 controller、配置恢复与其他消费者之前建立持久恢复门，不能只在当前 bridge 的 `session/created` 监听中补 ACL。

这里的“受控”是可检查的部署条件：同一实例既有数据域必须完整纳入；同一域的正常 profile、桌面/CLI/后台与其他参与进程使用同一个协调后端和门；后置 overlay 不得重新启用未经协调的旧 provider。不会通过空新 root 排除原历史，也不会把主设计要求的本实例归档/隐藏/桌面会话改成不支持。一个电脑多个独立实例仍分别登记，不自动合并身份或授权；若实例共享同一物理根，其写入协调也必须共同覆盖该根，不能各自声明独占。

跨独立 home、第三方 embed 或后置 overlay 仍加载 stock JSONL 并写同一根的部署，不属于已建立的协调边界。该配置必须拒绝模式启用/转换，不能靠平台账号、双扫描或管理员声明把它当作完整库存。此限制不要求防御可任意修改本机文件的恶意 OS 用户；下面的反例使用普通公共 Host API。

### 已有正式扩展点与遗漏更正

实际安装源码 `dsh-app-boot/lib/index.js:1908–1914` 的公开 `readProfilePatches` 顺序为 bundle → profile → **home 级 cordis.patch.yml** → launcher overlays。CLI 的 `lib/profile-boot-e2mS45fC.js:224–230,291–303` 明确每个正常 profile 的正式 boot 使用该层。前者 `:4717–4725` 将 home insert 的绝对/相对插件入口锚定为文件 URL，所以不要求每个 profile 单独声明 bridge bundle。完整安装根沿用第 13 节；这些是磁盘产物审查，不冒充当前 GUI 内存加载证明。

此前只审查 per-profile bundle 时，“另一个正常 profile 没装 bridge”只能证明未参与者会绕过，**不能据此推导必须改 DSH**。home 层是已存在的全 home 组合入口；后置 overlay 优先级更高，部署检查仍须审阅最终有效行，不能只核对 home 文件存在。

| 必需能力 | 插件内实现位置与现有入口 | 不得作出的推断 |
| --- | --- | --- |
| 启动与正常同 home profile 参与 | home 层加载 bridge 协调入口，正式替代 SessionStore/AgentRegistry/SessionPersistence provider | 当前业务插件 insert 自动覆盖所有 profile |
| create/fork 实际 ID 与原操作关联 | 持久 intent/候选账本，真实 persistence/SessionStore 发布护栏，最终 Host 结果独立记录 | 指定 sessionId 就是幂等，或 admission_committed 就是业务完成 |
| 完整库存及水位 | bridge 自有权威 catalog/持久协调后端；完整接纳原历史，严格报告物理异常，并登记内存/pending 与参与者 | stock list、当前诊断 union 或双扫描已经证明 complete |
| 依赖失效、复挂与恢复 | 公开 Loader Entry.update、依赖注入的 ready 服务、插件持久 block/世代与显式对账 | 旧 fixture 不允许复挂的 assert 是宿主能力缺失，或 reconcile 自动解除恢复门 |
| 撤销与模式提交 | 同一权威事务中的撤销/CAS/结果；写入门与撤销 authority 分离 | 长事务持写入锁期间可以阻塞撤销，或旧准入可迟到覆盖新修订 |

`SessionPersistence` 是可替换的公开抽象，并不要求 bridge 永久沿用 stock JSONL 的逻辑列表或私有方法。插件可以维护自己的 catalog、存储格式和权威事务；这是一条已找到公开入口的建设性实现路线，当前实验的两个账本和 `complete=false` union 仍不是该生产实现。

### 实验与复核记录

本节新增两组隔离实验：[共享根与 home fixture](../../../../tools/bridge-probe/phase-a-shared-root-fixture.mjs)及[测试](../../../../tools/bridge-probe/phase-a-shared-root.test.mjs)，[依赖恢复 fixture](../../../../tools/bridge-probe/phase-a-dependency-recovery-fixture.mjs)及[测试](../../../../tools/bridge-probe/phase-a-dependency-recovery.test.mjs)。冻结后由实施负责人联合复跑下列 11 组，**121/121 passed，0 failed、0 cancelled、0 skipped，19808.5286ms，exit 0**；其中前节原 113 项，本节新 8 项。不是 121 项不同产品能力，也没有用后续模拟掩盖真实设备未执行项。

```powershell
$env:DSH_PHASE_A_RUNTIME_ROOT='C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh'
$tests = @(
  'phase-a-admission-journal.test.mjs', 'phase-a-durable-provider.test.mjs',
  'phase-a-integrated.test.mjs', 'phase-a-controller-fixture.test.mjs',
  'phase-a-controller-operation.test.mjs', 'phase-a-bundle.test.mjs',
  'phase-a-loaded-coordinator.test.mjs', 'phase-a-inventory-union.test.mjs',
  'phase-a-scope-lifecycle.test.mjs', 'phase-a-shared-root.test.mjs',
  'phase-a-dependency-recovery.test.mjs'
) | ForEach-Object { 'tools/bridge-probe/' + $_ }
node --test @tests
```

| 新测试组 | 联合运行结果 | 实际观察与推断上限 |
| --- | --- | --- |
| shared-root | 4/4 pass | 另一实际 Context、另一子进程通过真实 controller.create/fork→AgentLoop→flush，在协调器持同一 SQLite 门期间生成相同物理根的新文件，实际 ID/header/path/种子可读，journal.binding 为 null；合作连接 busy。是普通 Host API 绕过未参加的合作门，不是任意文件写入攻击。 |
| home 正控（上组内） | 包含于 4 项 | 正式 readProfilePatches→boot/Include 在同一临时 home 的两个 profile 加载公共协调行。所测 controller 子类 create/fork 持门拒绝，放门后正常落盘。guard 在 controller 返回时释放，随后才 flush，未证明覆盖 pending→物理 flush 或扫描→提交全时段。factory/外围是明示 fixture，allHostWriters/fullHost=false；没有测试 home 插件已门控 append/flush/import/config/raw/HMR。 |
| dependency-recovery | 4/4 pass | 真正 Entry.update 与 loader.await 使 provider 进入第二代，旧 facade RETIRED；raw-owning effect 同步持久 block 并发起 required ready 撤下，await dispose 后已声明依赖的 controller/consumer 不再激活。Cordis 顶层 effect 并发清理，当前终态断言不证明 consumer drain 已在 raw close 开始前完成；严格 stop→drain→close 仍须插件显式串联并验证。复挂/boot 后 pending 可按原事件对账到 0，但 recoveryRequired 保持 true、新操作继续拒绝，原 ID 不重发。 |
| 未参与 writer 反例（上组内） | 包含于 4 项 | ready 已撤下时，独立 stock JSONL Context 仍可写同根第二事件，磁盘 2 条、journal 1 条；不能用本插件 block 约束未参与者。 |

本轮只增四个工具文件并同步文档，没有产品源或跟踪 lib 变化，因而不机械重跑产品构建。收尾 `node --check` 四文件 4/4 通过且 SHA256 与上列冻结值一致；`pnpm docs:check` 为 110 Markdown、1274 个本地链接、0 errors（检查器不验证外网和标题锚点，新 §15 锚点已手工核对）；`git diff --check` 通过，仅有既有 LF/CRLF 警告。检查全部 119 个未跟踪条目中的 94 个支持文本，尾空白/冲突标记为 0；保留并行改动，未清理无关文件。新 shared-root 夹具最初使用 tagged owner，flush 被作用域隔离而未形成预期文件；改为站立的普通 owner 后才出现上述实证，未冒充宿主缺陷。另一次 gate 连接晚于 root 删除关闭导致 EBUSY 清理失败，已修为先关闭所有连接再清理，并验证自有临时根已移除。正式联合运行仍包含故意缺失/重复 provider 的 Loader 警告、故意 boot recovery 的 pending 行与 Node SQLite experimental warning，它们是断言覆盖的反例，不是未处理的测试失败。

四个冻结文件 SHA256（按上面 fixture/test 顺序）：`E1053E88017DBCD5F05B772D3A8135E4FF862F266302DA6AC7A60DED45B6025E`、`1690BE7D22E7BCE224BF988E08AC7864268D62507F4641EF27F976943F44C39C`、`ACEABD26BB80645036CFE0BEDFC0897819230F1DDBEE06A71AE7B8E6C8620BF0`、`674BA3AE7720B1A74B8D2F7AFDD4DD2DD802CDCF7385C5066B945890EF31E9EA`。安装模块及源码基线沿用第 13 节；home 层/CLI boot 的入口 hash 也由 shared-root 测试输出核对。

独立只读审查已完成，确认 home 层遗漏及受控域替代可成立；没有执行本次全部 121 项，也没有提供 A-05 独立验收。构造性路线、局部全绿与 fullHost=false 均不能升级为生产验收。

### 最小宿主增补的条件

只有产品进一步要求“任意未受协调配置约束的 stock profile 也可以继续共享同一个旧 JSONL root，并同时享有模式扫描到提交的强保证”时，才需要共同存储入口额外承担 root-wide create/open(write)/pending 准入、持久 fence 世代、完整目录诊断/水位与原 operation→最终 ID 关联。只给 controller 加 requestId 或再加一个 created 事件都不足以约束另一个 stock writer。该增强可放在基础持久 provider，不需要宿主管平台 ACL；**它不是当前产品无条件必改项**。

最终路线决策与能力启用分开：插件方案有正式组合、持久化和生命周期入口，不再以“插件形式做不到”为由继续悬置；A-05 的生产整体验收仍须完整 catalog、全域参与检查、权威单提交及实际部署载体证据。当前模式启用/转换继续 blocked，原 operationId 对账且未知不重放，撤销可继续推进；Serve/Android 的真实环境门槛也仍未满足。

## 16. 当前路线复核与逐项关闭条件

本次按第 15 节冻结命令实际复跑联合测试：121 pass、0 fail、0 skip、0 cancelled，22855.9657ms，exit 0；另独立运行当前 protocol 与 SDK 定向测试，131 pass（130+1）、0 fail、0 skip，1654.8624ms，exit 0。四个冻结 fixture/test hash 一致，没有修改测试取得通过。实际安装基线仍为 DSH 0.2.2-rc.1、Cordis 4.1.0、Node 24.14.1；未证明当前 GUI 内存产物，也未操作真实服务或设备。

[路线复核与关闭清单](phase-a-route-review.md)认可 bridge 同包 provider 路线，明确区分已确认宿主接口缺口、插件未实现能力和待验证部署条件，并给出 A05-01～12 的独立门槛。本轮没有确认必须增补 DSH 的公开扩展点缺口；完整 catalog、全入口持久协调、权威提交及恢复准入仍待实现。收窄 home guard 的返回后 pending→flush 窗口及并发 effect 清理时序，均作为插件验收项，不推导插件路线不可行。

其他 A 项按当前源码和各自回归分别复核，不因 A-05 路线自动关闭；Serve/Android 实机缺口单独保留。原独立审查及第 8～15 节的历史运行结果不被本次新结果改写。阶段 B–E 未开始，本次只更新复核文档和引用。

## 17. 阶段 B 研发准入整改与复跑（2026-11-18）

### 17.1 授权、基线与本轮变更

用户在独立验收第 9 节之后明确认可分离研发前置与真实能力启用门，要求修订方案并推进至 B 可开始。按[阶段 B 隔离准入](phase-b-entry.md)交接：本轮不实施工作项 7–13，不修改现有平台/业务入口、真实数据、服务、设备或 Tailnet/Serve 配置，不 commit/tag、推送或部署。主设计的工作项 7、14、21 已改为可消费研发接口前置，生产 catalog/全写者/authority 工作包映射到 B/C/D，完整能力启用条件不减。

Git HEAD 仍为 `3a16f2bb9864f167e3c2c1290d1e0b460d39f616`；所有此前 dirty/未跟踪材料保留。Windows x64，Node `v24.14.1`，pnpm `11.7.0`，DSH `0.2.2-rc.1`、Cordis `4.1.0`。宿主探针使用安装根 `C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh` 的实际模块及独立临时数据目录；真实 GUI 内存产物未替换或重启。当前执行环境允许本轮需要的 spawn/IPC/pipe，与独立报告受限环境不同。

| 项目 | 本轮修改与可审阅证据 | 判定限界 |
| --- | --- | --- |
| A-11 | [platform-time 源码](../../../../packages/mobile-protocol/src/platform-time.ts)先算 `elapsed=sample.monotonicMs-anchor.monotonicMs`，再安全相加并拒绝不安全结果/低于持久高水位；[新增边界测试](../../../../packages/mobile-protocol/test/platform-time-boundaries.test.mjs)含原反例、20 个 BigInt oracle 组合、5000/5001ms 和累计回拨 | 修复前同一测试 1 pass/1 fail，原反例得到 `1700000000001` 而非 `1700000000002`；修复后通过。共享时间安全算术修复，不冒充持久锚点已接线 |
| A-12 | [路线材料](phase-a-route-review.md)安装控制器路径纠正为 `node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js`；`Get-FileHash -Algorithm SHA256` 实测 `4cf6c66e65cce865d270fa89405b96d048ffa62e493e4ffbd1a826be2207a4cd`，与历史实际模块 hash 一致 | 纠正文档路径，不改变或升级安装产物 |
| A-13 宿主 | [admission-journal 测试](../../../../tools/bridge-probe/phase-a-admission-journal.test.mjs)仅修自有临时根清理，先 canonical 根/lstat/readlink 核对固定 alias-dir→real-target，再 unlink 链接本身，最后递归清根并断言 ENOENT；新增正常/悬空链接及拒绝普通目录反例 | 原 121 业务断言保留，无新增 skip；本轮联合 122 通过，独立报告当时 97 pass/24 fail 不改写 |
| A-13 JVM/CLI | 原 Node TLS、JVM 脚本和 Gateway 全测试在当前环境实际执行；Gateway CLI 子进程通过，JVM 编译/执行通过 | Gateway 两项既有 symlink privilege/EPERM skip 单列；真实 Android/Serve 未执行，不关闭 A-04 |
| 阶段依赖 | 新增[阶段 B 准入](phase-b-entry.md)，同步主设计、契约/证据、路线清单与入口 | A-04/A-05 保留；隔离研发可开始不等于完整 A/真实能力验收通过 |

测试源码 SHA-256：`phase-a-admission-journal.test.mjs` 为 `b7972ad89f90b08baade02a37ae7f6f337c9deb2db23143160cb0760d482fef6`。联合执行前后 11 个测试文件字节相同；本次自有 TEMP 终态 0 条目。未清理独立验收留下的目录。先前受保护的 plugin-hooks 测试未改，SHA-256 仍为 `4e62949d824521eb6c73e431a3943f8affc59aa841df6177de982e0217682309`。

### 17.2 命令、实际结果和证据层次

以下命令从仓库根执行；pnpm 使用进程级 `$env:pnpm_config_verify_deps_before_run='warn'`，未安装/升级依赖。所有本轮后台任务结果均已收集，未用跳过测试绕开 IPC 限制。

| 命令/检查 | 本轮结果 |
| --- | --- |
| `node --test packages/mobile-protocol/test/platform-time-boundaries.test.mjs`（修复前） | exit 1：1 pass/1 fail；证实 A-11 原反例 |
| `pnpm --filter @dsh-mobile/protocol build`、`pnpm test:protocol`（修复后） | exit 0；132 pass/0 fail/0 skip，1208.433ms |
| `pnpm build:bridge`、`pnpm build:gateway` | exit 0；重建受影响消费者及 protocol，未部署 |
| `pnpm typecheck:bridge`、`pnpm typecheck:gateway`、`pnpm typecheck:app` | 全部 exit 0 |
| `pnpm test:bridge` | exit 0；449 pass/0 fail/0 skip，4802.332ms；SDK 真执行器断言保留 |
| `pnpm test:app` | exit 0；1853 pass/0 fail，9534.1104ms；缺本机设计母图的像素身份子检查仍在测试内部略过，见下文 |
| `pnpm test:gateway` | exit 0；70 pass/0 fail/2 skip，13032.3828ms；CLI 真子进程通过 |
| `node --test tools/bridge-probe/phase-a-admission-journal.test.mjs` | exit 0；20 pass/0 fail/0 skip，1716.229ms |
| 下列冻结 11 组联合命令 | exit 0；122 pass/0 fail/0 skip/0 cancelled，20073.4626ms；含原 121 + 清理回归 1 |
| `node --test tools/tls-lab/phase-a-platform.test.mjs` | exit 0；15 pass/0 fail/0 skip，885.025ms；Node 本机 TLS，非 Android |
| `pwsh -File tools/tls-lab/phase-a-platform-native.ps1` | exit 0；真实 Java Temurin `17.0.20.1+1`、Kotlin 编译和 JVM 执行通过，31 pass/0 fail，100 个 3xx code/115 组合；非真设备/Serve |
| `node --check tools/bridge-probe/phase-a-admission-journal.test.mjs` | exit 0 |
| 生成产物、文档与新增文件审阅 | 最终结果见本节末的交付检查记录 |

冻结联合命令保持原 11 组，不替换为简化测试：

```powershell
$env:DSH_PHASE_A_RUNTIME_ROOT = 'C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh'
$tests = @(
  'tools/bridge-probe/phase-a-admission-journal.test.mjs',
  'tools/bridge-probe/phase-a-durable-provider.test.mjs',
  'tools/bridge-probe/phase-a-integrated.test.mjs',
  'tools/bridge-probe/phase-a-controller-fixture.test.mjs',
  'tools/bridge-probe/phase-a-controller-operation.test.mjs',
  'tools/bridge-probe/phase-a-bundle.test.mjs',
  'tools/bridge-probe/phase-a-loaded-coordinator.test.mjs',
  'tools/bridge-probe/phase-a-inventory-union.test.mjs',
  'tools/bridge-probe/phase-a-scope-lifecycle.test.mjs',
  'tools/bridge-probe/phase-a-shared-root.test.mjs',
  'tools/bridge-probe/phase-a-dependency-recovery.test.mjs'
)
node --test --test-reporter=tap @tests
```

各组 pass：admission 20、durable 14、integrated 14、controller fixture 7、controller operation 20、bundle 11、loaded 10、union 14、scope lifecycle 4、shared root 4、dependency recovery 4。正常 Host API 未参与 writer 仍能绕过合作 gate 的**拒绝/不可用反例**保留；全绿不表示 allHostWriters/fullHost 变成 true，更不表示 A-05 已实现。

JVM 本轮使用与已交付脚本相同的 11 个缓存 jar 及 2 个 Kotlin 输入，未安装或下载依赖。真实 TailnetSocketFactory + OkHttp 原型中，错误 CA/域名/过期证书为 TCP 1、HTTP request 0/application bytes 0，正控 SNI 保留原域名；这不等于 Android 系统 CA、Go netstack、Mac Serve 或生命周期结果。本机忽略日志位于 `tools/tls-lab/phase-a-platform-native-runs/run-d7030d8be4c247108673fcedb6e696a4/`，manifest SHA-256 `234569df54c05ae186379ca35e9b99628102969b118a5c4b0aebc6f020f4f9d2`，results JSONL SHA-256 `a7f8015644b7521ced918db2791d4c51c2933b7298b6fa7570f0e4df156b3928`；本段保留可移植事实，不把忽略日志作为仓库交付链接。

本机宿主原始 TAP/命令/hash 位于忽略目录 `.tmp/phase-a-a13-host-recheck-f9602b8015cf40e2b5d39cfa2d94585b/`，不是可移植交付。必要命令、逐组计数、输入 hash、清理终态及限界已整理在本节。App 内部略过的设计母图路径是 `D:\dev\agent_env\coucou\design\avatars\bundle\png\whale-maid-1024.png`；Gateway 两项跳过原因仍为文件 symlink privilege unavailable 和 EPERM，均不是本轮增加的 skip。现有 MODULE_TYPELESS_PACKAGE_JSON/SQLite experimental warnings 无新增产品失败。

只读工程复核另用 BigInt oracle 检查 8788 个时间组合、36 个非法字段及签名时间 bootstrap 极值，未发现 A-11 同类回退；这属于团队工程交叉检查，不是用户独立验收。准入文档也经只读复核，未发现把 B 编码与 A-04/A-05 真实启用混用或依赖循环仍存在的条款。

### 17.3 交付检查与准入结论

最终交付检查已完成：独立 outDir 再编译 protocol，58 个生成文件按 LF 规范化逐一比较，0 mismatch；本轮改动的时间源码/生成 JS/声明、新时间边界测试、junction 测试和新准入文档已审阅，新/重建文件格式扫描 6 个、0 尾随空白/冲突标记。已检查 Git 状态、diff stat 和未跟踪清单；原有用户材料全部保留，已有 bridge/protocol lib 的纯换行状态未混作功能修改。`pnpm docs:check` 为 112 Markdown、1354 本地链接、0 errors，`git diff --check` exit 0，仅已有 LF/CRLF 提示。源码对应 lib 已重建且安全算术一致，声明无需接口变更。

本轮没有 App 源码/原生/生产接线修改，因此未重跑 App JS export、Release APK 或设备安装；App 类型检查与全测试已执行，前轮 JS export 仍只作为历史记录。没有修改发布工具或文档检查器，因此不额外运行对应工具自身测试。缺真实 Mac/Android 输入的 A-04，以及生产 catalog/全写者协调/authority 事务等 A-05 实现均未冒充通过。

按用户授权与新的分门规则，当前工程交接结论为：**阶段 B 工作项 7–13 可开始隔离实现**。A-11/A-12/A-13 的工程补齐与本轮可执行复跑不改写独立报告，也不自行宣称新的独立验收通过；A-04/A-05 真实能力继续开放。当前阶段 B 源码、真实业务授权与环境启用均未执行。

