# Bridge 文档

状态：当前维护。Bridge 加载到电脑上的 DSH，将手机业务请求适配到宿主的会话、工作区、审批及可选服务。新设备经 Gateway 登记，托管 App 通过内嵌 Tailnet 直连 `/mobile/v3`（已移除废弃的 `/mobile/v2` 链路）。

- [模块说明](../../packages/dsh-mobile-bridge/README.md)
- [构建、安装、配置与排障](development.md)
- [CET-076 · DSH 0.4.0 RC1 适配方案](../开发设计/CET-076%20【Bridge】DSH%200.4.0%20RC1%20单版本适配与原生能力复用.md)（待开发）
- [为个人 Bot 登记知识库主机副本](development.md#知识库主机副本)
- [模块变更记录](../../packages/dsh-mobile-bridge/CHANGELOG.md)
- [共享协议](../shared/protocol.md)、[安全模型](../shared/security.md)、[宿主实现事实](../shared/implementation-facts.md)、[功能现状与环境依赖](../shared/feature-matrix.md)

## 源码地图

| 入口 | 职责 |
| --- | --- |
| [index.ts](../../packages/dsh-mobile-bridge/src/index.ts) / [bridge.ts](../../packages/dsh-mobile-bridge/src/bridge.ts) / [bridge-rpc-extensions.ts](../../packages/dsh-mobile-bridge/src/bridge-rpc-extensions.ts) | 插件生命周期、依赖组装、能力协商和请求分发 |
| [transport.ts](../../packages/dsh-mobile-bridge/src/transport.ts) / [platform-plane.ts](../../packages/dsh-mobile-bridge/src/platform-plane.ts) / [platform-provider.ts](../../packages/dsh-mobile-bridge/src/platform-provider.ts) | Tailnet TLS/WSS（仅 `/mobile/v3`）、平台控制、信任与业务准入、原会话域的核验 |
| [store.ts](../../packages/dsh-mobile-bridge/src/store.ts) / [admin.ts](../../packages/dsh-mobile-bridge/src/admin.ts) | 本机状态存储（保留旧版 `bridge-state.json` 读取兼容）与 loopback JSON 诊断服务 |
| [sessions.ts](../../packages/dsh-mobile-bridge/src/sessions.ts) / [workspaces.ts](../../packages/dsh-mobile-bridge/src/workspaces.ts) | 会话、工作区、订阅、分组与帧预算管理，业务经 `ctx.sessionController` 适配 |
| [owner-client.ts](../../packages/dsh-mobile-bridge/src/owner-client.ts) / [pending.ts](../../packages/dsh-mobile-bridge/src/pending.ts) | 内部 owner 事件、审批和提问结算 |
| [attachments.ts](../../packages/dsh-mobile-bridge/src/attachments.ts) / [files.ts](../../packages/dsh-mobile-bridge/src/files.ts) | 附件提交和交付物读取 |
| [knowledge-host.ts](../../packages/dsh-mobile-bridge/src/knowledge-host.ts) / [knowledge-git.ts](../../packages/dsh-mobile-bridge/src/knowledge-git.ts) | 受控 Git 副本的范围核验、快进、单笔确认和结果查证 |
| [device-tools.ts](../../packages/dsh-mobile-bridge/src/device-tools.ts) / [device-control.ts](../../packages/dsh-mobile-bridge/src/device-control.ts) | 手机能力登记及设备控制通道 |
| [client/index.js](../../packages/dsh-mobile-bridge/client/index.js) | DSH 插件配置入口 |
