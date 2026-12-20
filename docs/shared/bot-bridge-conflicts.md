# Bot–Bridge–DSH 接入冲突清单

审计基线为当前工作树 `c774e48 fix: route dsh status reads through bridge`。扫描范围包括 `docs/`、模块 README、CHANGELOG、部署文档、源码注释和相关测试入口。当前工作区已有用户修改 `cetus-review/开发进度.md`，本审计未触碰该文件，也未创建提交。

规范依据为只读副本 `pasted-text-110301.txt` 中的 Bot–Bridge–DSH 接入要求。源码证据优先于历史设计和验收记录。历史记录本身不应删除，但需要明确适用版本，避免被当前维护文档或工具入口误读。

## 冲突与过时项

### 1. 可执行 TLS 实验曾把已删除的 `/mobile/v2` 当作业务端点（已修正）

- **文件与行号**：`tools/tls-lab/README.md:14`；`tools/tls-lab/lab.mjs:3,10,215,270,344`；`tools/tls-lab/gen-cert.mjs:3`；`tools/tls-lab/lib.mjs:2,8`。
- **当前证据**：`packages/dsh-mobile-bridge/src/transport.ts:96-116` 的路由函数写明只接受精确 `/mobile/v3`，其他路径返回 404。`docs/shared/protocol.md:69` 也规定 `/mobile/v2` 等未知路径返回 404。
- **冲突类型**：删除端点残留，工具路径与协议/实现不一致。实验脚本会生成 `/mobile/v2` WebSocket 服务和 v2 业务描述，容易被当成现行验收入口。
- **处理结果**：`tools/tls-lab` 的现行实验路径、README、脚本输出和证书说明已改为 `/mobile/v3`。保留的 `/mobile/v2` 仅用于 `phase-a-platform.test.mjs` 的拒绝路径回归。

### 2. Hermes 和 reducer 工具中的 `mobile/v2` 兼容材料已删除

- **原文件**：`tools/mobile-spikes/README.md`、已删除的 `tools/mobile-spikes/hermes/` 目录、`tools/reducer-fixtures/capture.mjs`。
- **当前证据**：`packages/mobile-protocol/src/bot-dsh.ts:10` 是 `/mobile/bot-v1`，`packages/mobile-protocol/src/task-wire.ts:11` 是受管任务 `/mobile/bot-v2`，工作台通道由 Bridge `/mobile/v3` 提供。源码中没有业务 `/mobile/v2` handler。
- **冲突类型**：`mobile/bot-v1`、受管任务 `mobile/bot-v2` 与工作台 `mobile/v3` 混用。Hermes 还使用已删除的 v2 pairing/auth context，超出了“历史记录只读保留”的范围。
- **处理结果**：已删除 `tools/mobile-spikes/hermes/` 下的旧 Hermes 签名向量与执行脚本，并移除 reducer 工具对旧协议历史输入的说明。当前 TLS 传输实验统一由 `tools/tls-lab` 的 `/mobile/v3` 入口提供。

### 3. Bridge CHANGELOG 与当前迁移规则相互矛盾

- **文件与行号**：`packages/dsh-mobile-bridge/CHANGELOG.md:118`。
- **当前证据**：该条写“独立 `/mobile/v2` 保留已有有效绑定的连接”。当前维护协议 `docs/shared/protocol.md:40,44,69` 和 `docs/shared/compatibility.md:103` 都规定 v2 已移除，`transport.ts:116` 对未知路径返回 404。
- **冲突类型**：CHANGELOG 影响说明过时，可能让部署者误以为旧客户端仍可继续连接。
- **建议处理方式**：保留历史版本记录，但在其后补充明确的版本边界和迁移结果，说明该描述只适用于当时的历史提交，当前 Bridge 仅接受 `/mobile/v3`。对应升级说明链接到兼容规则和 v3 体检命令。

### 4. 共享协议包描述仍写成 `mobile/v2`

