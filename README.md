# Cetus / DSH Mobile

开发树正在实施 [CET-078 个人扫码直连](docs/app/usage.md#扫码连接自己的电脑)。[隔离验证范围](docs/shared/feature-matrix.md#cet-078-个人直连)与下文已发行的托管版分开记录。现用安装不随源码变更。

打开[30 秒离线演示](docs/app/personal-demo.html)，选择「工作台」或「独立 Bot」，逐步查看两端如何授权、核对短码和确认第一条消息。演示使用虚构数据，二维码不可扫描。30 秒是播放时长，实际首次接入仍待计时。

支持[异步跟进](docs/app/usage.md#在原话题跟进电脑任务)的节点可在普通派发等待确认时继续聊天。电脑受理和任务完成分开显示。各项扩展能力的默认值、启用条件和回退步骤见[兼容指南](docs/shared/compatibility.md#异步跟进的启用与回退)。

个人 Bot 可选用[长期任务话题](docs/app/usage.md#长期任务话题)。节点在原委托登记后建立入口，手机可在不同聊天中查询进度。工作台审批和派发权限保持独立。

Cetus 是一个面向 DSH 工作台和个人 Bot 的 Android 客户端。你可以用手机继续电脑上的 DSH 会话、处理审批与提问、查看交付文件，也可以创建有独立话题、记忆和应用连接的个人 Bot。账号、手机登记和资源授权由 Gateway 统一管理，工作台和 Bot 会话各自直连对应的服务。

[界面预览](#界面预览) · [快速开始](#快速开始) · [主要功能](#主要功能) · [系统架构](#系统架构) · [仓库结构](#仓库结构) · [部署与接入](#部署与接入) · [开发与验证](#开发与验证) · [版本与发布](#版本与发布) · [验收状态](#验收状态)

## 界面预览

| DSH 工作台 | 个人 Bot 与 Mac 审批 |
| :---: | :---: |
| <a href="docs/images/readme/android-workbench-preview.webp"><img src="docs/images/readme/android-workbench-preview.webp" width="270" alt="DSH 工作台中的电脑切换、待审批事项、待回答问题和会话列表"></a> | <a href="docs/images/readme/android-bot-mac-approval.webp"><img src="docs/images/readme/android-bot-mac-approval.webp" width="251" alt="Android 上的个人 Bot 对话，显示待审批的 Mac 命令及虚拟副屏预览"></a> |
| 浏览器预览，使用示例会话 | Android 真机截图，名称和命令已脱敏 |

## 快速开始

1. 从部署方获取已配置平台地址和身份的 Android APK，以及管理员启用的账号。安装后登录，点「登记此手机」，等待管理员审核。想先体验界面，可以从登录页进入「体验离线演示」，试用内置会话、审批卡片和交付物预览。
2. **继续电脑上的工作**时，在「工作台」选择获授权的电脑，再选择工作区与会话。App 按需启动内嵌 Tailscale，可在会话中继续发送消息，也可从待处理事项直接打开对应的审批或提问。
3. **使用个人 Bot**时，在「Bots」选择已有 Bot，或在管理员已开启自建资格并分配节点和模型后点「创建 Bot」。创建后可从聊天右上角设置人格、记忆和连接应用。只使用 Bot 聊天的账号通过公网连接，无需加入 Tailnet。
4. **使用本机助手**时，从「Bots」或侧栏打开「本机助手」，按实际任务选择并授权手机资源。文件和 Android 原生操作由手机端的权限服务检查。

[登录与手机接入](docs/app/usage.md#启动登录与手机接入) · [个人 Bot 创建与设置](docs/app/usage.md#个人-bot-创建与设置) · [手机权限](docs/app/device-control.md)

## 主要功能

### DSH 工作台

Bridge `2.1.0` 仅适配 DSH `0.4.0-rc.1`（RC1）。旧版 Bridge `2.0.0` 仅适用于 DSH `0.3.0-rc.4`，不能装到 RC1。升级前请查阅[接入与迁移指南](docs/bridge/development.md#rc1-接入与迁移)。

- **会话与工作区**支持跨电脑切换、按工作区筛选和搜索、流式对话、历史分页与本机加密文字缓存。宿主提供相应能力时，可从手机切换模型和权限预设、调用命令与技能、引用文件，以及查看工作区文件树和 Git Diff。
- **待处理事项**可以从工作台进入具体会话，核对并回答 DSH 的审批与提问。符合宿主能力和会话权限时，可查看计划、子代理及后台任务。独占实例所有者可按能力切换 Agent Team 或直接联系可接续子代理。本次验证的 RC1 实例未提供[时间线与分层报告](docs/app/usage.md#任务进度和会话活动)。手机工作台暂不开放 DSH 原生定时计划管理。断线后通过原会话或原操作核对结果。
- **附件与交付物**支持把手机图片或文件发送到会话，预览 DSH `present` 的 Markdown、代码、图片、表格或 PDF，再按需保存。已配置只读挂载且另行获授权的 NAS 目录可从工作台浏览。Office 转 PDF 和资源引用等扩展由宿主能力决定。

[工作台使用指南](docs/app/usage.md#实例会话与文件托管首页) · [NAS 共享目录](docs/gateway/operations.md#nas-共享目录)

### 个人 Bot

- **对话与话题**支持多话题、流式 Markdown、工具进度、回复来源和断线后查询原回合。图片与文档入口按节点和模型能力开放。打开曾读过的会话时可先看本机加密文字缓存。
- **[私聊工作查证](docs/app/usage.md#私聊工作查证)** 在配套的托管节点和 App 上默认协商。查询已授权的日历、邮件或指定 GitLab 项目无需电脑权限。查电脑任务和跟进原委托仍需相应的电脑授权。[启用条件与回退](docs/shared/compatibility.md#工作查证的兼容与回退)
- **人格、记忆与 Skills**可以按 Bot 调整使用说明和记忆行为。运行时保存账号级与 Bot 级长期记忆，并对较长的话题生成摘要供后续检索。用户可以查看、锁定或管理记忆。Skills 以只读的声明式 Markdown 提供任务指引，可使用节点公共 Skills、账号私有 Skills，以及从授权的 Obsidian Vault 同步的 Skills。
- **定时只读简报**支持单次延后或 Cron 调度。例如，可以让 Bot 每天汇总已授权的日历、未读邮件和 GitLab 议题。调度时重新检查账号权限、Bot 授权、连接状态与配额。任务只装配获准的读取工具，聊天和定时任务共用账号每日配额。配置推送后，可收到零正文的投递提醒。

[Bot 会话使用指南](docs/app/usage.md#bots-与独立-bot-会话) · [记忆、话题与 Skills](docs/bot/architecture.md#12-通用-personal-agent-底座phase-1记忆多话题人格编排与只读-skills) · [定时任务工具范围](docs/bot/architecture.md#133-无人值守定时任务)

### Bot 应用连接器

从「连接应用」管理账号的服务与动作权限。连接一次，现有和新建的所有个人 Bot 共享已开放的应用。升级节点会移除旧的单 Bot 关闭记录，升级前请[核对授权范围](deploy/bot-runtime/README.md#节点侧应用连接器与自定义远程-mcp)。平台准入、空间、群聊、定时任务和写入确认仍分别生效。

| 连接器 | 交互对话 | 定时简报 |
| --- | --- | --- |
| Google Workspace、QQ 邮箱 | 按授权读取或操作邮件、日历和文档等资源 | 已授权服务的搜索与读取 |
| GitLab | 连接多个实例，查询项目、仓库、议题和合并请求。指定写操作逐次确认 | 查询和读取 |
| CTeam | 按节点配置的接口搜索工作项、按编号查找或读取详情 | 查询和读取 |
| Obsidian | 同步 HTTPS Git Vault、读取和搜索笔记、导入声明式 Skills。笔记写入默认逐次确认，可按连接设置调整 | 读取笔记 |
| GitHub、飞书、企业微信 | 由节点预装的 CLI 提供应用操作，按实际授权开放 | — |
| 远程 MCP | 可连接内置服务或添加自定义 HTTPS 服务，按服务提供的工具操作 | — |

[应用连接使用指南](docs/app/usage.md#连接应用) · [节点连接器配置](deploy/bot-runtime/README.md#节点侧应用连接器与自定义远程-mcp)

### 管理员 Mac 电脑控制

在单独启用 Mac 控制的部署上，获授权的管理员可通过 Bot 查询宿主配置、执行受授权策略约束的本机命令，并让 Bot 在专用虚拟副屏操作。Mac 安装 Google Chrome 并更新守护进程和 Bot 节点后，网页交互可使用按账号和 Bot 隔离的后台实例。App 可切换专属 Chrome 页面与副屏画面，人工接管、交还 Bot 或急停。会话控制通过 Bot 节点与宿主的回环连接，手机上的屏幕流经 Tailnet 直连 Mac 守护进程。[使用步骤](docs/app/usage.md#mac-mini-电脑控制与实时屏幕仅-admin) · [Mac 控制架构与验收](docs/bot/mac-computer.md)

## 系统架构

```mermaid
flowchart LR
    Admin["浏览器管理台"] -->|公网 HTTPS| Platform["Gateway 平台反代"]
    App["Cetus Android App"] -->|登录、登记、授权与 APK 更新| Platform
    Platform -->|回环 HTTP| Gateway["Gateway · Node.js / SQLite"]
    Bridge["DSH Bridge"] -->|登记与策略同步| Platform
    Bot["Bot Runtime · Mastra / SQLite"] -->|节点审核、模型池与账号策略| Platform
    Agent["可选 · Bot 宿主机升级代理"] -->|拉取签名意图与回报阶段| Platform
    Agent -->|宿主机回环排空与恢复| Bot
    App -->|"内嵌 Tailscale · /mobile/v3"| Bridge
    Bridge -->|会话与审批适配| DSH["DSH · sessionController"]
    App -->|公网 WSS · 独立域名| BotProxy["Bot 反代"]
    BotProxy -->|"/bot/v1"| Bot
    Bot -->|按授权调用| Apps["模型与应用服务"]
    App -.->|"可选 · Tailnet 副屏流"| Mac["Mac Computer Daemon"]
    Mac -.->|"可选 · 宿主机回环控制"| Bot
```

| 链路 | 准入与数据流 |
| --- | --- |
| 公网控制面 | App、管理员和端侧服务使用 Gateway 的同一公网 HTTPS origin。Gateway 管理账号、手机登记、实例与节点审核、授权、版本和发布目录。反代终止公网 TLS，平台服务监听回环。 |
| DSH 工作台 | 手机获批后按需取得一次性 Tailscale 入网凭据，再获取实例绑定和短期业务租约。App 固定 Bridge 的证书公钥（SPKI），直连 Tailnet 上的 `/mobile/v3`。Bridge 校验当前授权，并把会话、待处理事项与文件请求映射到宿主。 |
| 个人 Bot | App 取得 `BotBinding` 和 `BotLease`，用系统 CA 验证独立 Bot 域名并在 `/bot/v1` 上完成双向 Ed25519 握手。运行时按照节点能力、账号策略和当前 Bot 的授权交集提供工具。会话、记忆和连接器凭据保存在 Bot 节点，Gateway 接收策略所需的节点状态和脱敏用量。 |
| APK 更新 | Gateway 提供当前发布的签名更新清单和 APK。App 独立验证清单和 APK 字节，再交由 Android 校验安装签名并安装。版本更新按 Android `versionCode` 比较。 |

[架构与数据流](docs/shared/architecture.md) · [平台协议](docs/shared/platform.md) · [业务与更新协议](docs/shared/protocol.md) · [安全与权限](docs/shared/security.md)

## 仓库结构

仓库使用 pnpm workspace。Android App、DSH Bridge 和 Gateway 有各自的版本与发布流程。Bot Runtime 可独立部署，Mac Computer Daemon 按需部署在 macOS 宿主机，共享协议由工作区内部复用。

| 目录 | 实现与源码入口 | 指南 |
| --- | --- | --- |
| [apps/mobile](apps/mobile) | Expo、React Native 与 Kotlin 原生模块。 [App 启动入口](apps/mobile/App.tsx)负责界面启动，[bootstrap](apps/mobile/src/bootstrap.ts)组装网络、存储及原生服务。 | [App 开发](docs/app/development.md) |
| [packages/dsh-mobile-bridge](packages/dsh-mobile-bridge) | DSH Cordis 插件。[插件入口](packages/dsh-mobile-bridge/src/index.ts)加载宿主适配，[Bridge 实现](packages/dsh-mobile-bridge/src/bridge.ts)承接业务连接。 | [Bridge 开发](docs/bridge/development.md) |
| [packages/gateway](packages/gateway) | Node.js 与 SQLite 服务。[平台服务](packages/gateway/src/platform-server.ts)提供控制面，[分发服务](packages/gateway/src/server.ts)维护 APK 分发入口。 | [网关运维](docs/gateway/operations.md) |
| [packages/bot-runtime](packages/bot-runtime) | [运行时入口](packages/bot-runtime/src/index.ts)装配准入、SQLite、连接器及 [Mastra 引擎](packages/bot-runtime/src/engine/mastra-engine.ts)。 | [Bot 架构](docs/bot/architecture.md) |
| [packages/mac-computer-daemon](packages/mac-computer-daemon) | [守护进程入口](packages/mac-computer-daemon/src/index.ts)接线虚拟副屏、Swift Helper、宿主控制与手机屏幕流。 | [Mac 控制架构](docs/bot/mac-computer.md) |
| [packages/mobile-protocol](packages/mobile-protocol) | [内部协议入口](packages/mobile-protocol/src/index.ts)提供帧、类型、签名、能力声明及更新清单。 | [兼容规则](docs/shared/compatibility.md) |
| [deploy](deploy) · [tools](tools) | Gateway 与 Bot 部署资产，以及构建、宿主探针、联调、文档校验和发布工具。 | [部署手册](deploy/README.md) · [工具归属](docs/shared/architecture.md#工具归属) |

## 部署与接入

Gateway 管理台的「拓扑关系」可查看手机登记、账号和 DSH 实例的关联，以及授权已生效或仍在等待 Bridge 同步的状态。截图中的账号、手机和部分实例名称已脱敏。

[![Gateway 管理台的实例访问拓扑，显示手机登记、账号和 DSH 实例之间的授权关系](docs/images/readme/gateway-topology.webp)](docs/images/readme/gateway-topology.webp)

| 使用场景 | 需要的服务 |
| --- | --- |
| 公网个人 Bot | 带平台配置的 Android App、Gateway、独立公网域名下的 Bot Runtime，以及已分配给账号的节点与模型。 |
| DSH 工作台 | 带平台配置的 Android App、Gateway、加入目标 Tailnet 的 DSH 主机、Bridge 插件及对应的实例授权。 |
| 同时使用两种入口 | 同一个 Gateway 管理两条链路，各自配置实例与 Bot 授权。Mac 控制按需在对应 Bot 节点增加宿主守护进程。 |

1. **先部署 Gateway。**准备公网 HTTPS 域名、平台数据目录、签名私钥和独立恢复见证，按 Compose 或 systemd 指南初始化首个管理员。启用工作台时配置 Tailscale OAuth 和手机到 Bridge 的访问策略。[Gateway 部署](deploy/README.md)
2. **按场景接入服务。**工作台把 Bridge 安装到目标 DSH profile，配置与 Gateway 一致的平台 origin 和 `platformId`，在管理台审核实例并完成固定所有者准入。Bot 使用独立域名部署运行时，在管理台审核节点，再分配账号的自建资格、可用模型、功能权限和配额。[Bridge 配置与准入](docs/bridge/development.md#配置) · [Bot 节点首次部署](deploy/bot-runtime/README.md#首次部署步骤)
3. **构建、安装并验收 App。**托管 APK 在构建时配置 `EXPO_PUBLIC_PLATFORM_ORIGIN` 和 `EXPO_PUBLIC_PLATFORM_ID`，生成签名 APK 后用目标手机登录、登记并审核。分别验证工作台能打开授权会话、Bot 能完成一轮对话，以及已配置的更新源和通知通道。[Android 构建](docs/app/development.md#android-开发与构建) · [部署后检查](deploy/README.md#部署后检查)

生产 DSH 工作台目前以固定所有者独享路径为准。共享和模式转换依赖宿主提供完整协调能力，部署前按目标版本和实际运行产物验收。NAS 与 Mac 控制也需要对应的宿主配置和资源授权。[平台准入与验收](docs/shared/platform.md#生产准入与验收) · [Mac 桥接部署](deploy/bot-runtime/README.md#admin-专属-mac-mini-宿主机电脑控制桥接可选)

## 开发与验证

推荐 Node.js 24、pnpm 11.7.0。[Bridge](packages/dsh-mobile-bridge/package.json) 要求 Node.js `^24.22.3 || >=26.13.1`。构建 Android Release APK 另需 JDK 17、Android SDK 和发布签名配置。以下命令从仓库根目录运行。[项目工作约定](AGENTS.md) · [macOS 工具链](docs/shared/local-toolchain.md)

```sh
pnpm install --frozen-lockfile
```

| 组件 | 构建 | 类型检查 | 测试 |
| --- | --- | --- | --- |
| Android App | `pnpm build:app`（Windows）或 `pnpm build:app:macos` | `pnpm typecheck:app` | `pnpm test:app` |
| DSH Bridge | `pnpm build:bridge` | `pnpm typecheck:bridge` | `pnpm test:bridge` |
| Gateway | `pnpm build:gateway` | `pnpm typecheck:gateway` | `pnpm test:gateway` |
| Bot Runtime | `pnpm --filter @dsh-mobile/bot-runtime build` | `pnpm --filter @dsh-mobile/bot-runtime typecheck` | `pnpm test:bot` |
| Mac Computer Daemon | `pnpm --filter @dsh-mobile/mac-computer-daemon build`，原生 Helper 使用同包的 `build:helper` | `pnpm --filter @dsh-mobile/mac-computer-daemon typecheck` | `pnpm --filter @dsh-mobile/mac-computer-daemon test` |
| 共享协议 | `pnpm --filter @dsh-mobile/protocol build` | `pnpm typecheck` | `pnpm test:protocol`，以及受影响的消费者测试 |

- **跨模块改动**运行 `pnpm verify`，按顺序编译协议和 Node 侧产物，运行工作区与 App 类型检查、根测试套件、文档和版本检查。Bot 浏览器用例使用锁定版本的 Chromium，部署 TLS 用例使用 Caddy 2。
- **宿主与 Android 原生改动**分别走独立验证入口。`pnpm test:bridge:probe` 运行固定所有者探针。`pnpm --filter @dsh-mobile/mobile export:android` 检查 Android JS 导出。原生测试、签名 APK 和真机验收按 App 开发指南执行。
- **个人直连**使用 `pnpm test:personal` 运行[工作台](tools/bridge-probe/personal-rc1/README.md)与[独立 Bot](tools/bridge-probe/personal-bot/README.md)探针、[现场记录校验](tools/mobile-e2e/cet078/README.md)和离线演示测试。完整验证需要本机 RC1 安装目录和明确允许的临时私网监听。核对输出中的跳过项，详见[验证条件](tools/mobile-e2e/cet078/README.md#隔离验证入口)。实机结果单独记录。
- **纯文档改动**运行 `pnpm docs:check` 和 `git diff --check`，并核对新增的标题锚点。

[Bridge 探针](tools/bridge-probe/README.md) · [Android 验证](docs/app/development.md) · [文档维护约定](docs/documentation.md)

## 版本与发布

| 产品 | 当前源码版本 | Tag 规则 |
| --- | --- | --- |
| DSH Bridge | [2.2.2](docs/releases.md#bridge-原生市场发行) | `bridge/vX.Y.Z` |
| Android App | 0.7.20 / Android versionCode 46 | `app/vX.Y.Z` |
| Gateway | 0.2.0 | `gateway/vX.Y.Z` |

```sh
pnpm release:list
pnpm release:check
```

版本变更使用 `pnpm release:version` 预览，显式添加 `--write` 才更新版本源。App 发新版时还需递增 Android `versionCode`，重新生成原生工程并签名构建。验证并提交后，运行 `pnpm release:prepare` 并指定 `bridge`、`app` 或 `gateway`，获取指向已检查提交的 tag 命令。APK 发布时，在 Gateway 管理台提交已签名的 APK 和离线签名的更新清单，经校验后发布。[独立发布规范](docs/releases.md) · [APK 发布与撤回](docs/gateway/operations.md#管理台发布与撤回)

## 验收状态

| 范围 | 已有验证与后续验收 |
| --- | --- |
| [Bridge 宿主适配 CET-076](docs/shared/feature-matrix.md#bridge-宿主适配-cet-076) | [2.1.0 已发布](https://github.com/Nomit8088/dsh-mobie-control/releases/tag/bridge/v2.1.0)。一台 Mac 正式切换后历史和身份保持，Gateway 观测健康。检索撤权和 Office 转换另在隔离实例验证，Android 真机和实际 Bot 派发待验收。 |
| Bot 单节点升级 | 已实现[管理台审批与单节点升级](docs/gateway/operations.md#bot-单节点升级)。启用前要先将本地构建迁移到固定镜像并配置[宿主机代理](deploy/bot-runtime/README.md#宿主机升级代理)。真实测试节点升级和受控失败回滚[待验收](docs/shared/feature-matrix.md#升级中心-p2)。 |
| 多端智能调度 P4～P8 | 任务中心、队列、知识库、空间和初始化已合入本地 `master`，通过隔离回归，未部署。下一步是手机与 Mac、Windows 双机验收。初始化仅可选只读预览。[实施与验收](docs/开发设计/Cetus多端智能调度与资源管理/10-实施计划与验收方案.md#当前进度) |
| Personal Agent 基础能力（Phase 1） | 记忆、多话题、人格与 Skills 已通过本地自动化、类型检查和 Android JS 导出。该阶段的签名 APK、真机界面及生产联调待验收。 |
| 连接器与无人值守简报（Phase 2） | 已通过本地连接器夹具、Git/Vault 同步、权限撤销、定时只读工具和 Android 状态验证。真实 GitLab 与 CTeam、目标 Obsidian Vault、Android 真机操作及真实定时投递仍待验收。 |
| Bot 调度 DSH 开发主机（Phase 3） | 固定所有者的逐机授权、Bridge 独立准入与方法白名单、确认卡片派发和撤销断流已通过回环自动化验证。真实 Tailnet 派发（含容器中继）、真机授权页与工作台跳转待验收。[调度架构](docs/bot/architecture.md#14-phase-3bot-调度-dsh-开发主机) |
| 管理员 Mac 电脑控制 | 仓库记录了与 Android `0.7.6` 配套的一轮部署及真机验收，覆盖 Tailnet 副屏流、审批执行和人工接管。 |

[受管任务](docs/app/usage.md#bot-任务中心)的手机首派与续发仅供隔离验证。生产 Bridge 只允许受管发现，写入和附件输入未开放。[现场验收范围](docs/shared/feature-matrix.md#受管任务现场验收)

[功能现状与验收明细](docs/shared/feature-matrix.md) · [全部文档](docs/README.md)
