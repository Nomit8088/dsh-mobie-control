# Bridge 文档

Bridge 是加载到电脑 DSH 进程中的插件。App 通过 LAN 或 Gateway 将 `mobile/v1` 请求交给 bridge，由它调用宿主业务服务并返回事件、快照或操作结果。

## 阅读入口

- [模块说明与构建安装](../../packages/dsh-mobile-bridge/README.md)
- [开发、配置与排障](development.md)
- [模块变更记录](../../packages/dsh-mobile-bridge/CHANGELOG.md)
- [共享协议](../shared/protocol.md)、[安全模型](../shared/security.md)、[宿主实现事实](../shared/implementation-facts.md)
- [Gateway 运维](../gateway/operations.md)

## 源码地图

| 入口 | 职责 |
| --- | --- |
| [src/index.ts](../../packages/dsh-mobile-bridge/src/index.ts) | Cordis 插件入口、必需服务声明、启动与释放 |
| [src/bridge.ts](../../packages/dsh-mobile-bridge/src/bridge.ts) | 依赖组装、能力协商、请求白名单分发及生命周期 |
| [src/sessions.ts](../../packages/dsh-mobile-bridge/src/sessions.ts) / [workspaces.ts](../../packages/dsh-mobile-bridge/src/workspaces.ts) | 宿主会话与工作区适配、订阅和分页 |
| [src/owner-client.ts](../../packages/dsh-mobile-bridge/src/owner-client.ts) / [pending.ts](../../packages/dsh-mobile-bridge/src/pending.ts) | 内部 owner 事件客户端、审批/提问仲裁及结算 |
| [src/transport.ts](../../packages/dsh-mobile-bridge/src/transport.ts) / [gateway-uplink.ts](../../packages/dsh-mobile-bridge/src/gateway-uplink.ts) | LAN 连接与 Gateway 虚拟连接，两者进入同一业务适配层 |
| [src/pairing.ts](../../packages/dsh-mobile-bridge/src/pairing.ts) / [auth.ts](../../packages/dsh-mobile-bridge/src/auth.ts) | 配对、设备绑定与逐请求授权 |
| [src/attachments.ts](../../packages/dsh-mobile-bridge/src/attachments.ts) / [files.ts](../../packages/dsh-mobile-bridge/src/files.ts) | 附件提交及宿主文件读取 |
| [src/device-control.ts](../../packages/dsh-mobile-bridge/src/device-control.ts) | 手机控制 v2、Agent 来源/任务绑定和续接 |
| [src/web-pages.ts](../../packages/dsh-mobile-bridge/src/web-pages.ts) / [client/index.js](../../packages/dsh-mobile-bridge/client/index.js) | DSH 同源配对页与插件配置界面 |

会话业务入口是 `ctx.sessionController`。`ctx.sessions` 为 live SessionStore，两者的职责和覆盖范围见[实现事实](../shared/implementation-facts.md)。工作区、工具等服务按实际可用性启用；缺少能力时不应在 App 展示可执行入口。

## 实施规划

- [Tailscale 多设备接入、账号隔离与 OpenFilm 扩展](plans/tailscale-multi-device-isolation.md)：规划；本模块主责的跨模块方案，区分已有多设备绑定与待实现的账号授权、端点维护及可选资料库能力。

## 状态与历史

当前源码版本 **0.2.0**；tag 采用 `bridge/v0.2.0` 的模块前缀约定，未据此声明已经发布。代码包含 LAN、公网 uplink、附件、文件预览和手机控制 v2。

历史测试与运行证据保存在[归档交接索引](../archive/handoff/README.md)。其中[手机控制 v2 记录](../archive/handoff/2026-10-27-phone-control-v2.md)明确区分了自动化、构建、SDK 原型与尚待真实设备完成的验收；部署及真机状态应以实际对应产物的记录为准。
