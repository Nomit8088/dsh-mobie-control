# 文档维护约定

状态：当前维护。适用于三个产品、共享规范和仓库工具。

## 归属

| 位置 | 内容 |
| --- | --- |
| [插件](bridge/README.md) | 独立 Bridge 与托管实例配置、宿主适配及开发 |
| [App](app/README.md) | 使用、界面、原生能力及 Android 构建 |
| [Gateway](gateway/README.md) · [部署](../deploy/README.md) | APK 分发、平台控制面、运维及部署 |
| [共享规范](README.md#共享规范) | 接口、架构、兼容、安全及当前验收 |
| [独立发布](releases.md) | 版本、产物与发布过程 |
| 产品目录 README / CHANGELOG | 源码入口和各产品变更记录 |

工具的运行方法可与源码同目录，由所属模块指南引用。Agent 工作入口见[根指南](../AGENTS.md)及[文档指南](AGENTS.md)。

## 生命周期

- 先更新已有指南。当前说明按实际源码和运行前提写明适用范围，未完成的设备或部署验收集中到[现状表](shared/feature-matrix.md)。
- 实施完成后，把有效接口、限制和使用方式合并到一份当前指南，删除被替代的草案、阶段报告和交接文件，修复引用。原稿可通过 Git 历史查阅。
- 产品 CHANGELOG 记录 `Unreleased` 及正式发布的日期、版本、兼容要求和验证范围。历史验证保留原基线和环境；当前说明以当次证据为准。
- 探针输出、截图、构建日志、测试 APK 和本地部署证据放各工具的生成目录。需要跟踪的回归输入使用明确的夹具目录及运行入口。

## 同步矩阵

| 改动 | 更新位置 |
| --- | --- |
| 单模块行为、配置、开发或运维 | 对应指南、模块 README、产品 CHANGELOG |
| RPC、签名、权限或兼容性 | [业务协议](shared/protocol.md)或[平台协议](shared/platform.md)，以及受影响的[安全](shared/security.md)、[兼容](shared/compatibility.md)和模块指南 |
| 能力和验收状态 | [现状表](shared/feature-matrix.md) |
| 发布流程、版本或工作区结构 | 版本源、产品 README、根 README、发布或架构规范及受影响的工作约定 |
| 文档增删、移动或重命名 | 文档中心、模块索引、引用方及可能引用文档的源码或跟踪产物 |

## 检查

从仓库根目录运行 `pnpm docs:check` 和 `git diff --check`。修改检查器时运行 `pnpm test:docs`。检查器扫描跟踪或未忽略的 Markdown 中的本地目标；标题锚点和外部网址由本次修改人工核实。新增文件也应审阅。产品构建和环境验收按源码影响选择，记录实际执行结果。

Windows 下，[检查器](../tools/docs/check-links.mjs)让 Git 将以空字符分隔的文件清单写入独占临时文件，读取后清理。Git 执行失败或发现断链时返回非零退出码。[入口测试](../tools/docs/check-links.test.mjs)使用独立临时仓库，验证包含空格和中文的路径、跟踪与未跟踪文档、忽略规则、断链及清单清理。`pnpm test:docs` 在同一个 Node 进程中加载文档测试文件。
