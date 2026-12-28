# 仓库 Agent 工作约定

适用整个 Cetus / DSH Mobile 仓库。修改 docs 时同时遵循 [docs/AGENTS.md](docs/AGENTS.md)；若将来有更深目录的 AGENTS.md，其约定仅补充该目录。依赖、生成目录与临时模板中的指南不作为本仓库规范。

## 开始工作

1. 查看 Git 状态，识别已有的用户改动与未跟踪文件，保持本次任务范围清晰。保留无关内容，不为通过检查而自动清理工作区。
2. 阅读[根 README](README.md)、[文档中心](docs/README.md)及所改模块的当前指南；跨模块改动再看[架构](docs/shared/architecture.md)、[兼容规则](docs/shared/compatibility.md)和[协议参考](docs/shared/protocol.md)。
3. 以当前源码、类型、测试及实际加载的运行产物核实行为。归档设计、报告中的结论只适用于原版本和环境；发现冲突时记录证据并修正当前说明。
4. 先确定改动属于哪个产品、影响哪些消费者及文档，再实施。普通源代码维护直接阅读代码；工具和技能按当前任务及实际可用能力选择。

## 项目结构与责任

本项目是一个 pnpm monorepo，三个产品独立发布。保持既有路径，新增职责放入相应模块。

| 位置 | 责任与约束 | 先读 |
| --- | --- | --- |
| `packages/dsh-mobile-bridge/` | DSH 插件：配对、身份、业务适配、审批/提问、宿主交付物、手机工具接线与 tailnet 监听 | [插件开发](docs/bridge/development.md) |
| `apps/mobile/` | Android App：界面、状态、传输、聊天投影、本地助手、手机权限和原生执行 | [App 开发](docs/app/development.md) |
| `packages/gateway/` | Node.js + SQLite 网关：APK 分发、更新校验、激活账本与管理 | [网关运维](docs/gateway/operations.md) |
| `packages/mobile-protocol/` | 内部共享协议：帧、类型、错误码、签名上下文、caps 和更新清单 | [共享协议](docs/shared/protocol.md) |
| `deploy/` | Gateway 的容器、服务和部署资产 | [部署手册](deploy/README.md) |
| `tools/` | 构建、探针、联调、发布和文档检查；具体归属按架构文档 | [工具归属](docs/shared/architecture.md) |
| `docs/` | 三模块指南、共享规范及历史资料 | [文档维护约定](docs/documentation.md) |

根包负责工作区与公共命令；内部 protocol 不作为第四个产品发布。产品版本、Android versionCode、共享包版本和线协议/capability 分开管理。

## 实现边界

- **bridge**：DSH 会话业务经 `ctx.sessionController` 适配；宿主可选能力按实际服务协商。核对当前 DSH 的类型与行为，兼容范围不等于每个版本已实测。宿主文件接口沿用会话 `present` 交付物坐标，保持读取边界。
- **App**：界面、store、业务契约、传输及原生实现按现有分层修改；依赖在 bootstrap 接线。跨电脑、绑定、连接及任务 generation 的状态保持隔离。手机权限由统一 ControlService 和原生执行层落实，配对身份不等于资源授权。
- **Gateway**：维护 APK 分发与管理、公网单 origin 的账号与审核控制面及手机 overlay 登记。平台上游只听 loopback，业务 WSS 由 bridge 在 Tailnet 接受。当前为 Node.js + SQLite，旧认证数据迁移与分发凭据/数据库以源码及运维指南为准。
- **共享接口**：先在 protocol 统一类型、校验、能力位与签名上下文，再修改消费者。新增可选能力保留缺失时的降级；必需字段或旧语义变化按兼容性变更处理。未知、未完成、取消、失败和成功分别表达。
- 使用周边文件已有的 TypeScript ESM、命名和格式约定，复用现有契约/错误类型。避免把业务逻辑直接塞入 UI，或在多端复制协议常量；不为局部修复引入无关重构与依赖升级。

身份、授权、传输、文件与更新相关修改同时核对[当前安全与权限模型](docs/shared/security.md)，更新对应测试和文档。

## 构建与验证

所有命令从仓库根目录执行。Node/pnpm 的约束以 [package.json](package.json) 为准，安装使用现有 lockfile：

```powershell
pnpm install --frozen-lockfile
```

| 改动范围 | 构建 | 类型检查 | 回归测试 |
| --- | --- | --- | --- |
| bridge | `pnpm build:bridge` | `pnpm typecheck:bridge` | `pnpm test:bridge` |
| App | `pnpm build:app` | `pnpm typecheck:app` | `pnpm test:app` |
| Gateway | `pnpm build:gateway` | `pnpm typecheck:gateway` | `pnpm test:gateway` |

按影响选择验证，不机械执行全部环境操作：

