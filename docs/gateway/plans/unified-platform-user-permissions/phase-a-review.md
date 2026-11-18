# 阶段 A 独立验收：协议、安全与宿主能力

状态：待验收。**最新复核结论：条件通过（2026-11-18，限已复核的协议契约与隔离研发准备；阶段 A 完整门槛尚未满足，不能据此自动进入阶段 B 或启用平台业务）**。所属模块：mobile-protocol、跨模块安全及宿主/网络验证。范围为[主设计工作项 1–6](../unified-platform-user-permissions.md#工作项拆分)。

本轮已独立关闭 A-01/02/03/06/07/08 的原契约/纯函数问题，以及 A-09 测试夹具和 A-10 证据措辞问题。A-04 的真实 Serve/Android 验证、A-05 的生产协调与部署组合仍开放；另记录可信时间极值算术、安装路径定位及本轮复跑未完成项。当前逐项证据、阻断能力、解除条件和命令见[第 9 节整改复核](#9-整改独立复核2026-11-18)。

以下第 1～8 节及附录 A/B 保留 **2026-11-17 首次验收历史**，当时结论为不通过；其中旧源码行号、文件指纹、反例与测试数只代表首次工作区，不作为当前状态。附录 B 第一段故意断言旧错误行为，不应直接用于当前源码判定。最新复核以第 9 节为准。

## 1. 验收结论与使用边界

**不通过。** 当前交付包含可复用的严格协议基础、固定签名向量、纯判定及可复跑探针，但仍有关键契约缺口：独享目标账号无法编码、可信平台时间缺少挑战绑定的签名载体、密钥验证/退役期限没有与已签对象有效期形成一致约束。工作项 3 的真实 Mac Serve + Android 内嵌 Tailnet 平台通道未验证；宿主完整枚举、水位及全入口创建协调仍不支持。不能宣布阶段 A 门槛已经全部满足。

实施材料如实保留了大部分设备、宿主和持久化限制，没有把 Node 实验写成 Android 通过，也没有把 unknown/blocked 当作宿主能力支持。但“冻结输入可直接交接”的说法需受本报告问题项约束，另有并发探针描述超出实际执行范围的问题。

本结论与是否继续阶段 B 分开：本报告不代替用户接受必要门槛，也不授权开始 B。第 7 节列出进入条件，以及若用户另行选择并行准备时可隔离开展的范围。本次只新增本报告；未修复被验收源码、测试或原证据，未 commit/tag、安装、重启、推送、发布或部署。

## 2. 基线、规则与实际文件范围

- 工作目录：`D:\dev\agent_dev\dsh-mobie-control`。
- 开始先执行 `Get-Location`、`git status --short --untracked-files=all`、`git rev-parse HEAD`、`git diff --stat`、`git diff --cached --stat`。HEAD 为 `3a16f2bb9864f167e3c2c1290d1e0b460d39f616`，暂存区为空。本次验收包含全部未提交/未跟踪交付，没有要求实施者先提交。
- 写本报告前共有 **71 个 Git 状态条目：38 个 M、33 个未跟踪文件**。其中 12 个跟踪文件有实质 diff（9 个文档、协议源入口及两个构建入口），26 个 lib 文件仅呈现 M，Git 内容 diff 为空并提示 LF/CRLF 规范化。保留全部原状，没有清理这些条目。
- 实质范围：独立的 6 个平台协议源文件、其 12 个生成文件、6 个新增测试/向量文件、宿主与网络探针/证据，以及设计与当前指南同步。完整路径见附录 A。产品实现入口没有新增平台接线；未发现本次差异引入 B–E 业务、旧身份映射、版本变更或无关源码重构。
- 已读取[根规则](../../../../AGENTS.md)、[文档规则](../../../AGENTS.md)、[根说明](../../../../README.md)、[文档中心](../../../README.md)、[文档维护规范](../../../documentation.md)、共享[架构](../../../shared/architecture.md)/[协议](../../../shared/protocol.md)/[兼容](../../../shared/compatibility.md)/[安全](../../../shared/security.md)，以及 [bridge 开发](../../../bridge/development.md)、[App 开发](../../../app/development.md)、[Gateway 运维](../../operations.md)与[模块索引](../../README.md)。没有更深的适用规则。报告按用户明确指定的位置保存。
- 本轮环境：Windows、Node `v24.14.1`、pnpm `11.7.0`；使用现有 TypeScript 与依赖，未安装。为防构建覆盖交付，协议编译输出到独立忽略目录，52 个生成 `.js/.d.ts` 与交付 lib 按 LF 归一后逐字一致。

关键交付原始字节 SHA-256 如下；这些是文件指纹，不是签名字节摘要：

| 文件 | SHA-256 |
| --- | --- |
| [主设计](../unified-platform-user-permissions.md) | `46dee59561ce9aad0658f95c574febd2a1715a1477cd75bb5e39d3e80722c748` |
| [冻结契约](phase-a-contracts.md) | `30bbd660abebef13c5a85e6c362000f1e8b8eeb672f8162a49dfaded8a4af334` |
| [实施证据](phase-a-evidence.md) | `002847b98c92bb0b27daa861dd568ee7c1240f8be9799f379b44affefa689df9` |
| [核心协议](../../../../packages/mobile-protocol/src/platform.ts) | `6a903840396b6d210f51f7004d1440946792aae136b7a8a60a8744c191f2779d` |
| [签名实现](../../../../packages/mobile-protocol/src/platform-sign.ts) | `079de564a963976ccbb59a9fe8aa3db031333c4021d5df71eb250f503ca53383` |
| [公开向量](../../../../packages/mobile-protocol/test/platform-vector.json) | `d179bfccd1bf856bc4076269aea03982ef4876bead9e0d4799c632276fd0a101` |
| [宿主探针](../../../../tools/bridge-probe/phase-a-host.mjs) | `e3f5e79f6319a24a5e42a857e6ff9402a42be1efd083ab2e1bc667220c46ec1b` |

本机留存了 71 项逐文件 SHA-256 清单，文件名为 `.tmp/phase-a-independent-review/workspace-manifest.json`，清单文件摘要 `aeef5bbe13ec40325de0dc62a3a9da6741f86d141f00a84f842c3e1e7b1e003b`。它是忽略目录中的本机辅助证据，不能假定随仓库交付。结束时重新核对这些交付字节未被验收过程改变。

## 3. 需求 → 契约/实现 → 测试/证据 → 结论

| 工作项 | 需求及契约/实现定位 | 本次独立证据 | 逐项结论 |
| --- | --- | --- | --- |
| 1 角色/状态/错误、平台/本机实体与示例 | [主设计实体与模式](../unified-platform-user-permissions.md#4-中心身份与授权数据)、[契约 §2–3、§10](phase-a-contracts.md)、[核心类型及解析](../../../../packages/mobile-protocol/src/platform.ts#L24)、[实体解析](../../../../packages/mobile-protocol/src/platform-entities.ts#L10) | 协议全套 116 项通过；精确字段、必填/null、状态/ID/未知字段拒绝有测试；另复现目标 owner 无法表达和对象解析 hook 问题 | **未通过冻结门槛**：A-01、A-06；共享回执还见 A-08 |
| 2 签名字节/挑战、时间、keyset、新握手 | [契约 §1、§4–5](phase-a-contracts.md)、[签名实现](../../../../packages/mobile-protocol/src/platform-sign.ts#L8)、[独立握手](../../../../packages/mobile-protocol/src/platform-handshake.ts#L4)、[wire](../../../../packages/mobile-protocol/src/platform-wire.ts#L6) | 固定向量独立重排编码、SHA-256 和 noble Ed25519 验证一致；用途/audience/issuer/未知 kid/同 kid 换钥/旧 keyset/挑战重放及 v1 隔离有现有反例；额外边界反例见附录 B | **未通过冻结门槛**：A-02、A-03、A-07 |
| 3 Serve HTTPS 与 Android 内嵌独立平台通道 | [契约 §8](phase-a-contracts.md#8-平台独立网络边界)、[网络实验与未执行矩阵](../../../../tools/tls-lab/phase-a-platform-evidence.md#android-设备输入与未执行项) | 本轮 Node 本地 TLS 15/15；真实 Mac/Serve、Android 系统 CA/hostname/SNI/内嵌 DNS/generation 均无结果 | **未完成**：A-04。Node 成功不能解除设备门槛 |
| 4 create/fork 返回、空对象复用、未知恢复 | [主设计创建恢复](../unified-platform-user-permissions.md#6-独享共享会话归属与工作区)、[契约 §7](phase-a-contracts.md#7-宿主准入与模式能力矩阵)、[恢复判定](../../../../packages/mobile-protocol/src/platform-decisions.ts#L118)、[宿主探针](../../../../tools/bridge-probe/phase-a-host.mjs) | 实际安装 controller/query + 合成外围 18/18；返回 ID 可变化、普通失败丢 ID、超时不取消、exit 86 后无调用端关联证据均可复现；未知不重放/既有 ACL 不覆盖的纯函数通过 | **限制已核实，完整恢复能力未证实**：A-05。夹具崩溃不等于真实 JSONL/ACL 持久恢复 |
| 5 完整枚举、桌面并发协调、模式可用条件 | [主设计模式及初始启用](../unified-platform-user-permissions.md#升级方案)、[契约 §7](phase-a-contracts.md#7-宿主准入与模式能力矩阵)、[探针枚举/并发](../../../../tools/bridge-probe/phase-a-host.mjs#L255) | query 3 条合成记录，公开 list 2 条且无 watermark；同 ID 仅局部串行；并发探针实际是同一 controller 两次调用；未跑真实 desktop UI | **缺口与 blocked 条件有证据，能力不支持**：A-05、A-10。初始独享/共享也不允许启用 |
| 6 高水位/状态、逐登录撤销、崩溃矩阵 | [契约 §6、§9](phase-a-contracts.md#6-控制撤销与提交ack)、[判定函数](../../../../packages/mobile-protocol/src/platform-decisions.ts#L10)、[关键测试](../../../../packages/mobile-protocol/test/platform.test.mjs#L213) | L1/L2、较早到期、清理下界、r7→r8 blocked/unknown→r9、查重先于 CAS、原 ID 恢复纯判定通过；持久事务/覆盖层/ACK/文件故障尚无消费者 | **规格主体可用，执行证据只到纯函数**；不能称持久化通过；受 A-01/A-02/A-03 的上游契约整改约束 |

### 3.1 已核实的不变量及其界限

- v2 账号上下文/`mobile/v3` 独立导出，未加入旧业务 `Frame` 和当前 transport。新握手五帧、必需 caps/schema、offer 摘要、host→device 与 app→host 的证明方向明确；shape parser 不能证明实际服务已在 supersede/ready/snapshot 前验权。消费者未接线，后者待 C 联调。
- 规范 wire 用严格 UTF-8、canonical 字节逐字比较拒绝重复键、BOM、数字/转义别名；固定签名向量可以独立重算。本轮用自行递归排序编码而非共享 `platformSigningBytes`，再以 App 现有 noble 实现验证固定签名，摘要为 `845bfcc3864b84b768e71fcf4fdaf009886d375c66216c0365b370823683de32`。
- lease 到期严格取 `min(issuedAt+86400000, loginAbsoluteExpiresAt)`；15min access token 到期不在业务租约准入条件内；L1 精确撤销不误伤 L2/其他 host。到期没有增加 5s 正容差。可信时间来源/持久单调适配器尚未实现，不能把传入 `trusted:true` 当作时钟已验证；A-02 阻碍该接线。
- 撤销清理下界是 `max(maxIssuedLeaseExpiresAt,revokedAt)+300000`。签发更新最晚到期、logout 禁签/撤销/outbox 同事务有文档要求，当前没有数据库实现，未复跑“撤后再签”竞争。B 必须实际注入并证明。
- r8 blocked 为终结，r9 限制操作保持 r7 的有效模式；unknown 不阻止限制性操作，依赖目标模式的增权被拒。策略高水位、投递游标、单项结果分开。现有 policy install helper 只检查相邻快照；防失败模式偷带、被删除主体 epoch 墓碑、unknown 覆盖层仍靠未来权威生成器和持久操作账本，不能只调用 helper 宣称完成。
- temp write/file fsync/replace/目录持久化 → publish/退役 → ACK 的窗口、单提交单元和原 ID 对账规则已写清。当前没有 `PolicyStore.durableCommit`/持久 ACK 实现，未做相应断电/杀进程实验。Windows 替换/目录持久化的具体后端行为必须由 C 证明。

## 4. 实际复跑台账

以下均从仓库根目录执行，未使用真实账号、Tailnet 配置或用户会话。直接调用已有工具避免 pnpm 自动依赖安装；文档检查使用仅在当前进程生效的 pnpm 预检警告配置。

| 实际命令/检查 | 结果 | 解释 |
| --- | --- | --- |
| `node --version`、`pnpm --version` | `v24.14.1`、`11.7.0` | 本轮实测 |
| `node node_modules/typescript/bin/tsc -p packages/mobile-protocol/tsconfig.build.json --outDir .tmp/phase-a-independent-review/protocol-lib` | exit 0 | 隔离构建；52 个生成文件与交付 lib 按 LF 归一后逐字相同 |
| `node node_modules/typescript/bin/tsc -p packages/dsh-mobile-bridge/tsconfig.build.json --noEmit` | exit 0 | 单独确认 |
| `node node_modules/typescript/bin/tsc -p packages/gateway/tsconfig.json --noEmit` | exit 0 | 单独确认 |
| `node apps/mobile/node_modules/typescript/bin/tsc -p apps/mobile/tsconfig.json --noEmit` | exit 0 | 使用 App 自身 TypeScript |
| `node --test --test-isolation=none packages/mobile-protocol/test/*.test.mjs` | **116 pass / 0 fail / 0 skip** | 既有与新增协议测试；仍不能覆盖附录 B 新发现反例 |
| `node --test --test-isolation=none packages/dsh-mobile-bridge/test/*.test.mjs` | **449 tests：448 pass / 1 fail** | A-09；整套不能记通过 |
| `node --test --test-isolation=none packages/gateway/test/*.test.mjs` | **72 tests：69 pass / 1 fail / 2 skip** | CLI 测试内部 `spawnSync` 默认 pipe 受沙箱限制，`status=null`，不是已证明的产品失败；两项 symlink 环境 skip |
| App 每个测试文件单独执行 `node --test --test-isolation=none <file>` | **132 文件，1853 pass / 0 fail / 0 skip** | 逐文件新进程、stdio 指向独立文件，避免文件间 mock 污染；母图缺失导致内部 identity 检查返回，见下文 |
| `node tools/bridge-probe/phase-a-host.mjs --runtime-root C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh` | **18 pass / 0 fail** | controller/query 实产物 + 合成外围；四项 readiness 仍全部 blocked |
| `node --test --test-isolation=none tools/tls-lab/phase-a-platform.test.mjs` | **15 pass / 0 fail** | Node loopback/实验 CA；不是 Android 或真实 Serve |
| 附录 B 对象/keyset/证明边界反例 | 反例均复现 | 本机脚本 exit 0 表示预期的错误行为被断言证实，不表示这些能力通过 |
| 独立 canonical + noble `verifyAsync` 固定向量校验 | 编码/原字节/摘要全一致，验签 true | 不调用共享编码器，不临时生成一签一验自证 |
| `pnpm docs:check` | exit 1，内部 `spawnSync git EPERM`，链接检查未启动 | 环境受阻，不记通过；同一导出检查函数复核结果见下项 |
| `node .tmp/phase-a-independent-review/final-check.mjs` | exit 0；108 份文档 / 1177 个本地链接 / 0 errors | 使用仓库 `checkDocuments`，Git 清单经文件 fd 传递；另核迁移清单、报告标题锚点、附录原文、交付 hash |
| `git diff --check`、新增报告文本格式检查 | exit 0，无空白错误 | Git 检查原跟踪差异；另查新增报告无尾空白/替换字符、围栏配对且文件以换行结束 |

默认 `node --test <glob>` 曾先用于三个消费者，均在 runner 创建子进程时遇 `spawn EPERM`（`errno=-4048`，`node:internal/child_process:421:11`），断言没有启动；TLS 辅助审查同样遇到该边界。改用官方单进程选项后运行上述断言。App 将全部文件合并到同一进程会污染 loader/React/network 桩，出现 fragment/useCodexColors/fake DNS 错误，该次 exit 1 不作为产品回归证据；最终按文件新进程恢复隔离并完成全套。没有通过改测试绕过失败。

最初尝试 PowerShell 捕获 Git/node 输出到日志也遇命名管道拒绝，未获得有效编译结果；表内隔离构建来自之后不捕获子进程管道的独立成功命令。Gateway CLI 内部 pipe 失败保留为未完成检查，不重复绕过这个边界。

App [母图一致性测试](../../../../apps/mobile/test/ui.splash-animation.test.mjs#L1059)在原环境设计母图不存在时打印 `master not readable ... skipping the identity check`，父测试仍 pass，Node skip 计数不反映内部跳过。因此 1853 pass 不等于完整视觉验证。APK/设备、App JS 导出和产品完整 build 本轮未复跑；本次用隔离协议构建、产物对照、三产品类型与相关回归核验，未覆盖实施者声称的每个构建步骤。

## 5. 问题与可验证整改标准

严重程度：P1 为阻碍契约冻结或必要能力启用的关键项；P2 为需整改的边界/回归/证据质量项。能力缺失与代码错误分别标明。所有编号本轮保持开放，首次验收不代为修复。

### A-01 / P1：模式操作不能表达目标独享账号

- 定位：[ControlPayloads](../../../../packages/mobile-protocol/src/platform.ts#L75)、[精确 payload 校验](../../../../packages/mobile-protocol/src/platform.ts#L217)。违反[主设计共享转独享](../unified-platform-user-permissions.md#6-独享共享会话归属与工作区)第 144 行和[初始启用](../unified-platform-user-permissions.md#升级方案)第 335 行“管理员显式选择新独享账号”。
- 复现：合法 `instance.mode.set` payload `{hostId,mode:'exclusive'}` 可解析；追加 `exclusiveOwnerAccountId` 被拒。共享有效策略的 owner 必为 null，未确认目标只能放 operation，`requestedBy` 是管理员 actor，不能替代被选 owner。附录 B 可直接复跑。
- 影响：目标 A 与目标 B 无法编码为不同请求、摘要和恢复证据。空实例也不能靠已有会话猜 owner，B/D 两端必须另议字段。
- 整改标准：冻结 exclusive/shared 判别 payload 或等价明确目标记录；exclusive 明确目标账号，shared 目标为空/禁止；绑定 operation/hash/幂等/恢复，仅 applied 后更新有效快照。测试 A/B 目标不同摘要、同 ID 异目标冲突、unknown 恢复保持目标且不提前发布。

### A-02 / P1：规定的可信平台时间没有可实现的签名载体

- 定位：[契约 §5 第 78 行](phase-a-contracts.md#5-时间与密钥生命周期)要求“绑定请求 challenge 的平台响应时间（由平台对象签名覆盖）”；[PlatformPayloads/PlatformSigned](../../../../packages/mobile-protocol/src/platform.ts#L116)和[用途表](phase-a-contracts.md#4-签名字节用途与挑战)只有六种用途，没有响应时间 + 请求挑战绑定对象。
- 复现/核查：lease/policy/keyset 的 issuedAt 不绑定本次请求，严格解析不允许加 challenge；proof 虽含 challenge，签名主体却是设备/宿主，不能充当平台时钟。不能用缓存 issuedAt 或 Date header 满足本契约。
- 影响：启动、回拨和高水位丢失后的在线时间恢复无法让 B/C 按冻结协议独立实现；已有 `trusted:true` helper 测试只是假设信任来源已成立。
- 整改标准：冻结明确的平台时间响应/外层签名响应，包含 platform/origin/audience、请求 challenge/nonce 或其摘要、服务端时间、有效窗、kid、编码和验证顺序；说明首次时间建立时避免先需可信时间才能验证时间响应的循环依赖。提供固定向量及缓存回放、跨请求/跨 origin、回拨/重启反例。不得以关闭到期检查作为解除条件。

### A-03 / P1：密钥验证期限/退役与已签对象有效期脱节

- 定位：[验签 key 窗口](../../../../packages/mobile-protocol/src/platform-sign.ts#L94)、[TrustState](../../../../packages/mobile-protocol/src/platform-sign.ts#L107)、[删除旧 key 的判定](../../../../packages/mobile-protocol/src/platform-sign.ts#L125)，违反[契约第 84 行](phase-a-contracts.md#5-时间与密钥生命周期) `maxSignedExpiresAt+300000` 保留规则。
- 复现：使用固定向量的 24h lease，令其 key 在 1h 到期、另一已可信 key 可签轮换。`1000001000` 初次验签成功；到 `1003600000` key 到期即 `auth/expired`；`1003900000` 轮换可删除旧 key，而 lease 到期为 `1086400000`，仍余 **82500000ms**。详见附录 B。
- 影响：声明有效的离线租约被提前拒绝；删除规则依据 `old.expiresAt`，没有可验证的最晚已签对象期限。当前“签发终止/验证终止/安全删除”关系尚不够明确，不能交由各端猜测。该反例是可用性/契约错误，不声称它延长授权。
- 整改标准：明确各期限语义，禁止签出/接受越过可验证窗口的对象，或保留验证到所有已签对象结束并以持久最晚到期证据约束删除；不允许 helper 仅以未证明覆盖对象的 key.expiresAt 代替 maxSignedExpiresAt。覆盖临近停签签发、离线端、跨 keyset 更新和边界等时刻测试，并同步交付 lib。

### A-04 / P1 能力缺口：工作项 3 尚无真实平台网络验证

- 定位：[主设计工作项 3](../unified-platform-user-permissions.md#工作项拆分)、[未执行设备矩阵](../../../../tools/tls-lab/phase-a-platform-evidence.md#android-设备输入与未执行项)。现有 [PinnedClient](../../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PinnedTls.kt#L90)用自定义 pin trustManager 和 `.hostnameVerifier { _, _ -> true }`，这是当前业务通道语义，不能充当平台系统 CA/主机名证明；本项不是要求放宽或修改该业务守卫。
- 复现条件/现状：本轮无可用 adb/常规 SDK、Mac 实验 Serve/Android 平台入口；App 产品源码未见独立 PlatformApiTransport。Node 15/15 只能证明实验客户端。材料已明确未执行，不构成伪造通过。
- 影响：阶段 A 网络门槛未完成；不能证明内嵌 DNS/netstack、SNI、系统 CA、hostname 和跨 origin 零凭据泄漏。
- 解除条件：独立实验设备与已授权实验 origin/路径，保存正常 Serve、错误 CA/过期/SAN、各类 3xx（含同 origin）与可达 sink 的零转发结果，账号/Tailnet generation 取消与无公网回退结果。分别记录 App/Android/Mac/Serve 版本、证书链和脱敏路由。缺设备继续待验收，不用计划代替结果，不关闭 TLS/安装 CA/改业务 pin 绕过。

### A-05 / P1 能力缺口：宿主不能证明完整库存及全入口原子协调/响应丢失关联

- 定位：[实际探针](../../../../tools/bridge-probe/phase-a-host.mjs#L248)、[宿主 blocked 清单](../../../../tools/bridge-probe/phase-a-host-evidence.md#blocked-项与未覆盖环境)、[契约 §7](phase-a-contracts.md#7-宿主准入与模式能力矩阵)。
- 证据：DSH `0.2.2-rc.1` 的 create/fork 无 requestId；sessionId 可复用空对象或返回不同 ID；普通发布后错误丢 ID，caller 超时不取消。公开 list 漏 cold 无 cwd 记录，无库存水位；局部同 ID 串行不覆盖其他 ID/其他入口。18 项通过证明这些限制，没有证明能力已经支持。
- 影响：初始独享/共享模式和转换均保持 blocked；响应丢失后只能原 ID unknown/隔离，不得差集猜关联、自动重放或覆盖已有 ACL。空 profile、双扫描、只暂停 bridge 都不能解除。
- 解除条件：实际宿主提供可恢复的 operation 关联（或明确仅人工可信对账的能力范围）；完整含历史/归档/隐藏/空白库存及原子水位；crash-safe fence 覆盖 desktop/CLI/plugin/bridge/后台 create/fork 从枚举到 ACL/mode commit。必须补真实持久层/进程恢复和桌面并发证据；否则继续禁用相应能力。安全返回 blocked 仅证明失败闭合。

### A-06 / P2：直接对象解析仍可能执行序列化 hook 并返回未校验对象

- 定位：[核心 parse 克隆](../../../../packages/mobile-protocol/src/platform.ts#L182)、[实体 parse 克隆](../../../../packages/mobile-protocol/src/platform-entities.ts#L67)。违反[契约 §2](phase-a-contracts.md)关于不接受 hooks、返回严格新对象的要求。
- 复现：对合法 lease 包一层 Proxy，仅 `get('toJSON')` 返回函数；descriptor/prototype 校验通过，随后 JSON.stringify 执行 hook 一次并返回 `{injected:true}`。`parseBusinessLease` 返回该对象，重新 parse 为 null（附录 B）。
- 影响边界：这是对象 API 对“任意 unknown 对象”的声明不成立，**不是已证明的远程 JSON 注入**；canonical wire 由 JSON.parse 构造的普通对象不受这个 Proxy 反例影响。普通网络路径拒绝 getter 的既有测试通过。
- 整改标准：从已验证的数据描述符构造返回对象，避免重新读取可变/代理序列化 hooks，或严格收窄并强制执行受信输入边界；返回结果始终满足同一 parser。对核心与实体增加一个有意义的反例，证明 hook 不执行且非法值不返回。

### A-07 / P2：证明验证与 5s 签发容差不一致

- 定位：[checkPlatformWindow](../../../../packages/mobile-protocol/src/platform-sign.ts#L72)、[verifyPlatformProof 合成 key](../../../../packages/mobile-protocol/src/platform-sign.ts#L159)以及[直接 key.notBefore 检查](../../../../packages/mobile-protocol/src/platform-sign.ts#L94)，对应[契约第 80 行](phase-a-contracts.md#5-时间与密钥生命周期)。
- 复现：可信 now 为 `1000000000`，合法 challenge issuedAt 为 `1000001000`（领先 1s）；`checkPlatformChallenge` 返回 ok，但同 challenge 的真实设备签名经 `verifyPlatformProof` 返回 `auth/expired`，因为合成 key.notBefore 等于 challenge.issuedAt。附录 B 可复跑。
- 影响：协议声明可容忍的 1–5s 调度/时钟偏差在 proof 路径被额外拒绝，跨端实现结果不一致；未发现由此延长授权。
- 整改标准：区分身份 key 有效期与 challenge 签发时间容差，在保持到期零容差的条件下统一证明边界；测试 +1s、+5s、+5001ms、expiresAt 等值及真实 key 尚未激活情况。

### A-08 / P2 契约缺口：一次性共享授权回执尚未冻结

- 定位：[主设计第 136 行](../unified-platform-user-permissions.md#6-独享共享会话归属与工作区)要求绑定 operation/session/owner/目标名单摘要/expectedRevision 的平台短期签名回执；[签名用途集合](../../../../packages/mobile-protocol/src/platform.ts#L116)与[契约用途表](phase-a-contracts.md#4-签名字节用途与挑战)没有该对象。
- 复现/影响：`session-share` 只是身份 challenge purpose，不能代表平台审批结果；现有严格签名 payload 无法加入这些回执字段。契约第 84 行却已将“回执”纳入 key 保留范围。D 的 owner/名单变更尚不能按既有冻结接口独立实现。
- 整改标准：冻结独立签名用途/精确字段、主体及 audience、寿命、一次消费和本机 CAS/提交顺序，给固定向量和跨 operation/session/名单摘要/修订的反例；或明确标注该契约尚未冻结且在 D 前单独评审，不能声称当前输入已完整。

### A-09 / P2 回归未闭合：Bridge SDK 测试未适配当前真实执行器要求

- 定位：[既有 SDK 测试第 18–42 行](../../../../packages/dsh-mobile-bridge/test/device-sdk-prototype.test.mjs#L18)。
- 实际结果：449 项中 1 项失败，错误 `ToolExecutorUnavailableError: The selected tool executor is unavailable. Load an executor in this composition before running the agent.`，code `TOOL_EXECUTOR_UNAVAILABLE`。测试只构建 ToolRuntime，没有为当前安装 SDK 提供 executor，失败发生于预期工具断言之前。实施材料也如实报告该失败。
- 影响：不能写 Bridge 全回归通过；本项没有证据表明是新增平台协议引起的产品回归。
- 整改标准：后续实施者只在隔离 composition 中贡献符合当前 SDK 的执行器并保持真实工具/Host policy 断言，单项与整套通过；不能跳过断言、修改真实宿主或以更换运行服务消除失败。首次验收不修测试。

### A-10 / P2 证据精度：两次并发调用被描述为两个 controller

- 定位：[实施证据第 31 行](phase-a-evidence.md#3-宿主版本隔离结果与阻断)、[宿主表第 68 行](../../../../tools/bridge-probe/phase-a-host-evidence.md#运行结果)、[探针第 266–275 行](../../../../tools/bridge-probe/phase-a-host.mjs#L266)。
- 复现：只有一次 `fixture('concurrency')`，同一个 `f.controller.create` 调用两次；没有实例化第二个 controller，也没有真实桌面 UI。实际可证“同一 controller 两次并发随机 ID 调用均发布”。
- 影响：材料“两个 controller 各自创建”超出实验范围，不能作为多实例/桌面协调证据；不影响现有全入口协调仍 blocked 的保守结论。
- 整改标准：收窄措辞并同步摘要，或提供真正独立 controller 的实验；真实桌面协调仍须另验，不能以改名补证据。

## 6. 宿主实际产物与待验证环境

本轮探针实际从安装根 `C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh` 导入 controller/query/session/workspace，版本均为 `0.2.2-rc.1`，Cordis 为 `4.1.0`。没有用本仓库适配层类型推测宿主支持范围。关键实产物指纹如下，与交付摘要一致：

| 安装产物（相对上述安装根） | SHA-256 |
| --- | --- |
| `package.json` | `3e14837ceb3bbc0ba419ed08e9b5ba164338369b1268b93c3c25d89f7b1c9953` |
| `lib/bin.js` | `b6640801a5a65aae9f53ca21bcce3b2ea28bd9e9554c939c1ff7c4448d91fa18` |
| `node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js` | `4cf6c66e65cce865d270fa89405b96d048ffa62e493e4ffbd1a826be2207a4cd` |
| `node_modules/@deepseek-ai/dsh-api-session-controller/lib/types/types.d.ts` | `e9f0491ddbaa4e945f987dae2da3ff3bc42d126916fb4df2a965e0f05d678c78` |

本轮独立探针时间为 `2026-11-17T07:17:36.881Z`，新结果仅保存在本机忽略目录 `tools/bridge-probe/phase-a-host-runs/2026-11-17T07-17-35.213Z-3ea2c544/result.json`；不将该临时文件伪装为仓库可移植链接。18/18 和限制机制已经整理入本报告，复跑脚本可从交付路径重建证据。

当前进程命令行只读核查尝试 `Get-CimInstance Win32_Process`，环境返回 `无法从客户端中访问 CIM 资源。`，未提权或绕过。因此本轮没有重新证明现服务进程入口，更没有证明服务内存 controller 与磁盘逐字一致。实施材料的历史进程观察保留为历史证据，不能借磁盘 hash 宣称当前 GUI 正加载相同内容。探针导入的是本轮已核实的磁盘产物。

| 待验证项 | 安全可复现前提/步骤 | 解除何种限制 |
| --- | --- | --- |
| Mac Serve 真链路 | 所有者提供专用已有实验 FQDN/只读路由与受控 loopback 上游；依[网络材料](../../../../tools/tls-lab/phase-a-platform-evidence.md)只读检查 Serve/证书/非 Funnel，再以保留 hostname/SNI 的系统 TLS 请求验证，不携真实凭据 | 仅 Mac/Serve 一侧，不替代 Android |
| Android 独立平台 client | 专用实验 APK/入口、授权实验设备与内嵌节点 map；按 A-04 测系统 CA/hostname/DNS/SNI/3xx零泄漏、generation 取消，不安装 CA/修改真实账号 | 工作项 3，C 的原生平台接线 |
| 全入口宿主协调 | 专用 profile/数据目录及实际 fence/inventory 接口，包含归档/隐藏/无 cwd/桌面/后台；注入创建竞争和围栏持久恢复 | A-05 的初始模式/转换 |
| 创建结果持久恢复 | 专用 profile，真实 Agent/session JSONL、operation 关联、ACL/result store；逐窗口进程故障，不调用真实用户会话 | create/fork 关联和 unknown 解除 |
| 时钟/keyset/挑战持久存储 | 先整改 A-02/A-03；隔离 DB，注入回拨、重启、旧快照、同 kid 复用、挑战 CAS/重放 | B/C 信任建立与离线准入 |
| 签发/logout 与 ACK 崩溃链 | 隔离 SQLite/文件后端；按[矩阵 B01–B04](phase-a-contracts.md#9-故障注入与后续验收矩阵)逐点终止进程/丢 ACK，原 ID 查询 | B/C 持久提交能力，不由本次纯函数结果解除 |
| Gateway CLI / symlink 与 Bridge SDK | 允许普通子进程 stdio 的隔离测试环境、Windows symlink 权限、符合安装 SDK 的测试 composition；原命令复跑 | 测试完整性，不代表新平台已启用 |

## 7. 对阶段 B 及后续阶段的影响

**阶段 B 完整进入条件**：整改并按编号复核 A-01/A-02/A-03，使实体/签名/时间/生命周期输入可独立实现；闭合 A-06/A-07 的共享接口边界并处理 A-09；补工作项 3 的必要设备结果，明确 A-05 的宿主能力路线、预计工作量与不可用范围。若必要门槛仍缺失，必须由用户明确决定是否接受限定范围的后续准备，本报告不代为接受。

若用户另行批准并行准备，可以隔离开展不依赖这些缺口的 B 设计、独立数据目录/schema/首管与口令事务原型、可测试的审计/撤销事务框架；不得把这些原型称为阶段 A 通过，尚不能冻结租约签发、可信时间恢复、keyset 退役和模式操作的最终实现。

| 后续能力 | 当前必须阻断的内容 | 放行证据 |
| --- | --- | --- |
| B：签名/租约/模式控制 | 按现有缺字段合同直接投产、忽略密钥剩余验证窗、伪造可信时间；把 policy 高水位当单项结果 | A-01/A-02/A-03 复核通过，持久事务反例与最低管理接线证明 |
| C：平台登录与直连 | 将 Node TLS 当 Android 验收；复用业务 pin 为平台凭据通道；在未满足完整库存/fence 时启用初始平台独享/共享 | A-04、A-05 对应设备/宿主证明；真实 ready/supersede、原生退出/重启退役及 B02–B04 |
| D：create/fork/共享/模式转换 | unknown 自动重放、空对象猜 owner、双扫描替代协调、失败目标偷带新快照；未冻结回执即实现共享增权 | A-01/A-05/A-08 及实际 ACL/result 单提交/全出口围栏/桌面竞争证明 |
| E：管理与发布 | 从契约/类型存在推断生产能力；把本报告当部署或发布批准 | 依赖阶段闭合、真实制品与发布对账另验 |

## 8. 本轮收口与后续复核

本轮收口已完成：`pnpm docs:check` 的 CLI 因内部 `execFileSync('git',...)` 使用管道而报 `spawnSync git EPERM`（检查器第 55 行），未执行链接断言，不记 CLI 通过。随后用 Git stdout 文件 fd 提供相同 `ls-files --cached --others --exclude-standard -z -- '*.md'` 清单，直接调用仓库导出的 `checkDocuments` 并检查迁移清单：108 份 Markdown、1177 个本地链接、0 errors；另核报告内 Markdown 标题锚点均存在。`git diff --check` exit 0，仅有原有 LF/CRLF 提示；新增报告文本也单独检查无尾空白/替换字符、围栏配对、末尾换行。附录两段 JavaScript 按报告原文分别以根目录模块 stdin 执行，均 exit 0，反例和独立向量结果与台账一致。

原 71 项交付重新计算 SHA-256 后 `changed=[]`；最终 Git 范围仅新增本报告（合计 72 个状态条目：38 M、34 未跟踪），HEAD 未改变、暂存区仍空。报告是唯一新增的非忽略文件；辅助检查脚本/日志和探针夹具留在忽略目录。所有本轮相关后台作业已收集，没有保留运行中的测试或探针。

后续整改复核需重新读取最新工作区和 Git 状态，逐 A-01–A-10 标明“已整改/仍开放/有条件关闭”及新证据；检查更改是否引入 v1 语义污染、到期容差扩大、错误信任源、模式目标提前发布或真实宿主副作用。不能只凭实施者说已修或本报告中的旧测试数关闭问题。

## 附录 A：验收开始时的完整 Git 文件范围

下列 71 项是报告生成前交付范围。`M` 仅是 Git 状态，不等同实质代码变化。此列表不包括随后新增的本报告与被忽略实验日志。

```text
 M README.md
 M docs/README.md
 M docs/bridge/plans/tailscale-multi-device-isolation.md
 M docs/gateway/README.md
 M docs/shared/architecture.md
 M docs/shared/compatibility.md
 M docs/shared/feature-matrix.md
 M docs/shared/protocol.md
 M docs/shared/security.md
 M packages/dsh-mobile-bridge/lib/account-authority.d.ts
 M packages/dsh-mobile-bridge/lib/account-authority.js
 M packages/dsh-mobile-bridge/lib/admin-html.d.ts
 M packages/dsh-mobile-bridge/lib/admin-html.js
 M packages/dsh-mobile-bridge/lib/admin.d.ts
 M packages/dsh-mobile-bridge/lib/admin.js
 M packages/dsh-mobile-bridge/lib/auth.d.ts
 M packages/dsh-mobile-bridge/lib/auth.js
 M packages/dsh-mobile-bridge/lib/bridge.d.ts
 M packages/dsh-mobile-bridge/lib/bridge.js
 M packages/dsh-mobile-bridge/lib/pairing.js
 M packages/dsh-mobile-bridge/lib/sessions.d.ts
 M packages/dsh-mobile-bridge/lib/sessions.js
 M packages/dsh-mobile-bridge/lib/store.d.ts
 M packages/dsh-mobile-bridge/lib/store.js
 M packages/dsh-mobile-bridge/lib/transport.d.ts
 M packages/dsh-mobile-bridge/lib/transport.js
 M packages/dsh-mobile-bridge/lib/web-pages.d.ts
 M packages/dsh-mobile-bridge/lib/web-pages.js
 M packages/mobile-protocol/lib/account.d.ts
 M packages/mobile-protocol/lib/account.js
 M packages/mobile-protocol/lib/constants.d.ts
 M packages/mobile-protocol/lib/constants.js
 M packages/mobile-protocol/lib/errors.js
 M packages/mobile-protocol/lib/frames.d.ts
 M packages/mobile-protocol/lib/index.d.ts
 M packages/mobile-protocol/lib/index.js
 M packages/mobile-protocol/lib/methods.d.ts
 M packages/mobile-protocol/src/index.ts
?? docs/gateway/plans/unified-platform-user-permissions.md
?? docs/gateway/plans/unified-platform-user-permissions/phase-a-contracts.md
?? docs/gateway/plans/unified-platform-user-permissions/phase-a-evidence.md
?? packages/mobile-protocol/lib/platform-decisions.d.ts
?? packages/mobile-protocol/lib/platform-decisions.js
?? packages/mobile-protocol/lib/platform-entities.d.ts
?? packages/mobile-protocol/lib/platform-entities.js
?? packages/mobile-protocol/lib/platform-handshake.d.ts
?? packages/mobile-protocol/lib/platform-handshake.js
?? packages/mobile-protocol/lib/platform-sign.d.ts
?? packages/mobile-protocol/lib/platform-sign.js
?? packages/mobile-protocol/lib/platform-wire.d.ts
?? packages/mobile-protocol/lib/platform-wire.js
?? packages/mobile-protocol/lib/platform.d.ts
?? packages/mobile-protocol/lib/platform.js
?? packages/mobile-protocol/src/platform-decisions.ts
?? packages/mobile-protocol/src/platform-entities.ts
?? packages/mobile-protocol/src/platform-handshake.ts
?? packages/mobile-protocol/src/platform-sign.ts
?? packages/mobile-protocol/src/platform-wire.ts
?? packages/mobile-protocol/src/platform.ts
?? packages/mobile-protocol/test/platform-entities.test.mjs
?? packages/mobile-protocol/test/platform-handshake-crypto.test.mjs
?? packages/mobile-protocol/test/platform-handshake.test.mjs
?? packages/mobile-protocol/test/platform-vector.json
?? packages/mobile-protocol/test/platform-wire.test.mjs
?? packages/mobile-protocol/test/platform.test.mjs
?? tools/bridge-probe/phase-a-host-evidence.md
?? tools/bridge-probe/phase-a-host-results.json
?? tools/bridge-probe/phase-a-host-runs/.gitignore
?? tools/bridge-probe/phase-a-host.mjs
?? tools/tls-lab/phase-a-platform-evidence.md
?? tools/tls-lab/phase-a-platform.test.mjs
```

仅状态 M、Git 实质 diff 为空的 26 项：bridge lib 中 account-authority/admin-html/admin/auth/bridge/sessions/store/transport/web-pages 各 `.js/.d.ts` 共 18 项，加 pairing.js；protocol lib 的 account/constants 各 `.js/.d.ts`、errors.js、frames.d.ts、methods.d.ts 共 7 项。没有将这些状态当作阶段 B–E 提前实现。

## 附录 B：可移植关键反例

在仓库根用 `node --input-type=module` 运行下列模块正文（例如保存到本机忽略目录再从根目录通过 stdin 执行）。只用公开测试钥与向量，不读真实凭据、不联网、不修改产品。这里断言的是本次观察到的错误行为，整改后应替换成正确预期用于复核。

```javascript
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPrivateKey, createPublicKey, sign, verify, createHash } from 'node:crypto';
import * as p from './packages/mobile-protocol/src/index.ts';
const v = JSON.parse(readFileSync('packages/mobile-protocol/test/platform-vector.json', 'utf8'));
const lease = v.signed.payload, t0 = lease.issuedAt, raw = v.publicKeyRawBase64url;
// RFC 8032 公共测试 seed，非生产身份。
const sk = createPrivateKey({key: Buffer.from('302e020100300506032b6570042204209d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60','hex'),format:'der',type:'pkcs8'});
const verifyRaw = (key, bytes, signature) => verify(null, bytes, createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),key]),format:'der',type:'spki'}), signature);
const signed = x => ({...x, signature:sign(null,p.platformSigningBytes(x),sk).toString('base64url')});
const timeAt = now => ({trusted:true,now,lastTrustedNow:t0});
const id = prefix => prefix + Buffer.alloc(16).toString('base64url');

// A-01：显式目标账号无处编码。
const op = {schemaVersion:1,operationId:id('op_'),type:'instance.mode.set',
 payload:{hostId:lease.hostId,mode:'exclusive'},status:'submitted',requestedBy:lease.accountId,
 requestedAt:t0,updatedAt:t0,expectedRevision:7,desiredRevision:8,resultRevision:null,
 controlCursor:0,payloadHash:'0'.repeat(64),lastReconciledAt:null,error:null};
assert.ok(p.parseControlOperation(op));
assert.equal(p.parseControlOperation({...op,payload:{...op.payload,exclusiveOwnerAccountId:lease.accountId}}),null);

// A-03：租约已接受，key 提前拒绝并可被删除。
const k1={kid:v.signed.kid,algorithm:'Ed25519',publicKey:raw,purposes:['business-lease','keyset'],notBefore:t0-1,expiresAt:t0+3600000};
const k2={...k1,kid:'existing-k2',purposes:['keyset'],expiresAt:t0+604800000};
const ks={schemaVersion:1,issuer:v.signed.issuer,version:1,issuedAt:t0,expiresAt:t0+604800000,keys:[k1,k2]};
const context=now=>({purpose:'business-lease',issuer:v.signed.issuer,audience:v.signed.audience,keyset:ks,time:timeAt(now),verify:verifyRaw});
assert.equal(p.verifyPlatformSigned(v.signed,context(t0+1000)).ok,true);
assert.equal(p.verifyPlatformSigned(v.signed,context(k1.expiresAt)).error,'auth/expired');
const retirementAt=k1.expiresAt+300000;
const next={...ks,version:2,issuedAt:retirementAt,expiresAt:retirementAt+604800000,keys:[k2]};
const audience={kind:'platform',platformId:ks.issuer};
assert.equal(p.rotatePlatformKeyset(p.bootstrapPlatformTrust(ks),signed({schemaVersion:1,purpose:'keyset',issuer:ks.issuer,audience,kid:k2.kid,payload:next}),{issuer:ks.issuer,audience,time:timeAt(retirementAt),verify:verifyRaw}).ok,true);
console.log({keyRemovedAt:retirementAt,leaseExpiresAt:lease.expiresAt,remainingMs:lease.expiresAt-retirementAt});

// A-06：校验后 stringify 执行 Proxy 提供的 hook。
let calls=0;
const proxy=new Proxy(lease,{get(target,key,receiver){return key==='toJSON'?()=>{calls++;return {injected:true};}:Reflect.get(target,key,receiver);}});
assert.deepEqual(p.parseBusinessLease(proxy),{injected:true});
assert.equal(calls,1);
assert.equal(p.parseBusinessLease(p.parseBusinessLease(proxy)),null);

// A-07：1s 未来签发在 challenge 与 proof 路径结果不同。
const challenge={schemaVersion:1,challengeId:id('ch_'),nonce:Buffer.alloc(32).toString('base64url'),purpose:'business-handshake',
 issuer:lease.hostId,audience:{kind:'host',hostId:lease.hostId},
 subject:{accountId:lease.accountId,hostId:lease.hostId,registrationId:lease.registrationId,deviceId:lease.deviceId},
 origin:'https://platform.example.ts.net',method:'GET',path:'/mobile/v3',bodyDigest:'0'.repeat(64),connectionNonce:Buffer.alloc(32).toString('base64url'),
 loginSessionId:lease.loginSessionId,leaseId:lease.leaseId,bindingId:'b_'+'2'.repeat(32),issuedAt:t0+1000,expiresAt:t0+61000};
const fp=createHash('sha256').update(Buffer.from(raw,'base64url')).digest('hex');
const proof=signed({schemaVersion:1,purpose:'app-proof',issuer:lease.deviceId,audience:challenge.audience,kid:fp,payload:{schemaVersion:1,keyFingerprint:fp,challenge}});
assert.equal(p.checkPlatformChallenge({expected:challenge,received:challenge,time:timeAt(t0),consumedChallengeIds:[]}).ok,true);
assert.equal(p.verifyPlatformProof(proof,{purpose:'app-proof',issuer:lease.deviceId,audience:challenge.audience,publicKey:raw,keyFingerprint:fp,challenge,consumedChallengeIds:[],time:timeAt(t0),verify:verifyRaw}).error,'auth/expired');
console.log('A-01/A-03/A-06/A-07 reproduced');
```

独立固定向量验证正文（相同根目录/Node 模块入口）：

```javascript
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {verifyAsync} from './apps/mobile/node_modules/@noble/ed25519/index.js';
const v=JSON.parse(fs.readFileSync('packages/mobile-protocol/test/platform-vector.json','utf8'));
const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':x&&typeof x==='object'?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x);
const {signature,...unsigned}=v.signed;
const bytes=Buffer.from(canonical(unsigned));
console.log({canonicalMatches:bytes.toString()===v.canonicalUtf8,
 bytesMatch:bytes.equals(Buffer.from(v.signingBytesBase64url,'base64url')),
 sha256:createHash('sha256').update(bytes).digest('hex'),
 nobleVerify:await verifyAsync(Buffer.from(signature,'base64url'),bytes,Buffer.from(v.publicKeyRawBase64url,'base64url'))});
```

App 隔离复跑的等价核心为枚举根目录下 `apps/mobile/test/*.test.mjs`，每个文件用 `spawnSync(process.execPath,['--test','--test-isolation=none',file],{stdio:['ignore',outputFileDescriptor,outputFileDescriptor]})` 启动新进程，分别核对 exit/count，汇总 132 文件。该方式保持文件间隔离，不需要 named pipe，也不改变测试正文。

## 9. 整改独立复核（2026-11-18）

### 9.1 当前结论和进入条件

**条件通过，仅限已复核的协议契约及隔离研发准备。** A-01/02/03/06/07/08 的原问题已按当前实现和反例关闭；A-09 的真实 SDK executor 夹具、A-10 的证据范围纠正也已关闭。当前冻结输入已能支持不依赖真实宿主/设备能力的分端实现准备，不再以原契约问题阻断该准备。

**阶段 A 完整门槛尚未满足。** A-04、A-05 仍开放；本次也未独立复现全部 121 项全绿。条件通过不能记作工作项 1–6 全部完成，更不能替用户接受设备和生产协调门槛。主设计工作项 7 的前置仍是 A；本报告不自动解除该前置，不表示已授权启动 B。

| 范围 | 本次判断 | 必须维持的门槛 / 解除条件 |
| --- | --- | --- |
| 契约消费、独立向量、隔离 schema/事务与客户端原型准备 | 可继续技术准备；如要提前计入 B，须明确记录未满足的 A 前置和用户接受的隔离范围 | 不连真实账号、会话、Tailnet 或生产写入口；不能以原型结果宣称功能可用 |
| A-04 网络补验 | 可继续构建可审查的设备方案；真实环境操作另按授权执行 | 提交真实 Serve 与 Android 内嵌 Go 网络、系统 CA/SNI/hostname、3xx 零泄漏及 generation/进程生命周期结果，之后独立复核 |
| A-05 provider/catalog/协调/恢复实施与隔离故障验证 | 可沿 bridge 同包受控部署路线继续整改 | A05-01～12 各自有实现和证据；保留本实例原历史与全部正常参与者，不导入旧身份或授权 |
| 初始平台模式、两向模式转换、依赖该保证的真实 create/fork/归属发布 | **必须阻断** | 完整权威库存、全入口持久准入、排空与持久代次、权威提交/ACK、恢复准入及实际组合均通过，不能仅因 gate 可用、pending=0 或 provider 第二代 ready 解封 |
| 平台真实业务闭环及阶段 B 正式进入 | **未解除主设计前置** | A-04 完成；A-05 逐项能力与阻断边界经独立验收；关闭相关复跑缺口。若选择先做 B 的隔离部分，需要显式调整进入条件，而不是把本报告写成 A 完整通过 |

第 9.4 节的新极值算术问题 A-11 需在可信时钟适配器接入前修复；A-12 路径定位纠正及 A-13 复跑缺口也需跟踪。未发现能够推翻插件路线、或在当前已接线业务中直接造成权限绕过的新反例。

### 9.2 复核基线、范围与安装产物

本次先查看 Git 状态并重读适用规则、首次报告、当前主设计、契约、路线和证据；验收包含未提交与未跟踪文件。工作目录仍为 `D:\dev\agent_dev\dsh-mobie-control`，HEAD 仍为 `3a16f2bb9864f167e3c2c1290d1e0b460d39f616`，暂存为空。环境为 Windows、Node `v24.14.1`、pnpm `11.7.0`，使用现有依赖。

写本轮复核前共 **161 个状态条目：41 个 M、120 个未跟踪**。其中 15 个跟踪文件有实质 diff：首次 9 个指南、协议 src/lib 三个入口，另增真实 SDK 测试与两个工具 README；26 个旧 lib 仅状态 M、内容 diff 为空。相对首次 71 项，30 项字节变化、90 项新增状态条目（其中包含此前报告本身）；没有据此要求先提交或清理工作区。

实际增量范围如下，结合附录 A 的首次路径即为本轮范围；通配表达的是该目录对应同名前缀文件，不代表它们已生产接线：

- [协议源码与生成目录](../../../../packages/mobile-protocol/)：原平台模块修订，新增 `platform-data`、`platform-time`、`platform-share` 各 `.ts/.js/.d.ts`，新[整改测试](../../../../packages/mobile-protocol/test/platform-remediation.test.mjs)和[time/share 固定向量](../../../../packages/mobile-protocol/test/platform-authority-vectors.json)，以及已有平台测试更新。隔离重建 58 个 `.js/.d.ts` 与交付 lib 按 LF 归一后逐字一致。
- [真实 SDK 测试](../../../../packages/dsh-mobile-bridge/test/device-sdk-prototype.test.mjs)：补正式 `NativeToolExecutor`，仍使用安装 DSH 的真实 dispatch/policy 管线；没有改产品运行入口。
- [宿主实验目录](../../../../tools/bridge-probe/)：新增 `phase-a-` 前缀的 admission-journal、agent-provider、bundle、controller-fixture、controller-operation、coordination/coordinator、dependency-recovery、durable-provider、event-provider、integrated、inventory/union、jsonl、loaded-coordinator、plugin-hooks、scope-lifecycle、shared-root、writer-gate 夹具/测试/证据；原 host 18 项材料同步收窄。还有 `phase-a-coordination-runs/2026-11-17T08-32-18.868Z-6b0f5d1b`、`2026-11-17T08-33-19.172Z-97e7833e`、`2026-11-17T08-34-07.597Z-efe35c51` 中已在验收前存在的 32 个未跟踪夹具 JSONL/operation 文件，一并计入，未删除。
- [网络实验目录](../../../../tools/tls-lab/)：新增 `phase-a-platform-native.ps1`、Kotlin test、历史 evidence/manifest/results 和 runs 忽略规则；Node 实验说明、README 同步。它们是隔离原型，没有 App 平台入口或 APK 交付。
- 文档：主设计、工程契约、实施证据、[路线复核](phase-a-route-review.md)及共享协议/安全/兼容指南更新。报告由本轮验收追加当前状态；原首次历史保留。

161 项逐文件原始字节指纹在本机忽略目录 `.tmp/phase-a-recheck/manifest-before.json`，清单 SHA-256 为 `3996379d9e6f18414cd54d9cdfd44a65e7c6d1fd4091028ac924c05888cbb542`；它不是随库可移植证据，复核者应以 `git status --porcelain=v1 --untracked-files=all`、`git diff --name-only` 和文件 SHA-256 重建。收口另查本轮只改变本报告，没有修改交付源码、测试、原证据或安装产物。

实际隔离导入 DSH `0.2.2-rc.1`、Cordis `4.1.0`。安装根为 `C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh`。以下是本次重新核对的磁盘产物，不能推导当前 GUI 内存加载了同一字节：

| 安装根内相对路径 | 本次 SHA-256 |
| --- | --- |
| `lib/profile-boot-e2mS45fC.js` | `25c966fcb5ab8e58e31c2610ccec3360b0cb2069bbef844640d5afdf27aebe5c` |
| `node_modules/@deepseek-ai/dsh-app-boot/lib/index.js` | `346f832224737cd9ab1b5e37d111ae232fdd78b5ab892fa3179c112baf6f0a22` |
| `node_modules/@deepseek-ai/cordis/lib/index.js` | `627409afa06a265f7253200d3bc4648e88805c39fd3768568eb9b9518a31fe8f` |
| `node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js` | `4cf6c66e65cce865d270fa89405b96d048ffa62e493e4ffbd1a826be2207a4cd` |

四个 shared-root/dependency-recovery fixture/test 的 hash 与[实施证据第 15 节](phase-a-evidence.md#实验与复核记录)冻结值一致。本轮未查询真实进程配置、未启动标准生产 profile，未重启 GUI 或服务，不证明实际服务 identity、全域参与者或真实加载内存与上述磁盘一致。

### 9.3 按原编号与工作项复核

“关闭”仅关闭原问题描述中的契约/纯函数/夹具/措辞缺陷，不关闭后续生产接线、数据库事务和真实部署验收。

| 编号 / 工作项 | 当前实现与独立证据 | 复核结论 |
| --- | --- | --- |
| A-01 / 1、6 | [platform.ts:231](../../../../packages/mobile-protocol/src/platform.ts#L231)严格要求 exclusive 非空目标 owner、shared 为 null；[控制推进:110](../../../../packages/mobile-protocol/src/platform-decisions.ts#L110)只在 applied 后改变 mode/owner；整改测试验证目标 A/B 摘要与原 ID 冲突，r8 blocked/unknown→r9 保留原 mode/owner | **原问题关闭**。目标 owner、哈希、CAS 和恢复不再依靠猜测 |
| A-02 / 2 | [time 类型与解析](../../../../packages/mobile-protocol/src/platform.ts#L121)、[平台时间纯函数](../../../../packages/mobile-protocol/src/platform-time.ts#L21)、[契约 §5](phase-a-contracts.md#5-时间与密钥生命周期)提供独立 purpose、完整 request 回显、origin/audience/nonce、serverTime、固定路径/HTTPS、同 boot 与 RTT 窗口；独立重算固定 time 向量，回放/错请求/错来源反例通过 | **原签名载体缺口关闭**。先持久高水位和消费记录再发布仍是消费者责任；新增极值算术见 A-11 |
| A-03 / 2、6 | [验签:97](../../../../packages/mobile-protocol/src/platform-sign.ts#L97)要求 key 和 keyset 覆盖对象全部 exp；[轮换:166](../../../../packages/mobile-protocol/src/platform-sign.ts#L166)不缩未到期已签窗口，[退役:178](../../../../packages/mobile-protocol/src/platform-sign.ts#L178)取 max(key expiry, maxSignedExpiresAt)+300000，端点/公钥/用途墓碑禁止倒退和同 kid 换钥；原 1h key/24h lease 反例首次准入即被拒绝，等截止边界通过 | **原问题关闭**。真实签发更新 maxSignedExpiresAt 的原子持久事务仍待 B；真实预发布 24h 需保存首次发布证据，不能只看 signed issuedAt |
| A-04 / 3 | Node 本轮 15/15；新增 JVM 私有 OkHttp 原型有历史 31 项/115 redirect 组合材料，源码仍限定 JDK CA、实验 resolver/SOCKS；本轮 JVM 在启动 Java 前受阻 | **开放 P1**。没有真实 Mac Serve、Android 系统 CA、Go netstack DNS/SNI、进程/generation 生命周期结果；不以计划或 Node/JVM 替代 |
| A-05 / 4、5 | 公开 provider/home 启动、真实 controller/AgentLoop/Store/JSONL、账本/库存/生命周期已有构造性实验。本轮 121 项实际 97 pass、24 fail；[路线 A05-01～12](phase-a-route-review.md#5-a-05-逐项关闭清单)均尚待关闭 | **开放 P1，重分类为插件尚未实现及部署/环境待验证**。本轮没有确认必须增补 DSH 的接口缺口；初始模式和两向转换继续 blocked |
| A-06 / 1 | [platform-data.ts:8](../../../../packages/mobile-protocol/src/platform-data.ts#L8)从 own data descriptors 构造深快照、同一快照校验并返回；不再 stringify 原对象。原 Proxy toJSON/get 反例不执行 hook，返回非 null 对象仍满足 schema | **原问题关闭**。不宣称能阻止任意 Proxy 自身 descriptor trap；原问题限定为对象 API 的序列化 hook |
| A-07 / 2 | [proof:212](../../../../packages/mobile-protocol/src/platform-sign.ts#L212)直接用可信 identity raw key，不再把 challenge.issuedAt 合成为 key.notBefore。+5000ms 成功、+5001ms 与等 expires 拒绝；未放宽 expiry | **原问题关闭** |
| A-08 / 1、2、6 | [共享回执类型](../../../../packages/mobile-protocol/src/platform.ts#L125)、[share 判定:24](../../../../packages/mobile-protocol/src/platform-share.ts#L24)、[契约回执节](phase-a-contracts.md#一次共享授权回执)冻结 operation/session/owner/host/target digest/revision/nonce/短期限，原 ID 查重先于到期/CAS、授权查询前提明确；独立重算共享向量和错域/错摘要/重放测试通过 | **原契约问题关闭**。在线授权、nonce/ACL/result/audit 单事务及权限检查尚未生产接线 |
| A-09 / 质量 | [SDK 测试:16](../../../../packages/dsh-mobile-bridge/test/device-sdk-prototype.test.mjs#L16)加载真实 NativeToolExecutor，断言实际 selectExecutor、批结果、Host deny 先于 body；本轮定向 1/1、全 bridge 449/449 | **原测试问题关闭**。不据此证明完整生产宿主 |
| A-10 / 证据 | [原宿主材料:68](../../../../tools/bridge-probe/phase-a-host-evidence.md#L68)及[实施证据:31](phase-a-evidence.md#L31)明确同一 controller 两次并发，没有第二 controller 或真实桌面入口，未追造原证据 | **原措辞问题关闭** |

工作项综合判断：**1、2 可作为当前冻结输入；6 的规范和纯判定可用，但耐久执行仍是后续必验项；3 未完成；4、5 已澄清公开扩展路线与局部行为，不能作为完整宿主能力验收通过。** 当前三产品的 mobile/v2/本机账号生产路径没有接入新平台；未发现本轮提前实施 B–E 生产业务、旧身份迁移、版本修改或无关生产重构。

A-05 的具体能力判断不得只看公共 list 或 facade 类型：

- 安装产物的公开 `SessionPersistence` 可替换；其 `revision` 仅同 provider/session 可比，`identity` 是进程内 symbol，不能当持久全域水位/世代。插件自建 catalog 和持久协调存在构造性路线。
- [home fixture:184](../../../../tools/bridge-probe/phase-a-shared-root-fixture.mjs#L184)仅锁 controller create/fork，返回时 finally release；[normalHostWrite:45](../../../../tools/bridge-probe/phase-a-shared-root-fixture.mjs#L45)之后才 flush。home 文件存在和两个空 profile 正控，均不证明 pending→物理写或扫描→提交被围住。
- [bundle fixture:160](../../../../tools/bridge-probe/phase-a-bundle-fixture.mjs#L160)替换基础行，仍为 fullHost=false。最终 overlays、其他 home/embed、共享根进程、原历史及真实服务 identity 均须另外核实；不能用新空根替代既有会话范围。
- [inventory union:23](../../../../tools/bridge-probe/phase-a-inventory-union.mjs#L23)只取得调用方已知 operationIds，明确 complete/atomic/modeEligible/globalParticipantsVerified=false；不能据双扫描、公共 list 或局部 union 认领 ACL 或启用模式。
- [operation:136](../../../../tools/bridge-probe/phase-a-controller-operation.mjs#L136)仍分开 gate/journal/result；admission_committed 不等于 Host 成功，也不等于 mode/owner、ACL、修订、撤销、最终结果、游标和 audit outbox 的权威耐久提交。
- [dependency fixture:37](../../../../tools/bridge-probe/phase-a-dependency-recovery-fixture.mjs#L37)的代次为进程内计数；Cordis 顶层 effect 并发清理，终态 ready/consumer 撤下不证明 drain 完成后 raw 才 close。生产资源 owner 必须显式串联 stop→drain→flush/close，验证中间屏障、block 写失败与持久 fencing token；pending=0 或第二代 provider 复挂不得自动解封。
- 若另要求未协调 stock writer 持续正常写同一旧根且仍有强原子保证，才条件性要求共同存储/启动入口增强。不能将该额外要求写成当前无条件必改 DSH；应先完成并验证 bridge 公共 provider 替换路线。

### 9.4 剩余问题和本轮新发现

| 编号 / 严重程度 | 位置、复现条件及影响 | 契约 / 可验证整改标准 |
| --- | --- | --- |
| A-04 / P1 开放 | 见上述工作项 3。真实设备、Serve 与原生 Go 网络结果缺失；历史 JVM 只使用实验 CA/解析器；本轮未启动 JVM 断言 | 完成契约 §8 和主设计工作项 3 的真实矩阵。保留 TLS 系统 CA/默认 hostname/SNI，不关闭 TLS、不复用放宽 verifier 的旧 bridge 客户端、不跨 origin 重放凭据；提供设备/OS/App/Serve/网络、前后计数和 generation 记录 |
| A-05 / P1 开放 | 权威完整 catalog、全写者参与、pending/旧 handle 排空、持久 fence、权威提交及完整恢复/部署未实现或未验证 | 按路线 A05-01～12 逐项交付；所有初始/转换模式保持 blocked，r8 blocked/unknown 后 r9 撤销独立推进且保留原 mode/owner。正常桌面/CLI/后台/配置恢复不能被静默排除；unknown 查原 ID，不重放、不抢既有 ACL |
| A-11 / P3 新：可信时间中间算术越界 | [platform-time.ts:52](../../../../packages/mobile-protocol/src/platform-time.ts#L52)先 `trustedNow + sample.monotonicMs` 再减旧 monotonic。输入均为 safe integer：trustedNow=`1700000000002`，新旧 monotonic 均 `9007199254740991`，wall=`1699999500002`；elapsed=0，却返回 ok，now/新高水位=`1700000000001`，下降 1ms。下游 checkPlatformTime 拒绝，未证明越权；正常 OS 计时不接近此上限 | 违反 §5 的不降低高水位与算术越界拒绝。先计算并检查非负安全 elapsed，再安全相加，返回前确认 `now >= persistedLastTrustedNow`。反例须返回正确原时间或 auth/time-untrusted，不得返回降低的 anchor；接入真实时钟前关闭 |
| A-12 / P3 新：安装证据路径错误 | [路线:31](phase-a-route-review.md#L31)写 `dsh-session-controller/lib/index.js`，本机不存在；[实际导入:11](../../../../tools/bridge-probe/phase-a-controller-fixture.mjs#L11)为 `dsh-api-session-controller`。实际 hash 一致，属于证据定位错误 | 将路径纠正并可用 Get-FileHash 重算与本节一致。不能保留不存在的包路径作为验收基线 |
| A-13 / P2 验证缺口：全量复跑未完成 | 121 项本轮有 23 项内部 spawn/fork/IPC/pipe EPERM，1 项 fixture cleanup ENOTEMPTY；Gateway CLI 同为子进程 pipe 受阻；JVM 编译前受阻。实施者历史全绿不能替代本次结果；环境失败也不直接证明产品逻辑错误 | 在允许所需 IPC/子进程且使用隔离 temp 的验收环境，原冻结文件重跑 121 项、JVM、CLI，逐项收集 exit/count/日志；修复或明确消除 junction 清理不稳定性，不能改断言/标 skip 取得全绿。设备矩阵仍单独执行 |

A-11 的最小复现（仓库根，Node 模块 stdin；公开数值，无网络/凭据/真实会话）：

```javascript
import {advancePlatformTime,checkPlatformTime} from './packages/mobile-protocol/src/index.ts';
const trustedNow=1700000000002,monotonicMs=Number.MAX_SAFE_INTEGER;
const anchor={bootId:'review',monotonicMs,wallClockMs:trustedNow-500000,trustedNow};
const r=advancePlatformTime(anchor,{bootId:'review',monotonicMs,wallClockMs:anchor.wallClockMs},trustedNow);
console.log(r); // 当前 ok:true，now 与 anchor.trustedNow 比原高水位少 1ms。
console.log(r.ok ? checkPlatformTime(r.value.time) : r); // 当前 auth/time-untrusted。
```

### 9.5 本轮实际复跑命令、结果与限界

命令均从仓库根执行，使用临时数据和公开测试钥；不碰真实账号、Tailnet 配置、用户会话或生产 profile。默认 runner 受 named pipe/IPC 限制时，顶层逐文件使用新 Node 进程、`--test-isolation=none` 和文件描述符输出，保持文件间 mock 隔离；不改测试正文，也不绕过测试内部被拒的 IPC。驱动自身 exit=0 不代表测试全通过。

```powershell
node --test --test-isolation=none packages/mobile-protocol/test/*.test.mjs
node --test --test-isolation=none packages/dsh-mobile-bridge/test/device-sdk-prototype.test.mjs
node node_modules/typescript/bin/tsc -p packages/mobile-protocol/tsconfig.build.json --outDir .tmp/phase-a-recheck/protocol-lib
node node_modules/typescript/bin/tsc -p packages/dsh-mobile-bridge/tsconfig.build.json --noEmit
node node_modules/typescript/bin/tsc -p packages/gateway/tsconfig.json --noEmit
node apps/mobile/node_modules/typescript/bin/tsc -p apps/mobile/tsconfig.json --noEmit
node --test --test-isolation=none tools/tls-lab/phase-a-platform.test.mjs
pwsh -NoProfile -File tools/tls-lab/phase-a-platform-native.ps1
pnpm docs:check
git diff --check
```

| 检查 | 本轮结果 | 解释 |
| --- | --- | --- |
| protocol | **130/130 pass，0 fail/skip** | 当前源码测试，MODULE_TYPELESS_PACKAGE_JSON 为警告 |
| SDK 定向 | **1/1 pass** | 与全 bridge 中同一用例，不重复计总数 |
| protocol 独立 build | **exit 0；58 个生成文件一致** | 输出到忽略目录，未覆盖交付 lib |
| bridge / Gateway / App 三个独立 noEmit | **各 exit 0** | 不据顺序合并命令最后状态推断前项 |
| bridge 逐文件回归 | **38 文件，449/449 pass，0 skip** | 真实 SDK 用例包含在内 |
| App 逐文件回归 | **132 文件，1853/1853 pass，报告 skip 0** | splash 母图缺失，测试正文内部跳 identity 检查；不等于完整视觉/设备通过 |
| Gateway 逐文件回归 | **72 项：69 pass、1 fail、2 skip** | CLI status 为 null（测试内部 spawnSync 默认 pipe 受限），本轮未验证其业务断言；2 项 symlink 权限 skip。没有记全绿 |
| Node TLS | **15/15 pass** | 错 CA/过期/SAN 为 0 HTTP；3xx 不重放凭据。仅 Node loopback |
| JVM 原型 | **exit 1；编译和断言未启动** | 脚本第 54 行 Java 启动捕获命名管道被 workspace-write 沙箱拒绝；历史 31 项保留为历史，不记本次通过 |
| 独立向量与时间反例 | **3 个签名向量重算一致；A-11 复现** | 自写递归 ASCII 排序，不调用共享 encoder 得到 expected；用 App 已有 noble Ed25519 独立验证并与交付 lib signing bytes 对照。另测累计墙钟回拨超过 5s 停准入、可信 UTC 不下降（正常数值） |
| docs / 差异收口 | 原 `pnpm docs:check` **exit 1，链接断言未启动**，内部 `spawnSync git EPERM`；同检查器导出函数与文件 fd 清单的等价检查、报告格式/锚点、交付 hash 及 `git diff --check` 见本轮最终收口记录 | 没有把环境受阻计成链接通过，也不使用实施者的 111/1293 数替代本轮最终结果 |

独立重算的签名字节 SHA-256：lease `845bfcc3864b84b768e71fcf4fdaf009886d375c66216c0365b370823683de32`；platform-time `8b7ec8e24ecfc247a75a73a14df744dc71c32bd71c434454ed2f8acdd57809d8`；session-share-receipt `ef2fdf4b6ea25a2209d77c5e3ed974e4b536b78ced7926929c8668772c686327`。三者 canonical 字符串、base64url 字节、noble verify 和生成 lib 字节全部一致，证据不只来自“同一实现签后自验”。

宿主 11 组使用[实施证据的原文件清单](phase-a-evidence.md#实验与复核记录)，先原样 `node --test <11files>`：runner 层 spawn EPERM，11 个文件失败，未进入 121 个断言。然后逐文件新进程 `node --test --test-isolation=none tools/bridge-probe/<name>.test.mjs`，设置 `DSH_PHASE_A_RUNTIME_ROOT` 为上述安装根、TEMP/TMP 为本机忽略目录 `.tmp/phase-a-recheck-host/temp`，顶层 stdout/stderr 直接写文件 fd。实际如下：

| 文件前缀 phase-a- | tests | pass | fail | 失败范围 |
| --- | ---: | ---: | ---: | --- |
| admission-journal | 19 | 17 | 2 | 内部 pipe EPERM 1；junction cleanup ENOTEMPTY 1 |
| durable-provider | 14 | 14 | 0 | 无 |
| integrated | 14 | 13 | 1 | 内部 IPC/pipe EPERM |
| controller-fixture | 7 | 7 | 0 | 无 |
| controller-operation | 20 | 11 | 9 | 内部 fork/IPC EPERM |
| bundle | 11 | 10 | 1 | 内部 spawn/pipe EPERM |
| loaded-coordinator | 10 | 7 | 3 | 内部 IPC/pipe EPERM |
| inventory-union | 14 | 14 | 0 | 无 |
| scope-lifecycle | 4 | 1 | 3 | 内部 fork/IPC EPERM |
| shared-root | 4 | 3 | 1 | 子进程反例 EPERM；另一 Context 外写者、home 空 profile 正控已运行 |
| dependency-recovery | 4 | 0 | 4 | 测试体在 fork 前受阻；其运行体本轮未独立重现 |
| **合计** | **121** | **97** | **24** | **0 skip、0 cancelled、无超时** |

精确环境错误包括 `spawn EPERM` / `spawnSync D:\dev\nodejs\node.exe EPERM`（errno -4048），及 `ENOTEMPTY: directory not empty, rmdir` 指向隔离 temp 的 `dsh-phase-a-admission-TlD1qb`。后者遗留一个指向本夹具内部已清理 target 的 `alias-dir` junction，未再尝试删除，也不推定清理错误的确切底层机制。独立辅助日志/逐文件 argv、exit、计数保存在本机忽略目录 `.tmp/phase-a-recheck-host/results-summary.json` 与各组 `.log`，不假定随仓库交付。

本次直接验证的正向能力包括 controller 7/7、durable 14/14、union 14/14、真实返回 ID/冷空复用/种子 flush、原 ID 不重发的本地路径、正式 Loader 替换和另一 Context 未参与门仍可同根写入。它们支持插件路线与失败边界，不证明完整模式能力。进程 exit 窗口不等于断电耐久性，临时 FULL 数据库不等于跨账本原子提交，终态卸载不等于严格 drain 顺序。

### 9.6 最终收口记录

本轮只更新本报告；辅助运行文件位于忽略的 `.tmp`、实验唯一 runs 目录，另有上文已注明的隔离 junction 清理残留。未修改被验收源码/测试、真实账号/会话/配置或安装产物；没有 commit/tag、推送、发布、安装、重启或部署。原 `pnpm docs:check` 因内部 git 管道 EPERM 未执行链接断言；随后直接调用仓库同一 `checkDocuments`、使用 git 输出文件 fd 提供相同清单，并同查迁移 catalog：**111 篇 Markdown、1328 个本地链接、0 错误**。本报告标题锚点另外核对 0 错误；尾空白、冲突标记、替换字符为 0，围栏配对、末尾换行正常。`git diff --check` exit 0。

161 项验收前指纹重新核对：仅本报告变化，其余交付字节不变；无额外非忽略文件，HEAD 与空暂存状态不变。新增 A-11 极值反例和三个独立向量均由主验收实际运行；两个辅助审查均已完成，相关运行结果已收集。

