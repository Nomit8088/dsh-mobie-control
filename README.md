# Cetus / DSH Mobile

Cetus 是原生 Android App，通过内嵌 Tailscale 直连 DSH 主机插件。用户从公网 HTTPS 平台登录、登记手机并访问已授权的实例，可管理会话、处理审批与提问、预览交付物，也可使用本地助手和已授予的手机能力。Gateway 同时提供管理台与独立 APK 分发。

本仓库采用 **monorepo、三个产品独立版本与发布**。根包仅管理工作区，共享协议为内部依赖。

## 三个模块

| 模块 | 源码与开发入口 | 当前源码版本 | Tag 规则 | 当前文档 |
| --- | --- | --- | --- | --- |
| DSH 插件 | [@dsh-mobile/bridge](packages/dsh-mobile-bridge/README.md) | 0.2.0 | `bridge/vX.Y.Z` | [插件文档](docs/bridge/README.md) |
| Android App | [@dsh-mobile/mobile](apps/mobile/README.md) | 0.7.4 / Android versionCode 30 | `app/vX.Y.Z` | [App 文档](docs/app/README.md) |
| Gateway | [@dsh-mobile/gateway](packages/gateway/README.md) | 0.0.0 | `gateway/vX.Y.Z` | [网关文档](docs/gateway/README.md) |

源码版本、APK 构建号与发布记录分别维护。新设备通过 Gateway 平台登记，当前 App 登录后统一使用 `mobile/v3`。运行前按[平台准入](docs/shared/platform.md#生产准入与验收)核对宿主能力；签名、发布和安装见[发布规范](docs/releases.md)。

## 架构

```text
控制：    浏览器 / App / Bridge ── 公网 HTTPS ── 反代 ── loopback Gateway
业务：    App ── 内嵌 Tailscale ── pinned WSS ── Bridge ── DSH sessionController
更新：    App ── 平台 HTTPS ── Gateway 已发布的签名清单与 APK
手机能力：App 本地助手 ── 手机统一权限服务 ── Android 原生模块
```

Gateway 使用 Node.js + SQLite，账号与审核控制面和 APK 分发使用独立数据库。平台审核后为手机代发一次性入网凭据，Bridge 按当前授权接受业务；流量不经 Gateway 转发。配置见[网关运维](docs/gateway/operations.md)，职责与数据流见[架构](docs/shared/architecture.md)。

## 开发与验证

参与开发先读[项目 Agent 工作约定](AGENTS.md)，文档调整遵循[文档维护约定](docs/documentation.md)。

推荐 Node.js 24、pnpm 11.7.0；App 原生构建另需 JDK 17 和 Android SDK。本机 macOS 的外置盘工具链与入口见[本机 macOS 工具链](docs/shared/local-toolchain.md)。首次安装：

```powershell
pnpm install --frozen-lockfile
pnpm release:list
pnpm release:check
```

按模块开发，所有命令均从仓库根目录运行：

| 模块 | 构建 | 类型检查 | 单元测试 |
| --- | --- | --- | --- |
| bridge | `pnpm build:bridge` | `pnpm typecheck:bridge` | `pnpm test:bridge` |
| App | `pnpm build:app`（Release APK，Windows 构建脚本） | `pnpm typecheck:app` | `pnpm test:app` |
| Gateway | `pnpm build:gateway` | `pnpm typecheck:gateway` | `pnpm test:gateway` |
| Bot Runtime | `pnpm --filter @dsh-mobile/bot-runtime build` | `pnpm --filter @dsh-mobile/bot-runtime typecheck` | `pnpm test:bot` |

跨模块改动运行 `pnpm verify`。它先编译共享协议和 Node 侧产物，再执行工作区与 App 类型检查、各模块和工具回归、文档链接及发布元数据检查。仅运行测试可用 `pnpm test`，测试使用当前编译产物。固定所有者回归可单独运行 `pnpm test:bridge:probe`。Bot 浏览器测试使用锁定版本的 Chromium，部署 TLS 回归使用可执行的 Caddy 2。Android 原生测试、APK 构建和真机验证见[App 开发指南](docs/app/development.md)和[本机工具链](docs/shared/local-toolchain.md)。

## 版本与发布

```powershell
# 预览插件版本变更，显式 --write 才写入
pnpm release:version bridge 0.2.0

# App 同时指定递增的 Android 构建号
pnpm release:version app 0.6.6 --android-version-code 20

# 在版本变更完成、验证并提交后的干净工作区检查发布目标
pnpm release:prepare bridge
```

这些命令不会自动创建提交、tag、推送或部署。准备命令输出精确 commit 对应的人工 tag 命令。规则与完整步骤见[独立发布规范](docs/releases.md)，依赖边界见[兼容规则](docs/shared/compatibility.md)。

## 文档

- [文档中心](docs/README.md)提供 App、Bridge、Gateway 的使用和维护指南。
- [公网平台协议](docs/shared/platform.md)、[业务与更新协议](docs/shared/protocol.md)及[安全与权限](docs/shared/security.md)定义共享契约。
- [功能现状与验收](docs/shared/feature-matrix.md)记录当前实现及需真实环境验证的能力。