- protocol 或其他跨模块改动优先运行 `pnpm verify`，依序编译共享协议、Bridge、Gateway、Bot Runtime，检查工作区和 App 类型，并执行各模块、工具、文档及发布元数据检查。固定所有者探针可单独运行 `pnpm test:bridge:probe`。Bot 浏览器测试使用 Chromium，部署 TLS 测试使用 Caddy 2。Android 原生测试、APK 与真机验证走 [App 的独立入口](docs/app/development.md)。
- 单独运行根 `pnpm typecheck` 时另用 `pnpm typecheck:app` 覆盖 App。模块 build 会先构建 protocol。
- 个人直连跨端回归使用 `pnpm test:personal`。先编译共享协议、Bridge 和 Bot Runtime。按[工作台](tools/bridge-probe/personal-rc1/README.md)和[独立 Bot](tools/bridge-probe/personal-bot/README.md)探针说明选择隔离宿主与临时私网监听。[验证入口](tools/mobile-e2e/cet078/README.md#隔离验证入口)在同一 Node 进程中加载测试文件，探针的首次运行和恢复仍分进程。条件跳过、合成样本和实机结果分开记录。
- 复核个人直连现场进度时，按[接续核对](tools/mobile-e2e/cet078/README.md#接续核对)对指定脱敏记录运行 `node tools/mobile-e2e/cet078/check.mjs --summary <记录路径>`。省略路径只检查空表。
- `build:app` 调用 Windows Android 脚本，生成 Release APK，需要 JDK/SDK 与签名配置。仅验证 TS/JS 时使用 App 类型/测试与 `pnpm --filter @dsh-mobile/mobile export:android`；JS 导出不等于 APK 或设备验证。原生改动另做相应 JVM/Gradle 与设备检查。
- 当前仓库跟踪 protocol / bridge / Gateway 的 `lib`。更改这些源码后重建并审阅相应产物；不手改 lib 代替源码。App 的 Android 工程由 prebuild 生成，版本或原生配置修改走生成流程。
- 发布工具改动运行 `pnpm test:release`；文档检查器改动运行 `pnpm test:docs`。行为修复优先选择能复现问题的回归测试，纯文档修改执行链接和格式检查。
- 文档或路径改动运行 `pnpm docs:check`；结束前运行 `git diff --check` 并审阅本次新增文件。命令失败后定位原因，结果记录区分失败、跳过和未执行。

真实宿主联调、生产部署、设备安装和真实凭据操作按具体任务执行。开发联调使用独立端口与数据目录；普通代码或文档维护不自动重启当前服务。

## 版本、CHANGELOG 与 tag

完整规则只维护在[独立发布规范](docs/releases.md)。常用只读入口：

```powershell
pnpm release:list
pnpm release:check
```

- 三个产品分别使用 `bridge/vX.Y.Z`、`app/vX.Y.Z`、`gateway/vX.Y.Z`；不为了统一版本号同时给三模块升版本。
- 产品实现或对外约定变化记录到对应模块 CHANGELOG 的 `Unreleased`；公共仓库治理不机械追加到所有产品。只有任务要求版本更新或发布时才调整产品版本；使用 `release:version` 预览，显式 `--write` 才写入版本源。App 另需递增 Android 构建号并 prebuild。
- 版本变化时同步实际受影响的运行时常量、模块 README、根 README 和发布文档中的现状表；历史基线与旧验收报告保持原版本。
- `release:prepare` 仅校验干净且匹配的 HEAD、版本和未占用 tag，输出人工执行计划。`checks: not-run` 不表示测试通过；实际产物、签名与设备/部署验收分别核实。
- [Bridge 市场发行](docs/releases.md#bridge-原生市场发行)从源码独立编译，使用固定的 Git 发行提交和离线签名核对索引与包。验证插件管理器时使用隔离 profile 和一次性链接目标，不能指向开发工作区。
- 未获当前任务明确指示时，不创建本仓库 commit/tag、推送、发布、上传或部署。发布工具测试可以在自动清理的临时 Git 夹具中验证 commit/tag 行为。

## 文档同步与交付

实现变更同时核对[文档同步矩阵](docs/documentation.md)：模块使用/开发说明、对应 CHANGELOG、共享协议/兼容/权限及现状表按实际影响更新。当前指南只维护一份。方案落实后合并仍有效的约定并删除被替代的草案、阶段报告和交接文件，历史正文由 Git 管理。

版本号、端口、支持范围和测试数量不复制为本指南的固定事实。结构、命令、发布流程或文档规则改变时，同时更新本文件与对应当前规范；docs 下的细则同步更新 [docs/AGENTS.md](docs/AGENTS.md)。

完成时说明修改内容、验证命令及结果、跳过/未覆盖环境，链接到实际文件。没有运行的检查、没有生成的产物或没有发生的发布不记为已完成；临时日志先整理成可移植证据再写入文档。
