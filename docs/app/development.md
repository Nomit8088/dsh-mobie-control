# App 开发、构建与交付

状态：当前维护。适用 `apps/mobile`。源码分层见[模块说明](../../apps/mobile/README.md)，版本规则见[独立发布](../releases.md)。

绑定时按原意图保存请求、命令、会话和决定的指纹。新建任务的发送结果既可能属于绑定，也可能属于随后首条消息。无拒绝证明的 `unknown` 先保留请求指纹。待授权详情到达后，按绑定会话、有序的命令记录和请求身份区分绑定与首条消息。`revision` 是绑定版本，同一次绑定下的消息可以同版本。查证当前消息时同时匹配 `commandId` 和 `requestId`。节点仅投影最近 200 条命令，受保护的新建任务缺少原绑定或首条消息记录时保持待核实。消息回执丢失时保留已确认的绑定，只查证原消息。首次回复与后续视图冲突时冻结原文。手机漏收拒绝后，只有当前连接的原任务可取得本地查证资格，执行权限保持关闭。验证时先经过实际界面门禁，再核对原文列表和投递次数。

手机锁表上限为 8192 个键值对，派发前预留新记录空间。同一运行时串行比较旧值和写入，失败时保锁。旧端最多支持 4096 对，降级前必须停写并核对格式和数量。此机制不提供跨进程原子写。复核按[受管任务协议](../shared/protocol.md#受管任务协议)读取匹配的原命令，将结论和指纹存入本地锁表。

[派发面板](../../apps/mobile/src/ui/codex/BotTaskDispatchPanel.tsx)通过 [store](../../apps/mobile/src/store/bot-task-dispatch.ts)分开处理目标发现、原文修订、授权和发送。检查本人私聊主话题、连接上下文和[协商能力](../shared/protocol.md#受管任务协议)，切换后丢弃过期响应。已有任务走[节点暂存](../../apps/mobile/src/store/bot-task-queue.ts)，重连不触发提交。回环验证见[联合用例](../../tools/bridge-probe/m1-task-e2e.test.mjs)，另需签名 APK 和真机验证。

## 环境与入口

推荐 Node.js 24、pnpm 11.7.0。App 使用 Expo 58、React Native 0.88、React 19 和 Zustand 5，Kotlin 通过 Expo Modules 接入。运行原生能力需要 development build 或正式 APK。

以下命令在仓库根目录执行。

```powershell
pnpm install --frozen-lockfile
pnpm typecheck:app
pnpm test:app
pnpm build:app
```

`build:app` 先生成离线查看器、构建共享 protocol，再用 Windows PowerShell 脚本生成 Release APK，需要 JDK、Android SDK 和发布签名。`pnpm --filter @dsh-mobile/mobile export:android` 验证 JS 导出。根 `pnpm typecheck` 覆盖后端包和工具，App 使用独立入口。

## Android 开发与构建

[Android 环境工具](../../tools/android-env/README.md)管理 SDK/JDK、模拟器、Metro 与 Gradle。原生模块、Expo plugin、`app.json` 或版本变更后重新 prebuild，构建脚本会执行这一步。纯 TS/TSX 改动可通过 Metro 查看，Release APK 内嵌构建时的 JS。

```powershell
pwsh -File tools/android-env/setup-android-sdk.ps1
pnpm --filter @dsh-mobile/mobile build:preview
pwsh -File tools/android-env/dev-ui.ps1
pwsh -File tools/android-env/build-android.ps1
pwsh -File tools/android-env/build-android.ps1 -Release
```

[横屏 Expo 插件](../../apps/mobile/plugins/withLandscapeFullscreen.js)在 prebuild 时接入 [Android 系统栏控制](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusSystemBars.kt)。普通手机全窗口横屏时，控制器隐藏 Activity 和 React Native 弹窗的顶部状态栏，并允许画布延伸至显示切口边缘。系统通过[安全区钩子](../../apps/mobile/src/ui/hooks/useScreenInsets.ts)提供导航栏与切口边距，并单独给出切口所在的垂直范围。工作台会话横屏只保留导航栏边距，不把显示切口加到顶栏或消息列上。横屏状态栏和切口范围变化需要重建包含该插件的 APK。

直接调用原生构建脚本或启动 Metro 前，先重建修改过的查看器资源。调试 APK 使用 `-Install` 显式安装。产物通常位于 `apps/mobile/android/app/build/outputs/apk/{debug,release}/`。构建脚本将 Git 短提交号和 UTC 构建时间注入 `EXPO_PUBLIC_CETUS_BUILD`，在“关于”和本地诊断预览中可核对。Android 更新仍按 `versionCode` 判定。

### macOS 与外置磁盘工具链

Windows 之外可用 [`build-android.sh`](../../tools/android-env/build-android.sh) 在 macOS 构建 Release APK。JDK、Android SDK、NDK、Go 与 Gradle 缓存都放在仓库外的一个目录，可整体置于外置 APFS 磁盘（默认 `CETUS_TOOLCHAIN=/Volumes/EXT-1TB/android-toolchain`，目录布局与一次性安装命令见[构建环境说明](../../tools/android-env/README.md#macos-and-external-toolchains)）。本机实际的工具链路径、版本和 `env.sh` 入口见[本机 macOS 工具链](../shared/local-toolchain.md)。

```sh
EXPO_PUBLIC_PLATFORM_ORIGIN=https://<公网 Gateway origin> \
EXPO_PUBLIC_PLATFORM_ID=<Gateway keyset issuer> \
CETUS_GRADLE_MIRROR=https://mirrors.cloud.tencent.com/gradle \
  tools/android-env/build-android.sh
```

两个平台值也可以用 `$CETUS_TOOLCHAIN/platform.env`（或 `CETUS_PLATFORM_ENV_FILE` 指定的文件）提供。构建脚本在缺值时直接失败：托管 App 没有平台配置会停在“平台配置或安全存储不可用”，而不是登录页。`platformId` 是 Gateway 首次启动生成的 keyset issuer，可从部署机 `platform_meta.issuer` 或同 origin 的 `GET /api/v1/trust/keys` 读取。

脚本构建固定的 tailnet AAR、执行 `expo prebuild`、用 `apps/mobile/keystore.properties` 签名 `assembleRelease`，核对证书与 `versionCode` 后把 APK 和 SHA-256 写入 `$CETUS_TOOLCHAIN/out/`。签名密钥不入库：Android 只允许同一密钥覆盖升级，更换密钥必须先卸载（会清除 Keystore 包裹的设备身份并要求重新接入）。未配置密钥、缺少 SDK 组件或 `DSH_REQUIRE_RELEASE_SIGNING=1` 未满足时脚本直接失败。APK 构建通过不包含真机安装、相机或键盘验收。

## 平台登录、手机接入与托管连接

构建时同时设置 `EXPO_PUBLIC_PLATFORM_ORIGIN` 和 `EXPO_PUBLIC_PLATFORM_ID`，分别指定公网 HTTPS origin 和 Gateway 平台标识。配置或安全存储不可用时显示初始化错误。平台 HTTPS 走 Android 系统网络，执行系统 CA 与主机名校验并拒绝重定向。业务使用绑定中的地址与 SPKI 经内嵌 Tailnet 连接精确的 `/mobile/v3`。

[App 入口](../../apps/mobile/App.tsx)负责启动的加载、就绪和失败状态。必需依赖初始化失败时，启动页会让出界面并提供重试。手机接入后，[可选 APK 更新初始化](../../apps/mobile/src/store/store.ts)在后台读取本机下载信息，监听或恢复异常不阻塞首页。App 回到前台时会重试缺失的监听，并重新读取下载状态。

[App 入口](../../apps/mobile/App.tsx)订阅平台会话，在回到前台及到期时复核登录绝对期限。[准入策略](../../apps/mobile/src/agent/platform-admission-policy.ts)与[手机接入](../../apps/mobile/src/ui/PlatformAdmission.tsx)将门控拆为两层。手机登记获批（`approved`）后挂载首页并结束 `BootSplash`。[工作台可用状态](../../apps/mobile/src/store/workbench-availability.ts)汇总可尝试连接的电脑、当前登录的工作台缓存及有效工作台 scope，由首页、Bot 详情和 [bootstrap](../../apps/mobile/src/bootstrap.ts) 共同订阅。没有可用工作台时，[overlay 状态机](../../apps/mobile/src/agent/platform-overlay.ts)仅核对手机登记。电脑管理仍读取完整目录，方便检查不可连接的电脑。确认登记丢失时卸载业务页面并退役缓存。

- **独立 Bot 公网通道与状态层（`/bot/v1`）**：Android 原生新增 [PublicWssPolicy.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PublicWssPolicy.kt)（纯 JVM 策略，覆盖公网 DNS `/bot/v1` URL 校验、禁重定向/受限头与 256 KiB 帧上限）与 [PublicWssTransport.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PublicWssTransport.kt)（复用 `createPlatformHttpsClient()` 系统 CA + SNI，共享 `PlatformGenerationGate` 代次围栏，绝不走 Tailscale SOCKS 且不向 `DeviceControlRuntime` 注册远端 socket），经 [NativePlatformHandlers.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/NativePlatformHandlers.kt) 与 [原生桥接](../../apps/mobile/src/native/index.ts)暴露给 JS（单测使用 [public-wss-node.ts](../../apps/mobile/src/transport/public-wss-node.ts)）；原生推送 [CetusPushPolicy.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusPushPolicy.kt) / `CetusPushStore.kt` / `CetusPushNotifications.kt` 扩展识别 `bpe_`/`bpd_`/`bps_` 载荷且与 DSH 前缀严格隔离。JS 侧由 [bot-connection.ts](../../apps/mobile/src/transport/bot-connection.ts) 实现 4 步双向 Ed25519 握手与心跳，[bot-cache.ts](../../apps/mobile/src/store/bot-cache.ts) 落实 11 元组 Keystore 隔离加密文本缓存，纯 TS [bot-store.ts](../../apps/mobile/src/store/bot-store.ts) 管理目录降级、流式投影、`afterSeq` 断线续传、`unknown` 回合防重放、确认卡片、白名单模型、定时任务 CRUD、分片附件上传与 SHA-256 校验交付物读取；UI 通过 [BotHomeSection.tsx](../../apps/mobile/src/ui/codex/BotHomeSection.tsx) 融入[首页](../../apps/mobile/src/screens/PlatformHomeScreen.tsx)，会话页 [BotChatScreen.tsx](../../apps/mobile/src/screens/BotChatScreen.tsx) 完全独立于 `PlatformChatScreen.tsx`，仅从 `src/ui/codex/` 复用原子组件。

- **受管技能**在[我的 Skills](../../apps/mobile/src/screens/BotSkillsScreen.tsx)与显式指定 Bot 的[连接应用](../../apps/mobile/src/screens/AppConnectionsScreen.tsx)复用[同一组件](../../apps/mobile/src/screens/BotManagedSkills.tsx)和 [BotStore](../../apps/mobile/src/store/bot-store.ts) 的连接内状态。通过已登记手机签名建立的个人 Bot 通道读取[受管摘要与开关](../../packages/mobile-protocol/src/bot-managed-skills.ts)。同时检查就绪状态、原 Skills 能力、新能力和握手空间，防止旧节点回显未知能力。按当前行的稳定 ID、空间与开关修订提交，成功、冲突或结果未知后重新读取列表。断线清除摘要，迟到响应按连接、登记、登录和平台代次丢弃。受管项不写入旧 `disabledSkillIds` 或离线缓存。参见[回环测试](../../apps/mobile/test/bot-phase1-store.test.mjs)和[界面测试](../../apps/mobile/test/ui.app-connections.test.mjs)。
- **平台技能**位于同一组件下方，读取 Gateway [Skill 资源接口](../shared/protocol.md#skill-资源契约)的 App 通道。[平台账号客户端](../../apps/mobile/src/agent/platform-account.ts)的 `skillResource()` 以 `app-register` 证明发出请求，挑战和业务请求都带 `x-cetus-resources: resources/v1`，并用[响应校验](../../apps/mobile/src/agent/skill-resources.ts)检查结果，列表与写入结果直接复用 protocol 的 `isSkillListResponse`、`isSkillWriteResult`。传输层暴露响应头时要求回显。Android 原生传输目前不返回响应头，真机上只凭 404/405/501、挑战 `400 request/invalid` 和严格校验判断旧 Gateway。JS 侧已做好准备：[原生适配](../../apps/mobile/src/native/index.ts)在原生结果带 `headers` 时，只按 `PLATFORM_EXPOSED_RESPONSE_HEADERS`（当前为 `x-cetus-resources`）保留小写名称和短字符串值，格式不对时视为已暴露但为空，回显检查因此失败关闭；不带该字段时行为不变。原生侧方案（未实施，需另行确认后改 Kotlin 并构建 APK）：`PlatformApiTransport.kt` 在读取正文前，按同一允许表取响应头，放入返回 Map 的 `headers`，其余响应头不出原生层；补 JVM 单测，覆盖大小写、重复头和缺失三种情况，再用真机分别对接新、旧 Gateway 核对 `skillResource()` 的支持判断。[状态层](../../apps/mobile/src/store/skill-resources.ts)由 BotStore 随登录和登记重置，同一时间只有一个请求。卸载、恢复、版本切换和上游跟踪先预览，再用新的 operationId、原 `expectedRevision` 和 `confirmationId` 提交。过期确认不发送，403 清空列表后重读，409 要求重新预览。结果未知时只保留原 method 与 operationId 供 `status` 核对。账号、登录、登记、Gateway origin、客户端代次或页面上下文变化后丢弃迟到结果。可见操作由[视图投影](../../apps/mobile/src/store/skill-resources-view.ts)按角色和本账号目标计算，不提供管理员下架。参见[状态测试](../../apps/mobile/test/skill-resources.store.test.mjs)。
- **Bot 会话缓存**在初始化阶段随当前登录读回。`BotStore.syncSession()` 将该登录直接交给 `BotCache`，保留同一登录的记录，并在登录变更时清理旧记录。进入会话时先投影本机文字历史，授权并连接 `/bot/v1` 后读取最新一页。手机登记或 Bot 授权代次变更时，页面丢弃旧预览。
- **Bot 聊天布局**由个人 Bot 与群聊共用的[气泡组件](../../apps/mobile/src/ui/codex/ChatBubbles.tsx)处理。历史和流式 Markdown 都在确定的消息列宽下测量，避免嵌套列表等块在按内容收窄的容器中出现宽高不一致。时间线略过空正文且没有附属内容的 Bot 记录。有来源、记忆、交付物或调度回执时仍显示对应卡片。显示过滤在分页和消息合并之后执行。
- **Bot 分组**只写在本机 [bot-home-prefs.ts](../../apps/mobile/src/store/bot-home-prefs.ts)，由 [bot-folders.ts](../../apps/mobile/src/store/bot-folders.ts) 做校验和投影。一个 Bot 最多属于一个分组；没有分组时列表仍按个人 / 已授权两段显示。不进入协议或 Gateway。撤销或删除走原来的 `removeKey`，分组名会留下。

- **Bot 聊天能力**由节点在握手报告。会话页按可读 MIME 控制附件入口，按有效模型清单判断图片可用性。切换到图片模型发送只传单次 `modelOverride`。公开搜索和网页读取状态位于 Bot 设置，搜索失败详情通过现有工具进度帧显示。聊天状态层按原 `requestId` 查询回合结果。待核对 ID 和时间沿用加密缓存的完整隔离键。最新历史游标、状态查询和回复来源分别检查握手标记。附件上传沿用分片协议，聊天输入区逐个保留成功或失败状态。[协议](../bot/architecture.md#64-botv1-聊天能力协商)

- **个人 Bot 创建与设置（M4.5）**：[创建页](../../apps/mobile/src/screens/CreatePersonalBotScreen.tsx) 只收集名称与预设头像，通过 [PlatformAccountClient](../../apps/mobile/src/agent/platform-account.ts) 的 `listPersonalBots` / `mutatePersonalBot` 走 `app-register` 设备证明（challenge 绑定 `registrationId`）。[BotStore](../../apps/mobile/src/store/bot-store.ts) 的 `personal` 分片按登录、设备与登记代次生成 scope，创建操作 ID 与未决结果写入平台安全存储；提交结果未知时保留原 ID，重启后恢复，禁止重复创建。创建受理后路由到 [BotChatScreen](../../apps/mobile/src/screens/BotChatScreen.tsx)，`preparing` 状态轮询个人目录，`ready` 后才调用既有 `openBot` 连接；空会话欢迎语为本地固定文案，不产生模型调用。个人 Bot 的身份（名称/头像）同时用于首页卡片、会话顶栏与回复署名，避免回落到全局助手标识。[Bot 设置](../../apps/mobile/src/screens/PersonalBotSettings.tsx) 通过 `bot/personal/settings/{get,set}` 编辑说明（需协商 `bot/v1/personal-settings`），名称/头像与删除走 Gateway 操作并带 `expectedRevision`。`personal` 分片在换号、登出、登记代次变化或生成代次失效时清空，旧 scope 的迟到结果不得回写。

[业务 store](../../apps/mobile/src/store/platform-business.ts)校验独立 binding，完成 `/mobile/v3` 握手与持久 scope 接线后才发布连接。同一 boot 内可复用有效的已验证时间锚，失效时重新同步签名时间。回到前台时检查已有连接是否仍获授权，距离上次有效响应达到 5 秒时探活，沿用两次心跳未响应才关闭的策略。电脑列表刷新与已知电脑的重连并行，重拨仍需当前手机登记和握手授权。账号页诊断区提供可信时间、绑定、租约、WSS、业务握手和前台探活的耗时。接口及错误见[共享协议](../shared/protocol.md)。

- [首页](../../apps/mobile/src/screens/PlatformHomeScreen.tsx)承载电脑切换与[会话列表](../../apps/mobile/src/ui/codex/PlatformBusinessPanel.tsx)。[导航器](../../apps/mobile/src/screens/AppNavigator.tsx)根据业务选中的会话显示独立[会话窗口](../../apps/mobile/src/screens/PlatformChatScreen.tsx)。连接、会话和本地投影按登录及 scope 隔离。`assistantStream: true` 的快照及实时帧进入[聊天 reducer](../../apps/mobile/src/chat/index.ts)，订阅异常结束时按当前会话重新同步，缺少跟进能力时从已保存历史渲染消息和工具活动。
- [会话缓存](../../apps/mobile/src/store/platform-recent.ts)使用 Android Keystore 加密存储，归属当前平台、登录和设备，每台电脑的记录还校验手机登记代次及业务绑定。来源包括已认证的会话和工作区列表、最新历史窗口及已确认的订阅消息。目录、会话和全局容量均有限制。工作区选择随电脑记录保存，首页在初次同步完成时仅恢复仍在有效目录中的选择。重新取得授权列表后更新目录并清除不可见记录。[离线会话页](../../apps/mobile/src/screens/PlatformCachedChatScreen.tsx)读取本机文字缓存，实时业务 store 恢复授权并读取同一会话后，导航在当前位置切换到实时会话。
- [新建会话页](../../apps/mobile/src/screens/NewSessionScreen.tsx)独立于连接和会话列表组件。其草稿按登录、电脑绑定及工作区保存，断线期间保留正文、配置和已选择的本机附件。页内提供「工作区」选择行：从「全部工作区」进入时先要求选择具体工作区，未选择前不能创建，避免静默落未分组；切换工作区时把当前正文、模型和技能带入目标工作区的草稿。使用 `session/create` 回执中的 ID 操作空白会话。提交首条消息前复核技能冲突，读回模型设置并上传附件。已知会话 ID 用于继续失败的步骤。共享实例在结果未知时按原 ID 查询，始终由当前授权决定是否继续。收到 `accepted: true` 后刷新列表并尝试打开会话。已有会话的草稿先登记最新编辑，再异步写入本机。[草稿存储](../../apps/mobile/src/chat/new-session-draft.ts) · [首发流程](../../apps/mobile/src/store/platform-business.ts)
- 有权限的共享会话所有者按账号 ID 和 ACL 修订更新共享，接收者的共享配置是只读。创建、分叉及授权写入使用原 `operationId`。结果未知时刷新核对。单会话撤销退役对应待处理项、通知、预览和订阅。重新授权后经新的认证连接重读。共享生产准入边界见[Bridge 开发](../bridge/development.md#平台控制消费端)。
- 电脑选择器的任务概览在前台按需逐台读取 `host/info`、`session/list` 和 `pending/list`。当前电脑复用原业务连接，其他电脑使用各自的 binding、租约、SPKI 和限时连接，保留当前持久 scope。概览只保留内存计数及查询时间，关闭、切换、退到后台或超时后清除。撤销、身份或连接代次失效时丢弃迟到结果。
- [会话时间线](../../apps/mobile/src/chat/transcript.ts)用消息时间戳按手机本地日期分组。恢复阅读位置和手动加载旧消息都以最早已加载的原始事件作为 `beforeSeq`，只合并紧邻当前窗口的页面。恢复遇到失败时保留已加载内容，可手动继续翻页。头像状态读取实时回合边界、流式消息、工具活动和待处理事项。右上角详情按授权读取宿主的 `sessionStats`、`tokenUsage` 和 `contextPressure`，缺失数据和迁移缓存不作为运行统计。
- 输入区模型面板经 `control/catalog`、`session/settings/get` 读取当前会话和可选模型，经 `session/settings/update` 读回设置后的实际值。光标附近的 `/` 和 `@` 按 DSH 的触发语法打开候选。命令通过 `command/list` 和 `command/execute` 读取和执行，`skill/list` 读取技能，草稿保存单个技能名，发送时在正文首行添加宿主识别的 `/名称`。`session/references/list` 返回宿主引用候选，按会话和连接代次校验，候选请求随草稿变化取消。`/compact` 有独立执行时限和会话内结果对账。回合 diff 按原生 `workspace/changes` 事件查询，单文件 patch 在展开时读取。手机附件按 `attachment` 能力启用，上传方法仍为 `attachment/*`。参见[会话控制协议](../shared/protocol.md#51-方法总表按实际能力协商的业务白名单)。
- [离线演示](../../apps/mobile/src/screens/ChatDemoScreen.tsx)从登录页进入，以本机合成事件驱动正式 reducer、聊天组件和交付查看器。它覆盖工具详情、Markdown、实时思考、模拟审批和示例文件预览。
- 平台通知随当前 scope 和连接代次校验，补收事件静默对账。收到的回合结算也用于当前电脑的近期结果，系统通知权限单独控制。通知提供打开 App 的入口，审批和提问在会话内结算。后台接线受当前登录与原生运行代次约束。Android 通知、锁屏及冷启动行为须用目标设备核对。[通知运行时](../../apps/mobile/src/native/platform-notification-runtime.ts) · [App 入口](../../apps/mobile/index.ts)
- 定时计划与插件调用使用各自的请求契约。`schedule/run` 与插件调用返回 `unknown` 时保留原请求结果，不自动重试。

## 设置、账号与电脑管理

- [导航器](../../apps/mobile/src/screens/AppNavigator.tsx)保留首页及其筛选和会话列表，在独立路由挂载[设置](../../apps/mobile/src/screens/SettingsScreen.tsx)、[账号管理](../../apps/mobile/src/screens/PlatformAccountScreen.tsx)和[电脑管理](../../apps/mobile/src/screens/PlatformComputersScreen.tsx)。管理页复用[管理页组件](../../apps/mobile/src/ui/codex/ManagementPage.tsx)，手机权限沿用[设备控制](../../apps/mobile/src/screens/DeviceControlScreen.tsx)。
- [电脑目录](../../apps/mobile/src/store/platform-computers.ts)在 [bootstrap](../../apps/mobile/src/bootstrap.ts)组装，供首页与电脑管理共享当前登录的实例读数。刷新失败可展示上次核实的列表。明确失权按当前登录与设备登记处理，实时连接仍走原授权流程。电脑显示名与图标经 Android 安全存储保存，键由平台标识、平台地址、账号 ID 和 `hostId` 派生。偏好记录带版本，写入按电脑串行。显示名去除首尾空白，空值使用平台原名。旧记录中未知的图标值回退到默认电脑图标。
- [平台账号客户端](../../apps/mobile/src/agent/platform-account.ts)从登录、刷新和自助资料接口读取账号，经[会话契约](../../apps/mobile/src/contracts/platform-session.ts)验证后单独缓存，并与当前登录及设备身份核对。原生账号页可改名和改密。写入需要 `app-register` 设备证明，改密先写安全存储退役标记，返回后关闭原登录和业务作用域。接口见[自助资料和密码](../shared/platform.md#自助资料和密码)。
- Bot 设置、Bots 首页底栏与账号页共用统一的节点侧[连接器中心](../../apps/mobile/src/screens/AppConnectionsScreen.tsx)（彻底移除对 Gateway 连接器接口的依赖）。当无显式 Bot 目标时自动连接当前账号首个就绪 Bot 节点并支持切换。
- [CLI 连接页](../../apps/mobile/src/screens/BotCliConnectionScreen.tsx)通过 [`bot/cli/connection`](../../packages/mobile-protocol/src/bot-cli-connectors.ts) 统一管理节点上的 GitHub（`gh` 设备码 / PAT）、飞书（授权链接 / 二维码）与企业微信（扫码），登录后默认对该账号在当前节点上的全部 Bot 启用，支持单 Bot 开关与账号级断开。
- [Google 页](../../apps/mobile/src/screens/BotGoogleConnectionScreen.tsx)通过 [`bot/google/connection`](../../packages/mobile-protocol/src/bot-google.ts) 管理节点侧 Google OAuth 读写连接，默认勾选全部三项服务，完成后即连即用并支持实时开关。
- [QQ 邮箱页](../../apps/mobile/src/screens/BotMailConnectionScreen.tsx)通过 [`bot/mail/connection`](../../packages/mobile-protocol/src/bot-mail.ts) 在账号级验证并管理 QQ 邮箱 IMAP/SMTP 授权码。
- [精选远程 MCP 预设页](../../apps/mobile/src/screens/BotMcpPresetScreen.tsx)与[自定义 MCP 页](../../apps/mobile/src/screens/BotMcpConnectionScreen.tsx)均通过 [`bot/mcp/connection`](../../packages/mobile-protocol/src/bot-mcp.ts) 管理官方托管预设（Notion / Atlassian / Linear / Vercel / Cloudflare / Sentry / Supabase / Context7 / DeepWiki）与任意远程 HTTPS MCP 服务（OAuth 2.1 浏览器登录 + 前台自动核对、Bearer Token、自定义请求头、无鉴权）及工具发现展示。[节点配置](../../deploy/bot-runtime/README.md#节点侧应用连接器与自定义远程-mcp)
- [NAS 文件页](../../apps/mobile/src/screens/PlatformNasScreen.tsx)只在选定实例的 `host/info` 公布 `nas/read/v1` 时进入读取流程。目录及文件请求随原连接、账号和页面代次失效。文件按版本分片读取，复用离线查看器及 Android 保存入口。
- [通知设置适配器](../../apps/mobile/src/native/notification-settings.ts)复用已安装原生模块读取 Android 应用通知总开关、通道、后台服务和系统限制，页面进入及 App 回到前台时刷新。旧包缺少读数时保留未知，打开通知设置失败时由 React Native 尝试打开应用详情。支持本机试发，以及逐台持久化的后台连接和提醒偏好。[现状表](../shared/feature-matrix.md#当前实现)

- [连接协调器](../../apps/mobile/src/transport/platform-connections.ts)为当前登录、登记代次及电脑共用一个已通过 `mobile/v3` 握手的 socket。会话、概览和后台分别占用，最后一个占用释放后关闭。前台和已取得后台占用的连接使用同一份[应用层心跳](../../apps/mobile/src/protocol/platform-client.ts)，空闲时发 `ping`，回到前台时尽快探活。连续两次等不到匹配的 `pong`，期间也没有有效 RPC 响应，连接协调器只关闭该电脑的连接。
- 后台连接由 [App 协调器](../../apps/mobile/src/store/platform-background.ts)与 [Android 服务](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusBackgroundService.kt)共同管理，单服务最多同时拨号两台。[Android 原生模块](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DshMobileNativeModule.kt)须将 `platformNotificationsSetLogin` 的布尔结果返回给 JS。登录校验成功且当前连接绑定原生通知作用域后，协调器才请求启动服务。暂时无法核实 overlay 时保留已有连接，待网络恢复后再拨号。服务运行期间仍定期核实登记和电脑状态，明确失权结束该电脑的连接和通知。
- 在线提醒按绑定及连接代次记录。`notification/subscribe` 的补收结果静默应用，`notification/pending` 仅通知当前仍可处理的实时事项。点击后读回获授权会话及待处理项，审批和回答在 Chat 内结算。[共享协议](../shared/protocol.md#515-主会话回合结束通知)

### 可选 FCM 构建

默认安装包只启用在线提醒。构建带 FCM 的安装包时，设置 `CETUS_FCM_ENABLED=1` 及 Firebase Android App 的四项客户端配置 `CETUS_FCM_APP_ID`、`CETUS_FCM_SENDER_ID`、`CETUS_FCM_API_KEY`、`CETUS_FCM_PROJECT_ID`。Android 应用 ID、签名限制及 Firebase 项目须与目标配置一致。服务账号专供 Gateway 运维，Android 构建只使用上述客户端配置。[Gradle 接线](../../apps/mobile/modules/dsh-mobile-native/android/cetus-push.gradle) · [Gateway 运维](../gateway/operations.md#独立推送)

[推送接收模块](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusPushNotifications.kt)独立于 RN 页面处理 data-only 消息。收到后核对本机登录、登记、通道代次、订阅、不透明 ID、期限及通知权限。切换登录或关闭逐台偏好时更新本机围栏，Gateway 再异步确认。通知状态区分已登记、待同步和系统权限，端到端到达需用目标设备实测。

## 应用内 Tailscale 与平台代发入网

平台审核通过后，App 短暂持有一次性 auth key，以 `startWithAuthKey` 启动 Android 内嵌节点。已有登记可用 `start()` 恢复原节点状态。App 每次安装使用一个进程级用户态节点，无需 Android 系统 VPN 授权。停用手机、登出或切换账号时停止节点并围栏在途工作。原生 `stop()` 保留节点状态，显式的原生 `logout()` 清理状态目录。[Android 节点](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusTailnet.kt)

受认证的 loopback SOCKS 承载 Tailnet TCP。目标范围是 Tailscale IP 或当前网络图里的精确 `.ts.net` 名称，DNS 在内嵌网络解析。OkHttp 仍核验 Bridge 证书 SPKI，连接池按 pin 和节点代次隔离。业务端点和旧代次请求失效时按失败处理，已派发且未知的业务不自动重放。平台 HTTPS、APK 更新、通用 `fetch` 和 WebView 各用自身传输。[权限模型](../shared/security.md)

[原生 Go 模块](../../apps/mobile/modules/cetus-tailnet-go/README.md)记录 Tailscale、Go、gomobile、NDK 和 ABI 的锁定版本。Android 构建先生成双 ABI AAR，离线回归后检查 ELF LOAD 段的 16 KiB 兼容性。节点状态与设备私钥和平台登录态分别保存，SDK 日志上传关闭，原生仍需可写的私有 `TS_LOGS_DIR` 和 `TMPDIR`。公开 Android 网络回调负责初始网络与切网更新。

```powershell
pwsh -File tools/android-env/build-tailnet.ps1
pwsh -File apps/mobile/modules/dsh-mobile-native/scripts/test-tailnet.ps1
pwsh -File apps/mobile/modules/dsh-mobile-native/scripts/test-tailnet-tls.ps1
```

这些命令分别构建原生库、验证 JVM 网络状态逻辑及实际 OkHttp HTTPS/WSS 的 pin 和取消行为。生成 Android 工程并准备 Tailnet AAR 后，也可以在 `apps/mobile/android` 运行 `./gradlew :dsh-mobile-native:testDebugUnitTest`，Windows 使用 `gradlew.bat`。Gradle 和离线脚本执行同一套 Tailnet TLS 用例，在本机回环使用 JDK 生成的临时证书。[原生测试入口](../../apps/mobile/modules/dsh-mobile-native/README.md#验证入口)

真实平台发 key、撤销、Wi-Fi/蜂窝切换、锁屏、进程恢复及目标设备上的其他 VPN 组合需要单独验收。[现状表](../shared/feature-matrix.md)

- [交付物](../../apps/mobile/src/ui/codex/DeliverablePreview.tsx)与离线查看器：见下文。
- 宿主机开发服务预览（`dev-preview/v1`）：仅在独占模式且 Bridge 声明能力时于会话详情开放「本地网页预览」（[DevPreviewSheet](../../apps/mobile/src/ui/codex/DevPreviewSheet.tsx) / [DevPreviewModal](../../apps/mobile/src/ui/codex/DevPreviewModal.tsx)）。因 Android `WebView` 不走内嵌 Tailnet SOCKS5 且不认自签名 SPKI，原生 [DevPreviewLocalProxy.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DevPreviewLocalProxy.kt) 为每次预览绑定一次性 `127.0.0.1:<ephemeralPort>` 本地转发桥（经单次 Bootstrap Nonce 换 `HttpOnly` Cookie，并复用 `PinnedClientCache` + `TailnetSocketFactory` 加密转发 HTTP 与 HMR WebSocket）；[withLoopbackCleartext.js](../../apps/mobile/plugins/withLoopbackCleartext.js) 仅对 `127.0.0.1` 放行回环明文以兼容 Release APK；一键「截屏发给 Agent」通过 [DevPreviewScreenshot.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DevPreviewScreenshot.kt)（API 26+ 优先 `PixelCopy`，回退 `WebView.draw`）写入 `Paths.cache` 并复用 `createScreenshotAttachment` 归一化加入当前草稿附件区，由用户补充说明后手动发送。

## 交付物与离线查看器

会话详情的 Markdown 导出渲染当前已加载的用户和助手消息，复用离线查看器预览。点击「保存 .md」会通过 App 保存助手打开 Android 目录选择器。选择位置后，App 重新核对当前会话再写入 Markdown。[App 保存助手](../../apps/mobile/src/preview/save-to-phone.ts)[会话页面](../../apps/mobile/src/screens/PlatformChatScreen.tsx)

当前托管面板以会话声明坐标读取可用交付物，按版本校验读取窗口。Markdown、HTML、代码、普通文本、图片和表格读取原文件后交给离线查看器；PDF 直接渲染，Word/PPT 仍走可选 `file/preview`。HTML 和 Markdown 的关联资源只在协商到 `file/resource` 后分片读取，失败或缺少该能力时正文仍可显示。视频、压缩包和其余二进制文件不进入查看器。完整下载暂存内存，经用户选择 Android 目录后写出副本。数据随会话或连接切换和撤销清理，已写出的副本由用户选择的目录管理。

[查看器源码](../../apps/mobile/src/preview/viewer)由[构建脚本](../../apps/mobile/tools/build-preview.mjs)打包 Markdown、DOMPurify、Prism、表格与 PDF Worker，以及字体、CMap 和解码数据。托管面板用离线 WebView 显示查看器已支持的模式。资源发现阶段只接收一次资源清单；拿到资源或确认失败后重新挂载文档，并移除原生消息桥。修改查看器源码或依赖后执行下列命令，生成的 [viewer.generated.ts](../../apps/mobile/src/preview/viewer/viewer.generated.ts)随源码交付。

```powershell
pnpm --filter @dsh-mobile/mobile build:preview
pnpm --filter @dsh-mobile/mobile test:preview:browser
pnpm --filter @dsh-mobile/mobile export:android
```

浏览器检查需要本机 Chrome，可通过 `CHROME_PATH` 指定。Android WebView 相容性、长文件内存、缩放和 Office 转换需按实际 APK、设备及宿主服务验证。

## 版本、签名与在线更新

App 版本源为包版本、Expo 版本及 `APP_VERSION_FALLBACK`。每次发布新 APK 递增 Android `versionCode`，更新后重新 prebuild。用[版本工具](../releases.md)预览和写入，APK 元数据与安装签名以实际产物为准。

1. 更新版本与 [CHANGELOG](../../apps/mobile/CHANGELOG.md)，依[签名配置示例](../../apps/mobile/keystore.properties.example)准备仓库外的发布签名。
2. 构建 Release APK，核对 `versionName`、`versionCode` 和 APK 签名。
3. 使用[离线发布工具](../../tools/release/publish.mjs)为实际 APK 生成签名清单与发布目录。APK 安装签名和清单签名各有独立信任边界。
4. 在 Gateway `/console/releases` 上传原 APK 与签名清单，校验后发布并记录操作 ID。通过实际更新地址复核 APK 与清单，再用真机验证查询、下载校验与覆盖安装。[网关运维](../gateway/operations.md)

[原生更新接线](../../apps/mobile/src/native/index.ts)使用构建时的平台 HTTPS origin 获取 Gateway 已发布的签名清单和 APK。网络层核对系统 CA 与主机名，拒绝重定向。App 检查清单签名、有效期、构建号和 APK 字节。源码与当前更新产物的版本关系见[模块说明](../../apps/mobile/README.md)。

## 本地诊断

[诊断契约](../../apps/mobile/src/contracts/diagnostics.ts)与[运行时](../../apps/mobile/src/diagnostics/runtime.ts)使用固定枚举和标量白名单，事件环最多 200 条、JSON 最多 128 KiB。各来源独立超时，挂起来源只保留一个在途读取。[接线适配器](../../apps/mobile/src/native/diagnostics-integration.ts)投影版本与构建号、系统开关、原生网络读数、设备控制计数和生命周期事件。原生网络回调只记录实际布尔值，未知省略。

[原生导出](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DiagnosticExporter.kt)复核 schema 2，重新编码后直接写入 Android `ACTION_CREATE_DOCUMENT` 返回的 URI。缺少可选导出方法时仍可查看诊断摘要。

## Bot 角色资源

豆包少女、故障机器人和花生企鹅的头部原画保存在[角色资源目录](../../apps/mobile/assets/bot-avatars)。在 macOS 上运行 `node tools/brand-assets/build-bot-portraits.mjs` 可依据这三张原画重新生成 256 × 256 透明表情与配件图层。脚本使用系统 `sips`，通过角色各自的坐标对齐脸部、头饰和领口。

奶龙、Gemini、Grok 和呆猫使用定稿的 256 × 256 PNG，底图、表情与配件分别放在[角色资源目录](../../apps/mobile/assets/bot-avatars)、[表情目录](../../apps/mobile/assets/bot-avatar-expressions)与[配件目录](../../apps/mobile/assets/bot-avatar-accessories)。[头像组件](../../apps/mobile/src/ui/brand/AvatarPortrait.tsx)按同一坐标叠画底图、局部表情和配件，并对整组应用动作。替换素材时保留各层的透明留白和对齐关系。修改预设取值时同步检查[共用头像契约](../../packages/mobile-protocol/src/bot-contracts.ts)和[升级兼容](../shared/compatibility.md#宿主能力与可选扩展)。

## 验证范围

[通用动效](../../apps/mobile/src/ui/codex/Motion.tsx)共用时长和触觉偏好。修改原生反馈后重建 Android 工程。Android 11 起，[键盘跟随](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/KeyboardMotion.kt)根据窗口内视口底边的实际位移补间，保留 `adjustResize` 与剩余遮挡测量。Android 14 起，[预测返回](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusInteraction.kt)在非首页跟随手势，取消时复位，提交交给原有返回处理。低版本继续使用常规返回和视口测量。

设备回归需覆盖横竖屏、连续开合输入法、上翻时收到流式消息、拖动面板与嵌套滚动、预测返回取消与提交、切换账号后菜单关闭、TalkBack、减少动画和系统触觉禁用。转轮与面板边界见[交互测试](../../apps/mobile/test/ui.interaction.test.mjs)。

`pnpm test:app` 覆盖平台接线、业务投影、聊天、设置、诊断和更新。[原生 JVM 测试](../../apps/mobile/modules/dsh-mobile-native/scripts/test-control.ps1)覆盖手机控制的原生逻辑，需要 JDK 与 Gradle 已缓存的 Kotlin 编译器。设备控制与任务续接的验证边界见[手机控制](device-control.md)。记录验证时注明源码基线、命令、构建及 APK、宿主和设备版本，分别列出本地检查和现场结果。
