# 手机控制 v2：实施与验证记录

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

日期：2026-10-27。对应[技术实现方案](../design/【手机控制】视觉无障碍与权限管理技术实现方案.md)。状态：代码、自动化验证与 Release 安装包构建已完成；真机验收待完成。

## 已落地的行为

本机助手与每个配对的 `hostId + bindingId` 分别持有来源策略。配对、选择资源、系统权限及授予能力是独立步骤；默认没有资源授权。应用为查看/操作，文件为读取、创建、修改、重命名、移动与独立删除权限，删除默认不授予。

缺权限时返回任务/请求引用，手机权限中心显示待办；未登记文件/应用以无访问权的 ResourceIntent 进入真实选择流程。选择差异、MIME、创建/既有文件语义、任务代次、策略版本和选择修订均参与决定校验。批准只创建当前任务授权及一次性续接凭据，不在批准回调中直接派发动作；拒绝和迟到选择不会产生授权。

逻辑任务独立于单个模型轮次。等待可跨普通模型超时与轮次结束；续接只回到原 owner/origin，并在一次性消费凭据后递增 generation。用户新目标、明确停止、来源撤销、过期及连接结束终止旧任务。重连不重绑旧任务，只允许同一有效来源读取无内容的终态账本。幂等 operationId 参数冲突拒绝，已经派发但未核验的动作报告 unknown，禁止自动重放。

手机为最终执行权威。停止/撤销先设置同步屏障，再结算持久状态；任务、来源、代次、策略、连接及 UI 租约在原生派发前与内容释放前检查。最后的存储/native await 竞争也会重查；旧 socket 的迟到关闭只影响它原先绑定的任务，不影响新连接或本机任务。

Android 新增无障碍服务，提供真实窗口/节点查询、截图、节点动作、坐标手势、滚动、输入、返回与应用启动。观察及坐标绑定具体窗口、节点、截图变换和任务代次；锁屏、遮挡、未授权应用、未知窗口及身份不确定时拒绝。严格提交确认默认关闭；开启后，当前未配置经过验证的提交适配器，相关界面动作交给用户，不能通过换节点或回车绕过。

文件通过独立工作目录及真实 SAF 资源访问，不使用文件管理器截图。目录列表/文件名检索支持稳定身份排序及 `listingHash:offset` 游标，列表变化返回冲突。单文件创建绑定实际创建选择；修改前检查版本，删除单独检查，移动检查源、目标与可用父资源。原生 SQLite 账本在副作用派发前记录 dispatched，进程恢复不重放未确定动作。

图片使用受权分片及 SHA-256 完整性校验，不嵌入普通业务 RPC。远端使用已安装 DSH 的实际模型路由能力、附件保存与图片结果接口；本机分别编码 OpenAI/Anthropic 真正图片块，精确路由默认仅文本。文本模型在采集图片前被拒绝，仍能使用节点观察。界面动作后退役旧图片引用，已验证两协议的“观察→点击→重新观察→回答”连续流程。

权限中心提供来源、真实应用选择、文件/目录配置、旧目录迁移提示、待请求差异核对、暂停、停止、提交开关、数据去向与不含内容的审计。旧全局授权与无来源写票据在升级时失效，旧目录元数据保留供重新选择；v2 不回落到旧设备工具，旧聊天连接仍可使用。

## 主要实现位置

| 模块 | 代码与证据 |
| --- | --- |
| 共享协议、严格参数/返回值、协商与预算 | [device-control.ts](../../../packages/mobile-protocol/src/device-control.ts)、[真实内核互通测试](../../../packages/mobile-protocol/test/control-integration.test.mjs) |
| 手机策略、任务、队列、操作账本及内容闸门 | [control-service.ts](../../../apps/mobile/src/device/control-service.ts)、[control-native.ts](../../../apps/mobile/src/device/control-native.ts)、[内核行为测试](../../../apps/mobile/test/control-kernel.test.mjs) |
| 原生视觉/文件/屏障 | [DeviceAccessibilityService.kt](../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DeviceAccessibilityService.kt)、[DeviceControlRuntime.kt](../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DeviceControlRuntime.kt)、[原生支持边界](../../../apps/mobile/modules/dsh-mobile-native/CONTROL-V2.md) |
| 来源与 UI/传输接线、升级屏障 | [bootstrap.ts](../../../apps/mobile/src/bootstrap.ts)、[control-integration.ts](../../../apps/mobile/src/native/control-integration.ts)、[control-migration.ts](../../../apps/mobile/src/native/control-migration.ts)、[app-client.ts](../../../apps/mobile/src/protocol/app-client.ts) |
| 远端 owner、工具、附件 | [device-task-owners.ts](../../../packages/dsh-mobile-bridge/src/device-task-owners.ts)、[device-control.ts](../../../packages/dsh-mobile-bridge/src/device-control.ts)、[device-images.ts](../../../packages/dsh-mobile-bridge/src/device-images.ts)、[实际 SDK 原型证据](../../../packages/dsh-mobile-bridge/SDK-PROTOTYPE.md) |
| 本机多模态、连续观察及等待续接 | [task-owner.ts](../../../apps/mobile/src/agent/task-owner.ts)、[models.ts](../../../apps/mobile/src/agent/models.ts)、[loop.ts](../../../apps/mobile/src/agent/loop.ts)、[多模态行为测试](../../../apps/mobile/test/agent-multimodal.test.mjs) |
| 权限中心 | [DeviceControlScreen.tsx](../../../apps/mobile/src/screens/DeviceControlScreen.tsx)、[管理接口集成测试](../../../apps/mobile/test/control-administration.test.mjs) |
| 网关透明转发、大小预算及背压 | [router.ts](../../../packages/gateway/src/router.ts)、[转发行为测试](../../../packages/gateway/test/device-control-relay.test.mjs) |

