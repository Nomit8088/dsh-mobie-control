# 当前系统架构

状态：当前维护。模块版本与发布归属见[发布规范](../releases.md)。

## 产品边界

| 模块 | 拥有的职责 | 主要入口 |
| --- | --- | --- |
| bridge | 配对/主机身份、LAN 连接、DSH 业务适配、审批提问、宿主文件读取、远端手机工具、Gateway uplink | [插件入口](../../packages/dsh-mobile-bridge/src/index.ts) · [Bridge 组装](../../packages/dsh-mobile-bridge/src/bridge.ts) |
| App | UI、连接恢复、多电脑状态隔离、聊天事件投影、附件/交付物、本地助手、手机权限与 Android 执行 | [App](../../apps/mobile/App.tsx) · [依赖组装](../../apps/mobile/src/bootstrap.ts) |
| Gateway | 公网设备准入、在线主机路由、授权同步/吊销传播、APK 分发及管理 | [Server](../../packages/gateway/src/server.ts) · [Router](../../packages/gateway/src/router.ts) |
| 内部共享协议 | 三端 JSON 帧、错误码、参数/返回类型、签名上下文、能力位与更新清单 | [协议包](../../packages/mobile-protocol/src/index.ts) |

代码目录继续使用 `apps/mobile`、`packages/dsh-mobile-bridge`、`packages/gateway`。它们通过 pnpm workspace 复用 protocol，三个产品版本分别变化。共享包的 `0.0.0` 是内部包版本；线协议 `mobile/v1` 与 capability 才用于运行时协商。

## 连接与会话

```text
LAN： App ── pinned TLS/WSS ── bridge
外网：App ── pinned TLS/WSS ── Gateway ── outbound uplink ── bridge
                                                         │
                                             ctx.sessionController
                                                         │
                                                 DSH 宿主会话
```

bridge 把中继 link 包装成虚拟 socket，LAN 与 relay 复用鉴权及业务分发。Gateway 不承接会话语义，当前是可信中继，可读取帧内容。

DSH 会话入口为 `ctx.sessionController`：发送映射为 `prompt`，停止为 `cancel`，历史与订阅为 `page` / `follow`。持久事件与临时 assistant 流转交 App 的[聊天 reducer](../../apps/mobile/src/chat/reducer.ts)投影为消息；断线通过新 snapshot、分页历史和流基线恢复。bridge 补充发送请求在途合并与去重。

审批/提问通过 bridge 内部 loopback owner 事件客户端接入官方仲裁，再由 pending 服务管理手机展示与结算。回答被受理与持久证据确认是两个状态。

## 手机端分层

```text
App / AppNavigator / screens / UI
                    │
             Zustand AppStore
                    │
           contracts 与依赖容器
             ┌──────┴──────────┐
        AppClient          本地助手
      connection/RPC     model/tool loop
             │                 │
             └── 手机权限服务 ─┘
                    │
          Kotlin Expo 原生模块
```

[store](../../apps/mobile/src/store/store.ts)管理导航、会话、队列和状态；[AppClient](../../apps/mobile/src/protocol/app-client.ts)管理重连、通道选择、恢复与 RPC。界面通过依赖契约调用业务，传输与原生实现集中在 bootstrap 接线。

手机控制 v2 将本地助手与各 `hostId + bindingId` 区分为来源，任务绑定 owner/origin、连接和 generation。手机端[ControlService](../../apps/mobile/src/device/control-service.ts)为授权与任务权威，原生层执行前继续检查，SQLite 操作账本用于派发记录。详见[手机控制](../app/device-control.md)。

## 文件与更新

- App → 主机附件：分片上传 `attachment/*`，bridge 转换为 DSH image part 或文件 receipt 后发送。
- 主机 → App 交付物：以会话事件坐标定位 `present` 文件，读取元数据与字节窗口，App 缓存并预览。
- 模型 → 手机文件：通过来源/资源/动作授权，使用独立工作目录或 SAF 实际系统资源。
- APK：App 发布工具离线签名更新清单，Gateway 校验并分发，App 校验清单和下载字节后交系统安装。

## 工具与资产归属

| 目录 | 管理模块 |
| --- | --- |
| `tools/bridge-probe`、`tools/protocol-probe`、`tools/owner-client-lab` | bridge / 宿主适配验证 |
| `tools/android-env`、`tools/ui-preview`、`tools/brand-assets`、`tools/mobile-spikes` | App |
| `tools/release/publish.mjs`、`upload.mjs` | App 的签名与分发流程（依赖网关管理接口） |
| `deploy/` | Gateway 部署资产 |
| `tools/mobile-e2e`、`tools/reducer-fixtures`、`tools/tls-lab` | 跨模块验证 |
| `tools/docs`、`tools/release/module-release.mjs` | 仓库公共治理 |

工具留在现有稳定路径，模块指南提供入口。开发联调使用独立数据目录与端口，当前 GUI/线上连接不随文档或版本整理自动重启。
