# Bridge 依赖的 DSH 宿主行为

当前目标为 DSH `0.3.0-rc.4`，隔离核对 Cordis 4.2.1 和同版 JSONL。下文标注旧版本的观测仅供追溯。升级时核对实际安装产物、运行时服务和完整实例域。[兼容](compatibility.md) · [Bridge 开发](../bridge/development.md)

启动检查分三层。启动器检查 `engines.dsh`，Bridge 另查 `profileContext.installAnchor`，历史域提供方还检查实际 JSONL 服务。插件管理器显示已启用时仍要检查运行阶段、监听状态与身份绑定。共存时服务名是 `sessionPersistence`，需同时验证安装包导出的类、所属 fiber 和物理根。若验证失败，保留宿主历史服务并拒发身份。`reflect._getImpl` 属于私有实现，升级应重跑真实共存、接管和卸载测试。

在隔离目录设置 `DSH_PHASE_A_RUNTIME_ROOT`、`DSH_SKILL_RUNTIME_ROOT` 和 `DSH_SDK_ROOT` 指向 CLI 包根目录，再执行 `pnpm test:bridge`。原生工具使用 `ToolsService.setRoot(new NativeToolRegistry())`，按 Agent 作用域注册并经过宿主策略。验证历史目录时只使用独立 HOME 与测试会话，并单独以 Node 只读权限运行目录探针。

## P3-A 原生市场

