# 当前系统架构

状态：当前维护。适用于当前 App、Bridge、Gateway 及共享协议。

## 模块职责

| 模块 | 职责 | 源码入口 |
| --- | --- | --- |
| Bridge | 已有独立绑定的鉴权与吊销、平台登记和准入、Tailnet 业务连接、DSH 会话适配、pending 仲裁与宿主文件读取 | [插件](../../packages/dsh-mobile-bridge/src/index.ts) · [Bridge](../../packages/dsh-mobile-bridge/src/bridge.ts) |
| App | 平台登录、手机接入、实例与会话、聊天投影、交付物、本地助手和 Android 权限 | [App](../../apps/mobile/App.tsx) · [依赖组装](../../apps/mobile/src/bootstrap.ts) |
| Gateway | 公网账户、审核、策略、overlay 与管理台，另有 APK 签名校验、发布及分发 | [平台](../../packages/gateway/src/platform-server.ts) · [分发](../../packages/gateway/src/server.ts) |
| 内部共享协议 | 握手、JSON 帧、类型、签名、能力及更新清单 | [导出](../../packages/mobile-protocol/src/index.ts) |

三个产品通过 pnpm workspace 复用 protocol，分别管理版本与发布。线协议与 capability 用于运行时协商。[兼容规则](compatibility.md) · [发布规范](../releases.md)

## 网络路径

```text
平台  浏览器 / App 系统网络 / Bridge → 公网 HTTPS 反代 → loopback Gateway
业务  App 内嵌 Tailscale → pinned WSS → Bridge → ctx.sessionController
更新  App → 同一 Gateway 公网 HTTPS → 当前发布的 APK
```

平台审核后，App 领取一次性 overlay key 并上报 Cloud 节点。对业务，App 取得租约和绑定，通过宿主公钥及 SPKI 验证连接；Bridge 重验平台签发的授权、本机策略与会话资格。独立 Bridge 使用本地授权的 `mobile/v2`，配置平台的 Bridge 使用 `mobile/v3`。见[平台协议](platform.md)及[业务与更新协议](protocol.md)。

## 会话与手机端

- Bridge 通过 `ctx.sessionController` 把发送、取消、分页和实时跟进映射到 DSH。持久事件及临时 assistant 流进入 App 的[聊天 reducer](../../apps/mobile/src/chat/reducer.ts)。断线用新快照、分页与流基线恢复。
- Bridge 通过内部 loopback owner 事件客户端进入宿主审批/提问仲裁，pending 服务区分受理与持久结算。可选[通知服务](../../packages/dsh-mobile-bridge/src/notifications.ts)发送当前主会话事件，App 只在有效平台作用域内处理通知和后台动作。
- [App store](../../apps/mobile/src/store/store.ts)和[托管业务 store](../../apps/mobile/src/store/platform-business.ts)维护前台状态、授权实例和会话资料。作用域按账号、实例、登记及绑定隔离。原生和传输依赖在 bootstrap 接线。
- [ControlService](../../apps/mobile/src/device/control-service.ts)管理手机权限、来源、任务和代次，Android 执行层独立复核，SQLite 记录副作用派发及结算。托管 App 当前的手机操作入口在本地助手。见[手机控制](../app/device-control.md)。

## 文件和更新

NAS 读取走当前 `mobile/v3` 业务连接。Gateway 保存共享目录、账号授权与各实例的读取证据，Bridge 核对当前授权后从本地只读挂载读取，向 App 返回目录和文件字节。[NAS 平台协议](platform.md#nas-共享目录)

发送附件使用 `attachment/*`，Bridge 转成 DSH 图片 part 或上传 receipt。宿主 `present` 交付物按会话事件坐标读取，App 分片缓存、离线预览并允许用户保存。手机本地文件另走 Android 授权的工作目录和 SAF。更新清单离线签名，App 独立校验清单与 APK 字节后交 Android 安装。[安全模型](security.md) · [网关运维](../gateway/operations.md)

## 工具归属

| 目录 | 用途 |
| --- | --- |
| `tools/bridge-probe`、`tools/protocol-probe`、`tools/owner-client-lab`、`tools/host-extensions` | Bridge 与宿主验证 |
| `tools/android-env`、`tools/ui-preview`、`tools/brand-assets`、`tools/mobile-spikes` | Android 开发和验证 |
| `tools/mobile-e2e`、`tools/reducer-fixtures`、`tools/tls-lab` | 跨模块验证 |
| `deploy/` | 网关部署资产 |
| `tools/docs`、`tools/release` | 仓库检查、独立版本和 APK 清单签署 |

开发联调使用独立端口和数据目录。实际环境的验证范围见[现状表](feature-matrix.md)。
