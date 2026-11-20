# 当前系统架构

状态：当前维护。模块版本与发布归属见[发布规范](../releases.md)。

统一平台阶段 B 提供独立 Gateway 控制面，阶段 C 增加 App 和 bridge 的平台消费者。App 通过系统网络 HTTPS 访问同一公网 Gateway 的账号和登记接口。审核后手机按次入网，通过内嵌 Tailnet 和带 SPKI pin 的 WebSocket 直连 bridge。公网反代、Android 设备组合以及完整宿主协调仍是生产启用条件。见[阶段 B 契约](../gateway/plans/unified-platform-user-permissions/phase-b-contracts.md)和[阶段 C 实施证据](../gateway/plans/unified-platform-user-permissions/phase-c-evidence.md)。

## 产品边界

| 模块 | 拥有的职责 | 主要入口 |
| --- | --- | --- |
| bridge | 配对/主机身份、tailnet 连接与本地授权、DSH 业务适配、审批提问、宿主文件读取、远端手机工具 | [插件入口](../../packages/dsh-mobile-bridge/src/index.ts) · [Bridge 组装](../../packages/dsh-mobile-bridge/src/bridge.ts) |
| App | UI、连接恢复、多电脑状态隔离、聊天事件投影、附件/交付物、本地助手、手机权限与 Android 执行 | [App](../../apps/mobile/App.tsx) · [依赖组装](../../apps/mobile/src/bootstrap.ts) |
| Gateway | APK 分发、签名清单校验、激活账本及本机管理。阶段 B 另有独立账号、登记、策略签发及控制同步服务 | [分发入口](../../packages/gateway/src/server.ts) · [平台入口](../../packages/gateway/src/platform-server.ts) |
| 内部共享协议 | 三端 JSON 帧、错误码、参数/返回类型、签名上下文、能力位与更新清单 | [协议包](../../packages/mobile-protocol/src/index.ts) |

代码目录继续使用 `apps/mobile`、`packages/dsh-mobile-bridge`、`packages/gateway`。它们通过 pnpm workspace 复用 protocol，三个产品版本分别变化。共享包的 `0.0.0` 是内部包版本；线协议 `mobile/v2` 与 capability 才用于运行时协商。

## 连接与会话

```text
业务：App ── 内嵌 Tailscale ── pinned TLS/WSS ── bridge
                                                   │
                                       ctx.sessionController
                                                   │
                                           DSH 宿主会话
更新：App ── 独立 HTTPS 更新源 ── APK 分发 Gateway
```

业务传输仅 `tailnet`，认证仅 `host-local`；bridge 本地签发证书并复核授权，网络节点登录不代替配对。旧中继、uplink、session token、授权同步和帧级 E2EE 已移除；不接受旧业务端点与凭据。配套 App 0.6.5 / vc18 已发布到更新通道；运行中 bridge、Gateway 服务与生产数据迁移未执行，真实网络验收未完成。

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

[store](../../apps/mobile/src/store/store.ts)管理导航、会话、队列和状态；[AppClient](../../apps/mobile/src/protocol/app-client.ts)管理 tailnet 重连、恢复与 RPC。界面通过依赖契约调用业务，传输与原生实现集中在 bootstrap 接线。

手机控制 v2 将本地助手与各 `hostId + bindingId` 区分为来源，任务绑定 owner/origin、连接和 generation。手机端[ControlService](../../apps/mobile/src/device/control-service.ts)为授权与任务权威，原生层执行前继续检查，SQLite 操作账本用于派发记录。详见[手机控制](../app/device-control.md)。

## 消息提醒与后台连接

App 的[通知运行时](../../apps/mobile/src/native/notification-runtime.ts)负责按 `hostId + bindingId` 持久保存独立的消息/后台开关、连接编排、去重和快捷操作；[通知契约](../../apps/mobile/src/contracts/notifications.ts)供 store 与界面调用。当前正在查看的电脑复用主 AppClient，其他启用提醒或后台连接的电脑使用独立客户端；每个绑定仍只保留一个实际业务连接，不把通知层变成第二个授权权威。

用户启用后台运行后，Android 前台服务和 Headless JS 维持 App 进程存活期的连接、心跳及重连，服务通知显示当前运行状态。未启用后台的连接在退后台时停止，返回前台可恢复；手动断开记录持久暂停，只有显式连接/重试解除。原生通知点击和按钮进入操作队列，运行时复核来源和最新请求，store 保留离线导航目标并在连接 ready 后打开。

bridge 的[主会话通知服务](../../packages/dsh-mobile-bridge/src/notifications.ts)观察宿主实时持久事件，只把主会话 `turn/end` 转成可选 `notification/event`，不依赖打开聊天页，不扫描历史或激活 Agent。进程内有界事件环用于重连静默对账；首次订阅、主机启动代次变化和游标越界建立新基线。通知复用到 bridge 的 tailnet 连接。详见[协议 §5.15](protocol.md)。

系统通知、控制中原生持续提示及本地停止是独立展示与执行边界；App 被系统结束后没有独立消息通道保证送达。超级岛和厂商推送尚未接入，具体 Android/ROM 后台表现需设备验收。

## 文件与更新

- App → 主机附件：分片上传 `attachment/*`，bridge 转换为 DSH image part 或文件 receipt 后发送。
- 主机 → App 交付物：以会话事件坐标定位 `present` 文件，读取元数据与字节窗口，App 缓存并预览。
- 模型 → 手机文件：通过来源/资源/动作授权，使用独立工作目录或 SAF 实际系统资源。
- APK：独立更新源保存 HTTPS origin 与 SPKI，不依赖电脑绑定；App 发布工具离线签名更新清单，Gateway 校验并分发，App 校验清单和下载字节后交系统安装。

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
