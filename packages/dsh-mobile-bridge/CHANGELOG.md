# Bridge 变更记录

本模块独立使用 `bridge/v<version>` 命名 tag。当前 [package.json](package.json) 与 [运行时版本常量](src/types.ts) 为 **0.1.0**；下列内容归入未发布变更，不追认历史发布或 tag。

## Unreleased

- 新增可选 `e2ee/v1`。双方都在 challenge/hello 中声明时，hello 之后的业务帧使用临时 X25519 与 ChaCha20-Poly1305 封装；任一方缺失保持明文，握手失败关闭连接而不降级。Gateway 仍转发外层帧。没有会话中重协商，也不把外层路由元数据称为不可见。
- 新增可选 `session/attachment`，由宿主证明会话日志引用后按持久 SHA-256 图片 ID 返回有界 base64 窗口；拒绝上传句柄与路径。限制整图字节、像素、单边尺寸、并发与出站帧，并按连接/绑定/代次/会话隔离短时缓存；每个窗口复核授权，断连与停止清理、迟到结果不发布。缺宿主方法不声明能力，旧客户端继续兼容；未安装部署或替代实际设备验收。

- 会话列表、搜索、分页和工作区计数统一隐藏宿主明确标记 `blank: true` 的历史空白会话；状态未知或无标题的非空会话仍保留，不扫描全量冷日志补判，也不删除/归档数据。
- 创建后的空会话仍可使用返回 ID 直接订阅；已订阅的首个 `turn/start` 失效列表缓存，使开始对话的会话恢复可见。分页标题恢复不改变可见性与总数。

- 新增可选 `file/resource`，从 present 坐标定位 HTML/Markdown 根文件，仅读取同目录和子目录的指定脚本/样式/图片；拒绝目录逃逸、编码绕过和符号链接越界，分片固定源文件与资源版本。
- 新增可选 `file/preview`，适配宿主 `officeToPdf.convert`，返回 PDF 元数据和有界字节窗口；转换缓存按连接、绑定、源版本及引擎代次隔离，支持取消、断连清理、TTL、并发和内存预算，缺转换服务不广告能力。
- 新接口在源文件读授权、转换发布和各窗口返回前复核绑定、operator、证书、epoch 与租约；不对手机开放任意路径接口。旧 `file` 方法语义保持兼容，新增协议和 bridge 编译产物同步重建。

- 新增可选 `notification/subscribe` / `notification/unsubscribe` 及 `notification/event`，观察宿主实时主会话 `turn/end`；排除子代理、恢复种子和合成修复/分叉结束，不扫描会话历史、不激活 Agent。
- 以进程内有界事件环和独立 `hostBootId + seq` 游标支持重连静默对账，首次订阅、重启及游标失效返回 reset；仅向显式订阅且协商能力的有效连接发送新帧，旧客户端保持原有聊天、审批和提问行为。
- 回合结果区分成功、失败、错误、取消、中断和未知；回合结束不表示自动继续目标完成，用户停止单独表达。LAN 与 Gateway 中继复用相同鉴权和通知语义，实际安装宿主及手机通知实达另行验收。

- 新增独立能力 `session/goal/get` 与 `session/goal/update`，对接宿主本地 `goals` 服务的读取、编辑、暂停、恢复和清除；根据实际服务方法公布能力，无能力时维持旧客户端兼容。
- 目标写入要求 operator 绑定及目标 ID/revision，完整参数校验在调用前完成；冲突、预算/阶段拒绝、目标不存在与服务不可用分别返回非自动重试错误。清除保留历史并返回下一 revision 的 tombstone，不调用停止或发送。

### 当前源码能力基线

- Cordis bundle 安装、DSH Web 配置与同源扫码/设备管理页，插件释放时清理连接与计时器。
- LAN TLS、设备证书、一次性配对、挑战认证、绑定吊销和本机管理接口。
- 会话/工作区组织、按工作区分页、标题恢复、首屏快照预算与共享扫描缓存。
- 会话事件和流式消息、幂等发送、忙态队列更新、审批/提问仲裁、子代理及后台任务活动。
- 附件分片上传、宿主文件预览读取、会话配置及命令/技能目录。
- Gateway uplink、授权同步与复查、手机控制 v2 的来源/任务/续接和图片接线。
- 建立模块 README、开发文档及独立变更记录。

### 验证与历史依据

- [P1 bridge 验收报告](../../docs/archive/reports/p1-bridge-report.md)：早期 LAN 原型范围。
- [Gateway 初始实现交接](../../docs/archive/handoff/2026-10-20-p3-gateway-impl.md)。
- [会话列表优化](../../docs/archive/handoff/2026-10-26-session-list-scaling.md)、[工作区活动](../../docs/archive/handoff/2026-10-26-workspace-activity.md)。
- [发送队列交接](../../docs/archive/handoff/2026-10-27-send-while-busy-queue.md)。
- [手机控制 v2 实施与验证](../../docs/archive/handoff/2026-10-27-phone-control-v2.md)及[真实 SDK 原型范围](SDK-PROTOTYPE.md)。
- [归档总变更记录](../../docs/archive/changelog.md)。

上述链接是对应时间的证据，不等于当前源码重新执行过全部验收。将来发布时，应将已完成条目归入实际版本，记录该次检查、产物与兼容范围。
