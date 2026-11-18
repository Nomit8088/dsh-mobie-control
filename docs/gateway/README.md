# Gateway 文档

状态：当前维护。Gateway 是可独立部署的 Node.js + SQLite 服务。默认运行模式提供 APK 分发与本机管理。阶段 B 已实现独立的 Gateway 平台控制面，首次独立验收提出的 B-01、B-02 已实施整改，待独立复核。手机业务仍经 Tailnet 直连 bridge，并由 bridge 本地认证。

## 阅读入口

- [模块说明、构建与版本](../../packages/gateway/README.md)
- [开发、部署和日常运维](operations.md)
- [模块变更记录](../../packages/gateway/CHANGELOG.md)
- [共享协议](../shared/protocol.md)、[安全模型](../shared/security.md)
- [部署产物与详细手册](../../deploy/README.md)

## 源码地图

| 入口 | 职责 |
| --- | --- |
| [src/index.ts](../../packages/gateway/src/index.ts) / [cli.ts](../../packages/gateway/src/cli.ts) | 程序接口与 APK 分发 `start/status/audit` CLI |
| [platform-cli.ts](../../packages/gateway/src/platform-cli.ts) / [platform-server.ts](../../packages/gateway/src/platform-server.ts) | 阶段 B 独立 CLI 与 loopback 平台监听 |
| [platform-store.ts](../../packages/gateway/src/platform-store.ts) / [platform-auth.ts](../../packages/gateway/src/platform-auth.ts) | 平台事务、回退见证、账号、凭据与会话 |
| [platform-api.ts](../../packages/gateway/src/platform-api.ts) / [platform-control.ts](../../packages/gateway/src/platform-control.ts) | 平台 API、登记与授权、控制账本及 ACK |
| [src/server.ts](../../packages/gateway/src/server.ts) | TLS、公网与管理监听器，拒绝全部 WS upgrade |
| [src/db.ts](../../packages/gateway/src/db.ts) | SQLite 分发迁移、更新审计及发布账本 |
| [src/admin.ts](../../packages/gateway/src/admin.ts) / [credentials.ts](../../packages/gateway/src/credentials.ts) | Bearer 管理接口、持久化 admin 凭据 |
| [src/updates.ts](../../packages/gateway/src/updates.ts) / [update-admin.ts](../../packages/gateway/src/update-admin.ts) | APK 只读分发、Range 下载和管理端上传激活 |

默认 APK 分发模式的公开端口为 **8443**，管理接口默认监听 **127.0.0.1:8444**。公开仅提供 health 与匿名更新下载，其他 HTTP 及所有 WS 返回 404。分发管理面需要 Bearer token。

## 相关规划

- 统一管理平台按契约与宿主验证、控制面、独享、共享、管理与版本五阶段推进。阶段 B 中心控制面已通过独立整改复核。阶段 C 消费端已有隔离实现，首次独立验收不通过。生产启用依赖工程整改、真实 Android/Serve 和完整宿主能力（A-04/A-05）。参见[平台设计](plans/unified-platform-user-permissions.md)、[阶段 B 复核](plans/unified-platform-user-permissions/phase-b-review.md)、[阶段 B 契约](plans/unified-platform-user-permissions/phase-b-contracts.md)、[阶段 C 实施证据](plans/unified-platform-user-permissions/phase-c-evidence.md)及[阶段 C 独立验收](plans/unified-platform-user-permissions/phase-c-review.md)。
- [Tailscale 多设备、账号隔离与 OpenFilm 扩展](../bridge/plans/tailscale-multi-device-isolation.md)：保留单 APK、Tailnet 直连及后续 NAS/OpenFilm 规划；其中旧单 owner、独立 OS 实例和 Gateway 永久仅分发等未来边界由统一管理平台设计替代。

## 模块边界与验收

- 默认分发模式保存分发身份、APK 账本和更新审计。旧认证表由分发迁移事务删除。阶段 B 平台使用独立库和新账号、登记及审核。
- 更新真实性由离线发布密钥及 App 内置公钥确定，Gateway 做分发和发布前校验。平台签名 keyset 独立管理。
- 当前源版本 **0.0.0**，对应 gateway/v0.0.0 命名约定；不声明已发布。旧库迁移、TLS/发布字节保留已有本地测试，生产与手机下载安装仍需独立验收。
历史设计保存在[归档设计](../archive/design/p3-selfhost-gateway.md)，实现与验证入口见[模块变更记录](../../packages/gateway/CHANGELOG.md)。历史文档中的 IP、部署路径、测试数字和未完成清单不作为当前所有环境的默认值。