在下述 Step 0 的基线上叠加本轮工作区改动，在全新独立环境中执行[原生市场探针](../../tools/bridge-probe/README.md#p3-a-市场安装和升级)。P3-A 的确认发生在本机，Gateway 仍只读。Step 0 的结论继续限制无人值守操作。

| 核查项 | rc.4 实测 |
| --- | --- |
| 分发目录 | 源码子目录在 pnpm 安装阶段报 `ERR_PNPM_WORKSPACE_PKG_NOT_FOUND`。同名独立包可由真实市场发现并激活，协议由包内 `#protocol` 解析。所需 JSONL、平台和历史根仍由宿主配置。 |
| 更新判定 | 市场支持 Git 分支索引与 HTTPS JSON。插件安装规格使用 `git+https`、固定提交和 `&path:/bridge`。同版本不再提示，错误目录和分支安装目标被管理器拒绝。较高但不兼容的条目仍可能有 `update: true`，实测 `compatible: false` 且没有默认候选，不能单看更新标志。 |
| 失败恢复 | 启用热更新时，测试版 `0.2.3` 在 `apply` 抛错，管理器重装旧版 `0.2.0`。再换到 `0.2.1`，在切换及重启后核对身份和证书、平台审批、固定所有者、策略与水位、一次性测试会话、配置及 WSS 101。握手成功不代表完成手机认证。 |
| 来源迁移 | `link:` 依赖不提供原生 Git 更新。直接覆盖会使链接目标的 `node_modules` 消失。未启用热更新时在线移除返回 `stop-profile`。停机后 CLI 移除了依赖声明，但保留了物理软链接，立即 `add` 也会清掉原目录依赖。见[残留链接处置](../bridge/development.md#原生市场安装与升级)。Git 更新返回 `restart-required` 时，磁盘可已为新版而旧进程仍报告旧版。 |
| 停机迁移 | 在隔离 Linux profile 核实并单独移走残留软链接，再以 CLI 安装同版固定 Git 提交，原链接目标的依赖、清单和 182 份编译文件保持。经市场更新后，重启前登记仍为 `0.2.0`，重启后为 `0.2.1`。主机身份、配置和历史摘要保持。 |
| 发行核对 | 使用测试密钥和现有 v1 离线签名。按原始 GitHub 规格通过 rc.4 解析，再将传输地址改到回环远端。两台实例停机后各自的插件目录都通过同一测试签名制品的逐文件复核，外部依赖除外。DSH 没有验证 Cetus 签名。Gateway 首次观测可能为降级、忙闲未知。热更新实例重启后等到新观测为健康，运行摘要与安装树相符。安装树与归档摘要用途不同。 |

## P3 宿主切换与恢复

2026-12-26 在 `28beca5f3b3630ce6a09d422d48ee6d70946600c` 上执行 [Step 0 探针](../../tools/bridge-probe/README.md#p3-宿主切换探针)。环境为 Ubuntu 22.04 / WSL2、Linux 本地文件系统、Node.js 24.22.3、pnpm 11.7.0、npm `@deepseek-ai/dsh@0.3.0-rc.4`、Cordis 4.2.1。三组 `runProfile` 实例分别使用临时 HOME、配置、端口、数据与历史根。平台使用仓库内 Gateway 实现、独立 HTTPS、临时 SQLite 和签名材料。网络为私有命名空间，未接入真实 Tailnet、手机或在用 DSH。测试版本仅在隔离包源生成。

**Step 0 结论为 C，Gateway 对 Bridge 升级保持只读。** 当时方案 A 的正式更新入口存在可复现的崩溃缺口。方案 B 的外部进程能选择并重启指定版本，但还不能证明宿主停写和候选放量前的业务隔离。以下按 [宿主进程](../../tools/bridge-probe/p3-profile.mjs)与[外部探针](../../tools/bridge-probe/p3-host.mjs)采集的事件复核。

| 核查项 | 实测结果与适用边界 |
| --- | --- |
| 1. 入口与作用域 | `profileContext.dir` 和 `installAnchor` 分别指向预期临时 profile 与独立 CLI。调用该进程的 `pluginManager.installBundle`、`removeBundle`、`updateBundle`，固定安装 `@dsh-mobile/bridge@0.2.0`。本次未发现同时覆盖安装、业务验证和崩溃恢复的事务入口。 |
| 2. 热卸载与重装 | 关闭 stock JSONL，由 `platform-provider` 挂载同版后端。卸载后旧租约失效，两个插件行、provider 身份、`sessionPersistence` 和调度服务消失，TCP 监听数从 3 降至 1。相同进程重装后 provider 代次改变，原身份恢复，业务握手成功。此项在无活跃业务时运行，未证明在途写者全部退出。 |
| 3. 热更新明确失败 | `0.2.4` 下载 404、`0.2.2` 导入抛错、`0.2.3` 的 `apply` 抛错。管理器能在进程存活时重装 `0.2.0` 并恢复握手。`0.2.1` 热更新成功，运行版本和健康响应的候选标记均变化。 |
| 4. 热更新中断 | `removing` 后进入 `installing` 时，旧依赖、持久化服务与 provider 均已移除。此时仅对测试子进程注入 `SIGKILL`。重新启动同一 profile 时三者仍缺失，平台短时还能显示在线。 |
| 5. 关闭热更新 | 管理器返回 `restart-required`，磁盘已是 `0.2.3`，旧进程仍运行 `0.2.0` 并接受握手。连续两次启动都加载失败版，provider 活跃，Bridge 失败。没有自动恢复旧版。 |
| 6. 版本选择与运行证据 | 外部进程在同一文件系统用 `rename` 替换 `slots/current` 软链。活进程不跟随指针变化。冷启动后核对真实加载路径、模块字节、依赖入口、安装树、行为标记、平台版本与 provider 代次。未测断电持久性或 Windows Junction。 |
| 7. 制品与身份 | 在临时清单中把内部 `workspace:*` 解析为具体版本。测试包 `0.2.1` 的 tar SHA-256 为 `01dbf37e6fb24710dbf188e0c812ecae23329f73553b583f15e8d57042c070f1`，安装树为 `sha256:dab757784e0b9dae13de34b95f5197fc43646f7d4ac58e6fd61b5712b5a1babe`。平台观测可对照后者。[树算法](../../packages/dsh-mobile-bridge/src/upgrade-observation.ts)不覆盖外部依赖。宿主身份、TLS 材料、历史物理域和数据目录在正常切换与回切中保持一致。 |
| 8. 业务就绪 | 首次管理健康为真时，`/mobile/v3` 仍返回 503。经真实审批、固定所有者认领、策略与检查点同步后返回 101。测试拦截器能在外部 TCP 被拒时允许同进程内部握手，放开后由独立进程再次验证证书、公钥指纹和 101。未完成手机身份授权及业务回合。只读挂载数据目录时 provider 活跃但 Bridge 失败。关闭 `platformControlEnabled` 时拿不到新检查点，业务返回 503。 |
| 9. 停写反例 | 关闭热更新、调度、目标轮次驱动和 MCP 管理器，并拦截外部 Web 与手机新连接后，独立进程仍能用同版 JSONL 向同根写入，宿主 Agent 数保持 0。另在宿主调用 `sessionController.create()` 后立即读取 `agents.list()` 仍为 0，随后 `ctx.sessions.flush` 确认写入。只读扫描验证两条 v4 空会话均落盘。两次均为刻意注入的写者，未发送提示词。[写者注册表](../../packages/dsh-mobile-bridge/src/platform-writer-registry.ts)只跟踪本代协作者。 |
| 10. 恢复点与启动中断 | `apply` 开始即抛错时，停机前后 Bridge 数据、历史、域锚、配置及依赖摘要一致，回切后原版本树与 101 均恢复。另一轮在候选未开放期间消费真实平台成员策略，快照改名后、见证替换前终止。原包再启动有管理健康和 provider，却无有效业务准入，内部握手 503。未覆写数据或下调水位。 |

[启动流程](../../packages/dsh-mobile-bridge/src/bridge.ts)先持久化启动次数，配置控制面时还会在对外业务就绪前同步策略。[权威提交](../../packages/dsh-mobile-bridge/src/platform-authority.ts)先推进[域内外水位](../../packages/dsh-mobile-bridge/src/platform-fixed-owner.ts)，再依次写快照和见证。中断样本水位由 3 变为 4，见证仍为 3，快照摘要不匹配。此时应保留现场，按结果未知处理。单独回切代码、回灌旧快照、降低水位或重新认领均无法证明安全恢复。

重开决策前需要可实测的宿主写入准入与排空机制，覆盖控制器、其他生产者、已受理且尚未出现在 Agent 列表中的工作及持久化写者。还需在原物理域内证明候选能取得当前授权检查点而不产生未受保护的写入，或提供与固定所有者水位一致的受控提交和恢复机制。探针中的网络拦截和故障钩子仅用于观测，不应部署为监督器。

## 会话控制与事件

- Windows 安装版 DSH `0.3.0-rc.4` 的 `dsh-api-session-controller` 将非空输入标为 `source.kind=user`，空重试标为 `retry`。子代理发信和结束、后台任务、审批策略变化也能写入 `UserMessage`，来源分别为 `agent-message`、`subagent-settled`、`tool-jobs`、`user-approval`。App 按来源生成[可操作队列](protocol.md#513-运行中发送与队列更新)，保留原始列表供增量更新。
- 同版 `dsh-agent-team` 的 `setEnabled` 在开关变化时先追加 `team/mode {enabled}`，再等待持久化。App 对该事件静默处理，沿用[会话协作](protocol.md#工作台会话协作)的状态回读。
- `ctx.sessions` 用于声明会话扩展。Bridge 的业务调用使用 `ctx.sessionController`。从 Cordis 服务取出方法时保留接收者；可选服务按运行时能力检查。
- `prompt` 成功表示受理，生成和工具执行另由事件驱动。`cancel` 停止当前回合。`page` 提供持久事件分页，`follow` 先交付基线，再推送新事件与当前 assistant 流。后者是按回合/流和代次分段的临时投影，完整历史以持久事件为准。
- 重连从新快照和可读分页恢复。宿主不公开支持按任意 `lastSeq` 订阅历史尾部；流断口用新流基线处理。`control` 和 `projections` 提供当前状态，API 的字段及可选行为见[业务协议](protocol.md)。
- 搜索沿用宿主相关度；分叉由宿主建立新会话，已显示列表不能据以确认一次丢失响应的创建或分叉。平台的原操作证据及隔离见[平台协议](platform.md#共享会话与原操作)。

## Windows 上的 Skill 目录与消息受理

2026-12-12 在 Windows、Node.js `24.14.1`、DSH `0.2.2-rc.1`、Cordis `4.1.0` 上，用 [Bridge 编译产物](../../packages/dsh-mobile-bridge/lib/bridge.js) `0.2.0`（`f3f9d2a`）和安装目录中的宿主模块执行[隔离探针](../../tools/bridge-probe/README.md#多端调度基线)。Agent、队列、事件与技能内容由夹具提供。结论只适用于该组合。

- `SessionSkillCatalog.list({sessionId})` 在有、无活跃 Agent 时均列出允许用户调用的夹具项，保留 `modelInvocable: false`，不列仅模型可用的项。未测目录提供者、预设差异和热更新。现有工作台 [Skill 目录](../../packages/dsh-mobile-bridge/src/command-catalog.ts)另走 `ctx.skills.list`。受管发现还需核对实际工作区、实装 ID 与授权，并过滤本机路径。
- 宿主 `ToolsService.guard` 能在 `ToolExecutionPipeline.prepare` 中按 Agent 拒绝 `skill` 工具，其他 Agent 的准备结果不变。`tools.restrict` 的类型约定只收窄继承的工具，当前作用域自行注册的工具不受其限制。两者都没有为 `SessionPromptRequest` 提供任务来源字段。
- [Bot 文本](../../packages/dsh-mobile-bridge/src/bridge.ts)经 `prompt` 进入收件箱时来源为 `user`，携带 `bot_dsh_` 开头的 `rpcId`。模型直接读取用户专用项被拒绝，但模拟用户调用在 `agent/pre-step` 生成了 `skill-invocation`，上述守卫调用次数没有增加。注销夹具项后目录和展开结果均为空。仅观察到指令展开，未运行模型或脚本。请求号用于关联，不能作为授权证明。
- [SessionService](../../packages/dsh-mobile-bridge/src/sessions.ts) 合并在途请求，已受理摘要缓存 60 秒、最多 2000 条。缓存内同号异参返回 `session/request-id-conflict`。重建服务后，宿主检查队列或 `user/message` 的 `source.rpcId`。模拟恢复同号历史且文本不同时仍返回 `accepted`，没有再次入队。模拟两种证据都缺失时原请求再次入队。重建对象未覆盖真实日志落盘和崩溃恢复，业务去重仍需持久化摘要与执行回执。

## Mac 上的宿主与消息受理

2026-12-12（UTC+8），macOS `26.6.2` arm64，`master` / `9eca19c`。当前 Web 环境的 `DSH_INSTALL_DIR` 指向 Homebrew 前缀下 npm 安装的 `@deepseek-ai/dsh` `0.2.2-rc.4`，运行时 Node `26.13.1`。按[本机工具链](local-toolchain.md#通用工具链)另用 Node `24.22.3`、pnpm `11.7.0` 运行[多端调度基线](../../tools/bridge-probe/README.md#多端调度基线)，两个宿主脚本的 `--runtime-root` 均传 `"$DSH_INSTALL_DIR"`。

- **Web 配置与来源**。profile 中 `@dsh-mobile/bridge` 链接本仓库 [Bridge 包](../../packages/dsh-mobile-bridge/package.json) `0.2.0`。从 profile 解析的 [Bridge](../../packages/dsh-mobile-bridge/lib/index.js) 和 [provider](../../packages/dsh-mobile-bridge/lib/platform-provider.js) 入口 SHA-256 前 16 位分别为 `cebf5f3b669099e6`、`7473e31b93bbe42b`。覆盖层启用 `mobile-platform-provider`，禁用独立的 `session-persistence-jsonl`。当前会话可见 [Bridge 手机发现工具](../../packages/dsh-mobile-bridge/src/device-control.ts)。无 Cordis Inspect，不能据此确认在用进程内的产物摘要、provider 身份或有效授权。
- **独立加载**。从上述链接加载编译版 provider，在 Cordis `4.1.0` 新上下文和临时空目录绑定成功，列举为空，卸载后身份失效。绑定返回 Bridge `0.2.0`、JSONL `0.2.2-rc.4`，后端入口 SHA-256 前 16 位为 `69efef5f84dddf94`。另用 `DSH_PHASE_A_RUNTIME_ROOT="$DSH_INSTALL_DIR" node --test --test-isolation=none packages/dsh-mobile-bridge/test/platform-provider.test.mjs` 验证 [provider 源码](../../packages/dsh-mobile-bridge/test/platform-provider.test.mjs)，6/6 通过，无跳过。
- **入口隔离**。[技能探针](../../tools/bridge-probe/managed-skills.mjs)加载同版控制器（`c6ce8f8014d943c8`）、Skill 和工具模块，以及仓库 `bridge.js`（`1a4a7f0c63e44a08`）与 `sessions.js`（`0fb79840b940a3c8`）。冷、热目录与注销行为同 Windows。工具守卫拒绝指定 Agent 的调用，Bot 文本仍以 `user` 进入并展开用户专用项，守卫未再次运行。`managedExecution` 仍为 `unproven`。
- **受管提供者**。P1-E 按同一安装目录只读加载 `cordis` 与 `dsh-skill` 的 `SkillRegistry`，不加载 profile 和文件系统提供者，运行 `DSH_SKILL_RUNTIME_ROOT="$DSH_INSTALL_DIR" node --test --test-name-pattern="installed DSH registry" packages/dsh-mobile-bridge/test/platform-skills.test.mjs`，1/1 通过。`registerProvider` 返回注销函数，`invalidate()` 后 `snapshot()` 与 `get()` 按名称重读提供者，撤回授权后 `get()` 为空，注销后条目消失。提供者回调只收到 `cwd` 与 `signal`，没有调用主体。`agents.list()` 给出各 Agent 的 `status` 与 `inbox.nextStep/nextTurn`，只覆盖本进程。未测预设或工作区同名覆盖、在用进程热加载和多进程忙闲，[Bridge](../../packages/dsh-mobile-bridge/src/platform-skills.ts) 因此只在独占实例启用，不能确认时延后。
- **E01 安装版演练**。2026-12-12 18:14（UTC+8），经本人确认后在外置盘（`disk6s1`，APFS）新建空目录 `/Volumes/EXT-1TB/cetus-e01`，运行 `DSH_SKILL_RUNTIME_ROOT="$DSH_INSTALL_DIR" CETUS_E01_ROOT=<该目录> node --test tools/bridge-probe/e01-installed-drill.mjs`，1/1 通过，用时约 4.9 秒。[演练脚本](../../tools/bridge-probe/e01-installed-drill.mjs)只读加载 DSH `0.2.2-rc.4`、Cordis `4.1.0`、`dsh-skill` `0.2.2-rc.4` 的 `SkillRegistry`，不加载 profile 和文件系统提供者。仓库 Bridge 在该目录写入受控根并使用 macOS 实际文件监听。Gateway 为临时 HTTPS v23，Windows 端用内存注册表模拟，技能为同名合成副本。依次验证：首次发布后 DSH 发现两个受管条目；改模板只上传一次，发布后回装且不再上传；离线期间发布两版，上线后只下载并回报最后一版；并改时保留冲突候选，经三方预览发布；目录改名后不重建、不下架，Gateway 仍为 `applied`；本机卸载后新发布不重装，恢复后重装；回退以 `rollback` 和更高修订（9 → 10）下发。同名条目使用用户根 rank（400）时由该条目胜出，受管条目被遮蔽，停用受管同步后原条目保留。演练前后，`~/.dsh/skills` 软链、其目标 `/Volumes/EXT-1TB/devenv/skills`、`~/.agents/skills` 与 `~/.claude/skills` 的 mtime 和 inode 不变，profile 未改动，没有重启服务。按本人选择转录证据后删除了该目录。未覆盖在用 profile 热加载、真实 Gateway、Windows 和拔出物理磁盘。
- **受理差异**。两个宿主夹具初次均缺少控制器初始化所需的 `ctx.fiber.assertActive()`，补入独立 Cordis 上下文的 fiber 后，[创建探针](../../tools/bridge-probe/phase-a-host.mjs)从 0/18 恢复至 18/18。技能探针随后在旧队列断言得到 2 条而非 1 条。核对 `rc.4` 控制器的 `hasPromptRequest` 并分开复测，重建 Bridge 缓存后仅有内存队列时同号再次入队，补入 `agent/inbox/spliced` 的 `inserted` 证据后只保留 1 条。旧版本仍检查原队列断言。模拟重建两层服务时，恢复 `user/message` 后同号异文仍获受理且不再入队，无历史则再次入队。未模拟真实落盘时序，不能推断在用宿主已经重复执行。

## 审批、提问和 owner 会话

Host approval / question 服务负责 pending 仲裁，Bridge 通过宿主内部 loopback 的 `$events` 注册远端 owner 参与仲裁。宿主的持久会话事件才提供已解决的证据。`$events` 取消消息可来自 claimant 手动响应、归属变化或失效；Bridge 先等待可靠投影或持久事件，再结算，无法确认时保留不确定状态。`open` 提问从待答仲裁回答，进入 `continued` 后使用 `userQuestions.answer`，同一个请求只在实际权威状态下回答。

宿主 web owner 会话与手机业务身份独立。精确的 `/` 用于 owner cookie 引导，不将本地引导凭据放进手机连接。宿主 API 与 owner 连接服务的监听范围须按实际 profile 验证。见 [Bridge 组装](../../packages/dsh-mobile-bridge/src/bridge.ts)及[业务协议](protocol.md#7-pending-交互审批与提问)。

## 工作区

会话归属在创建意图中通过 `workspaceId` 明确给出；只用 `cwd` 不能据以记为某工作区。`workspaceId` 与显式 `cwd` 不同时传入。宿主缺少默认工作区公开读接口时显示未知，从 `workspaceRegistry.list()` 获得可用的当前投影，`defaultCwd` 可能是宿主进程启动目录。工作区字段和空白会话边界见[业务协议](protocol.md#58-工作区分类与筛选)。

## 插件、配置和附件

- DSH bundle 需要有效包名、入口和已发射的 JS。加载器优先默认导出再查找命名导出；配置通过当前 entry ID 查找。Cordis 的 scoped 设置由原接收者的 `.get()` 读取。插件元数据和前端配置入口见 [Bridge 包](../../packages/dsh-mobile-bridge/package.json)与[Bridge 开发](../bridge/development.md)。
- 文件附件经宿主 `fileUploads` 的流式接口生成 receipt，绑定 Agent 与 Session 后作为 prompt 文件 part 使用。图片 part、上传 receipt、宿主历史图片引用、`present` 交付物坐标各自应用其作用域。历史读取核对持久会话引用，交付物定位到实际事件和索引。见[业务协议](protocol.md)。
- 固定 owner 需要实际加载的 provider、原物理历史目录、稳定域标识和当前 checkpoint。Cordis `4.0.x` 的服务实现记录直接给出所属 `fiber`，`4.1.x` 改为 `ctx.fiber`；provider 同时接受两种形态，仍要求归属为其挂载的 JSONL 子 fiber。旧宿主 `list()` 不返回 `location` 时按后端 `locate()` 补齐绝对产物路径再交给目录扫描；无法解析的行保持未匹配并阻断。物理域身份取 inode 与创建时间，不含会随挂载变化的 `st_dev`；旧记录在挂载号区间内核对同一 inode/创建时间后沿用原域 ID。受控组合的注册或进程测试仅覆盖其运行环境。共享、转换和跨写者恢复需要对应独立运行证据。[平台准入](platform.md#生产准入与验收)
- 平台历史目录扫描只认日志代次 `session[.v3|.v4].jsonl[.zstd]` 和普通 `session.lock` 租约文件（`0.2.2` POSIX，后者不计入计数与指纹）；只有 `session.lock` 无日志仍按 `no-artifact` 阻断，别名/链接按 `aliased-artifact` 阻断。见[目录扫描](../../packages/dsh-mobile-bridge/src/platform-domain-catalog.ts)。

## 环境检测验证边界

基线 `8c35abb`。`pnpm verify` 包含[端侧临时 Git 样本](../../packages/dsh-mobile-bridge/test/environment-probe.test.mjs)、[独立 SQLite 与 HTTPS 验证](../../packages/gateway/test/platform-environments.test.mjs)、Chromium 合成响应交互和 Bot 本地测试。Windows `Scripts`、macOS `bin`、Rosetta、包管理器与认证为隔离样本。安装版 DSH、个人技能目录、双机实联和真实项目套件未在 P2 验证。

## 环境初始化验证边界

P8 初次隔离验证基于 `cdc7214` 和当时的开发增量，macOS arm64，Node 24。[协议](../../packages/mobile-protocol/test/environment-setup.test.mjs)、[只读预览](../../packages/dsh-mobile-bridge/test/environment-setup-preview.test.mjs)、[执行器](../../packages/dsh-mobile-bridge/test/environment-setup-executor.test.mjs)、[Gateway 服务与管理台](../../packages/gateway/test/platform-environment-setup.test.mjs)和[跨主机联测](../../packages/gateway/test/platform-environment-setup-e2e.test.mjs)全部在临时目录、临时 SQLite 和回环 HTTPS 中运行。uv、poetry、git 的 clone 和依赖安装由临时目录中的假工具完成，远端为夹具仓库。预览零写以前后文件树快照（类型、大小、inode、mtime、ctime）和子进程入口拦截验证。联测覆盖预览后批准执行、回执丢失重放、动作前后与落账后三处主机崩溃、Gateway 重启、撤权、代次变化、例行续期、取消与过期后取消、配置变更、跨主机隔离、旧 Gateway、只预览主机、占用争用、缺登录与手动注册后的继续。Windows 样本以 posix 路径模拟，盘符、Junction、大小写和 ACL 未实测。真实试验主机、真实工具与网络、P5 占用生产接线和安装版 DSH 工作区注册均未验证。[演示](../../tools/environment-setup/README.md)

**锁与占用适配验证（2026-12-15）。** [跨进程锁](../../packages/dsh-mobile-bridge/test/environment-setup-lock.test.mjs)用真实子进程验证：4 进程 16 轮每轮恰一个所有者（修复前同负载 40 轮 28 轮双持有）、SIGKILL 后立即接管、PID 复用和残缺 token fail-closed、迟到释放不删新代次；[占用适配](../../packages/dsh-mobile-bridge/test/environment-setup-occupancy.test.mjs)与 P5 `TaskResourceClaims` 共用同一临时 SQLite 账本，覆盖项目目录、Worktree、databaseFile、database、service、dependency、port、environment 的冲突、同 run 中断后收养与 peek；[平台差异](../../packages/dsh-mobile-bridge/test/environment-setup-platform.test.mjs)覆盖 Mac/Windows 解释器布局与工作区注册、不可读根 unknown、只读根 path-denied。跨进程锁只在 macOS 实测；Windows 硬链接语义、P5 生产接线与真实执行仍未验证。

R2 在同一隔离范围增加[重启核实与封存联测](../../packages/gateway/test/platform-environment-setup-seal-e2e.test.mjs)、[本机核实](../../packages/dsh-mobile-bridge/test/environment-setup-verification.test.mjs)和[外部改动回退](../../packages/dsh-mobile-bridge/test/environment-setup-rollback-window.test.mjs)。登录仅以模拟提供方、固定假工具和本机回环验证。未验证真实私有源、SSH、系统凭据存储或真实进程树证明。

## CET-055 派发前模型与思考强度核对（磁盘宿主核查）

2026-12-23 在 macOS arm64、Node `26.13.1` 下只读检查 `/Volumes/EXT-1TB/cetus-p3-host-a1/r3/clean_modules/@deepseek-ai/` 实装产物，并与 [Bridge 包](../../packages/dsh-mobile-bridge/package.json) 对比：

- **版本与目录位置差异**：磁盘 `clean_modules` 实际版本为 `0.2.2-rc.4`，而 `packages/dsh-mobile-bridge/package.json` 声明 `engines.dsh = "0.3.0-rc.4"`。模型目录实现 `buildModelCatalog` 位于 `dsh-api-session-controller/src/catalog.ts`（经 `@Remote('modelCatalog')` 暴露），而非开发设计文稿引用的 `dsh-api-settings-controller/src/models.ts`。
- **预览禁唤醒冷会话**：`dsh-api-session-controller/src/agent.ts` 的 `resolveAgent` 会唤醒冷会话；预览仅使用非激活的 `projections()`（区分 `kind: "sequenced"` 与 `kind: "migration-required"`）及 `modelController.catalog()` / `controller.modelCatalog()`，禁止用可能恢复会话的 `control-settings.get` 做预览。
- **局部改选避免污染默认**：`dsh-api-session-controller/src/commands.ts` 的 `selectModel` 会调用 `dsh-agent-default-model` 的 `saveSelection` 改写全局默认模型。CET-055 在确认后仅经已核实的 `agent.model.select` 对目标会话做局部改选（同值不写，回读一致后才允许 `prompt(mode: "queue")`），并由[隔离双会话夹具](../../packages/dsh-mobile-bridge/test/dispatch-config-host.test.mjs)验证另一会话、电脑默认及 Bot 模型未变。
- **真实运行证据边界**：`dsh-agent-loop/src/agent.ts` 发出 `request/header`，仅凭请求头或配置回读不能证明实际调用完成；Bridge 只将连续的 `request/header` → `step/start` → `assistant/attempt|message` 链条记为 `matched`，其余一律记为 `unknown`。真机 APK、双机 Tailnet 实联与真实上游请求仍待阶段四验收。
