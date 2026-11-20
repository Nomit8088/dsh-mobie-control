# Cetus / DSH Mobile

原生 Android App 经内嵌 Tailscale 连接 DSH 主机插件的远程控制系统；Gateway 提供独立 APK 分发，公网 HTTPS 平台提供账号、审核及手机入网。手机可管理电脑上的 DSH 会话、处理审批与提问，也可通过本地助手或配对电脑使用已授予的手机能力。

本仓库采用 **monorepo、三个产品独立版本与发布**。根包仅管理工作区，共享协议为内部依赖。

## 三个模块

| 模块 | 源码与开发入口 | 当前源码版本 | Tag 规则 | 当前文档 |
| --- | --- | --- | --- | --- |
| DSH 插件 | [@dsh-mobile/bridge](packages/dsh-mobile-bridge/README.md) | 0.2.0 | `bridge/vX.Y.Z` | [插件文档](docs/bridge/README.md) |
| Android App | [@dsh-mobile/mobile](apps/mobile/README.md) | 0.6.5 / Android versionCode 18 | `app/vX.Y.Z` | [App 文档](docs/app/README.md) |
| Gateway | [@dsh-mobile/gateway](packages/gateway/README.md) | 0.0.0 | `gateway/vX.Y.Z` | [网关文档](docs/gateway/README.md) |

表中是当前源码版本，变更归档不表示 APK 已构建、上传、安装或 tag 已创建；三个产品独立递增，内部 protocol 包仍为 0.0.0。App 源码为 0.6.5 / versionCode 18，配套 bridge 源码 0.2.0（本版本必须同步重建并在电脑安装插件）：[下载 APK](https://114.132.184.78:8443/v1/updates/apk/dsh-mobile-18.apk)、[更新清单](https://114.132.184.78:8443/v1/updates/apk/manifest)。上一版 0.6.4 / versionCode 17 仍可下载，更早 0.6.1 / versionCode 14 与 0.6.0 / versionCode 13 保留为历史基线。0.6.5 起业务仅经 App 内嵌 Tailscale 使用 `mobile/v2`，升级会清空旧电脑绑定与远端手机授权并要求重新配对；旧 APK 与旧 bridge 不再互通。内容见各模块变更记录。已有计划管理及可信插件交互按可选能力开放；真正计划暂停/恢复、立即运行及 CAS 删除还需[锁定 DSH 0.2.1-rc.2 的 Host 扩展](tools/host-extensions/schedule-v1/README.md)，运行中宿主尚未安装，新 APK 与设备链路另行验收。

## 架构

```text
控制：    浏览器 / App / Bridge ── 公网 HTTPS ── 反代 ── loopback Gateway
业务：    App ── 内嵌 Tailscale ── pinned HTTPS/WSS ── bridge ── DSH sessionController
更新：    App ── 独立 HTTPS 更新源 ── APK Gateway
手机能力：本地助手 / 远端 DSH ── 手机统一权限服务 ── Android 原生模块
```

Gateway 使用 Node.js + SQLite，分发和阶段 B 账号控制面使用独立数据库。平台运维与隔离验证范围见[网关运维](docs/gateway/operations.md#公网平台控制面)。业务认证为 bridge 本地 `host-local`；当前仅 `tailnet` 传输，不兼容旧 LAN/Gateway 业务连接。新端清除旧配对/远端来源授权并要求重扫，保留本地助手及 DSH 会话/项目。详见[安全模型](docs/shared/security.md)。App 已有按电脑开启的首期系统通知与进程存活期后台连接；目标 ROM 待设备验收，厂商独立推送和超级岛仍列入[待办](docs/shared/feature-matrix.md)。详细分工见[架构](docs/shared/architecture.md)。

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
pnpm release:version app 0.6.3 --android-version-code 16

# 在版本变更完成、验证并提交后的干净工作区检查发布目标
pnpm release:prepare bridge
```

这些命令不会自动创建提交、tag、推送或部署。准备命令输出精确 commit 对应的人工 tag 命令。规则与完整步骤见[独立发布规范](docs/releases.md)，依赖边界见[兼容规则](docs/shared/compatibility.md)。

## 文档与历史

- [文档中心](docs/README.md)：按 bridge / App / Gateway 分模块阅读。
- [协议](docs/shared/protocol.md)、[安全与权限](docs/shared/security.md)、[DSH 实现事实](docs/shared/implementation-facts.md)：共享技术资料。
- [统一管理平台设计](docs/gateway/plans/unified-platform-user-permissions.md)：规划；统一账号/审核、独享与共享会话、有限离线及管理 Web，按新版本重新登记；阶段 A 已交付独立协议与隔离探针，见[工程契约](docs/gateway/plans/unified-platform-user-permissions/phase-a-contracts.md)和[实施证据](docs/gateway/plans/unified-platform-user-permissions/phase-a-evidence.md)；平台业务尚未接线，真实 Android/Serve 与宿主协调门槛仍待验证。
- [Tailscale 多设备与隔离技术方案](docs/bridge/plans/tailscale-multi-device-isolation.md)：S1 开发改造待验收；账号权限边界以统一平台规划为准，远程 NAS 与 OpenFilm 可选扩展仍待实施。
- [文档维护约定](docs/documentation.md)：有效文档、规划与归档的生命周期。
- [历史资料](docs/archive/README.md)：旧设计、调研、阶段报告与交接记录；[迁移清单](docs/archive/catalog.json) 保留原路径。

历史测试数字与部署记录仅适用于记录中的代码和环境，当前交付以本次模块发布的验证结果为准。