- **文件与行号**：`packages/mobile-protocol/package.json:6`。
- **当前证据**：包描述为“mobile/v2 protocol types...”，但同一包源码同时导出 `BOT_DSH_PATH = /mobile/bot-v1`、`BOT_TASK_PATH = /mobile/bot-v2`，而工作台链路为 `/mobile/v3`。`docs/shared/bot-bridge-extension.md:18-23` 已把四条通道分开。
- **冲突类型**：包级元数据把共享协议错误归类为已删除的单一 v2 通道，容易造成能力和端点误接线。
- **建议处理方式**：改为“Cetus shared mobile, Bot and task protocol types/codecs”一类不绑定单一端点的描述，并在包 README 或导航中链接通道边界。若暂不能改包元数据，至少在发布检查中加入禁止该旧描述的检查。

### 5. 当前 Bridge 文档仍把 DSH `0.2.x` 作为现行支持范围

- **文件与行号**：`docs/bridge/development.md:168,180`；另见 `docs/bot/architecture.md:72` 与 `docs/shared/protocol.md:407`。
- **当前证据**：`packages/dsh-mobile-bridge/package.json:35-38` 的 `engines.dsh` 是精确 `0.3.0-rc.4`，`packages/dsh-mobile-bridge/src/host-version.ts:2` 也是 `0.3.0-rc.4`。当前事实和兼容规则分别在 `docs/shared/implementation-facts.md:3`、`docs/shared/compatibility.md:119` 写明目标 DSH `0.3.0-rc.4`，Cordis 基线为 4.2.1。`development.md:168,180` 未标成历史记录，却仍称支持 DSH `0.2.x` 和 Cordis `4.x`。
- **冲突类型**：DSH/Cordis 版本、宿主能力和部署前置条件不一致。旧版本观测与现行支持范围混在当前章节中。
- **建议处理方式**：当前章节统一引用 `implementation-facts.md` 和 `host-version.ts` 的实际版本。把 0.2.2/ Cordis 4.1 的探针结果移到“历史基线”小节，注明只适用于记录日期和提交，不作为现行兼容声明。`bridge-platform-preflight` 的说明也要同步当前版本判定逻辑。

### 6. Bot Runtime 被历史架构写成“独立第四产品”

- **文件与行号**：`docs/bot/architecture.md:457-460`。
- **当前证据**：`AGENTS.md:14-26` 明确仓库有三个独立产品，内部 protocol 不作为第四产品。`packages/bot-runtime/package.json:3` 标记为 `private: true`，`docs/releases.md:33-37` 也只列 bridge、App 和 Gateway 三个产品发布入口。
- **冲突类型**：产品归属、版本/tag 规则与当前仓库治理冲突。该段落在当前 Bot 架构文档中没有“已被替代”的醒目标记。
- **建议处理方式**：将该段标为历史发布方案并链接当前 `AGENTS.md`/`releases.md`，或删除“规划为第四产品”的现行措辞。不要为 bot-runtime 创建 `bot/vX.Y.Z` tag，除非另有正式发布决策并同步所有治理文件。

### 7. P6 设计材料仍声称新增接口“全部是提案”，与当前实现状态不符

- **文件与行号**：`docs/开发设计/Cetus-Bot-聊天体验升级与个人总协调者.md:3,361,511-523`；`docs/开发设计/Cetus多端智能调度与资源管理/10-实施计划与验收方案.md:3,11-17`。
- **当前证据**：当前实现已在 `packages/mobile-protocol/src/bot-coord.ts:7-19` 定义 `bot/v1/coord-view`、`coord-topics`、`coord-plan` 及 RPC 白名单。`packages/bot-runtime/src/coord-service.ts:37-45,125-164` 已执行能力、Bot/账号、host grant、epoch 和空间授权检查。App 的 `apps/mobile/src/store/bot-coord.ts` 已接入计划读取和取消。`docs/shared/feature-matrix.md:97` 也将 P6 列为已接入，同时注明真实派发和真机待现场验收。
- **冲突类型**：历史设计、当前实现说明和现状表的状态口径冲突。读者可能把已实现的 P6 当成未实现，也可能把隔离回归误读为生产验收完成。
- **建议处理方式**：保留历史设计正文，但在标题和接口表前加“历史设计基线”及提交/版本边界。将“全部接口均为提案”改为“设计阶段为提案，当前已实现的范围以 feature-matrix 和协议入口为准”，并明确“隔离实现完成、生产/真机验收未完成”。

### 8. P6 使用文档没有完整说明 Bot–Bridge 边界和授权门禁

