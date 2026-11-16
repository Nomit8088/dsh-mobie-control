# Gateway 文档

Gateway 是可独立部署的 Node.js + SQLite 服务。当前只提供 APK 分发和管理，不参与手机业务认证、连接或吊销。

## 阅读入口

- [模块说明、构建与版本](../../packages/gateway/README.md)
- [开发、部署和日常运维](operations.md)
- [模块变更记录](../../packages/gateway/CHANGELOG.md)
- [共享协议](../shared/protocol.md)、[安全模型](../shared/security.md)
- [部署产物与详细手册](../../deploy/README.md)

## 源码地图

| 入口 | 职责 |
| --- | --- |
| [src/index.ts](../../packages/gateway/src/index.ts) / [cli.ts](../../packages/gateway/src/cli.ts) | 程序接口与 start/status/audit CLI |
| [src/server.ts](../../packages/gateway/src/server.ts) | TLS、公网与管理监听器，拒绝全部 WS upgrade |
| [src/db.ts](../../packages/gateway/src/db.ts) | SQLite 分发迁移、更新审计及发布账本 |
| [src/admin.ts](../../packages/gateway/src/admin.ts) / [credentials.ts](../../packages/gateway/src/credentials.ts) | Bearer 管理接口、持久化 admin 凭据 |
| [src/updates.ts](../../packages/gateway/src/updates.ts) / [update-admin.ts](../../packages/gateway/src/update-admin.ts) | APK 只读分发、Range 下载和管理端上传激活 |

默认公开端口 **8443**；管理接口默认只监听 **127.0.0.1:8444**。公开仅 health 与匿名更新下载，其他 HTTP 及所有 WS 返回 404；管理面所有请求需要 Bearer token。

## 相关规划

- [Tailscale 多设备、账号隔离与 OpenFilm 扩展](../bridge/plans/tailscale-multi-device-isolation.md)：规划；Tailscale 直接 bridge 路径不依赖 Gateway，移除既有中继与业务凭据，仅保留独立更新分发；旧绑定清理后重新配对。

## 模块边界与验收

- Gateway 仅保存分发身份、APK 账本和更新审计；旧认证表事务删除，不提供迁移授权。
- 更新真实性由离线发布密钥及 App 内置公钥确定，Gateway 做分发和发布前校验；TLS/admin token/updates 保留。
- 当前源版本 **0.0.0**，对应 gateway/v0.0.0 命名约定；不声明已发布。旧库迁移、TLS/发布字节保留已有本地测试，生产与手机下载安装仍需独立验收。
历史设计保存在[归档设计](../archive/design/p3-selfhost-gateway.md)，实现与验证入口见[模块变更记录](../../packages/gateway/CHANGELOG.md)。历史文档中的 IP、部署路径、测试数字和未完成清单不作为当前所有环境的默认值。
