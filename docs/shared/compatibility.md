# 模块兼容与依赖规则

状态：当前维护。版本命令见[独立发布规范](../releases.md)。

## 四种版本各自表示什么

| 版本 | 真相来源 | 用途 |
| --- | --- | --- |
| 产品版本 | 三个产品各自的 package.json；App 同步 app.json 与 fallback | 发布、tag、运行时展示 |
| Android versionCode | App app.json | 安装升级顺序；每次新的 APK 发布单调递增 |
| 共享包版本 | [protocol package](../../packages/mobile-protocol/package.json) | 内部 workspace 依赖，目前为 0.0.0，不作为三个产品的统一发布号 |
| 线协议 / 扩展能力 | [协议常量](../../packages/mobile-protocol/src/constants.ts)及 [device-control 类型](../../packages/mobile-protocol/src/device-control.ts) | 握手协商 `mobile/v1`、可选 caps 与 `device-control/v2` |

产品 tag 指向整个仓库的精确 commit，因此同时固定该次发布使用的共享协议源码、lockfile 和构建脚本；不要求为内部 protocol 另外创建产品 tag。

## 宿主兼容

bridge 声明 DSH `>=0.2.1-rc.2 <0.3.0`。已记录的事实基线为 `0.2.1-rc.2`，声明范围不等于逐版本均已实测。升级 DSH 时先复核[实现事实](implementation-facts.md)，再验证会话、owner 事件、问题回答、工具注册及图片路由。

可选服务按运行时能力开放：工作区、队列更新、控制清单和手机控制等缺失时，App 应展示不可用或只读状态。对缺失字段的解释遵守协议，不能用“空”替代“未知”。

目标管理使用新增的 `session/goal/get`（含运行时 activation）与 `session/goal/update` 独立能力。两者只在宿主本地 `goals` 服务具备相应方法时公布；旧 bridge 不影响聊天和 `goal` 投影只读展示，旧扁平目标因缺少完整 CAS 引用仅可查看。`goal` 的持久 phase 不等于当前进程已启用自动继续，重连后需重新读取 activation，不能从 active 猜测 armed。

首期通知新增可选 `notification/subscribe`，客户端只有在电脑广告能力后才订阅 `notification/event`；bridge 仅向显式订阅且协商该能力的连接发送新帧，旧 App 不会被动收到未知类型。新 App 连接旧 bridge 时，完成提醒显示不支持，已有审批、提问及聊天保持可用。通知恢复使用独立的 `hostBootId + seq` 游标，旧游标、越界及重启均静默建立新基线，不把历史补偿当作新提醒。字段与示例集中在[协议 §5.15](protocol.md)。

多电脑后台连接是 App 的可选编排能力，不改变单个 `hostId + bindingId` 只有一条业务连接的规则；主连接与通知客户端应交接所有权，不能依赖相互 supersede 保活。原生服务、通知与控制提示需要新 APK；源码或 JS 导出不表示旧安装包已具有该能力。首期不依赖小米服务，不包含超级岛和厂商独立推送，目标 Android/ROM 的设备验收另记。

交付物扩展使用独立可选 `file/resource` 与 `file/preview`：前者要求可用文件服务，后者另要求宿主 `officeToPdf.convert` 和转换代次。新 App 连接旧 bridge 时，单文件查看器仍可使用；关联资源与 Office 转换明确提示降级。旧 App 继续使用原 `file` 接口，不会收到新的推送帧。新接口要求稳定源版本，版本不可用时拒绝扩展，原文件下载保持原语义。新增 WebView 依赖需要新 APK；电脑升级不会改变已安装 App。接口集中在[文件协议](protocol.md#511-交付物文件读取s16主机手机字节通道)。

## 变更与升级范围

| 改动 | 版本与检查范围 |
| --- | --- |
| 仅 App UI、品牌或原生修复 | App 独立版本；App 类型/测试/JS导出，原生改动重建 APK 并做设备验证 |
| 仅 DSH 宿主适配或插件配置 | bridge 独立版本；协议与bridge测试、构建、目标 DSH 联调 |
| 仅网关运维或分发实现 | Gateway 独立版本；网关测试/构建，确认数据库和在线链接升级行为 |
| 新增可选 RPC / 字段 | 更新共享协议；验证三端；消费者按 caps 开放；只给需要发布的产品升版本 |
| 修改必需字段、现有语义或签名上下文 | 按破坏性变更处理；设计版本协商/迁移，再决定相关产品升级，不直接覆盖旧语义 |
| Android 更新公钥 / APK 签名密钥 | 专门迁移计划；验证旧安装包、更新清单和系统覆盖安装兼容性 |

保持 `workspace:*` 并不证明旧安装包兼容。共享协议变更后需同时跑 protocol、bridge、App、Gateway 测试，并以旧版本/新版本组合验证实际握手和降级。

## 构建与发布记录

构建 bridge / Gateway / App 前先构建 protocol；包入口使用 `lib` 的产品必须交付本次构建产物。当前仓库跟踪 protocol / bridge / Gateway 的 `lib`，源码变更应把相应产物一起纳入版本提交。

每个产品 release 的验证记录应注明：tag、commit、产品版本、Android versionCode（如适用）、Node/DSH/Android 版本、共享协议变更、必要同伴版本、产物摘要与实测范围。现有源码版本基线不是“所有组合已兼容”的矩阵。
