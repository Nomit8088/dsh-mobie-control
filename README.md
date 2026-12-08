# Cetus / DSH Mobile

Cetus 是一个 Android 客户端，可在同一账号下使用个人 Bot 和获授权的 DSH 工作台。手机经 Gateway 登录并完成登记，首页按账号权限显示入口。

- **个人 Bot**运行在独立节点。用户可以自建 Bot、配置人格和记忆、组织多个话题、管理只读声明式 Skills，并按权限连接应用。纯 Bot 账号通过公网连接，无需加入 Tailnet。[Bot 使用指南](docs/app/usage.md#bots-与独立-bot-会话)
- **DSH 工作台**通过 App 内嵌的 Tailscale 直连 DSH 主机，支持管理会话、处理审批和提问、预览交付物，以及浏览已授权的 NAS 目录。[App 使用指南](docs/app/usage.md) · [平台准入与验收](docs/shared/platform.md#生产准入与验收)
- **本机助手**通过 Android 端的统一权限服务使用已授予的手机能力。获授权的管理员还可通过 Bot 在 Mac mini 上使用受控命令和副屏操作，并从 App 实时观看或接管副屏。[手机控制](docs/app/device-control.md) · [Mac 电脑控制](docs/bot/mac-computer.md)

## 架构

```text
平台控制面    浏览器 / App / Bridge / Bot Runtime → 公网 HTTPS 反代 → Gateway
DSH 工作台    App → 内嵌 Tailscale / 固定证书公钥的 WSS (/mobile/v3) → Bridge → DSH
个人 Bot      App → 独立公网域名 WSS (/bot/v1) → Bot Runtime → Mastra
Mac 实时画面  App → 内嵌 Tailscale / 固定证书公钥的 WSS → Mac Computer Daemon
Mac 控制桥    Mac Computer Daemon → 宿主机回环 WebSocket → Bot Runtime
APK 更新      App → Gateway 公网 HTTPS → 签名更新清单与 APK
```

Gateway 使用 Node.js 和 SQLite，负责账号、手机登记、实例与节点审核、授权和发布管理。它为工作台和 Bot 签发各自的绑定与租约，App 分别直连 Bridge 和 Bot 节点。连接器凭据与执行留在 Bot 节点，节点按 Gateway 下发的账号策略及单 Bot 授权开放能力。[系统架构](docs/shared/architecture.md) · [安全与权限](docs/shared/security.md)

当前源码已接入 GitLab、CTeam 和 Obsidian。定时简报使用已授权的只读工具，可汇总 Google Workspace、QQ 邮箱及上述连接器的数据。Phase 2 已有本地自动化验证，真实上游、Android 真机和目标环境的定时投递仍待验收。[应用连接器与定时任务](docs/bot/architecture.md#13-phase-2-应用连接器与无人值守任务) · [验收状态](docs/shared/feature-matrix.md#phase-2-验收状态)

## 仓库结构

仓库使用 pnpm workspace。Android App、DSH Bridge 和 Gateway 通过现有工具独立管理版本与发布。Bot Runtime 有独立部署入口，Mac Computer Daemon 按需部署在 macOS 宿主机，共享协议供工作区内部复用。[独立发布规范](docs/releases.md)

| 组件 | 源码入口 | 职责与文档 |
| --- | --- | --- |
| Android App | [apps/mobile](apps/mobile) | Expo / React Native 客户端、Android 原生能力与两条业务连接。[App 开发](docs/app/development.md) |
| DSH Bridge | [packages/dsh-mobile-bridge](packages/dsh-mobile-bridge) | Cordis 插件，承接 `/mobile/v3` 并适配 DSH 会话、审批、交付物和宿主文件。[插件开发](docs/bridge/development.md) |
| Gateway | [packages/gateway](packages/gateway) | 公网 HTTPS 控制面、管理台和签名 APK 分发。[网关运维](docs/gateway/operations.md) · [部署](deploy/README.md) |
| Bot Runtime | [packages/bot-runtime](packages/bot-runtime) | 承接 `/bot/v1`，运行 Mastra、持久化 Bot 状态、执行连接器和定时任务。[Bot 架构](docs/bot/architecture.md) · [独立部署](deploy/bot-runtime/README.md) |
| Mac Computer Daemon | [packages/mac-computer-daemon](packages/mac-computer-daemon) | macOS 守护进程与原生 Helper，提供管理员专用的副屏操控、画面流和人工接管。[Mac 控制架构](docs/bot/mac-computer.md) |
| 共享协议 | [packages/mobile-protocol](packages/mobile-protocol) | 维护业务帧、类型、签名、能力协商和 APK 更新清单。[业务与更新协议](docs/shared/protocol.md) · [平台协议](docs/shared/platform.md) |

## 开发与验证

推荐 Node.js 24、pnpm 11.7.0。构建 Android Release APK 另需 JDK 17、Android SDK 和发布签名配置。开发前阅读[项目工作约定](AGENTS.md)，本机环境见[macOS 工具链](docs/shared/local-toolchain.md)。

从仓库根目录安装锁定的依赖。

```sh
pnpm install --frozen-lockfile
```

| 组件 | 构建 | 类型检查 | 测试 |
| --- | --- | --- | --- |
| Android App | `pnpm build:app`（Windows）或 `pnpm build:app:macos` | `pnpm typecheck:app` | `pnpm test:app` |
| DSH Bridge | `pnpm build:bridge` | `pnpm typecheck:bridge` | `pnpm test:bridge` |
| Gateway | `pnpm build:gateway` | `pnpm typecheck:gateway` | `pnpm test:gateway` |
| Bot Runtime | `pnpm --filter @dsh-mobile/bot-runtime build` | `pnpm --filter @dsh-mobile/bot-runtime typecheck` | `pnpm test:bot` |
| Mac Computer Daemon | `pnpm --filter @dsh-mobile/mac-computer-daemon build`，原生 Helper 用同包的 `build:helper` | `pnpm --filter @dsh-mobile/mac-computer-daemon typecheck` | `pnpm --filter @dsh-mobile/mac-computer-daemon test` |

跨模块改动运行 `pnpm verify`。它先编译共享协议、Bridge、Gateway 和 Bot Runtime，再运行类型检查、根测试套件、文档和版本检查。Bot 浏览器测试需要锁定版本的 Chromium，部署 TLS 测试需要 Caddy 2。Android JS 导出、签名 APK 与真机验证入口见 [App 开发指南](docs/app/development.md)。只改文档时运行 `pnpm docs:check` 和 `git diff --check`。

## 版本与发布

| 产品 | 当前源码版本 | Tag 规则 |
| --- | --- | --- |
| DSH Bridge | 0.2.0 | `bridge/vX.Y.Z` |
| Android App | 0.7.6 / Android versionCode 32 | `app/vX.Y.Z` |
| Gateway | 0.0.0 | `gateway/vX.Y.Z` |

用 `pnpm release:list` 查看源码版本，`pnpm release:check` 核对版本元数据。签名、制品发布及安装验收的步骤见[独立发布规范](docs/releases.md)，组合升级要求见[兼容规则](docs/shared/compatibility.md)。

## 文档

- [文档中心](docs/README.md)汇总各模块的使用、开发和运维指南。
- [功能现状与验收](docs/shared/feature-matrix.md)记录已实现的能力、验证环境和待验收事项。
- [文档维护约定](docs/documentation.md)记录说明文档的归属和同步规则。
