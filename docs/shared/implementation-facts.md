# Bridge 依赖的 DSH 宿主行为

当前目标为 DSH `0.3.0-rc.4`，隔离核对 Cordis 4.2.1 和同版 JSONL。下文标注旧版本的观测仅供追溯。升级时核对实际安装产物、运行时服务和完整实例域。[兼容](compatibility.md) · [Bridge 开发](../bridge/development.md)

启动检查分三层。启动器检查 `engines.dsh`，Bridge 另查 `profileContext.installAnchor`，历史域提供方还检查实际 JSONL 服务。插件管理器显示已启用时仍要检查运行阶段、监听状态与身份绑定。共存时服务名是 `sessionPersistence`，需同时验证安装包导出的类、所属 fiber 和物理根。若验证失败，保留宿主历史服务并拒发身份。`reflect._getImpl` 属于私有实现，升级应重跑真实共存、接管和卸载测试。

在隔离目录设置 `DSH_PHASE_A_RUNTIME_ROOT`、`DSH_SKILL_RUNTIME_ROOT` 和 `DSH_SDK_ROOT` 指向 CLI 包根目录，再执行 `pnpm test:bridge`。原生工具使用 `ToolsService.setRoot(new NativeToolRegistry())`，按 Agent 作用域注册并经过宿主策略。验证历史目录时只使用独立 HOME 与测试会话，并单独以 Node 只读权限运行目录探针。

## 会话控制与事件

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