- **文件与行号**：`docs/app/usage.md:337`；对照 `docs/bot/architecture.md:754-766` 和规范 `docs/shared/bot-bridge-extension.md:90-103`。
- **当前证据**：使用文档只写节点协商 `bot/v1/coord-plan`、依赖和降级行为，没有说明该计划由 Bot Runtime 的 `bot/coord/plan`/`bot/coord/cancel` 路由装配，也没有说明 Gateway 策略、Bot 开关、host grant、lease/epoch 复核以及不能通过 Computer 工具旁路。源码中 `coord-service.ts:125-164` 和 `bot-frames.ts:1018-1019` 才是这些门禁的实际依据。
- **冲突类型**：P6 文档缺少 Bot 边界和服务端授权上下文，存在“有 capability 就可调用”的误读风险。
- **建议处理方式**：在 P6 使用说明增加规范交叉链接，并写明能力位必须与 accepted context、节点策略和当前账号/Bot/主机授权同时满足。明确计划取消的审批/幂等、撤权和未知结果语义，以及 Computer Bridge 不得代替计划或任务状态查询。

### 9. `coord/observe` 的文档范围比 Bridge 实际允许范围更宽

- **文件与行号**：`docs/开发设计/Cetus-Bot-聊天体验升级与个人总协调者.md:523`；`docs/shared/protocol.md:28`。
- **当前证据**：设计文本把 `coord/observe-v1` 描述为“普通与个人通道”均可用。Bridge handler `packages/dsh-mobile-bridge/src/bridge.ts:1724-1728` 明确在 `scope.observeScope` 缺失或 `this.config.personalBot` 为真时返回 `permission/denied`。协议常量位于 `packages/mobile-protocol/src/bot-dsh.ts:17-18`，它是 `/mobile/bot-v1` 的 Bridge 观察扩展。个人队列的观察记录由 Runtime 内部账本处理，不等同于个人 Bot 直接调用 Bridge 的 `coord/observe`。
- **冲突类型**：能力范围与 handler 实际准入不一致，普通 Bot、个人队列和受管任务三种观察语义边界含混。
- **建议处理方式**：把 `coord/observe` 限定为已登记的普通 `/mobile/bot-v1` 观察范围，单独描述个人队列的内部查证和 `/mobile/bot-v2` 的任务证据。若确实要支持 personalBot，必须新增明确协议/handler、scope、租约和测试，不能只放宽文案。

### 10. 当前规范与旧工具入口对 `/mobile/v2` 的允许范围不一致（已修正）

- **文件与行号**：`docs/shared/bot-bridge-extension.md:20,121`；`tools/tls-lab/README.md:14`；`tools/mobile-spikes/README.md:3`。
- **当前证据**：规范已写明历史 `/mobile/v2` 移除，并规定该字符串只应出现在历史兼容说明或明确拒绝测试。两个工具 README 仍把 v2 写成业务验证路径，且对应脚本会实际监听或生成 v2 帧。
- **冲突类型**：当前规范、部署/测试入口和工具行为不一致。文档检查不能发现这种语义错误，因为这些路径和链接本身都存在。
- **处理结果**：现行 TLS 实验已迁移到 `/mobile/v3`，旧 Hermes/reducer 兼容材料已删除。`mobile/v2` 仅保留在当前安全测试对废弃路径的拒绝断言中。

## 已验证但未发现问题的范围

- `pnpm docs:check` 已执行，结果为 69 个 Markdown、2463 个本地链接、0 个错误。该检查不覆盖外部 URL、语义上的协议版本和命令是否适用于当前环境，因此不能替代上述冲突修复。
- 当前源码已经有明确的 DSH/Computer 边界。`packages/bot-runtime/src/engine/mastra-engine.ts:286-293` 要求工作区、会话、进度和未完成任务优先使用 `bot_dsh_read`，`docs/shared/bot-bridge-extension.md:99` 也写入了同一约束。审计未把这条已经修复的边界重复记为缺陷。
- `packages/bot-runtime/CHANGELOG.md:5-7` 和 `apps/mobile/CHANGELOG.md:7` 已记录工作区查询改走 Bridge 以及 P6 `coord-plan`。本清单没有把这两条当作“缺少 CHANGELOG”，但建议将相关历史设计状态一并链接到当前规范，避免 CHANGELOG 与设计文档各自表达不同状态。