## 验证结果

| 检查 | 结果 |
| --- | --- |
| 手机完整自动化 `node --test apps/mobile/test/*.test.mjs` | **1082/1082 通过，0 跳过** |
| 协议、bridge、网关完整自动化 | **472/472 通过，0 跳过**（协议 55、bridge 332、网关 85） |
| 原生纯 JVM 行为测试 | **16/16 通过**，含停止竞争、socket 代次与分页 |
| 根/手机 TypeScript | 最终代码均通过 |
| bridge 与协议构建 | 通过，构建输出已刷新 |
| Kotlin 与 Android Manifest | 最终代码编译通过，`BUILD SUCCESSFUL in 35s` |
| Release APK | 最终增量构建通过（3m28s），含 Metro/Hermes 打包与 R8；此前完整构建通过（7m17s） |
| 补丁空白检查 | 通过；仅 Git 的 LF/CRLF 提示 |
| 真机/模拟器 | adb 设备列表为空，未安装，未标记通过 |

完整手机回归中两处已有聊天折叠测试夹具与当前组件/模型不匹配，已最小同步：补齐动画模块模拟导出，并将已有 `sourceSeq` 纳入断言；没有更改聊天运行行为。工作区原有并行的会话队列等改动保留。

自动化覆盖了普通与异常路径：跨来源/owner/origin、重复决定与续接、新目标替换、取消/撤销/暂停发生在选择器、原生检查和持久提交等待期、断线后查账、幂等与 unknown、文件双方权限及创建标记、截图分片/哈希/预算、真实 SDK scoped 工具和 Host 策略先行拒绝。实际 SDK 原型使用真实 Cordis/ToolRuntime/消息构造器，手机与 steer 接收端是测试替身，**不等于真实 AgentLoop、模型和手机的全链路验收**。

## 当前明确边界

- 完整视觉路径使用 Android 11 / API 30+；API 34+ 优先窗口截图。低版本不提供截图；未验证窗口所属用户时拒绝，多 Android 资料界面控制目前拒绝。
- 原生截图固有预算：长边 1600、JPEG 75、最多 2 MiB / 3M 像素、手机缓存 TTL 30 秒、原始分片 64 KiB。本机模型再施加图片数量/字节/像素预算；这些值尚未经过目标真机测量。
- 当前没有已验证的提交检查点适配器。严格提交模式采用人工接管，不能声称通用识别最终提交。
- 文件名检索非递归；目录最多枚举 5000 项，每页最多 200 项，超限显式拒绝。跨提供者移动明确不支持；支持工作目录移动及具备真实源/目标父资源的同提供者移动。SAF 的写前版本核对不宣称提供原子 CAS，已经派发的失败按实际 executed/unknown 结算。
- 长期策略/任务元数据采用序列化事务与单快照提交，原生副作用使用 SQLite 操作账本。未进行真实 Android 进程强杀、SQLite 损坏或 ROM 厂商故障注入。
- Host 附件可能随会话保存，已经发送给 Host、模型或历史的内容不能追回；权限页面已展示数据去向。
- 未运行目标最低系统与目标厂商的两条真机调用链、输入法、分屏、锁屏、后台恢复及系统选择器实际授权位验收。此部分保留在原设计 checklist，未勾选。

## 使用与后续验收

安装新 APK 后，在“设置 → 手机能力与授权”为本机助手或指定电脑明确授予应用/文件资源；系统无障碍需手机用户手动开启。旧目录只作为迁移提示，不自动给新来源授权。远端需加载本次构建的 bridge 并重新连接，确认双方协商 `device-control/v2`。

交付安装包为历史本地证据 `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`（未随仓库保存，生成目录重建后可能不存在），大小 **94,389,967 字节（约 90.0 MiB）**，SHA-256 为 `B2968CB29A69AEAAF685CFC83CB27BA6C39DB43FBCB5D29AB957987EDDF8ADB8`。已核对最终合并清单包含带 `BIND_ACCESSIBILITY_SERVICE` 系统绑定权限及配置资源的无障碍服务。本次没有发布更新渠道、替换正在运行的 bridge 或安装到手机。接入真实设备后，应先验收一项有授权的观察/动作、一次 ResourceIntent 等待续接、一次撤销竞争和一次断线查账，再扩到两个系统版本的完整矩阵。
