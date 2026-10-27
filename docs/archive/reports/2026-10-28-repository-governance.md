# 三模块版本与文档整理验证记录（2026-10-28）

状态：已完成的工作区检查记录。基于仓库原 HEAD `e4b413b` 加本次尚未提交的整理改动；没有为本次检查创建仓库 commit/tag、推送、部署或安装 App。环境为 Windows、Node.js 24.18.0、pnpm 11.7.0。

当前规范见[发布流程](../../releases.md)和[文档维护](../../documentation.md)；原路径映射见[迁移清单](../catalog.json)。本报告不替代未来产品发布的重新验证。

## 改动与版本

- monorepo 保留现有代码目录，bridge / App / Gateway 独立命令、README、CHANGELOG 与 tag 前缀。
- 源码版本保留 bridge 0.1.0、App 0.5.2 / Android versionCode 7、Gateway 0.0.0。App package 从 0.1.0 对齐其已有 Expo/安装版本；没有升 Android 构建号。
- Gateway 的两处 0.1.0 握手字面量改用集中版本常量，与包版本 0.0.0 一致。
- 54 份原文档迁移到模块、shared 或 archive；历史设计、调研、验收和交接加归档状态，失效的临时证据链接保留为历史路径文字。源码注释与工具文档同步新路径。
- 有效文档修正过时的 Gateway JWT/DO、凭据重启轮换、连接无中断及 gateway-managed LAN 租约假设；补齐队列说明，区分旧 D1 通道与手机控制 v2。
- 重建受影响的 protocol / bridge / Gateway 跟踪产物。原 lib 中部分内容落后现有源码，刷新包含既有 relay 帧预算/背压及手机控制代码；不是此次新增业务实现。源码差异已逐项复核。

## 验证结果

| 项目 | 命令 / 方法 | 结果 |
| --- | --- | --- |
| 版本源 | `pnpm release:check` | 三模块通过，包括已有 lib 与生成 Android 版本 |
| 独立构建 | `pnpm build:bridge`、`pnpm build:gateway` | protocol → 产品构建通过 |
| 根类型 | `pnpm typecheck` | 通过 |
| 三模块类型 | `pnpm typecheck:bridge` / `:app` / `:gateway` | 全部通过 |
| Bridge 测试 | `pnpm test:bridge` | 332/332 |
| App 测试 | `pnpm test:app` | 1,087/1,087 |
| Gateway 测试 | `pnpm test:gateway` | 84 通过、1 跳过、0 失败；Windows symlink EPERM |
| 共享协议 | `pnpm test:protocol` | 55/55 |
| 发布工具 | `pnpm test:release` | 58/58，含新模块发布工具夹具 19/19 |
| 文档检查器自测 | `pnpm test:docs` | 3/3 |
| App 生产 JS | `pnpm --filter @dsh-mobile/mobile export:android --output-dir ../../.tmp/module-app-export` | Android Hermes bundle 导出通过，819 modules |
| 文档本地目标 | `pnpm docs:check` | 当前和归档文档检查通过；不检查外网及标题锚点 |
| 差异格式 | `git diff --check` | 通过 |
| 真实仓库发布准备 | `release:prepare` | 按预期在未提交工作区退出 1；要求审阅并提交，不生成可执行 tag 计划 |
| Git tag | `git tag --list` | 空，未创建发布 tag |

发布工具测试在自动清理的临时 Git 仓库中验证干净 HEAD、版本冲突、既有 tag 和变更拒绝；临时夹具 commit/tag 不作用于本仓库。

## 检查中处理的问题

1. 本机 App 的 `@noble/hashes@2.4.0` junction 指向空目录，初次类型检查失败。普通及强制 frozen install 均复用空状态；最终从 npm 获取锁定版本并按现有 lockfile SHA-512 校验，恢复这一 node_modules 目录。manifest/lockfile 未因此变更。之后 App 类型、测试、JS 导出全部通过。
2. 协议测试仍固定旧设备错误码数量 14；现有 v2 已增加 15 个任务/授权/观察错误。将断言更新到 29，继续检查全部错误码消息及非致命属性。协议实现未为通过测试而改动。
3. 文档链接检查发现的迁移出链、遗漏文档、历史临时文件和猜测路径均已修复。

## 未覆盖的环境

本次没有重新构建/签名 Release APK，没有执行真机 UI、ROM 权限、4G/后台恢复、生产 Gateway 或真实 DSH 宿主联调；现有 Android 安装版本及生产服务没有更新。需要这些能力的正式发布仍按各模块验收要求验证。

原有 `.verify-smoke/` 未跟踪目录保持原样。未来 `prepare` 会把它与其他未提交文件视为待审阅内容；工具不会自动删除或提交。
