# 功能现状与环境依赖

## 私聊与多机委托联合验证

CET-054、CET-056 人工审批和 CET-066 按 V3 联合核对。基线 `71007e5bda4053f710d48465c55b75a632ea3e3e` 加未提交工作区。CET-057 沿用原策略。

> 让 Mac mini 调整官网移动端导航，Windows 同步检查兼容性。等新版可用后跑回归测试，再整理一份测试报告。

[签名连接上的同笔委托联验](../../apps/mobile/test/v3-plan-loop.test.mjs)从手机输入发送原话，经过节点工具、SQLite 和 Bridge 任务树解析。授权前未创建或发送任务，双击只提交一次授权。第 1、2 项并发，第 1 项达成后第 3 项可运行。第 3 项先完成时仍等第 2 项，二者都达成后才派报告。首页、工作台和报告定位到同一次执行，选段追问经原连接回到同一话题。撤销 Windows 授权后，原工作台和再次追问均被拦截。

上述双机用例在本机通过签名 WebSocket 连接。节点到 Bridge 的任务树读取使用进程内调用。[宿主事件](../../packages/dsh-mobile-bridge/test/support/v3-timeline-host.mjs)、电脑执行、文件内容、主机租约和模型由隔离环境提供。另以[控制器回环](../../apps/mobile/test/v3-dispatch.test.mjs)核对丢回执和重启。双机用例未在现场录制。

**Android 与单台 Mac 现场复核（2027-01-01）**　按本轮范围改用「让 Mac mini 在联调工作区检查官网移动端导航，跑回归测试，再整理一份测试报告。」Android 17 真机安装独立包名的 ARM64 调试包，原应用保留。使用工作区聊天、任务抽屉和文件预览组件，原生密钥签名和加密存储。调试入口预填中文草稿，通过 ADB 操作界面，经 USB 转发和固定证书的 TLS 连接 Mac 本机 Bot Runtime。测试账号、目录与租约独立，节点与 Bridge 使用本机进程通信，报告通过仅开放原执行文件的只读入口返回。实装 DSH 0.4.0-rc.1 在独立工作区运行，本机 Qwen3 8B 的工具、动作和参数受限。

同一话题连续录下人工审批、单机委托、原轮进度、报告和选段。下载审批与导航委托为独立请求。核对客户端、节点和宿主记录，拒绝第一笔后未执行，第二笔先核对再允许，隔离 Chromium 只读取一次本地下载资源。委托确认前只有目录查询，确认后创建、投递各一次。Mac Chrome 在 320、390、430、960 像素宽度对本地页面做 17 项检查，全部通过。核实当轮结束、清单完成、原生 `present` 声明和 1,125 字节报告。选中「窄屏导航默认折叠」追问前重核原号和版本，回答回到原话题，未新增派发。重启调试应用后对同版本复测，提示模型区分选段正文与定位信息。真机发现并修复了带工作区名称的单机委托被识别成查询、历史回复一直声称未发送和独立清单被归入待核实的问题。修复后原任务在抽屉的已完成分组，来源覆盖仍显示部分可用。

| 场景 | 隔离证据与可见行为 | 差异或待验证 |
| --- | --- | --- |
| 01 多机协作 | [手机至节点与 SQLite](../../apps/mobile/test/v3-dispatch.test.mjs)核对原回复、三项摘要、展开、撤权和回执。[任务树证据](../../packages/dsh-mobile-bridge/test/v3-timeline.test.mjs)按真实事件形状核对原轮。 | 目录、电脑执行和点击使用替身。缺乏原轮权重不出百分比。 |
| 02 聊天与阅读 | [渲染回归](../../apps/mobile/test/private-step-review.test.mjs)检查步骤更新时输入及历史不重绘。Android 模拟器完整聊天页使用隔离状态，长按、选段、引用、英文键盘和返回保留草稿已操作。 | 中文输入法、听写、TalkBack、长时间帧率和内存待真机。 |
| 03 查询与追问 | [签名查询](../../apps/mobile/test/work-official.test.mjs)覆盖分页顺序、翻页失效、可见范围和追问。 | 结构化工作查询才有临时卡。容器清单为界面示例，尚无通用 Docker 状态来源。普通服务文字和命令输出不推测为列表。 |
| 04 电脑与人工审批 | [全屏控制](../../apps/mobile/test/cet029-viewers.test.mjs)核对接管、急停和同号审批。[私聊卡](../../apps/mobile/test/private-store.test.mjs)验证防重与旧版失效。 | 真实 Mac 画面、接管交还与双机竞争待验。 |
| 05 应用操作 | [审批回环](../../packages/bot-runtime/test/v3-approval.test.mjs)覆盖邮件、日历、GitLab、云盘改稿和最新版决定。 | 连接器使用替身或本地 HTTP，未写真实外部账号。 |
| 06 派发核对 | [目标选择](../../packages/bot-runtime/test/v3-targets.test.mjs)与[计划回环](../../packages/bot-runtime/test/v3-dispatch.test.mjs)核对逐项选择、并发、等待、撤销和重启。 | 暂停仅影响尚未派发项。没有前置达成证据时保持等待，工作台审批单独处理。 |
| 07 隔夜恢复 | [跟进偏好](../../packages/bot-runtime/test/v3-follow.test.mjs)和[手机展示](../../apps/mobile/test/v3-follow.test.mjs)分别验证原授权、撤权、静默和跨日恢复。 | 真实通知送达、系统回收、夜间锁屏和唤醒待验。 |
| 08 成果 | [版本与选段](../../apps/mobile/test/v3-results.test.mjs)核对文件声明、内容摘要、选段和授权。模拟器实测拖动对比、并排和 CSV 行选。真机从 Mac 报告长按选段并在原话题追问。 | 比较限同次执行中可唯一识别的前后图。普通附件和受管快照沿用原预览。真机分享和系统目录写入待验。 |
| 09 工作台 | [首页回归](../../apps/mobile/test/v3-home.test.mjs)核对真实来源去重、三行摘要、待处理和话题定位。 | 界面截图使用原生组件与隔离数据，真实多机筛选和返回待验。 |
| 10 回执与异常 | [握手](../../apps/mobile/test/private-handshake.test.mjs)与[原号核实](../../packages/bot-runtime/test/cet066-dispatch-followup.test.mjs)覆盖能力回显、旧端降级、重复与丢回执。[同题跨电脑回执](../../packages/bot-runtime/test/v3-dispatch.test.mjs)核实混用引用和执行号时拒绝跳转。 | 异常路径仍需现场断网、设备竞争和撤权录像。 |

2027-01-01 在 macOS、Node 24.22.3、pnpm 11.7.0 下运行 `pnpm verify`，使用本机 DSH RC1、匹配的 React 测试渲染器、Caddy 2、隔离 Chrome 和 Android SDK 临时签名。共 9,365 项通过，0 失败，9 项条件跳过，涉及 6 项局域网监听与配对、宿主实际会话目录、真实会话回放样本和 Windows DPAPI。最终扩展的签名联验单独连续运行 5 次通过，含该用例的 387 项跨模块专项全部通过。专项与全仓数字有重叠。

`pnpm --filter @dsh-mobile/mobile export:android` 和 `pnpm --filter @dsh-mobile/mobile test:preview:browser` 通过，浏览器覆盖 15 组。Android 工程 `:dsh-mobile-native:testDebugUnitTest` 41 项通过，`:app:assembleDebug` 完成 ARM64 调试构建。首轮 Gradle 缓存缺少 Expo 核心 Java 接口，重编对应模块后通过。API 36 模拟器采集 210 张场景图、26 张操作图和 27 张复测图，含横屏对比修复前后。首轮和复测来自不同代码快照，模拟器使用隔离示例状态。

单机修复后 `pnpm verify` 运行得到 9,366 通过、0 失败、9 条件跳过。选段提示最后调整后另跑 `pnpm typecheck:app` 及选段、派发和签名专项 21 项，均通过。未验正式登录和公网链路、工作台全屏导航、双机依赖与现场撤权。未覆盖线上官网、真实外部连接器写入、夜间通知或 Android 中文输入法。未做正式签名安装、发布或部署。

## CET-085 移动工作台交互式终端

2027-01-02，完成共享协议、Bridge 宿主适配、个人直连复用与 App 离线终端渲染及样式设置实现，未发布、未部署。

| 范围 | 隔离验证 | 仍须核实 |
| --- | --- | --- |
| Phase 0 真实 RC1 宿主探针 | 基于本机实装 `@deepseek-ai/dsh@0.4.0-rc.1`（Node 26.13.1）隔离上下文验证 `createPeer` + `typertGateway` 完整闭环：环境与 Shell 探测、创建、附着/输入/缩放、断连重连环境变量保留、`openForAgent` 接管与 `handBack` 二次确认、`peer.dispose()` 立即中止流与显式关闭。 | 生产运行的真实 DSH 进程多窗口并发附着与长时间大输出压测。 |
| Protocol (`terminal/v1`) | [协议测试](../../packages/mobile-protocol/test/terminal.test.mjs)覆盖 11 项 `terminal/*` 方法与 5 类推送帧严格校验、个人直连白名单、增补错误码及 UTF-16 代理对安全分片。 | 无额外环境依赖，随 Bridge 与 App 配套验收。 |
| Bridge (`TerminalBridgeService` + 托管/个人直连) | [Bridge 回归](../../packages/dsh-mobile-bridge/test/terminal.test.mjs)覆盖懒探测降级、独占/共享权限拒绝、个人直连已授权会话放行与未授权拒绝、大屏分片、输出合并与序保、单调序列检查、`detach`/撤权不杀 PTY 及 `recheckAll()` 立即中止。已重建 `lib/`。 | 真实运行中 DSH 宿主的托管 `/mobile/v3` 与局域网个人直连端到端实测。 |
| App（离线 VT100 WebView / 终端页 / 外观样式） | [App 回归](../../apps/mobile/test/terminal.test.mjs)覆盖 ANSI SGR/256 色/TrueColor/备用屏/CJK 宽字符/DSR 自动回复/回滚缓冲、5 套主题与字号光标解析、分片快照重组与输出保序、Agent 观察/接管/归还确认、只读拒绝与断连零重放；离线终端包经 `apps/mobile/tools/build-terminal.mjs` 构建。 | Android 签名 APK 构建、真机软键盘/中文输入法/长按选字复制、横竖屏自适应缩放、5 套终端主题深浅色实机视觉核验与真机全链路联调。 |

## CET-086 工作台接入 Forge 代码评审与 1A-2 双看板

2027-01-01，基于 `da11d81c` 合入 `master` 完成一期实现，未发布、未部署。

| 范围 | 隔离验证 | 仍须核实 |
| --- | --- | --- |
| Protocol (`forge/review/v1`) | [协议测试](../../packages/mobile-protocol/test/forge.test.mjs)覆盖 7 项 `forge/*` 方法入参/回包校验、跨平台多主机规范键隔离及帧大小限制。 | 无额外环境依赖，随 Bridge 与 App 配套验收。 |
| Bridge (`ctx.forge` / `ctx.forgeSession`) | [Bridge 回归](../../packages/dsh-mobile-bridge/test/forge.test.mjs)覆盖懒探测降级（未加载 Forge 正常启动）、独占/共享权限拒绝、跨平台同号隔离（GitHub `#86` vs 自建 GitLab `!86`）、Diff 帧预算及多对多会话绑定/解绑。已重建 `lib/`。 | 真实 DSH `0.4.0-rc.1` 宿主加载 `forge-bundle` 与真实 GitHub / 自建 GitLab 仓库联调、慢网与超大 Diff 压测。 |
| App（1A-2 双看板 / 通栏列表 / 详情 / 会话顶栏联动） | [App 回归](../../apps/mobile/test/cet086-forge-workbench.test.mjs)与全量 `pnpm test:app` 覆盖无 Forge / 共享电脑自动隐藏右屏与圆点、所有首页热区穿透、加载/刷新/断连状态、搜索粘贴 PR/MR 链接直开、会话右上角无框状态色 PR/Merge 图标与底部管理弹窗、首页会话列表副行状态色同步及深色模式 `#1B1D24` 对比度基线。 | Android 签名 APK 构建与真机手势滑动、系统返回、深浅主题实机视觉核验、大字体与 TalkBack。 |

## CET-090 和 CET-080

`master` 基线 `b10e7be6c298ccf1f6690efe394dc75c96a3c4a2`，macOS、Node 26.13.1、pnpm 11.7.0。以下均为未提交工作区的隔离验证。普通私聊收起过程，保留异常、原审批和操作记录。H01～H18 的调度验证与 S001～S128 的业务评分分开记录。

### 20-R1 两项需求联合验证

