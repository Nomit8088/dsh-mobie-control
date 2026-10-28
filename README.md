# Cetus / DSH Mobile

原生 Android App、DSH 主机插件和自托管 Gateway 组成的远程控制系统。手机可管理电脑上的 DSH 会话、处理审批与提问，也可通过本地助手或配对电脑使用已授予的手机能力。

本仓库采用 **monorepo、三个产品独立版本与发布**。根包仅管理工作区，共享协议为内部依赖。

## 三个模块

| 模块 | 源码与开发入口 | 当前源码版本 | Tag 规则 | 当前文档 |
| --- | --- | --- | --- | --- |
| DSH 插件 | [@dsh-mobile/bridge](packages/dsh-mobile-bridge/README.md) | 0.1.0 | `bridge/vX.Y.Z` | [插件文档](docs/bridge/README.md) |
| Android App | [@dsh-mobile/mobile](apps/mobile/README.md) | 0.5.3 / Android versionCode 8 | `app/vX.Y.Z` | [App 文档](docs/app/README.md) |
| Gateway | [@dsh-mobile/gateway](packages/gateway/README.md) | 0.0.0 | `gateway/vX.Y.Z` | [网关文档](docs/gateway/README.md) |

表中是仓库版本基线，发布记录以对应模块 tag 和变更记录为准。新增功能不要求三个版本同步递增。App 0.5.3 / versionCode 8 已完成签名构建、网关上传激活及公网完整下载校验；bridge 和 Gateway 版本保持不变，不创建 tag 或推送 Git，进度见[App 变更记录](apps/mobile/CHANGELOG.md)。

## 架构

```text
LAN：     App ── pinned HTTPS/WSS ── bridge ── DSH sessionController
外网：    App ── Gateway ── bridge 的 outbound WSS ── DSH
手机能力：本地助手 / 远端 DSH ── 手机统一权限服务 ── Android 原生模块
```

Gateway 使用 Node.js + SQLite。当前中继可读取业务帧；App 已有按电脑开启的首期系统通知与进程存活期后台连接，目标 ROM 待设备验收，E2EE、厂商独立推送和超级岛仍列入[待办](docs/shared/feature-matrix.md)。详细分工见[架构](docs/shared/architecture.md)。

## 开发与验证

参与开发先读[项目 Agent 工作约定](AGENTS.md)，文档调整遵循[文档维护约定](docs/documentation.md)。

推荐 Node.js 24、pnpm 11.7.0；App 原生构建另需 JDK 17 和 Android SDK。首次安装：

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

App 的 APK 构建见[开发指南](docs/app/development.md)。根 `pnpm typecheck` 不覆盖手机 App，完整检查需要同时运行 `pnpm typecheck:app`。共享协议改动需同时验证三模块。

## 版本与发布

```powershell
# 预览插件版本变更，显式 --write 才写入
pnpm release:version bridge 0.2.0

# App 同时指定递增的 Android 构建号
pnpm release:version app 0.6.0 --android-version-code 9

# 在版本变更完成、验证并提交后的干净工作区检查发布目标
pnpm release:prepare bridge
```

这些命令不会自动创建提交、tag、推送或部署。准备命令输出精确 commit 对应的人工 tag 命令。规则与完整步骤见[独立发布规范](docs/releases.md)，依赖边界见[兼容规则](docs/shared/compatibility.md)。

## 文档与历史

- [文档中心](docs/README.md)：按 bridge / App / Gateway 分模块阅读。
- [协议](docs/shared/protocol.md)、[安全与权限](docs/shared/security.md)、[DSH 实现事实](docs/shared/implementation-facts.md)：共享技术资料。
- [文档维护约定](docs/documentation.md)：有效文档、规划与归档的生命周期。
- [历史资料](docs/archive/README.md)：旧设计、调研、阶段报告与交接记录；[迁移清单](docs/archive/catalog.json) 保留原路径。

历史测试数字与部署记录仅适用于记录中的代码和环境，当前交付以本次模块发布的验证结果为准。
