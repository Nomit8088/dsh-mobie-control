# Bridge 文档

状态：当前维护。Bridge 加载到电脑上的 DSH，将手机业务请求适配到宿主的会话、工作区、审批及可选服务。新设备经 Gateway 登记，托管 App 通过内嵌 Tailnet 直连 `/mobile/v3`。未配置平台的独立 Bridge 为已有 `host-local` 绑定保留 `/mobile/v2`。

- [模块说明](../../packages/dsh-mobile-bridge/README.md)
- [构建、安装、配置与排障](development.md)
- [模块变更记录](../../packages/dsh-mobile-bridge/CHANGELOG.md)
- [共享协议](../shared/protocol.md)、[安全模型](../shared/security.md)、[宿主实现事实](../shared/implementation-facts.md)、[当前实现与验收状态](../shared/feature-matrix.md)

## 源码地图

| 入口 | 职责 |
| --- | --- |
| [index.ts](../../packages/dsh-mobile-bridge/src/index.ts) / [bridge.ts](../../packages/dsh-mobile-bridge/src/bridge.ts) | 插件生命周期、依赖组装、能力协商和请求分发 |
| [transport.ts](../../packages/dsh-mobile-bridge/src/transport.ts) / [platform-plane.ts](../../packages/dsh-mobile-bridge/src/platform-plane.ts) / [platform-provider.ts](../../packages/dsh-mobile-bridge/src/platform-provider.ts) | Tailnet TLS/WSS、平台控制、信任与业务准入、原会话域的核验 |
| [store.ts](../../packages/dsh-mobile-bridge/src/store.ts) / [auth.ts](../../packages/dsh-mobile-bridge/src/auth.ts) | 独立模式本机授权存储、已有设备绑定的鉴权 |
| [sessions.ts](../../packages/dsh-mobile-bridge/src/sessions.ts) / [workspaces.ts](../../packages/dsh-mobile-bridge/src/workspaces.ts) | 会话、工作区、订阅和分页，业务经 `ctx.sessionController` 适配 |
| [owner-client.ts](../../packages/dsh-mobile-bridge/src/owner-client.ts) / [pending.ts](../../packages/dsh-mobile-bridge/src/pending.ts) | 内部 owner 事件、审批和提问结算 |
| [attachments.ts](../../packages/dsh-mobile-bridge/src/attachments.ts) / [files.ts](../../packages/dsh-mobile-bridge/src/files.ts) | 附件提交和交付物读取 |
| [device-control.ts](../../packages/dsh-mobile-bridge/src/device-control.ts) | 独立连接的手机控制通道 |
| [web-pages.ts](../../packages/dsh-mobile-bridge/src/web-pages.ts) / [client/index.js](../../packages/dsh-mobile-bridge/client/index.js) | DSH 同源管理页面与插件配置 |
