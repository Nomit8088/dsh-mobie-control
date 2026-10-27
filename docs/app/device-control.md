# 手机控制与本地助手

状态：当前实现说明。`device-control/v2` 已有代码、自动化与构建证据；目标设备、ROM 和完整真实模型链路的验收范围见[现状表](../shared/feature-matrix.md)及[原生支持边界](../../apps/mobile/modules/dsh-mobile-native/CONTROL-V2.md)。

## 一个执行端，两个来源

- **本地助手**：App 内的模型适配、对话与工具循环，按本地任务 owner 管理授权等待和续接。
- **配对电脑**：DSH 工具通过 bridge 和既有 LAN/relay 连接调用手机能力，来源由有效 `hostId + bindingId` 确定。

两条路径最终进入手机统一权限服务及 Android 原生执行端。模型参数不能自行决定来源和权限；配对成功不等于手机资源授权成功。

## 授权流程

在“设置 → 手机能力与授权”中：

1. 选择本地助手或具体电脑来源。
2. 通过真实应用选择器或 SAF 选择应用、文件/目录，检查系统实际授予的权限。
3. 分别授予界面查看/操作，或文件读取、创建、修改、重命名、移动、删除。删除独立授权。
4. 任务缺权限时检查待请求差异；批准只创建当前任务授权与一次性续接凭据，由原任务恢复。
5. 可暂停来源、停止任务或撤销授权。旧版本全局权限升级后需要按来源重新选择，原目录元数据仅作迁移提示。

系统无障碍服务由手机用户手动开启。授权中心区分系统权限、资源访问和任务授权，单独开启系统服务不会自动授予全部应用。

## 当前支持

| 类别 | 能力 |
| --- | --- |
| 视觉 | 当前应用窗口/节点观察、有限截图、节点点击/长按/滚动/输入、返回与启动应用 |
| 文件 | 独立工作目录及 SAF 文件/目录，列表、非递归文件名查询、窗口读、创建、修改、重命名、移动、删除 |
| 其他 | 按系统权限与来源策略读取媒体、日历等可用能力 |
| 任务 | 授权等待、原 owner 续接、代次隔离、停止/撤销、操作幂等与终态查账 |

视觉操作以有效观察和具体窗口为依据，动作派发后继续观察核验。完整截图路径需要 API 30+；API 34+ 优先目标窗口截图。多资料、遮挡、未知窗口等场景的具体限制保留在原生文档中。

当前截图有尺寸、字节、像素与有效期预算；目录分页和文件读写也有独立预算。跨 SAF 提供者移动尚未实现。严格最终提交确认开关启用时，当前采用人工接管。

## 任务结果与数据去向

任务绑定来源、owner/origin、generation、连接及策略版本；旧连接不会重新绑定新任务。操作结果区分 `not_started`、`executed`、`unknown` 以及核验状态，断线后可按原有效来源读取无内容终态记录。已经派发但未核实的副作用不自动重放。

图片分片校验 SHA-256，当前观察失效后旧图片引用退役。发送给电脑、模型和历史的内容可能随宿主会话保存，撤销权限不会追回已发送内容。

## 开发入口与后续验收

- [统一权限服务](../../apps/mobile/src/device/control-service.ts)、[原生适配](../../apps/mobile/src/device/control-native.ts)。
- [本地工具循环](../../apps/mobile/src/agent/loop.ts)、[任务 owner](../../apps/mobile/src/agent/task-owner.ts)、[模型适配](../../apps/mobile/src/agent/models.ts)。
- [bridge 控制通道](../../packages/dsh-mobile-bridge/src/device-control.ts)、[共享类型](../../packages/mobile-protocol/src/device-control.ts)。
- [原生 Runtime](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DeviceControlRuntime.kt)。

目标设备至少验证：一项已授权观察与动作、一次 ResourceIntent 等待续接、一次撤销竞争、一次断线查账，再覆盖系统选择器、锁屏、后台、输入法和目标 ROM。原实现与历史验证详情见[2026-10-27 记录](../archive/handoff/2026-10-27-phone-control-v2.md)，原长篇方案进入[历史设计](../archive/design/README.md)。
