# App 文档

状态：当前维护。适用模块：[Android App / Cetus](../../apps/mobile/README.md)。

| 文档 | 用途 |
| --- | --- |
| [使用说明](usage.md) | 平台登录、手机接入、实例与会话面板、审批与文件、设置、本地助手、诊断与更新；文末说明已删除的旧独立桥接界面 |
| [0.6.0 真机验收](acceptance-0.6.0.md) | 三轮改动的更新兼容、诊断、长会话、语音、暂停恢复、调度和插件交互待验收清单 |
| [0.5.7 验收基线](acceptance-0.5.6.md) | 原版本连接、草稿、阅读导出、工具卡片和通知预览记录 |
| [开发与构建](development.md) | 目录、Expo/Android 开发、类型检查、测试、APK 产物 |
| [手机控制](device-control.md) | 本地助手 / 远端 DSH 的来源、资源授权和设备验收 |
| [视觉规范](ui-style.md) | 当前黑白灰 UI、品牌、交互与主题规范 |
| [App CHANGELOG](../../apps/mobile/CHANGELOG.md) | 本模块的未发布变化及发布记录 |

跨模块协议、安全和版本分别见[协议](../shared/protocol.md)、[权限模型](../shared/security.md)、[独立发布](../releases.md)。现状与待验收事项统一见[现状表](../shared/feature-matrix.md)。

## 实施规划

- [Tailscale 多设备、账号隔离与 OpenFilm 扩展](../bridge/plans/tailscale-multi-device-isolation.md)：规划；S1 tailnet-only 改造待验收，S2 App 参与账号与缓存分区、可选资料库路由及能力降级，详细 OpenFilm 页面与剪辑流程后续设计。
- [公网控制面与平台代发 overlay](../gateway/plans/public-control-plane.md)：已实现（2026-11-20 源码落地，待真机与公网现场验收）；App 经系统网络登录平台，未登录不可进入任何页面，手机审核后由平台代发一次性 auth key 自动入网。

原文件预览方案、手机能力方案和旧拟态视觉设计已进入[历史设计](../archive/design/README.md)。既往测试与构建数字按日期查[历史交接](../archive/handoff/README.md)，不替代新版本验收。
