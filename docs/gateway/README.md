# Gateway 文档

Gateway 是可独立部署的 Node.js + SQLite 服务。电脑 bridge 主动建立 uplink，手机选择在线电脑后建立中继链路；手机与 bridge 仍使用共享 `mobile/v1` 协议。

## 阅读入口

- [模块说明、构建与版本](../../packages/gateway/README.md)
- [开发、部署和日常运维](operations.md)
- [模块变更记录](../../packages/gateway/CHANGELOG.md)
- [共享协议](../shared/protocol.md)、[安全模型](../shared/security.md)
- [部署产物与详细手册](../../deploy/README.md)

## 源码地图

| 入口 | 职责 |
| --- | --- |
| [src/index.ts](../../packages/gateway/src/index.ts) / [cli.ts](../../packages/gateway/src/cli.ts) | 程序接口与 start/join-code/revoke/status/audit CLI |
| [src/server.ts](../../packages/gateway/src/server.ts) | TLS、公网与管理监听器、WS upgrade、周期维护和关闭 |
| [src/routes.ts](../../packages/gateway/src/routes.ts) | 健康、设备挑战认证、session、主机列表与接入接口 |
| [src/uplink.ts](../../packages/gateway/src/uplink.ts) / [connect.ts](../../packages/gateway/src/connect.ts) | 电脑连接和手机连接认证 |
| [src/router.ts](../../packages/gateway/src/router.ts) | 主机/link 注册、帧转发、背压、超时与授权复查 |
| [src/db.ts](../../packages/gateway/src/db.ts) | SQLite 表、授权、接入码、审计及发布账本 |
| [src/admin.ts](../../packages/gateway/src/admin.ts) / [credentials.ts](../../packages/gateway/src/credentials.ts) | Bearer 管理接口、持久化 admin/worker 凭据 |
| [src/updates.ts](../../packages/gateway/src/updates.ts) / [update-admin.ts](../../packages/gateway/src/update-admin.ts) | APK 只读分发、Range 下载和管理端上传激活 |

默认公开端口 **8443**；管理接口默认只监听 **127.0.0.1:8444**。公开更新路径可匿名读取，其他业务按各路由认证；管理写入需要 Bearer token。

## 相关规划

- [Tailscale 多设备、账号隔离与 OpenFilm 扩展](../bridge/plans/tailscale-multi-device-isolation.md)：规划；Tailscale 直接 bridge 路径不依赖 Gateway，保留既有中继与更新分发的可选角色，处理手机旧 relay 偏好及更新源迁移。

## 模块边界与验收

- Gateway 保存连接与授权状态，业务会话及手机操作由 bridge/DSH 与 App 执行。
- SQLite 的 `bindings` 保存授权版本，`device_sessions` 保存 token 哈希；内存 router 保存当前在线连接。管理 HTTP 吊销会同时落库并关闭匹配连接。
- 更新真实性由离线发布密钥及 App 内置公钥确定，Gateway 做分发和发布前校验。
- 当前源版本 **0.0.0**，对应 `gateway/v0.0.0` 命名约定；不声明已发布。
- 中继、APK 更新和手机控制 v2 透传已有实现。可选 `e2ee/v1` 已实现，只有双方协商后才封装业务帧；未协商时 Gateway 仍可读内层明文，边界见[安全模型](../shared/security.md)。Mi Push 尚待开发，特定生产部署与真机网络结果应单独验收。

历史设计保存在[归档设计](../archive/design/p3-selfhost-gateway.md)，实现与验证入口见[模块变更记录](../../packages/gateway/CHANGELOG.md)。历史文档中的 IP、部署路径、测试数字和未完成清单不作为当前所有环境的默认值。
