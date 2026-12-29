# Bridge 文档

Bridge `2.1.0` 仅支持 DSH `0.4.0-rc.1`。Bridge 将手机业务请求适配到宿主的会话、工作区、审批及可选服务。新设备经 Gateway 登记，托管 App 通过内嵌 Tailnet 直连 `/mobile/v3`。

- [模块说明](../../packages/dsh-mobile-bridge/README.md)
- [首页进度和工作区管理](development.md#首页进度和工作区管理) · [条件写入与归档保护](../shared/protocol.md#工作区管理和归档回执)
- [CET-031 / CET-084 第四版技术实现方案](../开发设计/CET-031-CET-084%20【App】工作台首页、任务中心与工作区管理.md)涵盖授权汇总、工作区顺序和全区归档保护。
- [个人工作台的隔离验证](development.md#个人工作台的隔离验证) · [扫码操作](../app/usage.md#扫码连接自己的电脑)（开发中）
- [构建、安装、配置与排障](development.md)
- [CET-076 · DSH 0.4.0 RC1 适配方案](../开发设计/CET-076%20【Bridge】DSH%200.4.0%20RC1%20单版本适配与原生能力复用.md) · [2.1.0 正式切换记录](../shared/implementation-facts.md#bridge-210-正式切换)
- [RC1 接入与迁移](development.md#rc1-接入与迁移) · [原历史域与单写入者](development.md#原历史域-provider) · [市场安装与升级](development.md#原生市场安装与升级)
- [历史与搜索](development.md#历史与搜索) · [工作区和文件授权](development.md#工作区和文件授权) · [待办与队列](development.md#待办与队列)
- [为个人 Bot 登记知识库主机副本](development.md#知识库主机副本)
- [模块变更记录](../../packages/dsh-mobile-bridge/CHANGELOG.md)
- [共享协议](../shared/protocol.md)、[安全模型](../shared/security.md)、[宿主实现事实](../shared/implementation-facts.md)、[功能现状与环境依赖](../shared/feature-matrix.md)

## 源码地图

| 入口 | 职责 |
| --- | --- |
| [index.ts](../../packages/dsh-mobile-bridge/src/index.ts) / [bridge.ts](../../packages/dsh-mobile-bridge/src/bridge.ts) / [bridge-rpc-extensions.ts](../../packages/dsh-mobile-bridge/src/bridge-rpc-extensions.ts) | 插件生命周期、依赖组装、能力协商和请求分发 |
| [transport.ts](../../packages/dsh-mobile-bridge/src/transport.ts) / [platform-plane.ts](../../packages/dsh-mobile-bridge/src/platform-plane.ts) / [platform-provider.ts](../../packages/dsh-mobile-bridge/src/platform-provider.ts) | Tailnet TLS/WSS（仅 `/mobile/v3`）、平台控制、信任与业务准入、原会话域的核验 |
| [store.ts](../../packages/dsh-mobile-bridge/src/store.ts) / [admin.ts](../../packages/dsh-mobile-bridge/src/admin.ts) | 本机状态存储（保留旧版 `bridge-state.json` 读取兼容）与 loopback JSON 诊断服务 |
| [sessions.ts](../../packages/dsh-mobile-bridge/src/sessions.ts) / [session-search.ts](../../packages/dsh-mobile-bridge/src/session-search.ts) | 会话、订阅、事件分页、受限搜索与帧预算 |
| [workspaces.ts](../../packages/dsh-mobile-bridge/src/workspaces.ts) / [workspace-environment.ts](../../packages/dsh-mobile-bridge/src/workspace-environment.ts) | 工作区成员归属、默认环境与本机目录核验 |
| [owner-client.ts](../../packages/dsh-mobile-bridge/src/owner-client.ts) / [pending.ts](../../packages/dsh-mobile-bridge/src/pending.ts) | 内部 owner 事件、审批和提问结算 |
| [attachments.ts](../../packages/dsh-mobile-bridge/src/attachments.ts) / [files.ts](../../packages/dsh-mobile-bridge/src/files.ts) | 附件提交和交付物读取 |
| [knowledge-host.ts](../../packages/dsh-mobile-bridge/src/knowledge-host.ts) / [knowledge-git.ts](../../packages/dsh-mobile-bridge/src/knowledge-git.ts) | 受控 Git 副本的范围核验、快进、单笔确认和结果查证 |
| [device-tools.ts](../../packages/dsh-mobile-bridge/src/device-tools.ts) / [device-control.ts](../../packages/dsh-mobile-bridge/src/device-control.ts) | 手机能力登记及设备控制通道 |
| [client/index.js](../../packages/dsh-mobile-bridge/client/index.js) | DSH 插件配置入口 |
