# DSH Mobile Gateway

[知识库授权](../../docs/gateway/operations.md#知识库授权)只传递空间、库标识和允许的动作。凭据和笔记内容由对应节点管理。

新版 Bot 私聊的[独立审批事件](../../docs/shared/platform.md#独立审批事件)需订阅方显式声明支持。排查时分别核对原卡权限、能力回显和事件流订阅。

Gateway 是独立的 Node.js + SQLite 服务。`platform-start` 运行账号、审核、手机 overlay 登记、实例控制及发布管理，通过同机 TLS 反代提供单 origin 的公网控制面。已批准的手机使用 Tailnet 直连 Bridge。`start` 运行旧 APK 快照的只读分发及本机管理查询。[模块文档](../../docs/gateway/README.md)

首次有效受管端点登记的 v25 兼容限制见[运维说明](../../docs/gateway/operations.md)。

[网页管理台](../../docs/gateway/operations.md#管理设备与账号)按当前登录进入个人中心或管理员概览。查看[原操作回执](../../docs/shared/platform.md#网页管理台回执)、[个人研发环境](../../docs/shared/platform.md#个人研发环境)和[兼容与回退](../../docs/shared/compatibility.md#网页管理台兼容性)。运行 `pnpm test:gateway` 时最多并行三个测试文件，减少多个浏览器、签名与 CLI 夹具之间的资源争用。

当前源码版本为 **0.2.0**，产品 tag 形如 `gateway/vX.Y.Z`。[版本源](package.json) · [独立发布规范](../../docs/releases.md)

## 构建与检查

管理员从[升级中心](../../docs/gateway/operations.md#升级中心和离线登记)查看 App Feed、Bridge 与 Bot Runtime 的运行报告和 Gateway 信任状态。上线前在独立副本演练 [APK 保留](../../docs/gateway/operations.md#apk-保留与草稿清理)与[控制面历史维护](../../docs/gateway/operations.md#控制面历史维护)。

Bridge 草稿、[离线清单](../mobile-protocol/src/release-manifest.ts)与升级候选仅接受 DSH `0.4.0-rc.1`。旧目标保留原签名供查证和撤回。Gateway 独立部署，升级须经[目标主机确认](../../docs/gateway/operations.md#bridge-本机确认升级)。

Gateway 使用 Node.js 24 内置的 `node:sqlite`，依赖 `@dsh-mobile/protocol` 的编译产物。构建先编译 protocol，再生成 Gateway 的 `lib/*.js` 和 `lib/*.d.ts`。[构建与检查命令](../../docs/gateway/operations.md#构建与运行) · [库入口](src/index.ts) · [CLI](src/cli.ts)

[Skill 元数据服务](src/platform-skills.ts)仅供内部调用。用 `node --test packages/gateway/test/platform-{skills,storage}.test.mjs` 在仓库根目录的 Bash 验证独立库与临时密钥。升级前查看[回退前检查](../../docs/gateway/operations.md#回退前检查)。

## 运行入口

Gateway 管理账号的 `connectors` 权限。自 schema 17 起，平台已移除旧 GitHub App 连接器。GitHub 认证与命令执行由 Bot 节点的 `gh` CLI 负责。[连接器职责与配置](../../docs/gateway/operations.md#应用连接器架构说明)

- `platform-*` 使用独立 `platform.sqlite` 和显式数据目录。写命令要求 HTTPS origin 和授权库恢复域之外的见证。管理员通过 `/console/releases` 校验、发布或撤回。本地和 CI 可用独立 Bearer 密钥自动新建或复用 App 草稿并上传 APK。APK 下载端点为只读。[密钥上传](../../docs/gateway/operations.md#用密钥上传-apk) · [平台运维](../../docs/gateway/operations.md#公网平台控制面) · [部署手册](../../deploy/README.md)
- `start`、`status`、`audit` 继续服务已有分发库。公开 HTTPS 默认 `0.0.0.0:8443`，管理 HTTP 默认 `127.0.0.1:8444`。旧 APK 写请求通过 Bearer 鉴权后返回 410。启动前备份一致 SQLite、TLS 与快照。[APK 分发](../../docs/gateway/operations.md#apk-分发与旧快照) · [数据迁移](../../docs/gateway/operations.md#数据与不兼容迁移)

管理员登录后默认进入「运行概览」工作台（含待办中心与 3 步快速上手指南）。账号详情提供 5-Tab 完整权限视图，DSH 电脑提供 4 步接入向导与连通性自检，「Bot 与节点」支持多账号授权抽屉，NAS 共享目录独立至 `/console/nas` 维护（[NAS 运维](../../docs/gateway/operations.md#nas-共享目录)），「拓扑关系」保留在 `/console/relationships`。个人中心 `/me` 支持本人改名、改密与通知通道管理。固定所有者与测试共享的可用条件见[实例业务启用条件](../../docs/gateway/operations.md#实例业务启用条件)。产品变化见[CHANGELOG](CHANGELOG.md)。
