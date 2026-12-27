# Gateway 文档

状态为当前维护。Gateway 使用 Node.js 和 SQLite，提供账号与设备审核、实例控制、手机 overlay 登记、版本库存及管理台发布。App 业务流量经 Tailnet 直连 Bridge，更新流量使用 Gateway 的平台公网入口。旧 APK 快照可通过独立的只读分发入口继续提供。

- [开发、日常运维与恢复](operations.md)
- [登录、账号与设备](operations.md#管理设备与账号) · [通知通道](operations.md#独立推送) · [研发环境](operations.md#本人研发环境) · [技能中心](operations.md#技能中心) · [网页验收边界](../shared/feature-matrix.md#gateway-网页管理台-cet-028)
- [Bridge 离线登记与旧发布处理](operations.md#升级中心和离线登记) · [本机确认升级](operations.md#bridge-本机确认升级) · [市场发行与验签](../releases.md#bridge-原生市场发行)
- [Bot 单节点升级](operations.md#bot-单节点升级) · [未知结果核查与结案](operations.md#unknown-人工核查与结案)
- [独立本地审核的节点授权与诊断](operations.md#独立本地审核) · [CET-075 已确认设计](../开发设计/CET-075%20【Bot】独立本地审核模型与增量部署.md)
- [公网配置、systemd 与 Compose](../../deploy/README.md)
- [平台控制协议](../shared/platform.md)、[APK 更新协议](../shared/protocol.md#apk-更新分发)、[安全与权限](../shared/security.md)
- [Gateway 软件包与构建](../../packages/gateway/README.md)、[变更记录](../../packages/gateway/CHANGELOG.md)

## 源码入口

| 职责 | 入口 |
| --- | --- |
| 公网控制面的 CLI 与 loopback 监听 | [platform-cli.ts](../../packages/gateway/src/platform-cli.ts) · [platform-server.ts](../../packages/gateway/src/platform-server.ts) |
| SQLite、恢复见证、账号与会话 | [platform-store.ts](../../packages/gateway/src/platform-store.ts) · [platform-auth.ts](../../packages/gateway/src/platform-auth.ts) |
| 平台 API、登记、授权和 ACK | [platform-api.ts](../../packages/gateway/src/platform-api.ts) · [platform-control.ts](../../packages/gateway/src/platform-control.ts) |
| 手机入网与云端撤销 | [platform-overlay.ts](../../packages/gateway/src/platform-overlay.ts) · [platform-overlay-cloud.ts](../../packages/gateway/src/platform-overlay-cloud.ts) |
| 版本库存、发布管理与只读下载 | [platform-release-web.ts](../../packages/gateway/src/platform-release-web.ts) · [platform-release.ts](../../packages/gateway/src/platform-release.ts) · [platform-release-public.ts](../../packages/gateway/src/platform-release-public.ts) |
| 离线清单、草稿约束和实例兼容性 | [release-manifest.ts](../../packages/mobile-protocol/src/release-manifest.ts) · [platform-release-contract.ts](../../packages/gateway/src/platform-release-contract.ts) · [platform-upgrades.ts](../../packages/gateway/src/platform-upgrades.ts) |
| 旧分发 CLI、数据迁移与快照服务 | [cli.ts](../../packages/gateway/src/cli.ts) · [db.ts](../../packages/gateway/src/db.ts) · [server.ts](../../packages/gateway/src/server.ts) |

实例业务的可用范围和前提见[实例业务启用条件](operations.md#实例业务启用条件)。部署后的公网证书、目标 Android 入网和真实宿主接入按目标环境验证。[部署后检查](../../deploy/README.md#部署后检查)