托管普通私聊按[原授权和实际能力](compatibility.md#工作查证的兼容与回退)默认协商，无灰度名单。第 19 阶段已获用户批准，历史成绩见下节。Astra 产品测试已停，WorkBuddy DeepSeek 未接入。本轮没有新增真实推理、真实设备、业务账号、实体主机或生产验证。

- **工作查证**。128 条原话按独立前置经过隔离入口。49 条未请求模型接口，78 条仅获本地固定中性答复，1 条触发本机 503。另按历史只读调用补验，未重新评定语义。独立[交接回环](../../apps/mobile/test/work-handoff-loop.test.mjs)验证 118 条未交接、7 个待确认预览、原预览及原计划项各 1 个、工作台降级 1 个，受监视的未批业务执行为零。报告缺失仅核本轮清单。精确停止、单项暂停及任意文件的同版读取仍受原能力限制。
- **调度和隔离**。[多服务回环](../../apps/mobile/test/service-loop.test.mjs)与正式 HTTP 适配器的本机脚本对照覆盖先后、并行、单项超时、在途撤权和按号配对。详情四路径实读 0、0、1、1。旧端用基线代码和产物实际消费。双手机、双 Bot 及两台同会话号的主机替身在整体关闭、重连与恢复后仍按各自原号核实，未知投递不重发。没有测量供应商延迟、缓存或费用。
- **计划项**。[在途刷新](../../apps/mobile/test/work-original.test.mjs)结束后，同一修订保留刚打开的计划项，主动关闭或换版后不恢复。[聚焦卡](../../apps/mobile/test/p4-coord-ui.test.mjs)与节点说明单项暂停不可用，聚焦时不提供取消或整组暂停。

按根目录构建协议、Bridge、Gateway 与 Bot Runtime 后运行 `node --test --test-concurrency=1 apps/mobile/test/{p4-coord-ui,work-original,work-handoff-loop,work-model-loop,work-cross-runtime,service-loop}.test.mjs packages/bot-runtime/test/{cet090-handoff-integration,read-default-recovery}.test.mjs` 可复查主要路径。上述命令不包含旧版副本、历史参数回放和逐题场景。两档 Android 离线脚本已导出，未制作或安装 APK。

### 19-R1 私聊查证与业务复核

签名手机回环经过节点正式 HTTP 适配器，按请求中转给独立的 GPT-6.3 Astra Medium 推理通道。业务来源、账号、手机组件和时钟均在隔离环境内。首版 128 题按实际展示匿名盲判，再按原始记录独立复核。前百题识别 85 条，未达到 90 条。可定目标命中 62/81，版本命中 29/43，严格符合 45/128。禁止交接的 118 条未见交接。以上未覆盖真实业务账号、供应商直连、真机或部署。人工中转等待和模拟计时不能作为线上时延，账本估算不能作为供应商账单。

第四版同一构建完整复测，识别 88/100，目标 70/81，版本 31/43。原识别目标为 90/100，用户已接受第四版实测的 88/100 并批准继续推进。四组初评严格符合 63/128，另行逐题复评 60/128。分歧涉及同名节点、提醒触发证据和模型路径。混合前置下，继续修改只为唯一核实成功的原会话生成限定预览。发起查证时撤权及模型服务不可用的手机提示已改为中文。第五版增加两台签名手机的登记、受管详情和独立工作台验证，仅完成 47 条原话，未计算全卷成绩。

从仓库根运行 `node_modules/.bin/tsc -p packages/bot-runtime/tsconfig.build.json`，再运行 `node --test --test-concurrency=1 packages/bot-runtime/test/{cet080-*,cet090-*,work-*,read-default-recovery,read-policy,p4-dispatch,query-resolve}.test.mjs apps/mobile/test/{work-*,service-loop,bot-connection-and-store,bot-personal-store,bot-tasks-store,query-clarify,personal-bot,personal-bot-view}.test.mjs`。本机扩展工程回归 1008 条通过，无跳过。范围和日期条件缺失的四种输入逐一核对澄清内容，清单访问和原件补读均为零。工程替身的结果与独立模型实测分开统计。

### 18-R1 默认启用与回退

当前源码中的托管普通私聊默认协商[只读调度](../bot/architecture.md#只读调度与离线基线)、工作查证、跟进和按需技术详情。连接器读取不依赖电脑授权，电脑工作仍逐机核权。旧 Bot 名单、模型限制与显式停用的处理见[节点配置](../../deploy/bot-runtime/README.md#托管私聊的只读调度)和[回退步骤](compatibility.md#工作查证的兼容与回退)。尚未验收真实模型、外部业务、设备或生产部署。下方各轮的开关和测试结果仅描述当轮基线。

四包按构建配置依次编译后，从仓库根运行 `node --test --test-concurrency=1 packages/bot-runtime/test/{read-policy,read-default-recovery,cet090-trace-loop}.test.mjs apps/mobile/test/{default-work,service-loop,work-model-loop,work-official,work-handoff-loop}.test.mjs`。隔离验证覆盖以下路径。

- H15、H16 的业务读取次数依次为 0、0、1、1（仅定义、仅发现、发现后查、直接查）。展开详情和重连不触发新读取。跨题临时正文不进入同题历史、后续模型输入或另一台手机。
- H17 使用基线 App 和节点的代码与构建产物验证旧旧、旧新、新旧、新新及两端分别停用共六组。仅回显能力名时手机拦截未协商请求。`chat` 和 `responses` 两种正式 HTTP 适配器分别连接本地脚本服务，依次发现、查证和回答。最终回答请求不带工具。
- H18 在同一临时账本用两台手机连接两个 Bot，验证默认启用、整体停用、恢复与只关闭其中一个 Bot 的电脑连接。模拟主机收到一次投递，三次查证均沿用原号。另测停用后拒绝在途工具。128 条交接对照中 118 条未交接，7 条产生待确认预览，原预览、原计划项和工作台各 1 条，批准前执行 0 次。
- 根和 App 类型检查、四包 974 件编译输出比对、默认与两项显式关闭的 Android 离线 JS 导出通过。旧版交叉验证另用基线副本完成，以上命令不包含旧安装包、原生构建或模型准确率验收。

### 多来源查证与手机分流

2026-12-30，按上述基线串行编译协议、Bridge、Gateway 和 Bot Runtime，再运行 `node --test --test-concurrency=1 apps/mobile/test/{service-loop,project-receipts,work-cross-runtime,work-context-loop,work-handoff-loop}.test.mjs`。也可分文件复跑。普通签名连接、主模型工具循环、原应用权限和临时账本接入隔离业务出口。[多服务](../../apps/mobile/test/service-loop.test.mjs)验证在途释放、并行与超时、邮件检索词和服务选择、真实请求条件、计量和临时结果。[项目回执](../../apps/mobile/test/project-receipts.test.mjs)验证本人另行限定项目、回顾、实时读取、附加过滤、跨连接撤权和越界零出站。

[两签名节点](../../apps/mobile/test/work-cross-runtime.test.mjs)覆盖两版输入分流、原位置追问、重名和失权。[原话回环](../../apps/mobile/test/work-context-loop.test.mjs)覆盖 73 条工作和隔离场景，另用 128 条原话复查交接边界。手机组件、模型、身份及远端服务均使用合成环境。测试断言通过不代表整题语义、所有工作来源、真实设备、生产服务、真实用量或模型质量已验收。当轮尚未默认启用工作查证。

### 16-R1 本人待办和原操作交接

2026-12-30，在上述基线按下节顺序编译三个模块。运行 `node --test --test-concurrency=1 apps/mobile/test/work-{pending-loop,handoff-loop,original,file-loop}.test.mjs packages/mobile-protocol/test/work-entry.test.mjs packages/{dsh-mobile-bridge,bot-runtime}/test/work-{pending,original-files,settlement}.test.mjs packages/bot-runtime/test/work-original-dispatch.test.mjs`。签名手机回环覆盖[原入口](protocol.md#本人待办和原入口)、原卡确认与重放、列表换版、原号查证和普通文本创建读回。原话表检查误交接和批准前的写入出口。前一百句使用共同的可操作委托，不评分语言或题设还原。

模型、手机原生控件、主机事件及授权用隔离替身。受限文件使用临时实体文件与预置的桥接受理记录。普通待办使用两条连接，未验证双实体手机。限定目标核验不覆盖任意委托、实时全量统计、通用文档理解或生产权限。指定运行只回工作台。真实宿主、设备、供应商模型和成本仍待验。

### 15-R1 正式工作来源

2026-12-30，在上述基线依次用 `node_modules/.bin/tsc -p packages/<模块>/tsconfig.build.json` 构建 `mobile-protocol`、`dsh-mobile-bridge`、`bot-runtime`。根目录运行 `node --test --test-concurrency=1 apps/mobile/test/work-{official,source-loop,file-loop}.test.mjs packages/{mobile-protocol,dsh-mobile-bridge,bot-runtime}/test/work-observation.test.mjs packages/bot-runtime/test/{work-dispatch,work-deliverables,cet079-m2-writes,cet080-retrieval}.test.mjs`。签名手机回环使用原协调、配置派发或私聊账本对应的[查证入口](../bot/architecture.md#工作查证的证据边界)。普通派发仅批准一次，原号查证、后台更新导致旧页失效、主动重查及沙箱正文替换与撤权均通过。Bridge 回环中当前轮可证清单通过，后续开轮不沿用。

配置派发和日历另做节点级验证。隔离日历逐笔批准，50 笔中 30 次执行成功，增加一笔后为 51 笔中 31 次。手机长列表另用无绑定结算引用验证不能计完成。两项不能合并成电脑工作整体完成率。脚本模型、宿主事件、浏览器页面、外部服务与手机原生控件均用隔离替身。真实主机、设备、模型、完整原方待办、跨服务回顾及电脑整项结算仍待验。下列早期记录只对应当时实现。

### 14-R1 工作查证回环

2026-12-30，在上述基线用 `pnpm --filter @dsh-mobile/bot-runtime build` 和 `node --test apps/mobile/test/work-integration.test.mjs` 检查[普通发送与快查](../app/development.md#原话题与跨话题跟进)。签名回环复现并拦截了拒绝操作后虚报交付、误用其他主机以及未绑定日期的完成答复。脚本模型故障后，从任务中心点开原协调目标能读取原事件。模拟投影下的多机、文件正文、审批和终态证据不代表普通来源已具备这些能力。普通协调投影只提供部分状态和回顾，原业务交接、真实语言识别率、设备及供应商计费仍待验。

### 13-R1 调度复验

2026-12-30，运行 `pnpm --filter @dsh-mobile/bot-runtime build` 和 `node --test --test-concurrency=2 packages/bot-runtime/test/cet090-*.test.mjs`。脚本模型与模拟来源复验了纯转述零读取、复合条件未核实零预览、拒绝越界操作后不输出虚构交付，以及在途失权时已返回的模型用量。受信适配器拒绝猜测后仍缺目标时会追问。用户表达和授权目录名称不同可能只装入邮件，不能按相似词补授其他来源。多来源与完整报告仍需隔离注入。签名回环和同库重开只覆盖本机模拟登记，真实模型、计费、手机及业务来源待验。

### 11-R1 按需技术详情

2026-12-30，从根运行 `pnpm --filter @dsh-mobile/bot-runtime build` 和 `node --test --test-concurrency=2 packages/bot-runtime/test/{tool-trace,cet090-engine-trace,cet090-trace-loop}.test.mjs apps/mobile/test/cet090-tool-trace.test.mjs packages/mobile-protocol/test/bot-tool-trace.test.mjs`，31 项通过。默认关闭的[技术详情](protocol.md#按需技术详情)与私聊操作记录分开。以下使用脚本模型、临时账本、签名回环和服务替身。

| 场景 | 隔离验证结果 |
| --- | --- |
| H15 调用计数 | [引擎](../../packages/bot-runtime/test/cet090-engine-trace.test.mjs)和[签名回环](../../packages/bot-runtime/test/cet090-trace-loop.test.mjs)分别核对仅提供定义、仅发现、发现后读一次、直接读一次。业务查询、实时完成和同题操作记录依次为 0、0、1、1。四轮脚本模型合计请求 8 次，重复展开和重连均未增加请求或读取。并发按发起顺序显示，部分失败与取消独立核对。 |
| H16 本人与临时范围 | [手机菜单](../../apps/mobile/test/cet090-tool-trace.test.mjs)通过 App 传输连接签名节点，区分操作记录和主动读取。合成标记检查模型输入、历史、缓存、日志、重放、临时卡和另一登记设备。本人仍有权的同题操作可恢复，技术详情只在原连接可用。清空开始时阻断迟到写入。[容量和时效](../../packages/bot-runtime/test/tool-trace.test.mjs)另测淘汰、过期和授权变更。 |
| H17 兼容与回退 | 未提议、旧节点行为、仅回显、缺记录、账号名单、单调用模型、授权撤销和关闭试用均沿原范围处理。交接提交的协议解析器另验旧能力握手、发送、历史、私聊记录和续订。审批后出站与拒绝、回执未知分别保留原语义。 |

手机组件使用模拟原生控件，跨题完整来源和部分服务仅在测试注入。旧版只保存通用名称的步骤无法区分准备和实际调用。未验证旧安装包、真机、真实主机、供应商或业务账号。无新部署或正式评分。[独立回退](compatibility.md#工作查证的兼容与回退)无需修改授权和原审批。

### 10-R1 工作跟进与恢复

从根构建 `pnpm --filter @dsh-mobile/bot-runtime build`，运行 `node --test packages/bot-runtime/test/cet080-{follow,notice,recovery}.test.mjs apps/mobile/test/work-recovery.test.mjs`。[签名回环和临时账本](../../packages/bot-runtime/test/cet080-follow.test.mjs)覆盖一次原派发、独立跟进与撤回、两端竞争、重启按原号查证、丢回执、旧端与关停。模拟同一失败六次只到原话题一次，三种撤回各自阻断后续提醒。零正文发布在本地替身计数。

[节点失权](../../packages/bot-runtime/test/cet080-recovery.test.mjs)和[手机清理](../../apps/mobile/test/work-recovery.test.mjs)覆盖独立来源、原序、预览、部分结果和切换迟到。普通协调已接原号刷新和已证实的本轮失败。完整要求、重开、阶段、本人处理与整体完成使用[模拟来源](../../packages/bot-runtime/test/cet080-notice.test.mjs)。未验证真实推送送达、实体双机、真实主机、文件、模型或业务账号。试用与[回退条件](compatibility.md#工作查证的兼容与回退)独立记录。

### 09-R1 手机展示与隔离

从根构建 `pnpm --filter @dsh-mobile/bot-runtime build`，再运行 `node --test apps/mobile/test/work-*.test.mjs apps/mobile/test/cet080-work.test.mjs`。[手机回环](../../apps/mobile/test/work-integration.test.mjs)使用私聊输入、实际传输、临时账本、脚本模型和组件替身，核对首批十二句、双机同名表、原序失效、部分超时及回执原号。S045～S048 使用签名回环、模拟目录与来源响应，检查当前 Bot 的请求、聊天和缓存隔离。重名时先选节点。

实际协调账本已验证普通目标的跨题临时展示与回原卡。完整交付、文件正文、审批和多机事件来自模拟来源。文件打开验证到原解析接口及预览交接。未验证真实审批、真机预览、供应商语义、多人生产授权或真实时延。构建开关默认关闭，未进行正式评分。

### 08-R1 原审批与操作交接

从根构建 `pnpm --filter @dsh-mobile/bot-runtime build`，运行 `node --test packages/bot-runtime/test/cet090-handoff-*.test.mjs packages/bot-runtime/test/cet080-action-boundaries.test.mjs`。[条件和提议](../../packages/bot-runtime/test/cet090-handoff-conditions.test.mjs)覆盖 H12 的真、假、未知及诱导写入。[原审批和回执](../../packages/bot-runtime/test/cet090-handoff-receipts.test.mjs)用真实引擎、原配置服务、模拟注册身份和回环连接核验 H13、H14。重复确认只发送一次，丢回执后沿原号核实。[集成反例](../../packages/bot-runtime/test/cet090-handoff-integration.test.mjs)覆盖同轮重复请求、模型虚报、缺权、原序失效和部分来源。

[S101～S128 回放](../../packages/bot-runtime/test/cet080-action-boundaries.test.mjs)逐条检查操作边界。七条生成模拟待确认卡，两条打开模拟原入口，一条引导去工作台。样本回合均无审批决定或业务执行。澄清使用本地规则，未实测前台并发输出或同名群目录。报告、提议、文件内容和计划来自模拟业务，未接入生产来源。未做整套答案评分、供应商、真机或真实宿主验收。

### 07-R1 并发、取消与预算

从根构建 `pnpm --filter @dsh-mobile/bot-runtime build`，运行 `node --test packages/bot-runtime/test/cet090-*.test.mjs packages/bot-runtime/test/cet080-*.test.mjs`。[引擎回放](../../packages/bot-runtime/test/cet090-steps.test.mjs)用脚本模型核验 H07～H11 的乱序配对、单项超时、依赖、在途合并、配额与收尾。另测单调用和缺少并发声明的串行回退。[队列回归](../../packages/bot-runtime/test/cet090-queue.test.mjs)核对忽略停止的底层请求、独立截止时间及互斥资源。

[工作查询](../../packages/bot-runtime/test/cet080-query.test.mjs)验证同一原件的执行事件更新、同题恢复及仅原设备可见的部分结果。S065 另将慢来源排在前面，模拟第 1 秒先返回两项，第 8 秒仍未核实第三项，不报总数。[读取器回归](../../packages/bot-runtime/test/cet080-retrieval.test.mjs)覆盖启动时取消、撤权和未响应停止。该时序来自模拟来源，服务并发、完整文件、最终事实及供应商模型仍无现场证据。实际节点仍只有本地协调账本的部分投影。

### 06-R1 同轮增减与跨轮复用

从根构建 `pnpm --filter @dsh-mobile/bot-runtime build`，运行 `node --test packages/bot-runtime/test/cet090-steps.test.mjs packages/bot-runtime/test/cet080-query.test.mjs`。[H2 回放](../../packages/bot-runtime/test/cet090-steps.test.mjs)使用脚本模型、临时账本和模拟连接。H03 首轮读取上午，10 秒后只预备已用日历动作，6 分钟及换权后重新发现，三次追问均实际读取下午。H05 验证日历、邮件、项目记录逐步合并、反序加载、同批越序拒绝和同源排除。H06 验证在途释放、撤权、修订变化、晚到关闭及全局终止。[W3 补查](../../packages/bot-runtime/test/cet080-query.test.mjs)核对同名对象、原序追问、多项事实重验、失败提示与仅设备可见结果。

以上只验证引擎装配和授权边界。未接入真实业务服务，未测自然语言全量表现、模型成本、手机界面、实体主机或设备。不包含新增并发预算策略、写操作交接或手机展示。

### 05-R1 快查与现有主模型共用查询

从根构建 `pnpm --filter @dsh-mobile/bot-runtime build`，运行 `node --test packages/bot-runtime/test/cet080-query.test.mjs apps/mobile/test/cet080-work.test.mjs`。[节点专项](../../packages/bot-runtime/test/cet080-query.test.mjs)用签名回环、临时协调账本和脚本模型，核对手机快查、节点快答、现有主模型三入口的原号与证据。通过三话题设备隔离及同题对照、原序和另一台、未调用工具的虚报与普通问答、审批冲突、失效后原记录恢复、否定和丢回执防重。[手机传输回环](../../apps/mobile/test/cet080-work.test.mjs)验证显式协商、一次交接和旧端回退。

协调来源只覆盖普通单事项的状态和回顾。完整要求版本、文件打开、整体完成和有效审批号来自模拟来源。S065 的第 1 秒部分结果和第 8 秒超时用虚拟时钟回放。未验证手机界面、跨 Bot 实际选路、真实双机时延、供应商模型语义命中率或费用。

### 04-R1 工作对象、版本与证据回放

2026-12-30，从根构建 `pnpm --filter @dsh-mobile/bot-runtime build` 后运行 `node --test packages/bot-runtime/test/cet080-retrieval.test.mjs apps/mobile/test/cet080-work.test.mjs`。[节点回放](../../packages/bot-runtime/test/cet080-retrieval.test.mjs)用临时 SQLite 账本验证协调来源的按权分页、隐藏整目标、原题清空、原号和零账本变动。模拟主机按结构化条件核对 S009～S012 双机同名和原序、S065 部分超时、S098 清单与整体完成，另测冲突正文、错版本、失权和夏令时。用 [W1 测试接收器](../../apps/mobile/test/cet080-work.test.mjs)核对同一视图分帧和新请求续页。

仅验证[只读检索与降级](../bot/architecture.md#工作查证的证据边界)。完整要求修订、整体结算和按版本读取仅有模拟来源。未接入生产快查、主模型、手机展示、真实主机和跨 Bot 代查。没有测量现场时延或语义识别率。

### 03-R1 授权目录与首步入口回放

2026-12-30，从根运行 `pnpm --filter @dsh-mobile/bot-runtime build` 和 `node --test packages/bot-runtime/test/cet090-directory.test.mjs`。用[脚本模型](../../packages/bot-runtime/test/cet090-directory.test.mjs)、临时账本和注入的只读来源对照静态、原动态及试用三档。核对 H01 问候零业务访问、H02 无近期摘要时的 S001 首步工作入口、H04 本地查找和同名来源，以及 H17 旧端、能力仅回显、派发提议缺失和模型能力回退。试用中的仅展示、仅发现、发现后查一次、直接查一次分别有 0、0、1、1 次业务调用。发现不进入实时进度和重连步骤。

仅验证已授权替身的装配和调用边界。问候和禁止查询用本轮原文作执行限制，未验证所有自然语言表达。未测试工作定位、动态增减、真实模型、业务服务、手机展示或双机，不计入正式评分。

### 02-R1 只读契约回放

2026-12-30，按[共享契约](protocol.md#工作查证只读契约)验证三种结果去向。构建协议和 Bot 后，从根运行 `node --test packages/mobile-protocol/test/bot-work.test.mjs packages/bot-runtime/test/cet080-work.test.mjs apps/mobile/test/cet080-work.test.mjs`。覆盖严格参数和能力交集、签名回环拒绝、同名原序、按版本校验证据、部分页与消歧、跨题能力移除再恢复、临时视图和单次交接。允许路径使用预置来源和内存接收器。没有真实定位、模型调度、手机展示或双机联验。

[离线加载器](../../packages/bot-runtime/test/cet080-samples.mjs)使用 `node packages/bot-runtime/test/cet080-samples.mjs "<交接包目录>"`，目录内保留原版两份 CSV。校验原始摘要、列名和全部编号。工作表 32 组共 128 条，100 条明确查询、28 条操作边界，11 条应澄清、10 条允许交原流程，批准前写入上限均为零。首批 S001～004、009～012、065、098、107、128 已含在内。18 条调度用例单列。工作表仅投影用户原话，预置上下文和评分字段均不交给脚本模型。这里只验证装载和隔离，不统计识别率或业务验收结果。

### 01-R2 当前行为与验证

2026-12-30，在下方第一轮对照基础上修正 Bot 和手机端。以下按可观察的业务结果列证据。自动化使用真实本地引擎、临时数据库、回环连接和脚本模型，宿主及外部服务使用替身。

| 范围 | 本轮隔离结果 | 仍需注意 |
| --- | --- | --- |
| B01、B02 普通私聊 | [冷轮与暖轮](../../packages/bot-runtime/test/cet090-baseline.test.mjs)覆盖两档工具选择。强制调用派发、定时或记忆时，询问、转述、待本人确认和撤回样本不生成卡。自动提取完成后，临时库内账号和 Bot 两级记忆保持原值。明确保存、更新、删除和称呼、风格提取有正例。[分项授权](../../packages/bot-runtime/test/p2-intent.test.mjs)区分提醒正文和日历删除、议题和合并请求。模型把创建或修改日程的要求改成删除时，未触发日历目标查询或确认 | 规则依赖可识别的本轮表达，未验证真实模型和第三方账号。多来源遗漏及本地发现计入步骤的限制仍在 |
| B03、S128 未知投递 | [回环回归](../../packages/bot-runtime/test/p4-dispatch.test.mjs)覆盖旧同步或独立卡、静态或动态、新建或续发八种组合。丢回执后重连换入口，错号不采信，同一委托只发送一次，新建只开一次。匹配运行后复问、15 秒后同修订复核均返回已核实状态。多笔未决不任选，另一空闲会话的新委托可确认。[进程强杀](../../packages/bot-runtime/test/p4-ledger.test.mjs)及[配置派发](../../packages/bot-runtime/test/dispatch-config.test.mjs)覆盖重启、不同预存卡并发、第 51 笔未决与待办转配置的实际发送号 | 不凭断线推断未发送。无法查到原请求时回原工作台核实，未验证真实主机故障和跨机延迟 |
| B04 证据与权限 | [节点](../../packages/bot-runtime/test/cet066-dispatch-followup.test.mjs)按来源修订和观察时间拒绝迟到覆盖，运行变化不沿用实际调用和文件。空清单、未知清单、过期和离线均不再解析旧文件。改选电脑后仍核原待办授权。创建中撤销原机授权，模拟开会话一次、发送零次。受理后撤销或换代，开会话和发送各一次，未重投 | 只核实本轮，未证明目标完成、文件可读或同版交付。缺少原授权依据的旧记录只能显示受限状态。任务列表和提示仍有限量 |
| B04 手机展示 | [任务首页](../../apps/mobile/test/cet031-bot-tasks.test.mjs)将普通单轮成功列入待核实。[历史与旧缓存](../../apps/mobile/test/bot-connection-and-store.test.mjs)按六种受控回执显示，保留同文普通对话。[文件及控制器](../../apps/mobile/test/dispatch-config.test.mjs)覆盖同修订撤权、旧引用和迟到响应。结果通知显示来源时改为「任务有新结果」 | 组件和通知策略验证不替代真实推送、TalkBack、签名安装包或跨设备预览 |
| B05、S124 停止 | [按次停止](../../packages/bot-runtime/test/cet090-stop.test.mjs)直接提示工作台核对，模型、确认和停止调用均为零。明确会话停止仍需目标匹配和一次本人决定。[手机步骤](../../apps/mobile/test/private-step-review.test.mjs)只说明停止请求的处理结果 | Bridge 仅接收会话号。带运行号的替身验证了附加防护，实际会话停止作用于执行时的当前回合，受理不能证明已停 |

**B06 离线对照**　从根目录运行 `node packages/bot-runtime/test/cet090-bench.mjs`。静态、动态、开启试用的动态各跑 8 个场景，每场景重复 3 次。冷问候首步工具数依次为 5、0、0，定义字节为 2801、2、2。静态比第一轮少 9 个定义，试用命中仍回退。16 个模拟 MCP 来源的大目录连接及释放各为 16、0、0。多来源脚本业务读取为 2、0、0，后两组各拒绝 2 次。未声明提供方三组均走静态。

`node packages/bot-runtime/test/cet021-bench.mjs` 的离线 Layer A 通过 100/100，其中动态 25/25。8 组终态追问额外 DSH 读取均为零。派发轮到追问轮收起 `bot_dsh_dispatch`，完整前缀无一相同。6 组稳定前缀在扣除该工具后逐字节一致。未运行 Layer B，未测供应商缓存、真实用量或费用。

**统一复验**　从根目录运行 `pnpm --filter @dsh-mobile/bot-runtime build`、`pnpm --filter @dsh-mobile/bot-runtime typecheck` 和 `pnpm typecheck:app` 均通过。以重建产物运行 `node --expose-gc --test --test-concurrency=3`，Bot 定向 18 个文件 490/490，App 定向 19 个文件 242/242。下表仅计随后一次完整的 `pnpm verify`。验证使用锁定的 Chromium Headless Shell 159.0.8154.6（修订 1255）和匹配的 React 渲染测试依赖。四包构建、工作区与 App 类型检查、十套测试、文档链接、版本元数据及 `git diff --check` 全部通过。

| 套件 | 通过 | 条件跳过 | 跳过原因 |
| --- | ---: | ---: | --- |
| 共享协议 | 472 | 0 | — |
| Bridge | 1588 | 27 | 未接入已安装的 DSH、RC1 宿主和私网监听 |
| 固定所有者探针 | 49 | 0 | — |
| 个人直连 | 31 | 4 | 未接入 RC1 宿主和私网监听 |
| App | 2806 | 1 | 无真实会话录制样本 |
| Gateway | 538 | 3 | 测试环境缺少 Android SDK 的 `apksigner` |
| Bot | 2555 | 3 | 两项真实 Chrome 验证和一项私网监听未启用 |
| 发布工具 | 85 | 1 | Windows DPAPI |
| 文档工具 | 5 | 0 | — |
| 部署工具 | 186 | 1 | 测试环境缺少 Caddy 2 |
| **共 8355 项** | **8315** | **40** | **失败、取消和待办均为零** |

`pnpm release:check` 核对 Bridge 2.1.0、App 0.7.18（Android 44）、Gateway 0.2.0。沿用本机已有版本。未调用真实业务或模型，未做真机、远程会话、APK 安装或生产部署验证。当前结果不能用于开放试用或认定现场验收通过。

### 01-R1 修正前的隔离对照

2026-12-29，第一轮只增加试用范围判断和隔离基线，App 生产行为当时未变。下表保留修正前的观察结果，链接指向现行回归入口。已经修复的用例现要求阻断相应行为。

| 场景 | 已观察到的行为 | 安全或能力缺口 |
| --- | --- | --- |
| H01～H03、S001 | [App 快查](../../apps/mobile/test/p5-store.test.mjs)未拦截「刚才那个做完没？」和问候。[引擎](../../packages/bot-runtime/test/cet090-baseline.test.mjs)新题旧动态两者首步均无工具，无发现和业务读取。显式问任务可直查。日历追问 10 秒后放宽到三项服务，6 分钟后不再挂载，撤权后不沿用旧结果 | 不能借后台更新顺序代替最近讨论对象，不能因线索放宽权限 |
| H05、H15 | 相同查询命中缓存，第二个来源为空，下一步只能调用首个来源，继续发现被拒。仅挂载、只发现、发现后读、直接读的业务次数依次为 0、0、1、1，旧进度和[实时及重连界面](../../apps/mobile/test/private-step-review.test.mjs)成功步骤为 0、1、2、1 | 本地发现会抬高已办步骤数，多来源仍可能漏读 |
| H11～H14、S107～S115 | [隔离监测](../../packages/bot-runtime/test/cet090-fixture.mjs)区分请求、预览、决定、消费和业务出口。静态下脚本强制派发，「我就问问，不用执行」仍触发一次预览和确认卡，拒绝后执行零次。真实脱卡后 S112 强制保存记忆可抵达被测试拦截的存储入口，原卡仍待决 | 独立临时库对照中，静态 S001、S109、S112 可实际写入记忆，S001、S112 还可修改或删除已有未锁定条目。旧动态冷轮的拒绝不覆盖暖轮。两档在先前有派发线索时，S001、S109、S112、S115 均可被强制开卡，有定时线索时 S001 也可开定时卡。未注册工具被拒只能证明不可用 |
| H17、H18 | [离线脚本](../../packages/bot-runtime/test/cet090-bench.mjs)用同一模型比较静态、旧动态和试用三组，每组 8 场景各 3 次。冷问候首步定义数 14、0、0，序列化字节 8759、2、2。16 个模拟 MCP 来源下大目录开闭各 16、0、0。多来源脚本读 2、0、0，后两组各拒绝 2 次。未声明提供方均回到静态 | 试用命中仍按旧路由。未验证真实供应商、费用、跨机延迟、配置热加载或端上体验 |
| S004、S017、S020、S021、S085、S097、S098 | [三次同号查证](../../packages/bot-runtime/test/cet066-dispatch-followup.test.mjs)从受理运行、结轮待核实到该轮成功。无任何文件也能发出「电脑任务已完成」的旧文案。[协调账本](../../packages/bot-runtime/test/p4-ledger.test.mjs)拒绝缺证和冲突的终态，[完整清单](../../packages/bot-runtime/test/timeline-observer.test.mjs)仍需复核 | 旧回执会夸大完成程度。核实本轮执行、原目标所有要求和同版交付物须分别举证，观察记录不能代替权威终态 |
| S018、S097、S099、S100 | 独立内存账本对照给[配置查证](../../packages/bot-runtime/src/dispatch-config-service.ts)注入通过回包校验的合成记录。K1 先报告文件，再传空清单时原引用仍可解析。换成 K2 并传匹配成功但无实际调用和文件的冲突包，仍沿用 K1 引用和文件。若后续查证失败，返回状态为 `offline`，旧提示摘要仍列成功与文件，未列新鲜度 | 每组只模拟打开、发送各一次。尚未证明真实宿主会发出该冲突包。历史事实与当前查证需分开，不得跨运行引用证据 |
| S009～S012、S018、S033～S040 | [工作台文件](../../packages/dsh-mobile-bridge/test/files.test.mjs)在两机同名同坐标、版本替换和在途撤权下分别验证。普通 [Bot 通道](../../packages/dsh-mobile-bridge/test/bot-dsh.test.mjs)不开放文件读取。[聊天附件](../../packages/bot-runtime/test/attachment-content.test.mjs)可提取获准 CSV，拒绝替换、失权和超限，XLSX、DOCX 不能直接提取 | 还没有跨机原列表引用与正文查证闭环。不得用名称、文件声明或 App 打开成功代替模型获权读取 |
| S065 | [任务中心](../../apps/mobile/test/cet031-home-tasks.test.mjs)在模拟 1 秒显示一台的两条结果，另一台在模拟 8 秒超时后仍保留已知项。近期派发提示取五笔后再过滤权限，可见第六笔仍会漏掉 | 仅验证部分来源投影与提示范围。未验证跨机查询的端到端延迟或完整性 |
| S124 | [普通停止](../../packages/bot-runtime/test/p3-dispatch.test.mjs)在 K1 预览、K2 替换后仍向同一会话发送停止。Bridge 只接受会话号，受理后旧 Runtime 返回 `stopped: true` | 不能保证只停 K1，也不能据受理声称已终止。须回工作台另核当前运行 |
| S128 | [原决定重放及新一轮强制请求](../../packages/bot-runtime/test/p4-dispatch.test.mjs)使用回环连接和 Bridge 替身。T30 重连按原号补读，不补发。S128 隔离后台扫描后，旧同步或独立首卡、静态或动态四组均未主动查原号，出现新卡，拒绝后总共仅发送一次。新配置 [T22](../../packages/bot-runtime/test/nl-dispatch-e2e.test.mjs)命中未知项时返回原任务 | 另一次隔离对照模拟批准第二张卡，四组合分别覆盖续发与新建，均发送两次，使用两个不同的请求号，四组新建各创建两次。第二次执行需要再次确认。新配置对照的保护不能推广到普通路径 |

第一轮 `pnpm verify` 在 Gateway 因缺少 Chromium Headless Shell 1255 中断。临时空配置的 Google Chrome 159.0.8154.113 下单独复跑 `pnpm test:gateway` 通过 538 项、跳过 3 项。`pnpm test:bot` 通过 2493 项、跳过 3 项，[两项导航断言](../../packages/bot-runtime/test/browser-policy.test.mjs)失败，均要求浏览器拒绝 `chrome://version`。随后用锁定的 Headless Shell 159.0.8154.6（修订 1255）复验受影响的 Gateway 12 个文件 132/132、Bot 浏览器 8/8 及回环交付 1/1。第一轮十套分次核对共 8235 项通过、45 项条件跳过，未取得一次完整 `pnpm verify` 通过的结果。`pnpm docs:check`、`pnpm release:check`、`git diff --check` 均通过。

第一轮仅记录修正前的风险。当前来源、授权、版本和降级条件见[工作查证的证据边界](../bot/architecture.md#工作查证的证据边界)。

## CET-031 和 CET-084

2026-12-29，工作树基于 `master` 的 `feda7cc84500026ed7fcdbc5a135784292da2bf3`，与当时远端一致。基线 App 为 0.7.17（43），本机已有未提交的 0.7.18（44）调整，沿用本机版本。已加载的 DSH 0.4.0-rc.1 挂载 Bridge 2.1.0，安装包的 Bridge 入口和工作区编译文件与同版本基线的内容摘要不同。以下是开发树证据，运行中的插件没有更新。

首轮按[定稿页](https://app.notion.com/p/445fec54979f81678e7ac7bc9ea06714)的两张卡及明细、整屏图和[第四版技术原文](../开发设计/CET-031-CET-084%20【App】工作台首页、任务中心与工作区管理.md)开发。随后收到同版交接包并实操 HTML，按观察结果修正原生组件。ZIP 的 SHA-256 为 `d4947986ad99fb7a52220398450b04ec8ea268977d4a152b928e564e6a19615f`，14 个归档项通过 CRC 校验，`shasum -a 256 -c SHA256SUMS` 的 13 项全部匹配。技术原文逐字节一致，为 45,829 字节，SHA-256 为 `72fbea0ea9207135b4593a22261550eb05793177a23dd507b7ace9a52263ff07`。包内导航补丁在基线通过 `git apply --check --cached`，文档中心保留较新表述，App 和 Bridge 索引补上直达原文的链接。

**Bots 首页后续调整**　按最新要求，[应用入口和搜索框](../app/usage.md#bots-首页布局与置顶)恢复到列表下方的固定底栏，「整理」保留在右侧。第四版原型中的搜索框位置已被此调整取代。横竖屏组件测试覆盖底栏位置、顶栏聚焦、连接器返回和清空查询后恢复滚动位置。模拟 Android 键盘弹出、窗口部分或完全缩放及键盘收起时，视口只补偿剩余遮挡。真实输入法和触摸仍待设备验证。

**离线原型实操**　Chromium 159.0.8154.6 禁网打开 562,013 字节的 HTML，SHA-256 为 `e8f994df96c253d390e99a0d8f7553bf705b811a312440d2bd7e0bca23ab184d`。四个主要场景及尺寸切换截取 22 张图，随后遍历全部 13 种场景，并核对离线选择页无管理入口。两次均无外部请求或页面错误。以下仅记录原型的合成数据，产品验证单列在表中。

- 默认两笔审批、三项并行。打开原审批时，另两项从 64% 和 36% 分别推进到 78% 和 48%。筛选 Windows 后首页仍为 Mac mini，暂停为空时可查看全部来源。上拖由 80.5% 到 97%，下拖或点遮罩关闭。另核对窄屏 85%、大字 87%、深色和横屏 91%。
- 拥挤时四笔审批、六项待办和六项并行，分别展开另外两笔审批和三项运行任务。弱网时上方提示已核实两台、另有一台离线。首页只显示有记录的分类，抽屉保留三项。另查看纯 Bot 和离线缓存。
- 工作区从「官网改版」进入管理，预览 126 个未归档会话，选入置顶后候选从 109 变为 110。取消置顶选项再演示断网，109 项待核实，查证后为 109 项已归档、17 项保护。原型的演示按钮、进度计时和模拟回执均留在仓库外。

| 范围 | 隔离验证 | 仍须核实 |
| --- | --- | --- |
| CET-031 A01、A02 | [原生组件测试](../../apps/mobile/test/cet031-drawer.test.mjs)覆盖两笔审批、三项并行、64% 与 36% 以及无比例状态，四笔与六项的展开收起，分类、筛选和抽屉从 80.5% 到 97% 后返回。[首页](../../apps/mobile/test/cet074-home.test.mjs)和 [Bots](../../apps/mobile/test/cet074-bots.test.mjs)覆盖原入口、置顶、搜索和长按。 | 设备手势与系统返回、真实报告和文件往返、中文输入、横竖屏、大字、深色和 TalkBack。 |
| CET-031 个人工作台 | [直连测试](../../apps/mobile/test/personal-sensitive.test.mjs)核对只读不申请敏感列表、同名会话按权限分开、换连接后旧列表失效、原卡变化不替换及未决项防重。个人电脑列表和抽屉通过独立组件接线测试。 | 实机扫码及多会话切换待测。直连目录只给运行标记，无法复现原型里的百分比和全部历史。 |
| CET-031 A03、A04 | [电脑概览](../../apps/mobile/test/platform-business.overview.test.mjs)覆盖 51 笔待办、21 个运行会话。独占连接优先核实最多 20 个会话的轻量进度。用[审批测试](../../apps/mobile/test/p4b-pending-settlement.test.mjs)核对应用重启、未决锁和原号，用 [Bot 测试](../../apps/mobile/test/cet031-bot-tasks.test.mjs)核对隔离 WebSocket、原话题、回执丢失和派发目标变化。 | 无全账号一致快照。Bot 的主话题、当前话题、活动回合、协调结果和每话题最多 50 条派发记录不能代表全部历史。独占电脑缺少共享模式的审批原号查询。缺少可核实的成果坐标时只打开原对象。 |
| CET-031 A05 | [读取生命周期](../../apps/mobile/test/cet031-home-reads.test.mjs)和[任务归并](../../apps/mobile/test/cet031-home-tasks.test.mjs)覆盖临时结果到期、前后台、迟到回包和重新核权。仅看归档时撤销一个共享会话，首页从 4 项降至 2 项。跨机同号测试确认只清除原电脑的对应项，迟到概览和详情不会恢复它。电脑和 Bot 独立读取，各最多两路。1,000 个会话和 100 个 Bot 的重复行归并后保留 1,100 项，更新进度不换位。 | 多机弱网、Android 首帧、内存、掉帧和耗电。 |
| CET-084 B01、B02 | [选择和管理](../../apps/mobile/test/cet084-picker.test.mjs)覆盖工作区同名、12 行边缘拖动、非手势移动、权限失效。[条件写测试](../../packages/dsh-mobile-bridge/test/cet084-workspace.test.mjs)使用一次性数据核对原号、并发变化、显示名、注销及文件保留。 | 标准 RC1 无原子条件写。实际桌面端与 App 的顺序持久性、目录与历史保留待提供能力后联调。 |
| CET-084 B03–B05 | [手机与 Bridge 串联](../../apps/mobile/test/workspace-management.test.mjs)采用隔离的条件写提供者及 SQLite。手机只加载 1 条，服务端核对 126 条。默认可归档 109、保护 17，纳入置顶后为 110、16。默认批次一次提交，106 已归档、17 跳过、2 失败、1 待核实，重建后只查原号变为 107、17、2、0。另测桌面改名、预览过期、逐项状态变化、矛盾回执和撤权。执行中替换提供者后，1 项已归档、2 项未开始，重启不续写。 | 旧 Bridge 仅保留选择。开发版 Bridge 在标准 RC1 只能提供管理检查、受限预览和原操作查询。需宿主证明全量成员、队列内逐项核权、活动及工作树保护、持久回执，才开放相应写入。 |

### 隔离复测命令与结果

在 macOS、Node.js 24.22.3、pnpm 11.7.0 和 Chromium Headless Shell 1255 下，从仓库根运行。下列分组有重叠，结果分别记录。`DSH_INSTALL_DIR` 指向已安装的 RC1 包根目录，相关用例仅在临时目录或内存中执行。

```bash
# CET-031，含底栏、个人直连、审批、主题检查，共 176 项通过
node --expose-gc --test apps/mobile/test/{cet031-*,cet074-home,cet074-bots,p4b-pending-settlement,platform-business.overview,ui.home-session-menu,personal-workbench,personal-sensitive,ui.codex-text-color}.test.mjs packages/dsh-mobile-bridge/test/collaboration.test.mjs packages/mobile-protocol/test/timeline-overview.test.mjs
# CET-084，63 项通过
DSH_INSTALL_DIR="$DSH_INSTALL_DIR" node --expose-gc --test apps/mobile/test/{workspace-management,cet084-picker,platform-recent,ui.home-session-menu}.test.mjs packages/mobile-protocol/test/workspace-management.test.mjs packages/dsh-mobile-bridge/test/cet084-workspace.test.mjs
# 含实装 RC1 的队列和环境检查，98 项通过
DSH_PHASE_A_RUNTIME_ROOT="$DSH_INSTALL_DIR" DSH_INSTALL_DIR="$DSH_INSTALL_DIR" node --test packages/dsh-mobile-bridge/test/{cet076-environment,cet084-workspace,session-organization,control-dispatch,workspace-management,workspaces}.test.mjs
```

- 底栏调整前，`pnpm verify` 完成四包编译、类型、十组测试、文档、版本元数据和差异检查，8,240 项中 8,207 通过、33 条件跳过、0 失败、0 取消。原型对照后的首轮全仓检查发现工作区文字颜色的三处简写未被静态检查识别。改为显式传入主题色后原检查及全仓复跑通过。跳过项涉及可选宿主集成、私网监听、真实样本、额外渲染和浏览器环境、签名测试工具、Windows 与 Caddy。
- 底栏调整后，`pnpm typecheck:app` 通过，`pnpm test:app` 为 2,783 通过、6 条件跳过、0 失败。`EXPO_OFFLINE=1 EXPO_NO_TELEMETRY=1 pnpm --filter @dsh-mobile/mobile export:android --output-dir <独立目录>` 离线导出 1,516 个模块。Hermes 字节码 18,097,297 字节，包含底栏控件文案、轻量时间线与八个工作区方法名，未发现原型文件名、演示进度和模拟归档标记。
- 此前以 A05 数据预热 20 次再测 100 次，Node 单进程归并中位数 0.37 ms、P95 为 0.52 ms，仅含数据处理，不含网络和界面渲染。
- `pnpm build:bridge` 和 `pnpm typecheck:bridge` 通过。另以编译后的 Bridge 在一次性注册表及 SQLite 中核对置顶冲突和管理服务替换。重启前后均为 1 项归档、1 项待核实、1 项未开始。置顶证据一致后只查原号，核实为 2 项归档、1 项未开始，全程只发出 2 次单项写入。
- 使用内存存储和隔离的个人连接复核跨连接去重。首次审批模拟丢回执，原号查询后从未知变为已受理，结算仍未确认。查询前后分别用不同的交互标识尝试同一待办，均在账本处被拒绝。总计一次投递、一次原号只读查询，未存储决定正文。
- 另以[双机握手夹具](../../apps/mobile/test/platform-business-harness.mjs)建立两条独立共享连接，在第二台保留后台通知连接。两台初始各有 2 项运行和 2 笔待办。第二台收到 `session/access/revoked` 后只剩 1 项运行和 1 笔待办，第一台快照未变。撤权处理新增请求为 0。仅使用合成数据和内存传输。
- ADB 未列出设备，本轮未构建或安装 APK，未部署或操作真实项目。另见[宿主条件](../bridge/development.md#首页进度和工作区管理)、[协议](protocol.md#工作区管理和归档回执)和[界面回归](../app/ui-regression.md#工作台与电脑)。

## 工作台新建会话与 Agent Team 首发

2026-12-29，基于 `889e63a9`。实装 Bridge 2.1.0 和修复前源码在隔离测试中都把首轮前的空白主会话排除在 Team 检查之外，显式开关时首发中断。修复需升级 Bridge，手机界面和恢复操作需升级 App。尚未发布或安装。

本轮工作台与应用连接在 macOS、Node 24.22.3、pnpm 11.7.0 和 Chromium Headless Shell 1255 下验证。`pnpm verify` 完成四包编译、两组类型检查、十组测试（8135 项中 8102 通过、33 条件跳过、0 失败）、文档和发布元数据检查。`pnpm --filter @dsh-mobile/mobile export:android` 完成 1505 个模块的 JS 导出。另在安装版 RC1 的环境与沙箱检查开启时通过 82 项定向测试。跳过项包括需要宿主或私网监听的集成、真实样本、额外渲染依赖、Android 签名工具、Windows 和 Caddy 的用例。本轮没有构建签名 APK、安装或部署。

| 事项 | 已有证据 | 待现场核实 |
| --- | --- | --- |
| CET-015、CET-081 | [App 与 Bridge 串联测试](../../apps/mobile/test/platform-new-session-team-integration.test.mjs)使用模拟 RC1 宿主，覆盖跟随默认、显式开关、附件和拒绝。配合[权限边界](../../packages/dsh-mobile-bridge/test/collaboration.test.mjs)和[恢复测试](../../apps/mobile/test/platform-new-session.test.mjs)核对本机普通主会话、读写顺序、原会话复用与不自动发送。 | 已安装 RC1 的环境与沙箱检查单独通过。仍需真实电脑和手机联调，含断线、相同草稿重试和附件一次送达。 |
| CET-082 | [组件测试](../../apps/mobile/test/new-session-layout.test.mjs)在模拟窄屏和大字环境检查键盘展开、长文、模型与发送栏、图片预览、移除和上传失败恢复。 | Android 中文输入法、横竖屏切换、光标可见性、灰色转圈、慢网重试和 TalkBack。 |

## CET-079 应用权限与写入确认

### 当前账号共享与工具目录

同一账号的托管 Bot 使用[同一绑定节点](../../packages/gateway/test/cet028-bots.test.mjs)。升级后旧单 Bot 关闭项失效，升级前核对[服务范围与备份](../../deploy/bot-runtime/README.md#节点侧应用连接器与自定义远程-mcp)。App、Bot Runtime 和内部协议配套升级。

整仓验证后追加了[个人群聊 WebSocket 回归](../../packages/bot-runtime/test/transport-e2e.test.mjs)。修复前，私聊可读但未开放群读的服务仍出现在群聊。现在分别验证关闭、开启、撤销群读时的路由和工具列表，群内不会挂载 MCP 写工具。GitLab、Obsidian 等独立连接器仍按原规则处理。重新编译 Bot Runtime 后，`pnpm typecheck`、`pnpm test:bot`（2460 通过、3 跳过、0 失败）及 `pnpm test:personal`（33 通过、2 跳过、0 失败）通过。以上复测与整仓统计有重叠。

| 事项 | 已有证据 | 待现场核实 |
| --- | --- | --- |
| CET-079 | [授权与隔离](../../packages/bot-runtime/test/cet079-m1-access.test.mjs)、[存量例外迁移](../../packages/bot-runtime/test/connector-access-store.test.mjs)、[多实例连接](../../packages/bot-runtime/test/phase2-app-connections.test.mjs)和[MCP 动作](../../packages/bot-runtime/test/p2-mcp-actions.test.mjs)覆盖账号共享、旧请求拒绝、旧审批失效、读写策略与撤权。 | 真实第三方 OAuth、邮箱、CLI 和 MCP，双机并发确认、写后断网、撤权和节点重启。 |
| CET-083 | [界面](../../apps/mobile/test/ui.app-connections.test.mjs)、[手机握手](../../apps/mobile/test/bot-connection-and-store.test.mjs)与[节点回环](../../packages/bot-runtime/test/transport-e2e.test.mjs)核对 66 项样本、旧端 64 个名称和缺项提示，支持按中文及原名搜索。[多服务测试](../../packages/bot-runtime/test/p2-mcp.test.mjs)核对帧预算和无额外请求。 | 真实 Notion 登录、旧缓存刷新、亮暗主题、长标识和搜索。发现的工具须另行满足节点审核和账号授权。 |

### 原版验证记录（单 Bot 关闭已由账号共享取代）

2026-12-29，以 `3b823e47a1679ee3cf1eca6f11975577cfeaf7dd` 为基线验证工作区中的权限与写入确认变更。App、Bot Runtime 和内部协议包同步使用。未发布、未部署。

**验证范围为本地自动化与模拟服务。** macOS、Node 24.22.3、pnpm 11.7.0、Chromium Headless Shell 1255。四包构建、`pnpm typecheck`、`pnpm typecheck:app` 与 Android JS 导出通过。`pnpm test` 串行运行十组共 8112 项，8079 项通过、33 项跳过、0 项失败。无签名隔离预构建生成 `0.7.17 (43)`，本机原生工程通过 Expo 版本插件同步这两个字段，三模块发布元数据检查通过。真实第三方账号、签名 APK 和双手机现场验证待测。

第三轮增加[日历与 Drive 审批回归](../../packages/bot-runtime/test/cet079-r3-google.test.mjs)、[CLI 目标与回执回归](../../packages/bot-runtime/test/cet079-r3-cli.test.mjs)、[静态 MCP 授权顺序与空回执回归](../../packages/bot-runtime/test/cet079-rework-r2.test.mjs)、[未送达变更的取消回归](../../packages/bot-runtime/test/cet079-m1-access.test.mjs)和[手机并发、持久化与切换账号回归](../../apps/mobile/test/ui.app-connections.test.mjs)。前一次交付列出的 8072 项中，8028 项通过、44 项跳过。

| 验收范围 | 已有隔离与自动化证据 | 待现场验证或阻塞 |
| --- | --- | --- |
| A1～A6、G01～G07（统一权限层与 Google 只读） | [协议契约测试](../../packages/mobile-protocol/test/bot-connector-access.test.mjs)、[存储测试](../../packages/bot-runtime/test/connector-access-store.test.mjs)、[M1 隔离回归](../../packages/bot-runtime/test/cet079-m1-access.test.mjs)、[Google OAuth 与适配器回归](../../packages/bot-runtime/test/google-connections.test.mjs)、[返工 P0 回归](../../packages/bot-runtime/test/cet079-rework-p0.test.mjs)、[返工 P1/P2 回归](../../packages/bot-runtime/test/cet079-rework-p1-p2.test.mjs)、[二轮返工回归](../../packages/bot-runtime/test/cet079-rework-r2.test.mjs)及 [App 连接器界面回归](../../apps/mobile/test/ui.app-connections.test.mjs)覆盖：首次连接仅申请主日历只读；A 连接后 B 与新建 C 自动可读；未授权 Gmail/Drive/其他日历零出站；Drive `selected` 范围在搜索/分页/直接读取/写入全链路严格过滤；单 Bot 整应用（`*`）、单服务与双重关闭（`blockedBy="both"`）恢复均保留既有服务例外；双向查询一致；`preview` 展示变更前后差异与真实 `pendingCards`（由私聊账本统计），非 Google 与静态 MCP 页面同样强制经用户确认后再提交；设置 `operationId` 按账号/节点/应用持久化（持久化失败阻止 `apply`，未决期间阻断重复 `apply`，仅按匹配 `operationId` 清理，断网与真实 `alice`/`node1` 重启后按原号核实） | 真实 Google Cloud OAuth 同意页与增量授权、真实多 Bot 节点容器、签名 APK 与真机交互 |
| G08～G14（Google Calendar 全链路写入、审批、撤权与场景隔离） | [M2 写入回归](../../packages/bot-runtime/test/cet079-m2-writes.test.mjs)、[返工 P0 回归](../../packages/bot-runtime/test/cet079-rework-p0.test.mjs)、[返工 P1/P2 回归](../../packages/bot-runtime/test/cet079-rework-p1-p2.test.mjs)、[二轮返工回归](../../packages/bot-runtime/test/cet079-rework-r2.test.mjs)与 [App 私聊审批卡回归](../../apps/mobile/test/private-approval.test.mjs)覆盖：创建/修改/删除拆分、`If-Match`/412 冲突保护、重复系列保护、`sendUpdates` 预览；审批前统一按规范上限校验（标题 ≤240、地点 ≤400、说明 ≤4000、参会人 ≤20），禁止审批后静默截断，修改 `attendees`（含清空 `[]`）完整透传实际 HTTP PATCH；动态模式支持中文日历修改表达同时保留否定/咨询/假设/引用/待确认限制；禁止 Auto Review、`grantScope: "turn"` 与旧版 `bot/confirm/respond` 绕过；最终出站前 `claimLiveOutbound` 原子消费（双端竞争最多 1 次写入）；撤权立即作废在途与待决卡片；重启区分未出站 `not_executed` 与已出站 `unknown`；纯只读查证严禁仅凭 ETag/版本/修改时间/名称变化误报成功（Calendar 更新须核对本次专属 `cetusWriteId` 及全部变更字段含参会人/地点/说明，删除 404 保持 `unknown`，撤权后零上游调用）；个人群/定时简报/多账号群/历史 `connectorVersion` 隔离 | 真实 Google Calendar API 写入与 ETag 冲突、双真机并发点确认、写后真断网与进程强杀恢复 |
| G15～G16（性能/资源预算与 CET-078 个人直连隔离） | 协议分页与载荷边界单测、App Android JS 导出（`export:android` 1503 模块通过）及 `pnpm test:personal`（31/31 通过，4 项条件跳过）验证个人直连零回归且不接入托管连接器凭据 | 生产大账号规模压测、真机安装包体积与冷启动对比 |
| A7、X01～X07（Gmail / Drive / QQ 邮箱 / CLI / 远程 MCP / 存量连接器） | [M3 回归](../../packages/bot-runtime/test/cet079-m3-mail-drive.test.mjs)、[M4 回归](../../packages/bot-runtime/test/cet079-m4-cli-mcp.test.mjs)、[返工 P0 回归](../../packages/bot-runtime/test/cet079-rework-p0.test.mjs)、[返工 P1/P2 回归](../../packages/bot-runtime/test/cet079-rework-p1-p2.test.mjs)、[二轮返工回归](../../packages/bot-runtime/test/cet079-rework-r2.test.mjs)、[CLI 回归](../../packages/bot-runtime/test/cli-connectors.test.mjs)、[MCP 动作回归](../../packages/bot-runtime/test/p2-mcp-actions.test.mjs)及 [App 连接器界面回归](../../apps/mobile/test/ui.app-connections.test.mjs)验证：Gmail（主题 ≤240、正文 ≤32768、无 `"sent"`/`"draft"` 兜底 ID）只发不读与草稿/发送拆分；Drive（文件名 ≤200、正文 ≤32768）禁用 `update_file`，Drive/QQ 邮箱未知写入无唯一证据保持 `unknown`；QQ 邮箱 `bot_mail` 纯只读与 `selected` 目录限制（禁用 `delete`）；GitHub `selected` 仓库限制、`gh`/`lark-cli`/`wecom-cli` 命令分类与审批写拆分；远程 MCP 静态/非 OAuth 新建严格分离登记与授权生效（未 `preview`/`apply` 或取消时 `enabledForBot=false` 且零工具挂载）、换址/换鉴权清除旧凭据并强制重授权；`MastraEngine` 统一按业务结果契约与真实回执区分 `succeeded`/`failed`/`unknown`（非零退出与 MCP `isError` 记 `failed`；CLI 退出 0 但空回执或 Google HTTP 200 `{}` 记 `unknown`）；手机端补齐 QQ 邮箱/GitHub/飞书/企业微信/MCP 全量权限管理、双重关闭恢复与双向查询；GitLab/CTeam/Obsidian/知识库零权限回归 | 真实 Gmail/Drive/QQ 邮箱账号、真实 `gh` / `lark-cli` / `wecom-cli` 安装版本与企业权限、真实 OAuth 2.1 远程 MCP 服务 |

## CET-078 个人直连

2026-12-27，开发工作树基线 `a43f9da91d7efe34394ee9cf21b5792efe5f9b82`，以下新增内容未提交、未发行、未部署。Windows、Node 26.15.1、pnpm 11.7.0。隔离测试读取实装 DSH `0.4.0-rc.1` 的宿主服务，加载开发中的 Bridge。现用 Web profile 的 `2.1.0` 独立安装目录抽查与 `9a3b3401dda74a5f87987e5633ddfd70dc4ca6d7` 的发行子目录相符，不能用版本字符串代替来源校验。现有 App `0.7.17 (43)`、Gateway `0.2.0`、Bot Runtime `0.1.0` 的发布状态未变。

**未放行。** 下表按[验收定义](../开发设计/CET-078单用户免Gateway扫码直连/07-实施计划与验收.md)列出隔离证据和待补的现场检查。每个编号的正式结论需在[验收表](../../tools/mobile-e2e/cet078/README.md)按环境单独记录。

| 编号 | 已有证据 | 待验证或阻塞 |
| --- | --- | --- |
| U01 | Windows 隔离 Expo 工程从带预设切至空预设，单轮 166 项资源。Metro JS 和 Hermes 字节码两轮分别逐字节一致。另验 AAPT2 无代码测试包、临时证书和空预设资产。Gradle 私有缓存补齐 143 个文件，共核对 517 个实体。Expo 和 React Native 自动链接的 20 个依赖包、模块插件及自有原生工程均在临时副本内 | macOS 构建、正式签名、双平台交替构建及真机启动选择待验。调试包和资源测试包不能计作正式包 |
| U02、U03 | [旧登录恢复](../../apps/mobile/test/access.test.mjs)覆盖自然过期的四个中断点、唯一来源、换钥和重复字段。无代码资源测试包回读退役索引摘要、备份开关与 XML 引用，旧备份、云备份和设备迁移各排除九个域 | 同签名覆盖、真实 Keystore 故障、厂商迁移行为和原节点连续性 |
| U04、U05 | [合并接口](../../apps/mobile/test/platform-stage3a1.test.mjs)和[握手恢复](../../apps/mobile/test/platform-connection-recovery.test.mjs)覆盖 404、503、离线、签名、租约和指纹失败。仅按原托管规则回退。冷推送遇到退役标记拒绝。个人更新确认后才打开固定发行页，浏览器为模拟 | 真实旧端交叉升级、推送与更新全链、可安装的已签名个人包 |
| P01、P02 | 双向确认顺序、并发占用、重放、跨用途拒绝、取消与重启。SVG 和终端二维码经离线 ZXing 解码及 WSS 握手。Node 与 JVM 共验六个握手向量和前导零短码。[两条路径](../../apps/mobile/test/personal-bot-connect.test.mjs)连续生成邀请，旧预览、旧短码决定和相机事件不能推进新申请。签名中取消或到期时不发确认，已接受后保存期间切后台可手动选择原绑定 | 相机、权限与系统事件由夹具模拟。Android 摄像头、手机端密钥和实际设置页操作待验 |
| P03、P04 | 同目标换址、错误 pin、过期授权、在线和离线撤权、主动解绑唯一回执。取消换址后旧按钮不再拨号。共用[撤权向量](../../packages/mobile-protocol/test/personal-vectors.json)核对本次连接挑战。已签撤权清除副本，改权隔离旧修订，单独关闭码不删除。[移除测试](../../apps/mobile/test/personal-removal.test.mjs)核对前台、旧弹窗和双击。工作台与 Bot 在选路或握手期间开始移除会中止建连。丢回执且本机清理中断时，重试清理未再发送解绑请求 | 系统弹窗、前后台与手机存储使用夹具。换机、跨网络在途撤权、实际加密文件写入期间断电及重启 |
| A01、A02 | [隔离探针](../../tools/bridge-probe/personal-rc1/README.md)走 App TS、临时本机 WSS 与原生 RC1，受控模型调用一次。新进程读回原回执及回复，新增调用零次。另验限定工作区创建和同目录两条未授权历史不可见 | 跨机、首次安装、相机和受签名保护的实际 APK |
| A03 | [工作台回归](../../packages/dsh-mobile-bridge/test/personal-workbench.test.mjs)串接 App 待办、Bridge 和双 SQLite 账本。审批和继续态提问分别丢弃回执后重连，落盘失败仍为已受理，原决定核实后补记完成。各调用一次，查证未重发，重开双库仍为完成。模拟同值 Web 抢答、同名工具、原调用或参数替换、重复结果、事件流换代、过期与撤权均未误判。[实际卡片回归](../../apps/mobile/test/personal-sensitive.test.mjs)验证取消确认、改选、离页和退后台后旧按钮失效。登记时关闭未投递，投递后关闭只查原号 | 组件生命周期、手机存储和宿主事件使用夹具。真实 DSH Web 竞答、实机审批和提问未验。目标重启丢失未结关联时保留待核实 |
| A04 | [RC1 文件联调](../../tools/bridge-probe/personal-lan/files.mjs)三份合成声明可见两份，跨会话和越界读取遭拒，分片保存 262161 字节一致，冷恢复后换源拒绝。[手机业务测试](../../apps/mobile/test/personal-sensitive.test.mjs)覆盖快速重订阅、模拟句柄下 64 MiB 文件的 256 个窗口、短读、断网、取消、撤权及清理失败 | 宿主真实交付工具、真机临时目录授权和匿名文件、强杀、外部存储和残留副本 |
| N01、N02 | 临时私网 WSS、第二端口拒绝配对、端点签名、旧修订和网络选择测试。[离线回归](../../apps/mobile/test/personal-cache.test.mjs)覆盖后台、改权、拒绝与授权到期。隔离写入失败时仅该绑定在当前进程中保持不可读。[重连测试](../../apps/mobile/test/personal-bot-connect.test.mjs)验证前台或关闭离线页后恢复原局域网连接，重试最多三次。工作台恢复选中会话或列表，Bot 原话题只查原号。身份拒绝、旧连接未关闭和 VPN 失败均不另开局域网连接。[系统 VPN 设置](../../apps/mobile/test/personal-routes.test.mjs)在菜单退出、签名目录变更或验签中改选后拒绝旧操作。两条路径均实测目录重新签发和撤下地址 | 前后台、传输、VPN 选路与重试时钟使用夹具。无外网、热点隔离、蜂窝与真实 VPN、Android 本地权限、真实密存异常和进程终止待验 |
| N03、N04 | 个人 Go 目录锁与身份隔离。Windows 离线验证锁定依赖并在独立副本生成 arm64-v8a、x86_64 双架构 AAR（每架构 4 个 ELF LOAD 段满足 16 KiB 对齐），Windows 符号链接用例跳过；macOS `go test` 25/25 补齐 POSIX 目录符号链接拒绝与跨句柄目录锁/硬链接隔离 | D3 关闭。未验证授权链接与实际手机的对应、网络权限和两层撤销，未装机 |
| N05 | App 与 JVM 验证本次连接的提醒、后台保持开关、通知令牌与退役。[设置回归](../../apps/mobile/test/personal-alerts.test.mjs)覆盖迟到权限、旧按钮、取消、关闭无回执和重试。工作台与 Bot 重连后均不继承旧提醒。无个人离线推送 | 权限弹窗、系统事件和通知服务由夹具模拟。未测锁屏、回收、送达、24 小时稳定性和耗电 |
| X01、X02 | 活动指针切换、旧代次拒绝、失效绑定隔离。[八类写入中断](../../packages/mobile-protocol/test/personal-interruptions.test.mjs)使用实际双库和业务桩，覆盖投递前、投递后、结果落盘后及撤权，重启只查原操作。[工作台手机回归](../../apps/mobile/test/personal-workbench.test.mjs)与[待办测试](../../apps/mobile/test/personal-sensitive.test.mjs)模拟发送、新建、审批、提问回执写入失败，均保留原号且各投递一次。七类业务在手机首次登记已写入但确认抛错时，整份复核一致才补记未发送，投递均为零。断连或改权不补记。另验旧订阅不得发送、同文重新编辑保留、账本接近上限时仍可查证 | 手机存储与界面使用夹具。真机强杀、旧通知唤醒、逐项真实操作及两端故障注入 |
| X03 | [移交演练](../../packages/dsh-mobile-bridge/test/personal-transition.test.mjs)验证首次写入互斥、离线撤权、明确放弃后才准许转托管，恢复两份旧库与保留的独立移交证据不符时拒绝 | 若同机所有证据一起原位回滚，缺少独立外部水位，无法排除旧授权复活。未演练生产迁移 |
| B01、B02 | [独立节点探针](../../tools/bridge-probe/personal-bot/README.md)从空目录启动，终端出码、WSS、App 话题和 Mastra 文本流。[多绑定测试](../../packages/bot-runtime/test/personal-chat.test.mjs)在目录读取期间和读取后改选，旧请求均未投递，未占用唯一回合额度。覆盖仅聊天设备重连、目录互斥、模型移除、拒绝重定向与凭据分段回显 | 实体终端操作、真实多手机和部署方模型未验 |
| B03、B04 | 双进程探针受控模型调用 1 次，工具 0 项。截留终帧后新进程按原号查 1 次，恢复历史 2 条，新增推理和写入均为 0。撤权后拒连。App 与编译版节点、Mastra 和双库串测，256 帧回放早于订阅回执时完整恢复。260 帧超窗时查证两次运行中、一次完成，回读原问答。每组写入和推理各 1 次。[手机回归](../../apps/mobile/test/personal-bot.test.mjs)覆盖切话题、未知结果、重复终帧、并发查证与回执写入失败。同进程两个模拟页面共用绑定，并发发送同一话题消息、新建话题、选模各只投递一次。界面按原号核实，只有未投递才恢复未另行编辑的草稿 | 长流测试的传输与手机存储使用夹具。真实多设备、进程强杀、模型与后台工作器检查、换机重装、新旧端交叉回归 |
| UX01、UX02 | [30 秒离线演示](../app/personal-demo.html)两条路径的计时、键盘及内容测试。[隔离浏览器](../../tools/mobile-e2e/cet078/demo-browser.mjs)在 Windows 与 macOS 核对 320～1440 像素的 8 种视口、两条路径各 9 步共 144 个组合无横向溢出或脚本错误（已修复 macOS 366px 窄屏 `.controlRow` 换行）。[现场校验器](../../tools/mobile-e2e/cet078/check.mjs)以合成数据核对高风险停止、24 种写入与中断组合、五人计时、P95 和漏报 | 浏览器只验证示意页。5 位参与者全部未测。缓存、复网、提醒均无现场样本 |

**2026-12-28 隔离增量**　沿用上述基线的未提交工作树。[工作台组件](../../apps/mobile/test/personal-workbench.test.mjs)重订阅、同文重编、载入离线草稿、返回列表和已受理后再触发旧操作，均未新增投递。[独立 Bot 设置](../../apps/mobile/test/personal-bot-view.test.mjs)拒绝旧页面和旧模型目录的按钮。[话题创建](../../apps/mobile/test/personal-bot.test.mjs)模拟丢回执，按原号查明完成后触发旧按钮，修复前共投递两次，修复后一次。仅明确未投递才恢复未另行编辑的标题。新增 6 项，[五文件回归](../app/development.md#通用包预设与隔离测试)共 124 项通过。次数来自手机业务层与模拟目标之间的调用，不代表真实目标执行次数。

**现场验收**　本轮未提供对应候选构建的脱敏记录，未新增现场结果。原卡所列 27 项仍未测，需在真机复核输入事件、页面切换和目标端执行次数。D3 保持关闭。

核心复现步骤见[工作台开发指南](../bridge/development.md#个人工作台的隔离验证)和[App 构建说明](../app/development.md#通用包预设与隔离测试)。编译协议、Bridge、Bot Runtime 后可从仓库根运行 `pnpm test:personal`。受控宿主探针的手机密钥、扫码相机和本机管理交互由测试壳代替。缺少指定接口时的条件跳过不计入通过数。

**Windows 隔离复测（2026-12-28）**　从 `efe78977794ebcba5a90a0c6bd055d53631d38cd` 建立无远端副本，使用 Node 26.15.1、pnpm 11.7.0 及后续工作区修改。`pnpm verify` 通过四包编译、工作区与 App 类型、协议 464 项后停在 Bridge。下列数字来自分组运行，补测不与原套件相加。

| 范围 | 通过 / 失败 / 跳过 | 复测条件和限制 |
| --- | --- | --- |
| `pnpm test:app` | 2669 / 0 / 6 | 单独装入与 App 同版的 React 测试渲染器，启用派发配置测试开关后另验其中 5 项通过。未使用真实用户会话 |
| `pnpm test:bridge` | 1553 / 0 / 45 | 修正测试资源释放、路径、脚本解释器和强制中断判断。目录访问拒绝用限定临时路径的系统错误注入。未挂载实装宿主，macOS 和 NAS 等条件用例未全验 |
| `pnpm test:gateway` | 538 / 0 / 3 | Playwright 1.65.1、Chromium Headless Shell 159、OpenSSL 3.5.5。离线控制台逐跳应答真实 303。三项 APK 场景另用 JDK 17、Build Tools 36.0.0 和临时签名补测，含子项 5/5。未装机 |
| `pnpm test:release` 和 `pnpm test:docs` | 85 / 0 / 1 和 5 / 0 / 0 | 发行夹具的临时目录须置于仓库外，避免继承 Git 与 ESM 配置。跳过非 Windows 密钥用例。未发行 |
| `pnpm test:deploy` | 182 / 0 / 5 | [恢复点回归](../../deploy/bot-runtime/README.md#节点停写恢复点)在新建私有 NTFS 目录中通过，另验宽权限目录被拒。未使用实际节点。POSIX 专项 4 项及 Caddy 2 TLS 1 项跳过 |
| `pnpm test:bot` | 2164 / 223 / 15 | 最近一次整套未通过，含超时后终止的旧 Vault 进程。此后修改的夹具只按组复测，未重新统计整套 |

**Bot 隔离证据**　从仓库根运行 `node --expose-gc --test --test-concurrency=2 packages/bot-runtime/test/personal-*.test.mjs`，含原个人队列共 64 项通过，1 项真实私网监听条件跳过。[托管任务测试](../../packages/bot-runtime/test/fixture-cleanup.mjs)按逆序释放连接、运行时、数据库和临时目录，四组任务、队列与发送 RPC 共 76/76。另验 [PDF 附件](../../packages/bot-runtime/test/attachment-content.test.mjs) 3/3。上述数字有重叠。

**Bot 未通过范围**　整套中有 Windows 临时文件占用、强杀回执、知识库 Git 不可用和历史业务断言差异。随后修正托管账本、空间竞态与端到端传输的夹具，三文件单跑 75/75。先前卡住的 Vault 测试可自然结束，7 项中仍有 5 项失败。Windows 验证了拒绝 Git 调用且不建立 HTTPS 连接，未证明 POSIX 进程组退出行为。[浏览器策略](../../packages/bot-runtime/test/browser-policy.test.mjs)在整套中出现顶层 `data:` 导航在 100 毫秒检查时未回到空白页。同页连续导航三轮复测有一轮失败，分开页面诊断五轮均通过。分开页面不能排除连续导航问题，仓库保留原用例和时限，未作安全放行。

托管 Bridge 探针首轮 49 项中 13 项失败。修正临时数据库及模拟目录拒绝后，受影响的技能组 24/24、任务组 16/16，均未跳过。[固定所有者回环](../../packages/bot-runtime/test/gateway-e2e.test.mjs)补齐模拟工作区映射与会话观察，核对备用主机确认和在途撤权。仅使用回环、临时密钥与合成数据。App、Bot 和托管探针通过 `--expose-gc` 允许 Windows 测试释放 libSQL 句柄，Bot 全套限制为三个并发测试文件。

**macOS 隔离验证（2026-12-28）**　在 `cet-078-personal-direct` 独立工作树（基于 `54cb39192e3032be0a231f9c1d4db075c189b530` 与本轮修复）执行，环境为 macOS 27.3（arm64）、Node 24.22.3、pnpm 11.7.0、OpenSSL 4.1.0、Playwright 1.65.1（Chromium Headless Shell rev 1255），测试使用内盘 APFS `0700` 隔离临时目录且不触碰本机运行中的 DSH 实例。整仓 `pnpm verify` 全量通过（退出码 0，涵盖四包构建、工作区与 App 类型检查、十组测试、91 份文档 3638 条链接、版本元数据与 `git diff --check`）。

| 范围 | 通过 / 失败 / 跳过 | macOS 复测条件与补充验证 |
| --- | --- | --- |
| `pnpm test:protocol` | 464 / 0 / 0 | 含 `personal-*` 协议、中断与向量回归 |
| `pnpm test:bridge` | 1572 / 0 / 26 | 修正 `personal-listener.test.mjs`、`personal-service.test.mjs` 对 `/tmp` 物理路径规范化，保持 `personal-network.ts` 严格防符号链接校验。注入本机只读 DSH `0.4.0-rc.1` 复跑得 **1599 / 0 / 5**；另开 `CETUS_TEST_LAN_INTERFACE=0` 复跑私网监听 6/6 通过 |
| `pnpm test:bridge:probe` | 49 / 0 / 0 | 固定所有者、技能生命周期与任务端到端全部通过 |
| `pnpm test:personal` | 31 / 0 / 4 | 仅 RC1 时 **33 / 0 / 2**；同时开启 RC1 与 `CETUS_TEST_LAN_INTERFACE=0` 时 **35 / 0 / 0**（含工作台与独立 Bot 双进程冷恢复及交付文件分片） |
| `pnpm test:app` | 2669 / 0 / 6 | 6 项条件跳过与 Windows 一致；另验 `CETUS_PLATFORM_PRESET=none` 的 `export:android`（1500 模块、17,721,101 字节 Hermes `.hbc`）通过 `checkPlatformBundle(none)`，不替代签名 APK |
| `pnpm test:gateway` | 538 / 0 / 3 | 另用 `/Volumes/EXT-1TB/android-toolchain` 的 JDK 17 与 Build Tools 36.0.0 复跑 `platform-release*.test.mjs` 85/85（含 3 项 APK 验签，0 跳过） |
| `pnpm test:bot` | 2400 / 0 / 3 | 基线首跑 2367 / 33 / 3；修复 `p5-crash-fixture.mjs`（RC1 工作区注册表、`realpathSync.native` 及同进程 live 会话）解决 `p5-crash` 23 项与 `s3-status-snapshot` 9 项，修复 `cet071-tool-history.test.mjs` 空间用例 `:memory:` 夹具解决 1 项。含 POSIX SIGKILL、进程组、Obsidian HTTPS Git 与知识库全过；`personal-cli.test.mjs` 在 `CETUS_TEST_LAN_INTERFACE=0` 下 3/3 通过 |
| `pnpm test:release` 与 `pnpm test:docs` | 85 / 0 / 1 与 5 / 0 / 0 | 仅跳过 Windows DPAPI 专项 |
| `pnpm test:deploy` | 186 / 0 / 1 | 补齐 Windows 跳过的 4 项 POSIX 恢复点与权限用例；本机未装 Caddy 2，仅跳过 1 项 TLS 用例 |
| 独立补充验证 | 全部通过 | `cetus-tailnet-go` `go test` **25/25**（修复 `personal_test.go` `t.TempDir()` 在 macOS `/var` 符号链接，补齐 POSIX 目录符号链接拒绝与目录锁）；`mac-computer-daemon` 类型检查通过、测试 **27 / 0 / 2**；`demo-browser.mjs` **1/1**（144 组合，修复 366px `.controlRow` 换行） |

**浏览器导航守卫竞态结论（macOS 复核与修复）**　在真实 Chromium Headless Shell rev 1255 抓包确认：同页 `chrome://version` 报错后延迟 20ms 提交 `chrome-error://chromewebdata/`，其触发的异步 `about:blank` 复位与随后 `data:text/html` 延迟提交并发竞争，且 `attachPageGuards` 在 `initialPage`、`ensurePrimaryPage`、`downloadFile` 存在重复注册。已在 [browser.ts](../../packages/bot-runtime/src/capabilities/browser.ts) 引入 `WeakSet` 守卫去重与按页串行复位队列（`waitUntil: "commit"`、复位后复查当前 URL、连续失败 fail-closed 关闭页面并记入 `browser.navigation_guard_closed_page` 审计），并重建 `packages/bot-runtime/lib/capabilities/browser.{js,d.ts}`。保留原 100ms 同页用例并新增 4 项回归，macOS 连续 10 轮（含 50 次同页连续 `chrome://`→`data:` 循环）全部通过；Windows 实机复跑待在 Windows 环境补测，原有 Windows 失败证据保留。27 项现场验收仍未测，D3 保持关闭。

**此前标准入口复验**　Windows、Node 26.15.1、pnpm 11.7.0。按[隔离验证条件](../../tools/mobile-e2e/cet078/README.md#隔离验证入口)实跑 `pnpm test:personal`，未设置两项条件时 31 项通过、4 项跳过，仅 RC1 时 33 项通过、2 项跳过，RC1 加本机临时私网时 35/35 通过。`pnpm test:docs` 5/5，`pnpm docs:check` 可直接检查仓库。两组测试各自共享测试驱动进程，宿主冷恢复仍分进程。

[现场记录](../../tools/mobile-e2e/cet078/README.md#构建与网络证据)按候选构建单独统计。U01 分两个平台各五个场景，N01～N04 比对实际引用的网络环境。U05 旧 App 仅供对照，不能替代当前候选包。N05 稳定性与 UX01 计时明细按环境核对。校验器和现状表一致性回归 27/27，覆盖重复 JSON 字段、失败与阻塞保留、匿名编号冲突、空批次及重复快样本。复网反例中，复制 18 个快样本后仍按原 19 个样本计算，P95 为 20 秒，判失败。批次独立性仍需人工查证。

[接续核对](../../tools/mobile-e2e/cet078/README.md#接续核对)列出复跑命令和只读摘要用法。设计清单、现状表和空表的 27 个编号一致。空表展开为 62 行，摘要显示 27 项未测，逐项列出 10 个构建分项、7 个网络分项和 24 个写入断点。工具测试通过不代表任何现场用例达标。

**Windows 回归范围**　此前 `pnpm verify` 通过四包编译、工作区和 App 类型检查，随后默认 Node 测试进程遇到 `spawn EPERM`。改用 `node --test --test-isolation=none`，共享协议 464/464、含实装 RC1 和临时私网的双路径组合 145/145、工作台与托管待办及 App 敏感操作 99/99、个人节点与原准入、路由、模型目录 57/57。增加待办卡片回归后，App 个人接入、备份、托管启动、私聊通知、账号、更新和握手合并运行 380/380，审批风险、敏感操作、工作台、共享卡片及托管结算专项 71/71。此前配对、重连、选路、缓存与移除专项 83/83，提醒、待办、话题与连接专项 98/98，工作台与独立 Bot 账本相关专项 82/82，独立 Bot 操作、界面和连接专项 59/59，节点聊天与 Mastra 集成 12/12。工作台回执、待办、缓存和接入专项 52/52。构建、文档与验收工具 58/58。此前旧 App 启动、账号、恢复与通知等 8 个文件独立运行 170/170。四包另行编译的 890 份 JS 与声明文件和工作区产物逐字节相同。补齐迟到结算后再次独立编译共享协议和 Bridge，402 份 JS 与声明文件逐字节相同。各套件有重叠，不能累加为正式验收数。

**Android 原生边界**　使用隔离的新 AAR 作为唯一 Tailnet 类来源，JDK 17、Kotlin 2.2.21、Android API 36，71 个 `main` 与 `pushNone` Kotlin 源文件编译通过。JUnit 40 项和原有公开 WSS、平台、推送、后台策略 33 组通过。[隔离构建](../../tools/android-env/personal-debug/README.md)已复核新 AAR 与调试副本字节一致。Gradle 根工程实际使用 Kotlin 2.2.10、compileSdk 37、targetSdk 36。离线按缓存原仓库标识解析 AndroidX，已编译 SVG 和 WebView，合并资产仍为 `none`。Expo 可选的项目指纹生成遇到 `spawn EPERM`，无法据此比对源码。

**App 调试链接**　Windows 离线分步运行 `--link` 对应的四项 Gradle 任务，194 个任务中 6 个执行、188 个复用。AAPT2 回读应用二进制清单，确认版本 0.7.17（43）、个人服务随任务停止、个人服务及提醒入口不导出、FCM 禁用、退役索引和三套备份规则。`dexdump` 实查 3 份应用和 15 份库 DEX，应用入口、个人传输、撤权、后台、通知及文件选择类均在各自的输出中唯一定义。复用同一工程与缓存，从 `none` 切到 `managed` 测试预设后再清空，实际两次 `mergeDebugAssets` 均执行，合并结果逐字节正确。未核对真机启动选择。

**原生调度**　标准 `--assemble` 路径在 CMake 的 arm64 编译器 ABI 探测处等待，停止了本次构建。Ninja 单任务也在生成目标文件后超时。直接调用 NDK 的 Clang 和链接器，C 与 C++ 各在两种架构通过 ABI 与 16 KiB 对齐探测。调试模板允许开发用明文流量，不能据此判断正式包的网络安全。

**Windows 调试 APK**　使用同版 NDK 自带 Make 调度 CMake 构建 arm64-v8a 与 x86_64，Gradle 从私有调试源集打包。分步验证后在全新目录运行 `node tools/android-env/personal-debug/prepare.mjs --assemble-make .tmp/cet078-aar-local/cetus-tailnet.aar`。第一阶段 197 项任务全部执行，打包阶段 233 项任务中执行 41 项、复用 192 项。空预设调试 APK 为 163464513 字节，核对唯一临时证书、应用版本 0.7.17（43）、二进制清单、组件权限、备份资源和 ZIP 对齐。包内 23 份 DEX 与四类合并产物逐一匹配，42 份原生库通过架构和 16 KiB 加载段检查。两个架构的 Go 可执行段与 AAR 一致。用同版 `llvm-strip --strip-unneeded` 独立处理应用、SVG 与 Expo 产物，六份库与包内字节一致。调试包依赖 Metro，未安装、未分发。签名按本轮临时证书核对，不能用于旧包同签覆盖。

**构建隔离更正**　早期尝试曾临时允许直接编译共享依赖中的 Expo 模块插件。该时段有 4 份 Gradle 缓存和 41 份编译输出的修改时间发生变化，源码目录未发现同期变化。时间记录无法证明文件内容是否改变。未清理共享缓存。现已撤回例外，Gradle 检查包含工程、原生项目及输出路径，插件和原生工程只在副本中构建。私有重试及两次缓存切换后，抽查的 21 个共享目录共 9738 份文件，路径、大小和修改时间与基准一致。

**此前受限环境记录**　App 全套单进程当次 2535 项中失败 70 项、跳过 6 项，失败文件独立复测后问题集中在 Windows 文件占用和子进程权限，释放句柄及直接校验四种旧按钮开关组合后相应断言通过。Bridge 相关 205 项中 5 项受子进程或符号链接权限限制，原托管探针 49 项中 31 项失败。含原托管队列的 Bot 81 项中 5 项失败，涉及目录清理和进程权限。Gateway 浏览器缺少 Chromium，分组复测 443 项中 401 项通过、35 项失败、7 项跳过。单独取基线复现了 4 个断言，包含模拟部署工具无法启动后回滚、Windows 下不可读目录仍可读和两处目录联接识别差异。部署组仅首例逐步取证，未把其余失败推断为已排除。

## CET-077 跨模块治理

以下为基于 `0895ab4d` 的工作区变更。验收依据为本地编译与隔离测试，原发行包不含这些变更。

| 范围 | 已核对行为 | 仍需现场验证 |
| --- | --- | --- |
| App 与 Android | [托管建连](../../apps/mobile/src/store/platform-business/host-connector.ts)集中处理握手和未使用租约重试。连接器复核会话与有效期，任务文件预览和保存复核原任务及摘要。原生连接和探针使用相同业务路径。 | Release 包与真机启动、断线换机、选择保存目录期间撤权 |
| Bridge、Gateway、协议 | 共用审批请求校验，保留共享与独占结算。预检和运行时共用目录扫描，已验证 POSIX 中断发布的双硬链接。统一租约签发、节点权限投影和连接器字段校验。旧网关回退仍可用。 | 已安装宿主的只读目录、真实账号与新旧节点联调 |
| Bot 与 Mac | [定时协调](../../packages/bot-runtime/src/engine/schedules.ts)先预留恢复配额，暂停未确认时禁止触发。屏幕流以守护进程快照对账，撤权认准具体主体。 | 真实 Mac 长流、离线重连、接管和升级排空 |
| 构建与部署 | Windows 与 macOS 共用 APK 配置检查。恢复点按实际配置核对连接器凭据来源。启动先检查恢复锁，再加载引擎。 | 签名包检查、容器升级与外置双密钥恢复演练 |

本次沿用托管身份与原授权默认值。免 Gateway 配对和按服务、动作、Bot 重新授权均未在本次启用。

在 Windows 和 Ubuntu 22.04 使用 Node 26.15.1 复核。Windows `pnpm verify` 通过构建、工作区与 App 类型检查、协议 398 项，随后停在 Bridge。涉及符号链接、进程信号、文件清理和换行的 18 份失败套件，在 Ubuntu 使用工作区源码和 Git 中的 LF 技能样本复测，338 项通过。`node --test packages/dsh-mobile-bridge/test/platform-domain-catalog.test.mjs` 在 Ubuntu 通过 14 项，跳过已安装宿主目录。`node --test deploy/bot-runtime/restore-point.test.mjs deploy/bot-runtime/connector-keys.test.mjs` 通过 64 项。Windows 上的 libSQL 落盘测试使用 `node --expose-gc --test` 辅助释放句柄，覆盖调度重启、派发回执和手机跟进。各环境补测结果单独记录，完整验证仍需在具备对应依赖的环境执行。

## Bridge 宿主适配 CET-076

[Bridge 2.1.0](../../packages/dsh-mobile-bridge/src/host-version.ts) 仅适配 DSH `0.4.0-rc.1`（RC1），适配提交为 `917703a0`。[旧发行 2.0.0](../releases.md#bridge-原生市场发行) 面向 DSH `0.3.0-rc.4`，不能安装到 RC1。切换前按[接入与迁移指南](../bridge/development.md#rc1-接入与迁移)核实历史目录、实际加载的版本和备份。

| 范围 | 已验证结果与边界 |
| --- | --- |
| 正式交付 | [Bridge 2.1.0](../releases.md#bridge-原生市场发行) 已签发、登记并上架。一台 Mac 正式更新后，原身份、证书和 604 份历史保持，5 组固定截点一致。Gateway 观测健康。[正式切换记录](implementation-facts.md#bridge-210-正式切换) |
| 安装与会话 | Mac 独立 RC1 Web 实例已通过插件管理器安装启用、原生 JSONL 共存、冷热历史、热卸载、重装和重启。卸载后旧身份失效，原生历史仍可读。只读目录检查 8 条合成历史一致。 |
| 工作区与删除 | 同名同目录按 ID 创建，模糊路径拒绝。增加第二根时阻断操作，恢复后旧凭据仍失效。空会话分叉被拒绝，已完成回合分叉成功。归档、热删除失败、冷态删除和仅注销工作区均已验证。 |
| [授权范围检索](../../packages/dsh-mobile-bridge/test/cet076-search.test.mjs) | 三个会话命中同一检索词。使用真实索引、临时 `AuthorityStore` 和四个合成主体，按各自的协调授权范围查询，依次得到 1、1、0、2 条。对能看到两条的主体，在查询期间撤销其中一条授权，在途请求被拒绝，重新查询只返回 1 条。 |
| [Office 预览](../../packages/dsh-mobile-bridge/test/file-preview.test.mjs) | 通过宿主 `officeKit` 验证真实 DOCX 转 PDF、取消和源文件改版。服务缺失时不声明 Office 转换能力。 |
| 保留的实现 | [冷会话标题](../../packages/dsh-mobile-bridge/test/title-summary.test.mjs)保留最近一次正式标题、首条本人文本兜底和空白判定。技能目录、图片上传和状态观察沿用现有实现，工作区文件树也未改用 `workspaceFiles`。各项差异与测量见[实装与原生能力对照](implementation-facts.md#rc1-实装与原生能力对照)。 |
| 未开放的入口 | 该实例没有 Timeline 服务。手机工作台不提供 DSH 原生定时计划管理，独立 Bot 的定时简报不受影响。[受管任务](#受管任务现场验收)生产写入和附件输入仍关闭。 |

隔离用例使用真实宿主服务，身份和授权范围由测试构造。正式主机已核对控制连接与业务准入。真实 Tailnet 断线恢复、Android 真机和 Bot 实际派发仍待联合验收。Windows 隔离工作树执行 `node --test packages/dsh-mobile-bridge/test/title-summary.test.mjs`，16 项通过，覆盖缓存复核超时、读取期间撤权和当前页范围。Windows 全量检查仍有失败，分平台结果见[回归范围](implementation-facts.md#回归范围)。

## Gateway 网页管理台 CET-028

本轮基于 `3abff1b1` 的工作区修改。Windows 以临时 SQLite、回环服务、受控 HTTP 响应和系统 Chrome 验证[三种身份与登录](../../packages/gateway/test/cet028-console.test.mjs)、[设备与逐机授权](../../packages/gateway/test/cet028-control.test.mjs)、[拓扑和资源](../../packages/gateway/test/cet028-assets.test.mjs)、[Bot 管理](../../packages/gateway/test/cet028-bots.test.mjs)、[独立审核](../../packages/gateway/test/cet075-console.test.mjs)、[技能](../../packages/gateway/test/platform-console-skills.test.mjs)、[通知](../../packages/gateway/test/cet028-webhooks.test.mjs)、[环境回执](../../packages/gateway/test/cet028-environment.test.mjs)和[运维边界](../../packages/gateway/test/cet028-ops.test.mjs)。复跑使用 `pnpm build:gateway`、`pnpm typecheck:gateway`、`pnpm test:gateway`。回归需要浏览器、OpenSSL 和 APK 验签工具，受限环境可能跳过文件符号链接用例。

Windows 上使用 Node.js 26.15.1、pnpm 11.7.0、Playwright 1.65.1 和 Chrome 159。构建与类型检查通过。网关全量 539 项通过 537 项、失败 0 项，工作进程清理与发布目录两项因文件符号链接权限跳过。包括[两种技能模式的回执和冲突](../../packages/gateway/test/cet028-skills.test.mjs)。使用 JDK 17 和 Android Build Tools 36.0.0 完成临时 APK 验签，37.0.0 的输出格式未通过现有解析器。独立的 [Bot Runtime 派发来源测试](../../packages/bot-runtime/test/dispatch-config-round2.test.mjs) 在退出时清理临时 SQLite 目录出现 `EPERM`，另行跟踪。

本机覆盖键盘、浏览器模拟触控、无障碍语义树、禁用存储和无脚本基础路径。端侧回执、通知收件端、硬件状态与异常由夹具提供。实际读屏、手机输入法、网络入网、目标电脑、真实挂载、在用技能库、真实第三方投递、节点升级及故障恢复待独立验收。未部署。[操作指南](../gateway/operations.md#管理设备与账号) · [兼容性](compatibility.md#网页管理台兼容性)

## Bridge 原生市场 P3-A

本节保留 DSH `0.3.0-rc.4` 的市场发行与安装证据。当前适配状态见 [CET-076](#bridge-宿主适配-cet-076)。

`06d19458` 对应 `0.2.0` 迁移基线。Windows 执行 `pnpm test:release`、Gateway 专项和正式构建。Linux / WSL2 的独立 DSH `0.3.0-rc.4` 运行[市场探针](../../tools/bridge-probe/README.md#p3-a-市场安装和升级)，覆盖 Git 子目录、市场兼容判断、临时签名与实装比对、激活异常恢复、重启以及链接迁移边界。[宿主事实](implementation-facts.md#p3-a-原生市场)记录确认与失败语义。

[Bridge 2.0.0](../releases.md#bridge-原生市场发行) 已正式签发，生产 Gateway 验签发布后开放市场。匿名拉取的索引、签名清单、制品及固定分发提交通过复核，分发目录共 353 个文件。Windows 和 macOS 上的 DSH `0.3.0-rc.4` 原生解析器均解析出预期的安装目标。

本机用户仍须按[安装指南](../bridge/development.md#原生市场安装与升级)核对并确认。Windows 和 macOS 在用 profile 的实际安装、图形界面更新、手机重连和真实 Tailnet 业务仍待验收。Gateway 仅登记和展示 Bridge 候选，不远程执行升级。

## 升级中心 P1

在 `4bfe2a2` 基线上以隔离密钥、[生产形 v24/v25 发布目录](../../packages/gateway/test/platform-release.test.mjs)和[控制面副本](../../packages/gateway/test/platform-maintenance.test.mjs)验证迁移、历史回收、压缩与重开。管理员[聚合查询](../../packages/gateway/test/platform-upgrades.test.mjs)复用 App Feed 并只读核对节点和 Gateway。生产库容量和实际回收量仍需现场核实。

## 升级中心 P2

基于 `4dbba59` 的工作区已实现 [Bot 单节点升级](../gateway/operations.md#bot-单节点升级)。App 只对账更新源，Bridge 仍只读观测，Gateway 自身不提供升级入口。

| 层次 | 可复核的范围 |
| --- | --- |
| 源码与隔离回归入口 | [签名协议](../../packages/mobile-protocol/test/bot-upgrade.test.mjs)、[管理员和代理 HTTP](../../packages/gateway/test/platform-upgrade-http.test.mjs)、[互斥与重启恢复](../../packages/gateway/test/platform-upgrade-ledger.test.mjs)、[回环排空](../../packages/bot-runtime/test/upgrade-control.test.mjs)、[代理回执](../../deploy/bot-runtime/upgrade-agent.test.mjs)和[模拟 Docker 切换](../../deploy/bot-runtime/upgrade-switch.test.mjs)。从根目录运行 `pnpm verify`，单独复测部署夹具可运行 `pnpm test:deploy`。 |
| 隔离测试节点已验证 | [演练程序](../../deploy/bot-runtime/upgrade-drill.mjs)在 WSL Ubuntu 22.04、Docker 29.3.1、Compose 5.1.0 和本地 Registry 3 上使用测试密钥和独立网络，实际完成固定摘要升级和受控首启失败回滚。核对两端在线证据、三库完整性、恢复日志和测试文件。测试镜像使用本地 Linux Node 26 及工作区构建产物，测试版本仅用于隔离镜像。 |
| 目标环境待验 | 按[宿主机代理手册](../../deploy/bot-runtime/README.md#宿主机升级代理)核实私有 GHCR 权限、实际离线公钥分发、首次本地构建迁移、systemd 服务账号权限、生产形全量镜像和业务负载。断联锁定与人工结案已做隔离接口回归，未在生产触发。 |

## 独立本地审核模型

2026-12-26，基于 `36c1ac9e` 的 CET-075 工作树。已接入[节点授权](../gateway/operations.md#独立本地审核)、[三种审核方式](../app/usage.md#在私聊中处理连续审批)和[独立部署](../../deploy/bot-runtime/README.md#独立本地审核模型)。默认关闭本地审核，节点默认仅建议，个人默认每次确认。下列结果来自隔离环境，未发布或部署。

| 验证层次 | 证据和边界 |
| --- | --- |
| 协议和权限 | `pnpm test:protocol` 在 Linux 通过。网关[控制面专项](../../packages/gateway/test/cet075-review.test.mjs)覆盖撤权、冲突、重启、兼容和备份。Windows 正式 Chrome 验证[管理台](../../packages/gateway/test/cet075-console.test.mjs)。 |
| 节点和浏览器 | [真实 Gateway 与 Bot 回环](../../packages/bot-runtime/test/cet075-gateway.test.mjs)验证热加装、移除、签名策略、回执和普通目录不变。[双端专项](../../packages/bot-runtime/test/cet075-integration.test.mjs)验证历史裁剪、撤权和转人工。设置 `CETUS_TEST_REAL_CHROME=1` 后执行 `node --test packages/bot-runtime/test/cet057-chrome.test.mjs`，旧指定和新节点方式各通过 9 次翻页，发布均转人工。使用离线网页、模拟工作模型、模拟审核响应及 Mac 连接。 |
| 客户端和宿主 | `pnpm typecheck:app`、[App 专项](../../apps/mobile/test/cet075-review.test.mjs)与 `pnpm --filter @dsh-mobile/mobile export:android` 通过。Linux 回环使用模拟引擎和合成制品演练[增量部署](../../deploy/bot-runtime/review.test.mjs)。[持续聊天联测](../../packages/bot-runtime/test/cet075-deployment.test.mjs)在同一签名连接上执行真实安装、换模、停服与卸载，验证服务中断转人工、普通模型目录和历史可用。 |
| 升级与回退 | 用基线 `36c1ac9e` 的已编译协议和节点、当前网关及临时库，依次执行旧节点登记、升级、关闭并等回执、[导出副本](../../deploy/bot-runtime/review-downgrade.test.mjs)、旧版重新登记和再次升级。旧版获得不带扩展的签名策略，原节点代次和普通偏好保留，已清除的节点偏好未复活。另用旧账本和协议读取新节点真实生成的审批卡，决定、执行结果和审计可查。未替换实际容器。 |
| 现场待验 | [目标 Mac 验收步骤](../../deploy/bot-runtime/README.md#隔离回归与目标-mac-验收)包括真实引擎、冷启动和预热、资源和风险指标、容器与持续聊天、重启、端口隔离、恢复和回退。另需 Android 真机与专属 Chrome 联验。未据模拟结果选择引擎、模型或驻留参数。 |

## 私聊浏览器审批与任务信任

2026-12-26，基于 `1c2be6a7` 的 CET-057 工作树已接入[审批偏好与任务信任](protocol.md#浏览器审批与任务信任)。默认每次确认，节点默认只提供建议。测试使用 Node 26.15.1 和 pnpm 11.7.0。

| 验证层次 | 结果与复核方式 |
| --- | --- |
| 聊天与设置 | `node --test apps/mobile/test/cet057-*.test.mjs` 与 `pnpm --filter @dsh-mobile/mobile export:android` 通过。Android API 36 模拟器中的 Expo Go 58 使用合成数据挂载真实组件，验证 19 条自动审批加 1 条人工待办、完成收起、20 条历史入口、多待办拒绝、授信撤销与模型切换。示例数量仅用于布局验证。 |
| 节点和浏览器 | `node --test packages/bot-runtime/test/cet057-*.test.mjs` 覆盖[双连接与断线](../../packages/bot-runtime/test/cet057-integration.test.mjs)、[授权边界](../../packages/bot-runtime/test/cet057-runtime.test.mjs)与[模型退回人工](../../packages/bot-runtime/test/cet057-review.test.mjs)。安装正式 Chrome 并设置 `CETUS_TEST_REAL_CHROME=1` 可复测[签名节点连续翻页 9 次后拦截发布](../../packages/bot-runtime/test/cet057-chrome.test.mjs)。 |
| 独立模型压力验证 | Windows 上由本地 llama.cpp 加载 Qwen2.5 0.5B Instruct，使用正式 Chrome、离线网页、模拟工作模型和 Mac 连接。一次高负载测试在第 4 次审核超时转人工。另一次在相同 3 秒限制下完成连续 19 次翻页，发布转人工并拒绝。只观察到初始 GET 和 19 次翻页 GET。 |
| 目标环境待验 | Android 实体机和真实 macOS 宿主尚未联合验收。需用目标模型及授权测试项目核对在线 GitLab 控件、实际登录、接管和跨设备恢复。没有执行线上写入、签名打包或部署。 |

## 新版私聊的默认配置

2026-12-24 起，新版私聊、人工审批、回复快捷操作和派发前配置在 App「设置 → Bot 私聊」及节点默认开启，可按账号名单、本机设置或显式 `false` 关闭；开关见[兼容指南](compatibility.md#新版私聊的升级与回退)。以下验证条目记录当时的基线与默认值。

## 私聊快捷操作

2026-12-23 在 `5b570d6` 加 CET-060 工作区增量上，从仓库根运行 `node --test packages/mobile-protocol/test/{bot-private,bot,reply-actions-protocol}.test.mjs`，35 项通过，0 跳过。覆盖旧节点仅回显能力、私聊上下文与[动作协议边界](../../packages/mobile-protocol/test/reply-actions-protocol.test.mjs)，包括异域参数、未知动作、过期集合、调用与查证返回值。App 与节点[默认关闭](compatibility.md#私聊快捷操作的升级与回退)。

同一工作区运行 `node --test apps/mobile/test/reply-action-ui.test.mjs`，默认环境通过 2 项，跳过需要 React 渲染器的 2 项。用 `NODE_PATH` 指向含匹配 React 和 `react-test-renderer` 19.3.0 的 `node_modules`，补齐字体缩放测试替身后复测，[4 项均通过](../../apps/mobile/test/reply-action-ui.test.mjs)。覆盖换题与动作合计最多三项、窄屏大字换行、复制引用顺序、失效后移除交互及减少动效。签名回环中双击只调用一次，草稿保留，输入框未重挂载。原生控件由测试替身提供。

真机仍需携带草稿、引用和附件走[议题查询、简报或计划、保存预览](../app/usage.md#回复下的快捷操作)，核对拒绝零写入、重复点按和双端竞争、切题重连及阅读位置。浅深色、窄屏、大字号、TalkBack、减少动效、输入法焦点和 Release 性能待实测。真实 GitLab 令牌范围、议题权限变更、评论写入与回执待授权环境验收。Notion 追加与快捷派发未开放。

## 长期任务话题

基于 `f99cda1` 的工作区运行 `node --test packages/{mobile-protocol,bot-runtime}/test/p5-*.test.mjs apps/mobile/test/p5-*.test.mjs`。[签名回环](../../apps/mobile/test/p5-loop.test.mjs)使用两个本机连接、真实节点和模拟电脑，覆盖原卡、中心、追问、撤权和归档恢复。[账本测试](../../packages/bot-runtime/test/p5-ledger.test.mjs)用隔离 SQLite 和合成整体终态验证预演与并发写入。设置 `CETUS_P5_BASE` 指向带依赖和原构建产物的独立旧版根目录可复测有数据升级与回退。

现有宿主没有通用整体完成证据，真实任务缺证据时保留活跃状态。接入可验证的原请求、运行及交付证据后再测生产适配器。真实多设备、系统推送、真机读屏和长列表滚动仍待验证。详见[开关和回退](compatibility.md#任务话题升级与回退)。

## App 聊天阅读

2026-12-22 在 `6388b40` 加 CET-054、CET-056 第三轮修订增量上，`node --test` 专项从第二轮 285 项增至 301 项，全部通过。新增 16 项覆盖清题和删题期间的通知巡检，核对回滚后原审批仍可处理、成功后同号撤销及失权或过期后不恢复。保留[清理中断与恢复](../../packages/bot-runtime/test/private-reconciliation.test.mjs)、[真实连接器模拟拨号](../../packages/bot-runtime/test/private-late-receipt.test.mjs)、[原连接撤销](../../packages/bot-runtime/test/private-notice-revoke.test.mjs)和审批执行状态合并。Android 原生模块离线 `testDebugUnitTest` 通过 6 项，含 [5 项审批点击测试](../../apps/mobile/modules/dsh-mobile-native/android/src/test/java/dev/dshmobile/nativemod/ApprovalTapInboxTest.kt)。[步骤交互](../../apps/mobile/test/private-step-review.test.mjs)中电脑与目标选择器共六次阶段更新，历史回复和用户行没有重绘。Android 控件使用替身，仍需真机核实系统回收进程后的点击、通知栏撤销、实际双机竞争、输入与读屏焦点。真实 GitLab 权限和可见性变化待验。新版默认关闭。

2026-12-22 在 `1af8523` 加工作树增量上验证 CET-054、CET-056 的[新版私聊](../app/development.md#新版私聊开关)。默认关闭。`pnpm typecheck:app`、`pnpm test:app`、`pnpm test:gateway` 和开启新版后的 `pnpm --filter @dsh-mobile/mobile export:android` 通过。签名回环覆盖待查、逐卡审批、撤权和通知重放。GitLab 评论只用隔离夹具，未写外部实例。`node apps/mobile/test/fixtures/bot-reply-pressure.mjs --real` 的历史、纯文本、代码和表格各跑 60 秒、1,800 次更新。它只计 Node 生成阅读计划的用时。原型与模拟布局不能验证原生表现，仍需真机测帧耗时、内存、选区、键盘、语音、读屏、系统通知及前后台恢复。未构建、签名或安装新 APK。

2026-12-19 在 `6137ea2` 加工作树增量上验证[聊天阅读与引用](../app/development.md#聊天阅读与引用)。App 类型检查、自动化测试、Android JS 导出及 Chromium 离线预览通过。真实会话样本目录为空，对应回放跳过。Android 真机仍需核对双指缩放、选区柄与系统菜单、长块边缘拖动、倒序列表在流式增长时的阅读位置。未构建或安装 APK。

## 异步跟进验证范围

在同一基线的未提交版本上，[真实引擎回环](../../packages/bot-runtime/test/p4-clear.test.mjs)覆盖清空、删除、发送挂起和 SQLite 重开。[同批提醒](../../packages/bot-runtime/test/p4-batch.test.mjs)用合成事件验证跨事项审批优先。[卡片回环](../../apps/mobile/test/p4-dispatch-card.test.mjs)用签名节点和模拟电脑验证临时认领、目标变化与多卡交错。独立连接模拟多端，未使用不同物理设备。

基于 `dbc7794377f1` 与未提交的目标选择改动。`node --test packages/bot-runtime/test/p4-*.test.mjs` 覆盖签名回环、脚本模型、原请求观察、双端竞争和 SQLite 子进程强杀。`node --test apps/mobile/test/p4-*.test.mjs` 覆盖重连、操作冲突与通知导航。隔离 Android 预构建、Gradle 和 JVM 渠道策略已验证。

当前普通宿主可核验原轮，个人队列和受管命令按原记录更新。生产适配器没有通用阶段成果和整体完成证据。阶段及最终汇报使用合成事实验证。真实宿主、签名 APK、真机渠道、冷启动、锁屏、强停、勿扰与实际到达率待验。受管生产写保持关闭。

## Bot 私聊委托与选目标

[改派与版本回归](../../packages/bot-runtime/test/p3-reassignment.test.mjs)使用脚本模型和隔离话题，覆盖动态工具与聚合开关交叉的 96 组，以及真实调度类配本地传输替身的 20 组。运行 `node --test packages/bot-runtime/test/p3-{reassignment,target}.test.mjs` 可同时复核[同名异版、排除条件与旧引用](../../packages/bot-runtime/test/p3-target.test.mjs)。错误目标在普通确认或个人入队前阻断，正确目标每轮只写一次。

节点的[会话目标回归](../../packages/bot-runtime/test/p3-selection-boundary.test.mjs)与[个人工作区回归](../../packages/bot-runtime/test/p3-workspace-boundary.test.mjs)交叉测试动态工具和聚合两项开关。`node --test packages/bot-runtime/test/p3-*-boundary.test.mjs` 在隔离引擎中核对模型请求、普通确认和个人写入。工作区用例分别在服务层及真实调度类的本地模拟传输层计数。四句目标缺失反例均无错误预览或入队，创建、注册和工作树正例各写一次。该测试不会连接真实主机。

以 `dbc7794` 为基线。节点默认关闭 `dshDispatch.executionTargets`。开启后用[选目标协议](protocol.md#私聊目标选择)处理歧义，旧端文字澄清。关闭后逐步读取仍执行授权、材料和目标复核。`node --test packages/{mobile-protocol,bot-runtime}/test/p3-*.test.mjs apps/mobile/test/p3-*.test.mjs` 覆盖真实解析器、签名回环、脚本模型、模拟主机及手机组件。隔离副本 `pnpm verify` 和 `pnpm --filter @dsh-mobile/mobile export:android` 通过。待实测不同版本宿主与手机、真实模型、弱网与 APK。受管写保持关闭。

从仓库根目录运行 `node packages/bot-runtime/test/p3-cost.mjs --b10 <已备依赖的基线副本>`，再去掉参数运行三次。以下按 B10、逐步、聚合排列，统计脚本模型捕获的整轮请求、模拟探测与外部读取、模拟入队次数。输入使用本地 `o200k_base`，聚合列取中位数，随机引用会影响分词。无本地词表时[脚本](../../packages/bot-runtime/test/p3-cost.mjs)标明估算法。未测供应商计费、缓存与真实生成。

| 场景与结果 | 模型请求 | 外读 | 入队 | 整轮输入估算 |
| --- | --- | --- | --- | --- |
| 目录完整，同一会话收到本人原文 | 5/5/3 | 8/16/9 | 1/1/1 | 5599/5629/2621 |
| 多版本补一页后澄清 | 4/4/2 | 6/6/6 | 0/0/0 | 4200/4220/1709 |
| 补 19 页仍不完整，澄清 | 4/4/2 | 24/24/24 | 0/0/0 | 4573/4593/1514 |
| 离线，询问用户 | 2/2/2 | 1/1/1 | 0/0/0 | 1814/1814/1514 |
| 授权关闭 | 1/1/1 | 0/0/0 | 0/0/0 | 514/514/514 |
| 同话题有已确认方案，B10 澄清，新增核对后接续 | 1/5/3 | 0/22/15 | 0/1/1 | 523/6129/2901 |
| 缺方案，澄清 | 1/5/2 | 0/15/8 | 0/0/0 | 523/6129/1704 |

下节 P2 历史夹具复现 B10 输入 5591。原夹具缺在线证据，当前两档均不写。仅补在线证据后输入 5607/5607/2625，模型请求 5/5/3，按服务方法计读 6/14/8，均入队一次。该计数与逐个模拟 Bridge 请求的表格分开。单目标聚合比 B10 多一次个人发现，用于写前复核。

## 交付文件、工具轮历史和工作台事件（CET-070 至 CET-073）

2026-12-27 在 `0d6461c9` 工作区验证。Windows 使用 Node.js 26.15.1，隔离的 Ubuntu 22.04 使用 Node.js 24.22.3、Git 2.56.1 和 Playwright Chromium 1255。两端均使用 pnpm 11.7.0。未更改协议字段或产品版本。

| 事项 | 自动化结果 | 待现场核对 |
| --- | --- | --- |
| CET-070 [派发回执与撤权](../../packages/bot-runtime/test/dispatch-config-round2.test.mjs) | Linux 原文件 4/4 通过。控制器与服务均拒绝旧文件引用，另一台电脑的授权不影响结果。[预览](../../apps/mobile/test/private-approval.test.mjs)覆盖重试重新解析、撤权关闭和拒绝旧资源读取。Windows 原生 SQLite 临时库清理仍可遇到文件占用。 | 两台实际电脑仅撤销原机权限，在手机上核对旧卡、正在预览的文件和重试。 |
| CET-071 [工具轮历史](../../packages/bot-runtime/test/cet071-tool-history.test.mjs) | 新增 14 项通过。`node packages/bot-runtime/test/cet021-bench.mjs --live` 离线层 100/100，采用 `estimateTextTokens`。另以脚本响应分别接入 Chat 和 Responses 本地 HTTP 回环，各四档配置均收到上一轮问答，派发轮 GitLab 新增读取为零。 | `CET021_LIVE_*` 未配置，真实 Magpie 层跳过。待实测原三条路由的重复读取、请求步数、输入量和耗时。 |
| CET-072、CET-073 [工作台队列与团队](../../apps/mobile/test/platform-business.queue.test.mjs) | 对照 DSH `0.3.0-rc.4` 的消息来源和事件时序。已验证内部通知不计数、混合队列编辑和介入、重连恢复、模式切换静默、失败回读及未知事件降级。 | 在真机确认实际通知送达、权限变更、开关持久化和重新进入会话的显示。 |

`pnpm test:bot` 在 Linux 通过 2327 项、失败 0 项。两项可选 Chrome 用例在 Windows 补跑通过。`pnpm test:app` 通过 2329 项、失败 0 项，因缺少真实会话样本跳过 1 项。Bot 构建、工作区与 App 类型检查、Android JS 导出通过。未构建 APK，未安装或部署。

`pnpm verify` 首次在 Bridge 的换行断言与回环超时处中止。隔离副本使用 Git 原始换行并降低并发后，Bridge 套件通过 1378 项、跳过 17 项，兼容探针 49 项通过。后续分模块检查中，Gateway 首轮失败的浏览器及环境用例已分别在 Windows Chrome 与 Linux Chromium 复测通过。Windows 下受符号链接权限影响的部署用例在 Linux 通过，Caddy TLS 在 Windows 通过。

## Bot 请求授权与上下文

2026-12-19 在 `989afa3` 加工作树增量上，使用隔离账本、脚本模型、本地 WebSocket 和两种 HTTP 回环适配器验证[请求和补载](../../packages/bot-runtime/test/p2-engine.test.mjs)、[调度限制](../../packages/bot-runtime/test/p2-dsh-engine.test.mjs)、[双账号连接](../../packages/bot-runtime/test/p2-transport.test.mjs)与[来源过滤](../../packages/bot-runtime/test/p2-access.test.mjs)。动态选择、预算和稳定前缀默认关闭。个人私聊人格可回退。App 通过独立副本 Android JS 导出。真实模型生成、人工盲评、供应商缓存、计费、真机与真实外部调用仍待授权验证。

[成本夹具](../../packages/bot-runtime/test/p2-cost.mjs)按 `o200k_base` 对实际序列化请求离线估算。B7 四组系统文本为 333、333、413、413，工具为 746、1322、2569、2569。含封装输入 1166、1742、3072、3077，与设计样本各差 4。以脚本 chat 冷样本为例，静态授权、动态、全开整轮输入分别为闲聊 1742 / 318 / 418，个人委托 12211 / 5091 / 5591，连续追问 956 / 956 / 1156，模糊请求 2658 / 835 / 1035，16 个 MCP 先发现再读取 4252 / 1510 / 1810，长历史换题 3280 / 2432 / 524。个人委托核对主机、工作区和会话后排队，需 5 次模型请求，超过建议的 2～3 次。模拟任务完成率不代表真实生成质量。

同一基线修复后，[双通道委托](../../packages/bot-runtime/test/p2-delegation.test.mjs)的三句非委托在两档配置下，个人入队与普通派发各从 6 次降至 0 次。[同服务查询](../../packages/bot-runtime/test/p2-mcp-actions.test.mjs)在四条路径的模拟更新从 4 次降至 0 次，四次本地已审核读取都返回证据。[换题约束](../../packages/bot-runtime/test/p2-constraints.test.mjs)在开启预算时从 0/2 保留到 2/2。静态 16 服务闲聊整轮输入从 2078 降至 1166，明确指定单个服务从 4260 降至 2550。上述数字只反映离线夹具。自定义 MCP 升级须核对[本地动作绑定](../bot/architecture.md#113-自定义远程-mcpoauth-21--bearer--headers)。

下表记录修复后全开配置的 Chat 离线样本。输入按整轮累计，材料含用户与工具内容，附件为零。调用数分别统计模型请求与模拟业务执行，另计的工具发现见脚本 `discoverySteps`。冷、暖分别使用新引擎和复用引擎的新话题。首字为脚本模型首段文本，单位毫秒，每组 3 次，P95 取最大值。供应商缓存与费用未知。

| 场景 | 系统 | 工具 | 材料 | 封装 | 首请求输入 | 整轮输入 | 输出 | 模型 / 业务 | 冷 P50 / P95 | 暖 P50 / P95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 闲聊 | 333 | 1 | 26 | 58 | 418 | 418 | 2 | 1 / 0 | 3.4 / 3.5 | 2.5 / 2.7 |
| 个人委托 | 1875 | 1920 | 1356 | 440 | 850 | 5591 | 199 | 5 / 7 | 12.1 / 38.7 | 10.4 / 11.4 |
| 审批恢复 | 1125 | 1152 | 507 | 222 | 855 | 3006 | 102 | 3 / 2 | 13.7 / 15.8 | 13.9 / 14.9 |
| 指定 MCP | 666 | 118 | 141 | 129 | 481 | 1054 | 34 | 2 / 1 | 5.5 / 11.0 | 4.5 / 6.5 |
| 发现后读取 | 999 | 211 | 386 | 214 | 511 | 1810 | 75 | 3 / 1 | 8.1 / 8.5 | 5.4 / 5.7 |
| 追问 | 666 | 112 | 185 | 193 | 535 | 1156 | 31 | 2 / 0 | 4.6 / 5.7 | 4.9 / 6.4 |
| 模糊请求 | 666 | 94 | 146 | 129 | 513 | 1035 | 46 | 2 / 0 | 5.4 / 6.1 | 4.4 / 6.4 |
| 长历史换题 | 333 | 1 | 66 | 124 | 524 | 524 | 2 | 1 / 0 | 2.9 / 2.9 | 2.7 / 3.8 |

修复前后各 468 个脚本样本均成功，额外澄清为零。两版静态配置各有 144/156 条超过夹具首请求建议值，主要来自工具定义及历史材料。两版动态与全开配置都没有首请求超额。个人委托仍保留主机、工作区与会话核对步骤。

## 移动端会话菜单与 Bot 设置

### CET-029 与 CET-030 图标、状态和交互反馈

2026-12-27 在 `e7c7f202` 加本地工作区变更上核对[图标与交互回归项](../app/ui-regression.md#cet-029-与-cet-030-图标和交互)。应用内图标、Android 桌面单色层和通知资源、双首页、会话恢复、听写与附件、审批、派发、文件、接管、设置与授权已按确认稿调整。彩色桌面头像保持原样。只有本机待发支持重新排序，电脑发送队列遵守宿主顺序。任务中心仍从获权的 Bot 私聊进入。未更改线协议或发布版本。

| 验证 | 结果与边界 |
| --- | --- |
| `pnpm typecheck:app`、`pnpm --filter @dsh-mobile/mobile export:android` | 通过。Android 导出 1 个 Hermes 包和 150 项资源。两端使用相同的锁文件，正式依赖新增 `react-native-svg` 15.16.0 |
| `pnpm test:app` | 使用 Node 26、pnpm 11.7.0，以 `NODE_PATH` 加载隔离的 React 与 react-test-renderer 19.3.0，设置 `EXPO_PUBLIC_CETUS_DISPATCH_CONFIG=1`。Ubuntu 22.04 与 Windows 逐文件核对 964 个 App 文件，均加载两条本机会话回放。Ubuntu 2,383 项全部通过，无跳过 |
| Windows 回归 | 全量 2,364 项通过，19 项失败，无跳过。[派发卡](../../apps/mobile/test/p4-dispatch-card.test.mjs) 10 项、[跟进回环](../../apps/mobile/test/p5-loop.test.mjs) 9 项在[清理临时数据库目录](../../packages/bot-runtime/test/p456-transport-fixture.mjs#L95)时发生 `EPERM`，与下方 CET-074 记录的失败位置一致。保留清理和断言。此后仅精简派发勾选提示，Windows 补跑 30 项全部通过，Ubuntu 再次全量通过 |
| 原生包与预览 | 预构建后执行 `:app:assembleDebug -PreactNativeArchitectures=x86_64` 通过，调试包包含 8 个通知矢量资源。[更新器 JVM 测试](../../apps/mobile/modules/dsh-mobile-native/scripts/test-updater.ps1)通过 15 项。`pnpm --filter @dsh-mobile/mobile test:preview:browser` 在 Edge 通过 14 个场景，包括本地图片、PDF、图表及模拟远程画面的缩放与坐标检查 |
| Android 16 隔离模拟器 | 调试包加载真实 React Native 组件和本地示例数据。浅色与深色各核对 88 个图标。复核无缓存重连、离线阅读与手动发送、设置、资源授权、审批提交、派发前核对和任务回执。320dp 大字下发送选项、停止与排队同排，停止与排队间距 6dp。390dp 首屏能完整显示派发核对框，勾选后才允许确认 |

待真机验证桌面遮罩、通知投递与锁屏隐私、横屏与输入法、TalkBack、系统触感、麦克风、弱网恢复及远程电脑的接管和急停。模拟器与合成画面没有验证真实推送、网络或宿主执行。本轮未制作签名发行包，未安装到用户设备。

### CET-074 Android 工作区验证

2026-12-26 以本地 `master` 的 `1296173c` 加本轮工作区变更核对 [21 个路由、62 组入口和原审查之后的增量](../app/ui-regression.md)。本地已有弱网与锁屏恢复、CET-057 回合审批和 CET-075 审核模型选择。三项私聊开关仍按构建限制、本机偏好、重启及节点协商生效。未更改版本、协议、网关或节点代码。

| 核对方式 | 结果与边界 |
| --- | --- |
| `pnpm typecheck:app`、`pnpm --filter @dsh-mobile/mobile export:android` | 通过。Expo 为 Android 导出一份 Hermes 包及 150 项资源，未构建签名发行包 |
| `pnpm test:app` | Node 26.15.1、pnpm 11.7.0。独立 Ubuntu 22.04 环境对照当前 App 源码与测试逐文件一致，2,328 项全部通过。Windows 同一工作树通过 2,306 项、失败 22 项。两边均无跳过。复验时通过 `NODE_PATH` 加载隔离安装的 React 和 react-test-renderer 19.3.0，设置 `EXPO_PUBLIC_CETUS_DISPATCH_CONFIG=1`，未变更仓库依赖 |
| Windows 基线与差异 | 改前 2,255 项中通过 2,228 项、失败 22 项、跳过 5 项。改前和最终失败都在[派发卡](../../apps/mobile/test/p4-dispatch-card.test.mjs)和[跟进回环](../../apps/mobile/test/p5-loop.test.mjs)各 11 项，均为 [SQLite 测试目录清理](../../packages/bot-runtime/test/p456-transport-fixture.mjs)报 `EPERM`。未跳过清理或删减断言 |
| 异常与回执 | 复跑中另发现关闭派发时旧话题的授权通知会触发并发读取，令关闭回执失效。已用[固定顺序测试](../../apps/mobile/test/p5-store.test.mjs)复现并修复，保留未知结果与重新核权。Windows 关联测试 175 项通过。Linux 切空间、撤权和回执顺序 6 项连跑五次均通过 |
| 同机整屏 | Android 16 模拟器使用实际 React Native 组件和合成数据。390dp、320dpi、系统 1.0 倍和 App 标准字号下，单行光标上下各 10dp，工作区选择器整行 390 × 50dp。任务样例显示完成 2/6、加权 56%、两项并行。另对照 320dp、系统 1.3 倍加 App 大字、深色和强制横屏，并检查混合置顶、个人创建、电脑详情。320dp 上翻时回底箭头原先遮住时间，复拍后与更多操作热区间隔 13dp，点击回到最新。带剪贴板的额外复制按钮由组件测试覆盖 |
| 读屏与输入 | TalkBack 16 键盘焦点抽查了回复菜单、会话、排序把手、创建及显示名输入。回车可打开工作区选择器与进展报告。工作区行曾需 17 次 Tab，面板初始焦点框覆盖全屏。Gboard 英文键盘实测输入、换行、收起再编辑，未发消息 |

对照使用同一份旧原生壳 0.6.7（21）及隔离测试入口。旧壳缺少当前的系统栏接口，键盘收起时的默认 12dp 边距不足。主对照统一传入系统实测的 24dp，横屏保留状态栏。现行原生壳、真机安全区、中文输入法、完整朗读顺序、触摸双击和自定义动作仍需实机复验。未连接真实平台、宿主或 Bot 节点，未做跨网、实际审批和派发、推送、OAuth、Mac 接管或安装器验收。

### 相关功能既有验证

私聊修复回归覆盖缩进围栏分片、同文终帧和重读历史的一致性，以及审批关闭后的旧事件重放。在 `24889f1` 加工作树增量上，运行 `node --test apps/mobile/test/bot-reply-{stream,table,identity}.test.mjs`，通过组件夹具检查显示、复制与分享参数，通过本地 WebSocket 检查卡片和实际重连订阅。未执行真实审批。

CET-18 核查与修复已覆盖多步工具调用回合 `extractMessageText` 优先读取 `parts` 全段正文（修复仅取 `content` 导致历史丢失前段）以及 `bot/turn/subscribe` 回放与实时扇出的顺序竞态（修复中间增量因先收到高序号帧而被丢弃），并补充 [Bot Runtime 回归](../../packages/bot-runtime/test/stream-history-consistency-cet18.test.mjs)与 [App 流式一致性回归](../../apps/mobile/test/bot-stream-consistency-cet18.test.mjs)。审批恢复回合在 Mastra 存储中按 `responseBoundary` 拆分为两条助手记录，拼接正文与流式/终帧一致；真机 Markdown 重排、首泡扩宽及录屏对照仍待 Android 真机验收。

Android [Bot 私聊回复与阅读定位](../app/development.md#私聊回复与阅读定位)随新版私聊开关启用，关闭后使用旧视图。2026-12-19 在 `24889f1` 加工作树增量上验证了[分片与终帧](../../apps/mobile/test/bot-reply-stream.test.mjs)、[测量与展开](../../apps/mobile/test/bot-reply-table.test.mjs)、[身份和重放](../../apps/mobile/test/bot-reply-identity.test.mjs)、[阅读锚点](../../apps/mobile/test/bot-reading.test.mjs)、[组件回退](../../apps/mobile/test/bot-reply-group.test.mjs)和 App 类型。隔离副本执行 `pnpm --filter @dsh-mobile/mobile export:android` 生成 Android Hermes 包。四种 Node 合成压力场景各跑十轮虚拟时钟及一轮 60 秒实时输入。表格字宽和滚动位置由夹具模拟。APK、真机尺寸和手势、TalkBack、系统分享与剪贴板、真实授权环境及 Release 新旧路径帧间隔、绘制延迟、内存和锚点误差仍待验证。

工作台会话长按管理、列表级排序筛选、常用 Bot 和设置直达已做组件回归。实际设备上的双模式滚动位置、拖拽与下拉刷新互斥、系统返回及读屏排序仍待验收。

## 个人远程工作台

[个人队列](protocol.md#个人工作台队列)、工作区调度和 DSH Web 面板处于隔离候选验证阶段。此前在 DSH `0.3.0-rc.4` 的隔离 Web 与 Chromium 上验证了加载及队列操作，授权和节点使用测试数据。当前 [RC1 实装](#bridge-宿主适配-cet-076)未覆盖这组联合验收。真实 Android 设备、本人审批和实际网络下的多端联合验收仍待完成。

当前源码为 App 0.7.17 / Android versionCode 43、Bridge 2.1.0、Gateway 0.2.0、Bot Runtime 0.1.0。环境结论以目标部署、实际宿主和设备记录为准。[发布规范](../releases.md)

## 三端弱网恢复

回归用例覆盖[工作台回切与乱序响应](../../apps/mobile/test/platform-session-windows.test.mjs)、[断线续写与离线待发](../../apps/mobile/test/platform-cached-chat.test.mjs)、[亮屏与联网探测](../../apps/mobile/test/platform-heartbeat.test.mjs)、[首屏记录复用](../../packages/dsh-mobile-bridge/test/session-resume.test.mjs)、[Bot 双入口](../../apps/mobile/test/bot-route.test.mjs)、[私聊与群聊重连](../../apps/mobile/test/bot-reconnect.test.mjs)和[单一候选电脑的预检](../../packages/bot-runtime/test/p3-dispatch.test.mjs)。合成数据可验证请求次数和帧大小。目标网络需另测 Android 真机锁屏、切换 Wi-Fi 和蜂窝网络、实际直连和中继占比、长消息定位、输入法焦点及公网回退。

隔离环境已验证[主机认证、断流接续和拒绝重放](../../packages/dsh-mobile-bridge/test/platform-control.test.mjs)、[恢复调度与授权截止](../../packages/dsh-mobile-bridge/test/control-recovery.test.mjs)、[手机重试与材料复用](../../apps/mobile/test/platform-connection-recovery.test.mjs)。真实宽带中断后的恢复耗时、前后台切换和真机体验需在新版部署后核验。参见[兼容与回退](compatibility.md#弱网恢复与回退)。

## 当前实现

合成测试覆盖歧义队列保留、文件记录按序核对和后代状态未知时继续占用。原票据纳入、真实读取、系统隔离和跨进程终止仍待现场验证。

历史任务自动撤权保护本人接续，无法精确停止时保留诊断。执行隔离检查、绑定拒绝和附件回执由独立适配器验证。当前未开放生产任务执行或附件输入，尚需实际宿主提供原回合取消、后代终止与文件纳入证明。

P4～P8 已合入，见[当前进度](../开发设计/Cetus多端智能调度与资源管理/10-实施计划与验收方案.md#当前进度)。任务链路接通[节点暂存](../shared/protocol.md#节点暂存p5)与 P4 任务事件流、App 任务详情的暂存与提交，以及 Bridge 受管入口的可选[主机资源互斥](../bridge/development.md#主机资源互斥)。以真实协议、节点账本、App store、回环 WSS、合成宿主和临时 SQLite 验证暂存、编辑、重启、复联复核、撤回、补投影、子进程强停、旧端游标、撤权和显式提交。在[队列联测](../../tools/bridge-probe/p456-queue-e2e.test.mjs)和[任务中心联测](../../tools/bridge-probe/p4a-task-center-e2e.test.mjs)中，暂存、编辑、撤回产生三个事件，复联只查不发，本人确认后只提交一次，撤权后不查不发。节点 `dshDispatch.taskQueue`、受管写入均默认关闭，生产 Bridge 未配置占用库，无自动派发、重试或并发写。安装版、双机、外网、真机与物理断电未验收。

| 能力 | 当前入口和边界 |
| --- | --- |
| 公网平台、登录、手机审核、overlay | Gateway 提供账号关系画布、原地审核、拖拽关联与 App、Bridge API。审核后代发一次性入网凭据，按实际 Cloud 登记确认节点，停用后通过 outbox 追踪云端删除。[网关运维](../gateway/operations.md) |
| 平台签名信任与自动密钥轮换 | Gateway schema 15：root 只签 keyset 文档，`dsh`/`bot` leaf 钥自动轮换，文档每小时重签；Bridge、App、bot-runtime 按 root 签名应用文档、离线后自动恢复；管理台“签名与信任”页、`/healthz/trust` 与管理员 `system/trust` Webhook 提醒。[平台协议](platform.md#签名信任与密钥轮换) · [运维](../gateway/operations.md#签名信任运维) |
| P5 资源拒绝与查证 | [可信拒绝回执](protocol.md#主机资源拒绝回执p5)区分资源被占用和资源核验未通过，只有确认未投递才显示未执行。受理后丢包保持待核实，只查原命令。占用探针限隔离注入，生产、双机与真实外部占用未验收。 |
| P6 独立事项计划与资源认领 | 共享协议、Bot Runtime 和 App transport/store 已接入可选 `bot/v1/coord-plan`、依赖图校验、同资源串行认领、部分结果汇总、逐项取消幂等和重启后未知恢复。专项测试覆盖环路、同树冲突、不同资源并行、撤权边界和旧端降级。Bridge 真实派发、双机、安装版、外网、真机与物理断电仍待现场验收。 |
| CET-046 个人知识库 | `e7c7f202` 上的工作树改动，2026-12-27。App [知识库入口](../../apps/mobile/src/screens/BotKnowledgeScreen.tsx)统一管理独立的 Obsidian 和 Notion 库，两端不互传。Windows Node 26 下 `pnpm typecheck`、`pnpm typecheck:app` 和 `pnpm --filter @dsh-mobile/mobile export:android --max-workers 2` 通过。Linux Node 24 下 App 和 Bridge 各自执行 `node --test test/*.test.mjs`，分别通过 2354、1387 项，跳过 6、17 项。随后增加远端失效处理，App 相关回归 124 项通过。Linux Git 2.39.5 下 `node --test --test-isolation=none --test-concurrency=1 packages/bot-runtime/test/cet046-*.test.mjs packages/bot-runtime/test/knowledge-*.test.mjs packages/bot-runtime/test/obsidian-*.test.mjs packages/bot-runtime/test/p7-*.test.mjs` 通过 231 项。其他轮次各出现过一次摘要缺失和模拟绕过路由绑定后未拒绝的情况，两项单独复测各三轮通过。另用[空历史用例](../../packages/bot-runtime/test/p7-e08-engine.test.mjs)复现绑定检查遗漏，修复后 `node --test --test-concurrency=2 packages/bot-runtime/test/p7-e08-engine.test.mjs packages/bot-runtime/test/cet046-*.test.mjs packages/bot-runtime/test/p7-transport-*.test.mjs` 通过 63 项。签名回环、模拟 Notion API 和临时 Git 仓库覆盖登记、空间授权、只读访问、预览确认、撤权、冲突及失联查证。真实 OAuth、生产 Git 权限、双电脑和 Android 真机仍待验收。 |
| P6 知识库隔离 | [知识库服务](../bot/architecture.md#p6-隔离知识库服务)经 `bot/v1/knowledge` 接入 App 与路由回合，默认关闭。合成环境以回环 Gateway、真实节点与 App store 验证空间授权、双库只读快进、旧库保护、Notion 专属授权、根页、移动与撤权、模板取消、模拟 Notion 根页和临时主机提交回执，以及 Obsidian 只读同步零提交零推送和跨空间转移单次写入。合成仓库复现 Git 更新时普通文件的临时双链接与零链接。扫描间隔缩短至 1 ms 后，第 32 次加压试验捕获 `.git` 下瞬时符号链接，即使复查时已消失也按 `unsafe-vault` 拒绝，仍可能偶发同步失败。历史失败缺路径，无法确定是否同一原因。真实 Notion 上游、只读 Git 凭据、真机及 M2 现场验收未做。 |
| P7 空间与记忆隔离 | [空间路由](../bot/architecture.md#p7-空间路由与记忆隔离)已接入传输层、App（空间选择、记忆管理、知识库、转移确认）与 Gateway [空间策略](../gateway/operations.md#空间资源策略)，节点开关默认关闭。跨端演示 `tools/bridge-probe/p67-spaces-e2e.test.mjs` 覆盖 E08–E10 合成场景：两空间互不命中、伪造目标被拒、撤权中止在途回合、旧端降级与设备切换。同账号同 Bot 的两空间夹具覆盖话题主空间、临时上下文、历史 FTS 与短词、摘要、模型请求、自动提取、定时任务、存量分类与回退、跨空间转移预览及单次确认，未归类记忆不注入；构建节点后运行 `node --test packages/bot-runtime/test/p7-*.test.mjs`。未部署，M2 待现场验收。 |
| 研发环境 | [个人管理台](platform.md#个人研发环境)、Bridge 只读观测与 Bot 授权摘要已在[隔离夹具](implementation-facts.md#环境检测验证边界)验证。未部署，个人库拔盘联验、安装版、Windows 实机与双机仍待验收。 |
| 环境初始化（P8） | [协议](protocol.md#环境初始化)、本人管理台计划与审批、Bridge 只读预览已在[隔离夹具](implementation-facts.md#环境初始化验证边界)验证。执行器、恢复与回退只以假工具在临时目录运行，生产接线只预览、不执行。未部署，真实试验主机、Windows 实机、真实 git/uv/poetry 未验证；P5 `TaskResourceClaims` 占用只有同一临时账本的合成适配测试，生产接线未验证。 |
| Skill 审核与签名分发 | [共享契约](protocol.md#审核与签名分发)和 [Gateway 授权](platform.md#skill-元数据)已用临时 HTTPS、独立库、合成目录、两台虚构主机及节点验证上传、审核、配置、发布、逐目标签名、分块下载、撤权和回报对账。未部署，未接管真实目录或验证宿主隔离。P1-E 已接入端侧：Bridge 默认关闭，在独占实例的独立受控目录安装并经 DSH 动态提供者发现，Bot 节点按配置空间做声明式投影，管理台展示差异与实装，App 两入口共享开关。以临时 HTTPS 联调两台虚构主机与节点，DSH 注册表为夹具。未验证在用 DSH、Windows 文件占用与 Junction、真机和部署。P1-F 已实现编辑区监听与扫描上传、同基线冲突三方确认、个人副本与上游跟踪、回退、本机卸载、全局下架和恢复，管理台与 App 提供对应入口。以临时 HTTPS 联调两台虚构主机与节点，并加载 P1-E 消费端验证混用。macOS 实际文件监听已测，Windows 与 Linux 监听差异、在用 DSH 热加载和真机未验证。P1-G 补齐验收证据：[隔离验收](../../tools/bridge-probe/p1g-acceptance.test.mjs)覆盖 P1-E、P1-F 的 Bridge、Bot 与 App 构建混用，离线补齐，安装失败与回退的区分，账号、成员、端点、授权代次和节点授权的撤销，原入口恢复，状态丢失后的补装，以及 v23 → v22 回退演练。[E01 安装版演练](../../tools/bridge-probe/e01-installed-drill.mjs)在 Mac 外置盘的独立目录中加载已安装 DSH `0.2.2-rc.4` 的 `SkillRegistry`，第二台主机为模拟端，Gateway 为临时库，未接入在用 profile 和 Gateway。实测发现：DSH 用户根中的同名条目会覆盖受管条目。Windows 真机、在用 Gateway 部署、多进程忙闲和 Android 响应头仍未验证。P1-H [个人技能库模式](protocol.md#个人技能库模式)已实现，Gateway 与 Bridge 默认关闭：用户根即受管目录，接管前备份，自动发布到本人所有电脑，冲突不覆盖，单目录删除待确认，批量缺失或拔盘暂停，离线和 403 不删本地文件；同步工具写操作须经 DSH 审批；Gateway 支持修改种类，Bot 只读显示「Bot 发起、电脑执行」的缺项。功能在临时目录、临时 SQLite、HTTPS 和 Chromium 中验证。2026-12-12 已部署到在用 Gateway 并开启库模式（`9658c16`，schema 23），尚未接入真实用户根、在用 profile、Windows 和真机。CET-058 / CET-059 增强已合入本地工作区：新增脱敏 `library/health` 心跳与 `hostsHealth`（加性表，不升 `user_version`）、DSH Web / Gateway 管理台 / App 分层只读健康面板、逐 slug 同步回显、`retry`、子集接管与排除、显式外部导入、树摘要 `preview-stale` 拦截、即时 `resolve(gateway)` 落地、缺候选 `upload-conflict` 引导与无基线两两 `diff`，均已在隔离测试中验证，未部署或实机验收。 |
| NAS 共享目录 | Gateway 核对账号、当前手机与指定读取实例的权限，Bridge 从本地只读挂载提供目录和流式分片文件读取，App 使用当前连接浏览并支持流式写入本地缓存后导出。[平台协议](platform.md#nas-共享目录) |
| 托管实例与 `mobile/v3` | App 登录后优先经 `POST /api/v1/business-connect` 单次持钥请求获取绑定、短期租约与在线状态（遇旧版 Gateway 自动降级为并发 `/business-bindings` + `/business-leases`）并接入 `/mobile/v3`（已完全移除废弃的 `mobile/v2` 链路）。生产固定 owner 验证宿主 provider、物理历史域、认领和当前 checkpoint；共享及模式转换受完整协调门控约束。[平台协议](platform.md) |
| Android 交互反馈 | 工作台待处理折叠和排序、聊天进度与摘要、转轮标记、面板拖动和文件预览转场已接入。已验证 Android JS 导出、原生模块调试单测与 ARM64 Debug 构建。键盘跟随、预测返回、触感、读屏与流畅度待真机验收。[界面规范](../app/ui-style.md) · [设备回归](../app/development.md#验证范围) |
| Android 首页与会话窗口 | 曾连接电脑的有效登录可直接进入首页，连接恢复与前台探活异步/事件驱动执行。首页按工作区层级树查看在线及本机加密缓存会话、待处理事项和会话搜索。开发树的[首页任务中心](#cet-031-和-cet-084)在前台按需读取获权电脑与 Bot 的摘要，逐笔回到原对象。离线缓存会话支持向本机加密离线待发队列写入、编辑和删除消息，恢复实时连接后在输入区上方以确认条显式人工确认发送（严禁自动重放）。会话时间线提供富 Markdown、行内折叠工具、命令结果、实时思考、「记录转轮」与悬浮定位钮，顶栏使用带状态环的助手头像，输入区提供模型、思考强度、权限预设、拍照、相册、文件、`@` 引用、`/` 命令与技能，以及排队和介入。组件统一定型为 `ui/codex` 风格。[App 使用](../app/usage.md#实例会话与文件托管首页) |
| [工作台会话协作](../app/usage.md#任务进度和会话活动) | 已接入加权任务进度、分层报告图与子报告、讨论及控制请求、会话详情中的 Agent Team（含错误分类与回读对账，CET-14）、新建会话草稿三态 Team 首发前预设及空白主会话授权核对（CET-015、CET-081）、独立子代理会话和任务输出页。新接口限独占实例所有者，不改 `session/create` 线协议。隔离单测已覆盖错误细分、协商交集、应用回读顺序与失败重试不重发；真实 DSH 与 Android 联调待验收，重点核对旧端降级、权限撤销、暂停生效、团队模式读回与报错码、新建会话 Team 首发、子代理唤醒、回执丢失及窄屏图表。 |
| Bot 任务进度事实来源 | 仅在宿主提供 Timeline 且满足相应授权时，工作台 `session/timeline/get` 和独立 `session/timeline/summary` 才可读取时间线。本次 [RC1 实装](#bridge-宿主适配-cet-076)没有该服务。`bot/v1/coord-view` 只表示 Runtime 协调账本，当前没有通过 Bridge 暴露 Timeline revision、宿主 ETA、`timeline_pull`、watch 或事件游标。summary handler 已 fail-closed 要求 Timeline capability、lease/policy scope digest、workspace owner 和可信 projection verifier。缺少真实 verifier 时保持拒绝，整体保持 `review-required`。详见[时间线进度规范](timeline-progress.md)。 |
| Android 会话面板、压缩与回合 diff | 外观支持独立开关，关闭时入口移至右上角会话详情。顶部卡片显示时间线或原计划与待办，以及会话活动。`/compact` 使用独立长操作时限，回合文件变更使用 `workspace/changes` 和原生快照；协商 `workspace/git-diff` / `workspace/tree` 后在会话详情开放工作区累计 Git Diff（复用 `TurnDiffModal` 高亮、横屏与行引用）及只读文件树与代码预览（复用 `DeliverablePreviewModal`）。具备宿主能力时支持从已验证回合结束事件分叉。[App 使用](../app/usage.md#实例会话与文件托管首页) |
| Android 手机横屏 | 支持隐藏顶部状态栏、电脑侧栏收起、紧凑聊天和右侧详情、Bots 顶部置顶区，以及设置首页的响应式入口布局。目标设备上的正反横屏、刘海和系统导航样式、软键盘与横屏可读高度待验。[手机横屏](../app/usage.md#手机横屏) |
| Android 设置、账号与电脑管理 | 首页侧栏提供账号、NAS 文件、本机助手、电脑管理和设置。支持 App 内改显示名称与改密并安全退役会话；电脑别名与图标偏好保存在本机；设置涵盖通知与后台、手机能力与授权、外观与显示（会话头像可选与 Bot 共用的13 款 Q 版预设或相册图片，支持自定义名称）、关于与更新。[App 使用](../app/usage.md#侧栏账号与电脑管理) |
| 通知 | 已接入逐台后台连接、纯 Bot / 无 GMS 免 Tailscale 轻量后台保活（`mode = "events"`）、统一轻量事件流（`app-events/v1`）、前台顶部横幅、隐私两档（2A）、本地未读红/灰点（4A）、全局免打扰与静默时段（4-DND-A）、对象静音（含协作群 `@我` 穿透）、三轨前缀隔离（DSH/Bot/群聊）、本机试发、可选 FCM 与零正文外部 Webhook（含 Bot 独立筛选与群聊）。后台服务汇总当前连接与事件流状态；真机验收状态见下文。[安全模型](security.md#通知与后台操作边界) |
| 交付物和聊天导出 | 会话交付物可离线渲染 Markdown、HTML、代码、图片、表格和 PDF；Office 依赖可选宿主转换，本地脚本、样式和图片依赖可选 `file/resource`；大文件原样下载流式写入本地临时文件后经系统 SAF 导出。对话可先预览 Markdown 再保存。[App 使用](../app/usage.md) |
| 独立 Bot 运行时与双形态 App（V1 代码基线） | Gateway 双轨控制面（v12 起，统一签名信任 v15，账号级 Bot 权限/模型池/UTC 用量治理 v16）、Bot 对象由统一 keyset 的 `bot` 域 leaf 钥签名，零正文 Bot 推送；`packages/bot-runtime` 独立运行时（`/bot/v1` 双向 Ed25519、`ledger.sqlite`、Mastra `1.86.0`、Magpie `/v1/models` 自动发现、`core + search + browser + schedules + connectors` 账号级策略执行、沙箱 FS 与双库备份）；Android App 两层准入门控（纯 Bot 用户免 Tailscale 入网）、原生 `PublicWssTransport`、双形态首页（顶部 Bots + 按权显隐工作台）、独立 `BotChatScreen`、11 元组 Keystore 隔离加密缓存与 `bpe_/bpd_/bps_` 推送识别。[Bot 架构](../bot/architecture.md) · [App 使用](../app/usage.md#bots-与独立-bot-会话) |
| Android Bot 与群聊气泡 | 空正文的 Bot 记录只显示可用的附属卡片，历史和流式 Markdown 按可用消息列宽测量。已通过本地 Yoga 布局验证、App 类型检查、自动化测试和 Android JS 导出。原故障会话的真机滚动与渲染待验。[App 开发](../app/development.md#平台登录手机接入与托管连接) |
| Android Bot 分组 | 按平台和账号保存在手机上。新建分组后默认展开并显示移入的未置顶 Bot。回归覆盖缺少 Web Crypto、同一时刻创建的 ID 冲突、旧偏好恢复和归组投影。已通过 App 测试和 Android JS 导出，真机待验。[App 使用](../app/usage.md#bot-分组) |
| Android Bot 形象 | 个人 Bot 在 App 内创建，在「Bot 设置」修改名称、头像、装饰与使用说明。创建与编辑共用大预览和两组单选，按可用宽度居中换行。基本角色经平台同步，配件按平台、账号与 Bot 存在本机。显示范围包括 Bots 列表、置顶区、工作台快捷区、会话顶栏和回复署名。会话顶栏及选中预览的配件随头像动效。真机版式与 TalkBack 待验证。[App 使用](../app/usage.md#bots-与独立-bot-会话) |
| 账号级 Bot 管理与全员自建（Schema v16） | 移除静态官方 Bot 与固定模板，所有远程 Bot 均由用户在 App 中自建、定制与删除。`bot-runtime` 支持自动从 Magpie `/v1/models` 发现模型并合并静态元数据后上报节点能力与模型池，同时按 UTC 00:00 周期上报脱敏账号日用量；Gateway Schema v16 在 `/console/bots` 及账号详情「Bot 权限」页集中管理账号托管节点、自建资格/名额（1–32）、功能权限（`search`/`browser`/`schedules`/`connectors`）、可用模型与默认模型分配、每日配额及今日 UTC 用量展示，并通过签名策略下发节点执行（支持停用与重新启用单只 Bot）。[Bot 架构](../bot/architecture.md#10-m45-个人-bot-自建2026-12-01) · [网关运维](../gateway/operations.md#个人-bot-管理) · [App 使用](../app/usage.md#个人-bot-创建与设置) |
| Bot 模型能力热更新 | Bot Runtime 支持从已启用能力发现的 Magpie 路由读取图片输入和思考档位，容器运行中可更新本地 `models[]`，并可用 `exposeToGateway: false` 隔离不参与账号模型池的兼容 provider。发现连续失败两次会清除旧目录并重新上报 Gateway。配套 App 打开模型选择器时直接向 Bot 节点读取选项。自动化覆盖同一连接读取、保存和撤销档位。当前在线容器、真实模型调用和 Android 真机待验。[节点配置](../../deploy/bot-runtime/README.md#模型目录与热更新) · [Bot 模型选项协议](protocol.md#bot-模型选项协议) |
| Bot 公开网页、图片与文档 | 聊天接入公开网页读取，节点配置 DeepSeek API Key 后使用 DeepSeek Search API 搜索。节点按实际模型路由说明图片输入能力。支持图片、UTF-8 文档及文字层 PDF，App 可针对当前消息切换到图片模型。已通过使用受控后端的聊天链路验证，真实 DeepSeek Search、当前部署的视觉路由与 Android 真机待验。[App 使用](../app/usage.md#联网和附件) · [节点配置](../../deploy/bot-runtime/README.md#公网搜索与网页读取) |
| Bot 聊天恢复与来源 | 新节点支持原请求状态查询、按最新消息向前翻页和来源回看。App 包含阅读位置保持、能力示例、独立附件上传进度以及连接器授权入口。Bot 状态、历史和来源已在回环 WebSocket/受控模型环境验证。Android 上滚动锚定、软键盘与真实网络切换待验。[App 使用](../app/usage.md#bots-与独立-bot-会话) |
| 节点侧统一 CLI 连接器（GitHub `gh` / 飞书 / 企业微信） | GitHub 支持设备码 OAuth 与 PAT，飞书和企业微信使用节点 CLI。GitHub 和飞书受控写入需单独开放并逐笔审批，企业微信只读。真实上游服务与 Android 登录待验。[CLI 测试](../../packages/bot-runtime/test/cli-connectors.test.mjs) · [App 使用](../app/usage.md#连接应用) |
| 节点侧 Google Workspace 连接器 | 首次连接默认仅开放主日历只读。用户可分别开启 Gmail、日历和 Drive 的受控写入，每次经私聊审批。Drive 暂停覆盖更新。真实 Google OAuth 与真机待验。[Google 测试](../../packages/bot-runtime/test/google-api.test.mjs) · [App 使用](../app/usage.md#googlegmail--google-drive--google-calendar) |
| 自定义远程 MCP（OAuth 2.1 / Bearer / Headers） | 静态服务确认前不携带凭据探测。工具挂载受服务策略、节点审查规则与当轮请求限制，写入需逐笔审批。真实公网服务与真机待验。[MCP 测试](../../packages/bot-runtime/test/mcp-connections.test.mjs) · [动作筛选](../../packages/bot-runtime/test/p2-mcp-actions.test.mjs) · [App 使用](../app/usage.md#精选官方远程-mcp-服务与自定义远程-mcp) · [节点配置](../../deploy/bot-runtime/README.md#节点侧应用连接器与自定义远程-mcp) |
| Mac 专属 Chrome 与原生窗口保护 | 需安装正式版 Chrome、更新 Runtime、Daemon、签名 Helper 及 App。支持后台页面操作、独立登录、切源接管和受控文件传输。原生窗口归属与输入策略已收紧。此前副屏真机验收不覆盖此扩展，Android 真机、第三方登录、原生应用焦点及部署待验。[专属 Chrome](../bot/mac-computer.md#专属-chrome) |
| Admin 专属 Mac mini 电脑控制（`bot/v1/computer`） | Gateway 仅允许 `role === "admin"` 开启 `permissions.computer`；`bot-runtime` 本地硬锁唯一 `ownerAccountId` 并通过仅宿主机回环映射的 `127.0.0.1:8789` 反向桥接内盘常驻的 `mac-computer-daemon` + 稳定签名 `CetusComputerHelper.app`（双虚拟屏 `1920×1080` + `1280×800 @ (1920, 0)`）；App `0.7.6`（`versionCode 32`）经原生 `BotComputerLocalProxy`（`127.0.0.1` 回环明文 + Tailnet P2P SPKI + 30s 一次性票据）支持横屏实时观看、触控板/直点人工接管、快捷键与红色急停。2026-12-07 已完成 M1–M4 部署（内盘守护进程、本机 `cetus-bot-runtime`、生产 Gateway 升级及 `0.7.6` 发布）与真机验收，核实 `mastra.sqlite` 零 base64 落库。[Mac 电脑控制设计](../bot/mac-computer.md) · [App 使用](../app/usage.md#mac-mini-电脑控制与实时屏幕仅-admin) |
| Bot 通用 Personal Agent 底座（Phase 1：`memory`/`threads`/`agent-profile`/`skills`） | `packages/mobile-protocol`、`packages/bot-runtime` 与 `apps/mobile` 新增三层记忆（L1 账号级 + L2 Bot 级 + L3 按 Token 滚动压缩与 `bot_history_search`，Node 24 SQLite FTS5 `trigram` + 短词参数化 `LIKE` 回退、锁保护、防密钥与防注入、回复胶囊查看/一键撤销）、单 Bot 多话题（列表/新建/重命名/置顶/归档/清空上下文/删话题活跃定时任务保护）、7 层 Prompt 编排（6 套人格预设、8,000 字说明、自动记忆与 L1 继承开关、连接器实时状态摘要、`defaultMaxSteps=30`/上限 `50`）与两段式只读声明式 Markdown Skills（节点公共目录 + 账号私有表覆盖 + 单 Bot 开关，预留 `source='obsidian'` 供 Phase 2 同步）。Gateway 与 Bridge 零改动，全量本地自动化单测、类型检查与 Android JS 导出已通过；签名 Release APK 与真机 UI/生产联调待验收。[Bot 架构 §12](../bot/architecture.md#12-通用-personal-agent-底座phase-1记忆多话题人格编排与只读-skills) |
| Bot 话题自管理（自动命名、另开话题建议） | Bot Runtime 在首个完成回合后按首条用户消息确定性命名自定义话题，并在协商 `bot/v1/thread-suggest` 的单 Bot 交互回合按守卫挂载 `bot_thread_suggest_new`；App 用输入框底栏话题胶囊取代话题栏，并在最新回复下显示可关闭的「另开话题」按钮。当前为本地自动化验证基线，签名 APK、真机界面、真实模型触发效果与已部署节点待验收。[Bot 架构 §12.3](../bot/architecture.md#123-单-bot-多话题threads与上下文重置) |
| Bot 调度 DSH 开发主机（Phase 3） | Gateway schema 18 提供账号 `dshDispatch` 权限和固定 owner 逐机授权（管理员只能撤销），签名策略按需附带 `botHostGrants` / `dshHosts`，并签发 25 秒 `bot-dsh-lease`。Bridge 提供独立的 `/mobile/bot-v1` 准入与方法硬白名单。Bot 节点支持直连和宿主机反向中继两种 Tailnet 传输、读写分离的 DSH 工具、绑定目标的确认卡片和派发回执。App 提供授权页、单 Bot 开关、确认卡片和工作台跳转。已完成本地自动化验证，真实 Tailnet 与真机待验收，见下文。[Bot 架构](../bot/architecture.md#14-phase-3bot-调度-dsh-开发主机) |
| 单账号 Bot 群聊（Phase 4a） | 同账号、同节点的个人 Bot 在一条串行发言链中按 `@` 或群路由发言，通过已认证的 `/bot/v1` 可选能力接入。支持历史与活动链恢复、群记忆、群确认和按权展示 DSH 回执。当前是本地代码及自动化验证基线。签名 APK、Android 真机、真实模型和 Tailnet 待验收，见下文。[Bot 架构](../bot/architecture.md#15-phase-4a-单账号-bot-群聊) · [App 使用](../app/usage.md#bot-群聊) |
| 多人协作群（Phase 4b） | Gateway schema 19 支持真人成员和限时邀请，独立群租约支持没有个人 Bot 的成员。Runtime 提供真人消息实时传递、触发者模型和日配额、权限退役，App 提供创建、加入和成员管理。生产迁移、签名 APK 和多手机验收见下文。[Bot 架构](../bot/architecture.md#16-phase-4b-多人协作群) · [App 使用](../app/usage.md#多人协作群) |
| 账号头像、群聊称呼与正文 `@` | Gateway schema 20 保存账号头像，只对本人和同一有效协作群成员可读。Bot Runtime 经 `bot/v1/group-sender-name` 在个人群用显示名称代替「群主」。App 提供头像编辑、带王冠的真人头像、成员浅蓝气泡和正文内 `@` 候选。当前是本地自动化验证基线（Gateway、Runtime、App 单测与 JS 导出），未做生产迁移、签名 APK 和真机验收。[账号头像](platform.md#账号头像) · [App 使用](../app/usage.md#bot-群聊) |
| 本地助手、手机控制、诊断 | 本地助手接入模型、设备文件和视觉控制，按资源授权，屏幕敏感内容在出站前遮罩。托管 App 未接线远端 DSH 或远端 Bot 手机控制。白名单诊断包由系统选择器保存。[手机控制](../app/device-control.md) |
| APK 更新与版本管理 | 托管 App 从平台 Gateway 获取当前发布，核对签名清单和 APK 字节，再交 Android 检查覆盖安装。Gateway 管理台提供版本库存、制品发布、撤回和原操作核验。可选 Bearer 密钥支持自动创建或复用 App 草稿并暂存 APK。[APK 协议](protocol.md#apk-更新分发) · [发布规范](../releases.md) |

## 多端消息通知与实时送达（CET-19 / CET-20）

Stage 1–4 代码与自动化门禁均已接入工作区（基于 `1af8523` 叠加 Stage 4）：涵盖 Bot 通知 `checkScheduleAccess` 修复与 `online` 透传、前台横幅与统一 6 类直达导航/5 级降级、隐私两档（2A）/全局 DND 与静默时段（4-DND-A）/本地未读红灰点（4A）、三轨前缀隔离（`pe_/pd_/ps_`、`bpe_/bpd_/bps_`、`bge_/bgd_/bgs_`）与 605s 原子去重、群聊推送（个人群与协作群扇出/撤权围栏）、统一轻量事件流（`app-events/v1`，含游标补拉与紧急聚合提醒）、`CetusBackgroundService` 免 Tailscale 轻量保活（`mode = "events"`/`"both"`）与事件流后台本机脱敏通知（`showEventNotification`），以及外部 Webhook 扩展（Bot 独立筛选与个人/协作群零正文 6 通道投递）。

**待人工执行**：签名 Release APK 构建、对应 Gateway / Bot Runtime 部署，以及下表有 GMS 与无 GMS（国产 Android）手机的五场景真机验收（未完成前保留方案稿，不标记真机签收）。

| 编号 | 运行环境场景 | 有 GMS（配置 FCM）预期 | 无 GMS（国产 Android）预期 | 必验防重复与安全项 |
| --- | --- | --- | --- | --- |
| **A1** | **App 前台（非当前会话/已离页）** | 统一事件流实时弹顶部横幅；状态栏不双弹；点击直达目标（6 类全覆盖）并清未读 | 与有 GMS 一致 | 同页同话题抑制；跨话题弹窗；隐私两档切换即时生效；协作群非 `@我` Bot 发言不打扰 |
| **A2** | **App 后台 / 锁屏（进程存活）** | 开保活：事件流实时弹本机通知；未开保活：FCM data-only 唤醒弹通知 | 开统一保活（免 Tailscale）：事件流实时弹本机通知；未开保活：外部 Webhook 送达 | 锁屏严格零正文零来源名；解锁后按 2A 偏好显示来源；事件流与 FCM 同 `eventId` 零双弹 |
| **A3** | **锁屏断网 → 恢复联网** | 联网自动重连并按游标补拉 | 同左 | 历史普通消息静默加未读、绝不逐条补弹；多条未过期紧急审批/确认合并弹 1 条聚合提醒 |
| **A4** | **冷启动（进程被杀后）** | FCM 唤醒原生弹脱敏通知（不拉起 RN），点击冷启动 → 核权 → resolve → 直达目标 | 进程强杀后不依赖厂商 SDK，由外部 Webhook 提醒；用户手动打开后自动游标补拉未读 | 冷启动丢弃旧进程 `bootId` 遗留动作；登出/切号/撤权后迟到通知静默丢弃 |
| **A5** | **免打扰与降级边界** | 全局 DND / 静默时段 / 单对象静音生效；紧急审批穿透可控 | 同左 | 已结算待办点击仍进原会话+Toast；离线进本机只读缓存（协作群提示节点离线）；撤权停首页提示 |

## Phase 4a 验收状态

基于提交 `bff25eb` 的 Phase 4a 工作区变更。本地通过 `pnpm verify`、`pnpm --filter @dsh-mobile/mobile export:android`、`pnpm docs:check` 和 `git diff --check`。App 回环夹具验证群流重连、确认归属和清空后的历史刷新，缓存夹具覆盖成员授权、登记和登录变化。SQLite 回归覆盖群作用域与修订、分页、原请求去重、崩溃结算、FTS/短词查找和级联清理。受控模型与回环 WebSocket 覆盖能力协商、跨账号拒绝、发言顺序与交接上限、重连快照、历史刷新和失权中断。引擎夹具覆盖私有工具工厂隔离、群回合确认恢复、配额归属与停止后保存已获知的 DSH 回执。[协议测试](../../packages/mobile-protocol/test/bot-groups.test.mjs) · [存储测试](../../packages/bot-runtime/test/group-store.test.mjs) · [回环测试](../../packages/bot-runtime/test/transport-e2e.test.mjs) · [引擎测试](../../packages/bot-runtime/test/group-engine.test.mjs) · [编排测试](../../packages/bot-runtime/test/group-orchestrator.test.mjs)

| 范围 | 待验证 |
| --- | --- |
| Android Release 与真机 | 构建签名 APK，在目标机验证创建与设置、`@` 发送、多 Bot 流、停止、重连、群记忆、缓存退役及确认卡片。 |
| 真实模型与部署 | 在目标 Bot 节点用真实模型验证串行发言、自动路由和交接工具，以及配额和确认后的恢复。 |
| 真实 Tailnet 和 DSH | 在已获逐机授权的真实主机上验证群确认、实际派发、回执展示与工作台跳转。 |

## Phase 4b 验收状态

本轮基于 `db52574`，覆盖 Gateway 控制面、共享协议、Bot Runtime 与 Android App。本地通过 `pnpm verify`、`pnpm --filter @dsh-mobile/mobile export:android`、`pnpm docs:check` 和 `git diff --check`。自动化采用独立临时 Gateway 和 SQLite、两个独立账号及设备密钥、回环 WebSocket 和受控模型，另有协议、迁移、引擎隔离及 App 状态回归。[端到端测试](../../packages/bot-runtime/test/gateway-e2e.test.mjs) · [群协议测试](../../packages/mobile-protocol/test/bot-groups.test.mjs)

| 范围 | 待验证 |
| --- | --- |
| 双账号 Android 真机 | 在两部已审核手机验证邀请码复制及输入、无个人 Bot 的账号进入群、真人与 Bot 发言、软键盘点名、群设置和前后台重连。检验退群、移出、解散后列表导航、内容退役与本机缓存。 |
| 目标 Gateway 与 Bot 节点 | 在生产库副本执行 18→19 迁移，核对账号权限开关、管理台脱敏解散、真实公网 TLS 下 restrictive 传播及失联新鲜度上限。 |
| 真实模型与公开联网 | 按两个账号不同白名单和日配额验证模型回退、无可用模型拒绝、公开搜索及读取权限，核对节点用量与实际流式中断。 |

## 多端智能调度验证范围

2026-12-16，`9a46e64` 的提交树与 macOS 独立重建树一致。`pnpm verify` 共 3,970 项，3,959 通过、0 失败，11 项因安装版 DSH、真实会话、Android 签名、Windows DPAPI 或 Caddy TLS 环境跳过。任务中心、队列与空间跨端联测独立三轮、与全量并行三轮，每轮 22/22。另跑 [App 重连专项](../../apps/mobile/test/p67-spaces-reconnect.test.mjs) 16/16，覆盖策略查询期间新回合、手动重连和无效列表。专项与全量有重叠。

### 早期隔离验证记录

2026-12-14，P3 第九轮按决策调整（单人全原生能力、Gateway 统一技能库、方案一零改 DSH 源码）在隔离副本落地生产代码并完成全栈验证：在 Bridge 插件内新增 [CordisTaskHost](../../packages/dsh-mobile-bridge/src/task-cordis-host.ts)（基于现用 DSH `0.2.2-rc.4` 公开 Cordis API 实现真实持久化、U1/P0-05 原生崩溃收尾与按根隔离、U2 35 秒单调执行租约止损、逐根撤权与 1 秒重试、目录发现与原生会话续接，开放全量原生能力），并在 `BridgeConfig` 挂载默认关闭的 `platformTaskDiscoveryEnabled` / `platformTaskWritesEnabled`（保持 D2 v1/v2 互斥）；在共享协议与 Bot Runtime 落地 U5 生产发送调用方（新增独立可选能力位 `bot/v1/tasks-execute`、`bot/task/send`、`bot/task/status`、`createDshTaskLookup` 与可选 `dshDispatch.taskActions`，写开关仍默认关闭），通过 `BotDshDispatch.trackTaskOperation` 在策略变更/撤权时立即中止在途 TLS 调用并保留待查证锁；端到端链路直连未修改的 DSH `0.2.2-rc.4` `JsonlSessionPersistence` 与 `Session` 验证所有原生落盘及崩溃收尾事件合法。真实账号/设备/Tailnet/多宿主联调与移动端 UI 仍待真实环境验收。[Bridge Cordis 适配器测试](../../packages/dsh-mobile-bridge/test/task-cordis-host.test.mjs) · [U5 发送 RPC 测试](../../packages/bot-runtime/test/task-send-rpc.test.mjs)

2026-12-14，P3 第八轮在隔离副本处理未决问题并补齐链路验收：只入队未开回合中断映射为不带 `turnId` 但带取消事件递增 `sourceSeq` 的 `cancelled` 终态，解除 `accepted`/`queued` 阻塞并允许 `detach`；宿主启动恢复按根隔离错误；隔离宿主引入锚定最近控制面成功轮询 35 秒的短执行租约与续期，实测断联超 60 秒时宿主在 35 秒内自主停机；大载荷只读 `task/status` 改走摘要查证零分片重传；分片缓冲改用可信时间加单调时钟、独立超时回收并在撤权时立即清除；生产任务源补齐同步 `matchesSnapshot`，`DSH_TASK_WRITE_METHODS` 纳入 `task/context/put`（生产发送调用方仍只出设计未接入）；在节点、Bridge 与接入 `TaskOrigin` 门控的隔离宿主层补齐 `03-1`、`03-2`、`03-3`、`03-场景-1/2/3` 自动化验证（真实安装版 DSH 来源门控与纯 App 界面交互仍未覆盖）。[分片路由测试](../../packages/dsh-mobile-bridge/test/task-route.test.mjs) · [发现开关测试](../../packages/bot-runtime/test/dsh-dispatch-tasks.test.mjs) · [节点调用测试](../../packages/bot-runtime/test/dsh-task-call.test.mjs)

2026-12-13，P3 第七轮在隔离副本补充四项验证。宿主重启后，已开始的回合用原生 `interrupted` 收尾，并返回 `failed`。只入队的输入会被取消，状态保持 `unknown`。约 900 KiB 的正文经真实租约分片上传，正文摘要与原文一致。节点生产发现路径开启 `dshDispatch.taskWrites` 后完成一轮，关闭时宿主零效果。改用 Bridge 真实控制循环后，连通状态下从撤权到宿主撤权约 0.7 秒。断联约 25 秒时，宿主撤权约 31 秒后才确认。[分片路由测试](../../packages/dsh-mobile-bridge/test/task-route.test.mjs) · [发现开关测试](../../packages/bot-runtime/test/dsh-dispatch-tasks.test.mjs)

2026-12-13，P3 第六轮在 macOS 隔离副本串联节点任务服务、本机回环上的真实 Gateway 租约、TLS 回环 Bridge 写路由和独立宿主进程。同一会话三轮追加的终态序号分别为 7、20、28。覆盖丢失回执后的只读对账、重放原帧、载荷篡改、跨任务复用、模型或工具等待期间撤权、撤权投递失败重试、宿主强杀与策略推进。宿主使用离线模型和工具，节点调度仍保持 `enforceableActions` 为空，插件入口未开启写路由。[Bridge 路由测试](../../packages/dsh-mobile-bridge/test/task-route.test.mjs) · [节点调用测试](../../packages/bot-runtime/test/dsh-task-call.test.mjs)

2026-12-13，P3 第三轮在 macOS 隔离副本验证[只读历史原型](../../tools/bridge-probe/task-history.mjs)。版本 4 独占根会话须有外部可信创建坐标、全部输入坐标和物理快照摘要。默认逐步核对助手消息、成功的串行文本工具结果与手动整段压缩，保留压缩前的终态序号。缺少助手消息、输入混杂、继承、未知事件或终态不完整时返回未知。仅旧测试夹具显式使用 `syntheticFixture`，禁止用于真实查证或订阅。重接时从最新快照向前分页，核对物理前缀后只提供事件序号提示。运行 `node --test tools/bridge-probe/task-history.test.mjs` 可复核[解析与通知测试](../../tools/bridge-probe/task-history.test.mjs)。未接入线上查询、持久通知或回执更新。

2026-12-13，P3 D2 基于 `f8caf12` 加第六轮及 D1 快照，在 macOS 独立副本验证[两进程争用、撤权和进程退出](../../packages/dsh-mobile-bridge/test/task-commit.test.mjs)，并用[两端临时库](../../tools/bridge-probe/task-commit.test.mjs)验证先后丢失绑定及消息回执后的只读核对。节点覆盖重试竞态、同步快照与异常历史。使用合成来源和临时签名密钥，未验证真实宿主效果点、真机及部署。

2026-12-13，P3 D1 基于 `f8caf12` 加第六轮快照，在独立副本使用临时 SQLite、合成来源和模拟查询验证[节点原命令查证](../../packages/bot-runtime/test/task-service.test.mjs)。覆盖丢响应、查证期间撤权、并发排斥、子进程退出及显式续发。真实宿主证据、历史端点和真机仍待验证。

2026-12-15，P4 隔离副本（基线 `cdc7214`）用合成来源、临时 SQLite、模拟宿主和回环 WSS/TLS 验证[任务视图、待办关联与交付物快照](protocol.md#任务视图待办关联与交付物快照p4)：只读视图与事件分页、`interactionKey` 关联与唯一结算、离线快照隔离与清除、本机草稿重连核验、声明式导出资格、固定版本分片、摘要发布、撤权与跨作用域探测。`pnpm verify` 通过。真实 DSH 导出、Gateway 限流下的大文件复制、真机预览与保存、部署均未验证；Bridge `platformTaskExportsEnabled` 与节点 `dshDispatch.taskFiles` 默认关闭。

2026-12-13，P3 第六轮基于 `f8caf12` 在隔离副本用合成来源、临时双端 SQLite 和模拟宿主核对[任务来源和并发查询](../../packages/bot-runtime/test/task-service.test.mjs)。覆盖被拒消息的跨任务直接追加、本人重新确认、旧库限制、双连接竞争、Worker 拒绝及同进程不同模块实例。双端查证原命令完成后显式续发，各投一次。未验证真实宿主、安装版或真机。

2026-12-13，P3 第五轮在 `f8caf12` 隔离副本使用合成来源、临时 SQLite 和模拟宿主验证[任务回归](../../packages/bot-runtime/test/task-service.test.mjs)。覆盖选项和清单答复被拒后的禁写、已纳入上下文的限制隔离、查询与上下文变更的两种顺序、双连接写入、子进程中断和原命令恢复。未验证真实宿主和真机。

2026-12-13，P3 第四轮在 `f8caf12` 的隔离副本使用合成目录、双端临时 SQLite 和模拟宿主验证[接管与对账](security.md#当前安全与权限模型)。覆盖读取期间转忙、接管首发、原命令终态先后到达、三轮旧库失去查询入口、混合答复与限制。独立限制分类只在合成来源验证。真实宿主原子准入、过期后重新授权只读核对和旧库失去入口后的恢复仍待验证或实现。

2026-12-13，P3 第三轮在 `f8caf12` 的隔离副本用首轮编译模块生成临时 SQLite 记录并跨版本重开。[任务回归](../../packages/bot-runtime/test/task-service.test.mjs)覆盖运行回执与目录冲突、历史未知命令、重新确认的受理范围和多个待答对象。仅验证模拟宿主和合成来源。过期后的重新授权只读对账待实现，真实受管执行仍关闭。

2026-12-13，基于 `f8caf12` 的本地 P3 源码在隔离副本执行 `pnpm verify`。合成密钥、临时 Mastra 与 SQLite、模拟宿主及子进程强制退出覆盖[任务协议](protocol.md#受管任务协议)、原文复核、分片和重复命令。真实 DSH 的入口展开前来源隔离、动作强制约束、跨重启受理证据、双机固定所有者和真机联调仍待验收。受管执行和自动重试关闭。

2026-12-12，`f3f9d2a`。Windows 已用本机安装的 DSH 模块、仓库 Bridge 产物、回环 Gateway 和模拟节点分别验证[宿主行为](implementation-facts.md#windows-上的-skill-目录与消息受理)与旧通道边界。当前可复用固定所有者授权、带期限的租约、工作台本人待办及声明式 Skill 的连接器检查。受管执行的来源约束与跨重启回执仍缺证据。[Mac mini 环境交接](../开发设计/Cetus多端智能调度与资源管理/02-环境管理与跨平台Skill规范.md#双机环境基线)已确认两个版本的本地 DSH 项目识别和 5.x Worktree。Kingeye 私有依赖、实际模块测试、GitLab 交付及 Mac 上的受管调度仍待验收。技能中心、受管任务通道、离线队列和知识库隔离均未上线。详见 [P0 验证记录](../开发设计/Cetus多端智能调度与资源管理/10-实施计划与验收方案.md#p0-验证记录)。下方 Phase 3 是既有 Bot 调度功能的历史验收。

## Phase 3 验收状态

本轮基于 Phase 2 提交 `2c982d9`（工作区 HEAD 为其后的文档提交 `49d10d5`），Gateway SQLite schema 为 18。以下回环集成与自动化验证已完成：真实 Gateway、Bot Runtime 与两台使用夹具 DSH 控制器的 Bridge 之间的回环集成，覆盖未授权主机不可见、管理员越权授权被拒、办公主机离线时不生成卡片、经确认派发到备选主机、摘要篡改与重复批准被拒、撤销授权后中断在途调用；Schema 17→18 迁移与旧 `dsh` leaf 钥补签；Bridge 准入、白名单、空闲复核与旧 Gateway 登记降级；直连与中继传输的 pin、DNS、转发头、取消与超时；无人值守任务不挂载 DSH 工具；Android 授权页、门禁、确认卡片、回执跳转与 JS 导出。目标环境待验收项如下。[Bot 架构](../bot/architecture.md#14-phase-3bot-调度-dsh-开发主机)

| 范围 | 待验证 |
| --- | --- |
| 真实 Tailnet 派发 | Windows 办公机与 Mac mini 备选机各自运行新版 Bridge 并登记 `botDshEndpoint`，在 Colima `vz` 容器中以 `relay` 模式（宿主机运行 `dsh-tailnet-relay.mjs`）连接真实 MagicDNS 与 SPKI；核对办公机离线时列出 Mac mini 并经确认派发，以及撤销后 30 秒内断流。 |
| 直连模式 | 在具备 Tailnet 路由的运行环境核对 `direct` 模式的 pin 与 DNS 限制。 |
| Gateway 迁移与管理台 | 在生产库副本上执行 17→18 迁移和 `platform-trust-status`，确认新 leaf 钥按计划发布；验证账号详情中的权限开关与逐机撤销。 |
| Android 真机 | 签名 APK 中的授权页、单 Bot 开关、确认卡片、离线主机提示与「在工作台打开会话」跳转，包括尚未接入工作台时的引导。 |
| 真实 DSH 宿主 | 在实际 DSH 版本上核对 `session/create` 带标题、`session/send` 排队、`session/stop` 与 `pending/snapshot` 的行为。 |

## Phase 2 验收状态

本轮基于 Phase 1 提交 `200f7ab`，Gateway SQLite schema 为 17（账号治理自 v16 引入）。本地验证覆盖签名策略与旧版本协商、连接器 HTTP 夹具与撤销、真实 Git 子进程和本地 HTTPS 远端、Skill 差量同步、Mastra 定时只读工具，以及 Android 页面、状态与 JS 导出。以下为目标环境待验收项。[Bot 架构](../bot/architecture.md#13-phase-2-应用连接器与无人值守任务)

| 范围 | 待验证 |
| --- | --- |
| 真实网络与 GitLab | 从目标运行容器访问真实 GitLab，核对公网 HTTPS/443、获准的内网 DNS/端口与证书、实际令牌权限、读取与审批后写入。 |
| 真实 CTeam | 获取目标部署的正式接口契约，按真实映射验证令牌、`userId`、工作项搜索、编号匹配与 UUID 详情。仓库夹具使用模拟路由与响应。 |
| Obsidian 实际仓库 | 在包含 291 个文件的实际 Vault 上核对 HTTPS Git 初次同步、笔记读写、Skills 导入、同步冲突保留与恢复。 |
| Android 真机 | 核对 GitLab 多实例、CTeam 的按权显隐、Obsidian 连接/同步/写入策略、账号共享和确认卡片。 |
| 真实定时触发与推送 | 在目标环境验收只读数据汇总、授权和共享日配额，并从真实 FCM 或已配置 Webhook 核验零正文提醒及点击定位。 |

## V1 Bot 与双形态 App 验收状态（2026-12-01）

| 范围 | 状态 | 说明与证据 |
| --- | --- | --- |
| 协议、Gateway 控制面、Bot 运行时与 App TS/JS 自动化测试 | 已通过（本地工具链） | M0–M4：`pnpm test:protocol`（146 pass）、`pnpm test:gateway`（170 pass / 2 skipped）、`pnpm --filter @dsh-mobile/bot-runtime test`（31 pass，含真实 Chromium Headless Shell rev 1255 防 SSRF 与 Gateway↔`bot-runtime` 回环 E2E）、`pnpm test:bridge`（601 pass / 5 skipped）、`pnpm test:app`（1096 pass / 1 skipped），全仓 TypeScript 检查通过。M4.5 新增：`pnpm test:gateway`（171 pass / 2 skipped，含个人 Bot 创建/签名命令/所有者隔离/名额/停用）、`pnpm test:app`（1101 pass / 1 skipped，含个人 Bot 状态与创建恢复）、`bot-runtime` 个人定义/共享计量/设置/真实 Gateway E2E（29 pass；M2 Chromium 浏览器用例因本机未安装 Headless Shell 未通过，列环境限制）。 |
| Android 原生策略 JVM 单测、Metro 导出与 Gradle Kotlin 编译 | 已通过（macOS JDK 17 / SDK 37） | `PlatformTransportPolicyTest`（13 pass）、`PublicWssPolicyTest`（6 pass）、`CetusPushPolicyTest`（4 组含 Bot `bpe_/bpd_/bps_` 隔离与去重全绿）；`pnpm --filter @dsh-mobile/mobile export:android`（941 模块 Hermes `.hbc`）及 `./gradlew :dsh-mobile-native:compileDebugKotlin :dsh-mobile-native:compileReleaseKotlin :app:compileDebugKotlin` 全部编译通过 |
| 平台签名信任改造（schema 15）自动化测试 | 已通过（本地工具链，2026-12-03） | 直接运行 `node --test`：protocol 159 pass；gateway 185 pass / 2 skipped（含 2 年规划器仿真、管理台、Webhook、root 轮换）；bridge 605 pass / 5 skipped；App 1131 pass / 1 skipped；bot-runtime 除依赖 Chromium Headless Shell 的浏览器用例外通过（本机未安装 Chromium）。各包 `tsc` 类型检查通过。 |
| 平台签名信任改造生产上线 | 已上线（2026-12-03），部分待验 | 生产 Gateway 由 schema 13 就地迁移到 15（`platformId`、账号保留，原签名 PEM 成为 root `dc25f2f0…`），切换前先在库副本上验证迁移并备份 authority 与见证。Bridge、bot-runtime 同批升级，App 0.7.3 / versionCode 29 经 Gateway 更新源发布。`/healthz/trust` 为绿；真机已确认 DSH 业务连接与 Bot 对话。上线后发现迁移清空签名缓存时节点、实例手里仍是旧密钥签名的策略，Bot 报 `authority/unavailable` 直到旧策略到期；控制轮询改为发现当前策略未在签名缓存中时立即重签，已热修复并有回归测试。待验：人为触发规划器故障验证横幅/Webhook/健康端点、提前轮换一次不中断业务。 |
| 签名 Release APK 构建与真机现场验收 | 部分完成 | 2026-12-03 已在 macOS 工具链打包 0.7.3 / versionCode 29 签名 Release APK 并经更新源覆盖安装到真机。仍待：公网真实 ACME TLS 证书下 Wi-Fi/蜂窝切换重连、锁屏 FCM Bot 推送点击唤醒，以及纯 Bot/双形态双账号真机切换验收 |
| 生产部署、容器备份恢复与第四产品发布接线 | 待验 | `backup-sqlite.mjs` 恢复演练（本机 Colima `bot-runtime` 已经 `tx_server` Caddy + Tailscale 回源接入公网 `bot.timonstack.cloud`，见[本机工具链](local-toolchain.md#本机外置盘-bot-运行时容器联调验收用)），以及个人 Bot 真机创建/节点断线恢复/管理员停用验收、将 `packages/bot-runtime` 接入 `tools/release/module-release.mjs` 待真机与现场验收通过后执行 |

## 初始化处置与登录验证范围

R2 已在[隔离夹具](implementation-facts.md#环境初始化验证边界)实现原主机核实、持久封存、本人结清、单步本机登录和隔离回退。生产保持只读预览，真实登录、真实占用、独立试验机、双机交接及 M3 未验收。

## 部署与环境依赖

| 范围 | 环境依赖与前提 |
| --- | --- |
| 公网平台与 Tailnet | Gateway 需要公网 HTTPS 反代与匹配的 CA/Host/CSRF 配置；Cloud OAuth 与 Tailscale ACL 决定手机 `tag:phone` overlay 登记及与宿主 `3780` 端口间的端到端连通性。 |
| 宿主 provider 与持久域 | 当前 Bridge 固定所有者模式要求 DSH `0.4.0-rc.1`、同一安装中的 Cordis `4.3.0` 与 JSONL `0.4.0-rc.1`。核实 `sessionPersistence` 身份和原历史目录，每个历史根只允许一个写入者。NAS 读取另需本机只读目录挂载。 |
| 独立推送（可选） | FCM 离线推送仅在配置服务端密钥、Google Play 服务与客户端启用开关后生效；未配置时自动降级为在线连接提醒。 |
| APK 更新构建与安装 | 原生 Android Kotlin/APK 编译依赖 JDK 17、Android SDK 与匹配原包签名的密钥库。 |

## 受管任务现场验收

长历史查证和创建响应丢失已做隔离测试。macOS 隔离夹具观察到父进程退出后子进程仍运行。系统策略应用受限，Windows Job Object 仅验证合成数据。两平台均缺少可投入生产的封闭进程树监督证据。

[手机首派和续发](../app/usage.md#bot-任务中心)、[资源竞争与撤权](../bridge/development.md#主机资源互斥)和[节点恢复](../../deploy/bot-runtime/README.md#节点停写恢复点)仅有隔离验证路径。生产写入、自动调度、重试、并发写和附件输入保持关闭。绑定拒绝已通过手机状态、节点和宿主命令的合成回环验证。真实设备、混合版本与断电恢复待验。

隔离回环已核对原命令只读查询、索引错序和宿主事件前缀。macOS 临时进程验证显式继承的文件描述符在改名后仍可写。挂起认领与持续隔离证明只验证了账本判定，Windows 和完整原生监督仍待现场验证。

M1 仍需核实本机 Mac DSH 在当前安全门禁下的 summary、签名 APK 真机操作、本人授权与审批、Windows 宿主目录别名与外部竞争、真实 Tailnet 断线、撤权、冷会话重开及后代终止证据。本机 Mac DSH `0.3.0-rc.4` 已通过 `pnpm preflight:bridge`，该结果只证明配置和实际加载产物可用，不等于 R1 完成。另需验证目标文件系统锁、物理断电恢复和附件真实输入读取。M1～M3、E01～E11 均未据此签收。

## Bot–Bridge–DSH A2A Timeline 闭环第一期（本工作树）

P1～P5 已在当前工作树实现并通过对应的本地构建、类型检查和聚焦回归。共享协议新增 `bot/v1/dsh-timeline-read`、`session/timeline/summary`、task/attempt binding、Timeline observation、evidence、human interaction 和 finalization。Bridge 复用宿主 `timeline.stateOf(agent.session).view` 并计算完整快照 digest。Runtime 的 observer 只接受已登记 projection 坐标，观察失败保持 `unknown`，完成必须同时具备 Timeline、投递、执行、交付和 finalization 证据。App 任务卡显示阶段、阻塞、新鲜度、人工介入和未验证项。Gateway lease 现在携带 `policyRevision`，Timeline scope 绑定 lease、auth epoch、Bot/space/thread、host grant 和 policy。当前仍为 `review-required`，因为真实 Runtime ledger projection verifier、真实 Tailnet、安装版 DSH 和设备证据尚未具备。retired leaf、canonical weighted progress 和 finalization evidence 防伪缺口已修复，不能把本机在线成功样本扩展为通用闭环通过。

本地合成回环 `packages/bot-runtime/test/a2a-loopback.test.mjs` 已通过，Runtime observer 另有可停止的后台 watch 回归，变化只按 snapshot digest 或 freshness 通知。`pnpm verify` 的协议、Bridge、App、Runtime 和 Gateway 大部分测试通过。Gateway 仍有 5 个 Chromium 用例因本机缺少 Playwright headless shell 失败，3 个 APK signing 用例因缺少 Android `apksigner` 跳过。真实 Tailnet、安装版 DSH、Mac/Windows 双机、签名 APK 和 Android 真机尚未验收，因此本节不能标记为真实环境完成。

P7 的逐项证据入口见[真实环境验收清单](a2a-real-acceptance.md)。当前每一项均为 `未执行` 或环境阻塞，不能用本地回环替代。

评审指出的 capability offer/accepted、scope digest、workspace owner、retired leaf 进度口径和 finalization evidence 防伪缺口已修复，并通过新增聚焦回归。Bridge 对缺少 capability、错误 digest、旧 policy、缺少 workspace registry 或未注入可信 binding verifier 的请求 fail-closed。真实 Gateway、Bridge 和 Bot 的历史只读在线检查仍作为单样本记录，不能代表当前安全门禁已在真实部署重跑。主动撤权、审批/提问和 Android 真机链路仍未完成。
