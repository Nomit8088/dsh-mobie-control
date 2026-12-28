# Android 原生模块 `DshMobileNative`

本地 Expo Module 负责设备钥、平台 HTTPS、Tailnet 节点与固定 SPKI 的业务 WSS，以及 Android 设备权限、通知、语音和 APK 安装。Expo prebuild 从本目录的 [expo-module.config.json](expo-module.config.json) 发现模块，注册类为 `dev.dshmobile.nativemod.DshMobileNativeModule`。需要包含本地模块的 development build 或 Release APK。

[App 开发指南](../../../../docs/app/development.md)维护 Android 构建、应用内 Tailnet 和当前验收入口。[原生 API 类型](index.ts)、[JS 适配](../../src/native/index.ts)和 [Gradle 配置](android/build.gradle)维护具体签名、依赖和版本。原生更改后重建并安装 APK，使用 `expo-modules-autolinking resolve -p android` 检查注册。

## 个人入口与托管切换

开发中的个人接入使用[只读探测和活动环境](../../src/access/startup.ts)、[独立身份及套接字](../../src/personal/socket.ts)与[本次连接提醒](../../src/personal/alerts.ts)。`onPersonalSocketEvent` 同时检查套接字号与连接代次。首次扫码前不创建目标密钥，恢复时使用原密钥重新认证。局域网和本人选择的已有系统 VPN 使用独立连接，个人内嵌网络授权仍关闭。

`listPersonalBindings` 返回待核实的本机引用。读取某一项失败时保留引用，上层逐项核实，不能把失败解释为首次安装。只有 `getPersonalIdentity` 从本机已验证的加密记录读出 `revoked=true` 时才显示永久撤权。单独的关闭码或权限修改不会触发清除。具体边界见[个人设备与本机管理](../../../../docs/shared/security.md#个人设备与本机管理)。

个人工作台保存文件使用[临时目录选择器](android/src/main/java/dev/dshmobile/nativemod/PersonalExportPicker.kt)。`pickPersonalExportDirectory` 在前台解锁状态打开系统选择页，返回前复核原工作台连接。取消、过期、错误请求号和失效连接不得交付目录。此入口不取得持久授权，不登记手机控制资源。JS 侧[分片保存](../../src/personal/sensitive/files.ts)在选择返回后重新核对会话、文件和版本。旧 APK 缺少此接口时不能保存。

## 控制面、Tailnet 与固定 SPKI

- `platformRequest` 使用系统网络、系统 CA 和主机名验证，禁止重定向；平台 origin、凭据用途和 boot/连接/任务代次按 [公网平台契约](../../../../docs/shared/platform.md)校验。取消或代次变化时中止旧请求，在响应返回前复核绑定。
- `tailnetStartWithAuthKey` 接收平台代发的一次性凭据，启动 App 内用户态节点。节点状态使用应用私有目录。同进程传输按节点代次隔离，停止连接保留已登记节点数据，按已确认的撤销流程清理本机节点状态。
- `openSocket`、`sendSocket`、`closeSocket` 按 `socketId` 管理固定 SPKI 的 WSS，覆盖工作台 `/mobile/v3` 与托管网络 Bot `/bot/v1`。`onSocketEvent` 报 `open`、`text`、`error`、`close`。只接收文本帧，关闭或队列失败向调用方报错。证书 SPKI 不符时在 TLS 层中止，业务数据不发出。业务身份另由 App 握手验证。
- `publicWssOpen` 通过系统 CA 和主机名校验连接公网 Bot 或平台事件流。它使用单独的 socket 集合，不能探测 Tailnet 对端。[Bot 选路](../../src/transport/bot-route.ts)仅在平台提供可选托管网络地址、WSS 尚未打开且超时或明确网络故障时回到原公网地址。证书、HTTP 升级、协议或授权失败均不切换地址。
- `request` 使用固定 SPKI 的业务 HTTPS。APK 清单和下载沿用配置的 Gateway 和平台 HTTPS 信任策略，另校验签名清单、文件长度和 SHA-256。见[信任模型](../../../../docs/shared/security.md)。

### 当前对端路径与切网

`tailnetProbePath(socketId)` 只接受已打开且仍属于当前节点的固定 SPKI 工作台或 Bot 连接。原生层从 socket 取目标，调用 [Go 路径探测](../cetus-tailnet-go/README.md#peer-path-measurement)，在网络工作线程等待结果并再次核对连接。JS 只接收 `path` 和毫秒往返时延 `latencyMs`。无法确认时原生返回 `null`，旧模块没有该方法时同样按未知处理。在线状态或选中 Tailnet 都不能证明已经直连。

前台业务会话通过授权后异步探测一次。`onDefaultNetworkChanged` 在默认网络更换时也会通知，即使更换前后均在线。事件不带网络标识，JS 通过 `getDefaultNetworkStatus()` 重读状态。[托管网络协调器](../../src/agent/platform-overlay.ts)在最后一次通知后至少等待 750 毫秒，并遵守每个对端五秒一次的限制。切网、离开前台、连接关闭或授权变化后会丢弃旧测量结果。诊断页可手动重测，显示的是发现包的回复路径与往返时延。

## 设备身份与平台存储

`ensureIdentity` 加载或生成 Ed25519 身份，`getIdentity` 只读，`deleteIdentity` 清除记录及原生 Keystore 条目。`signText` 原生签署调用方传入的 UTF-8 文本，`verifyText` 对畸形输入返回 false。公钥和签名使用无填充 base64url，`deviceId` 为 `d_` 加 raw 公钥 SHA-256 的前 32 位小写 hex。

模块优先尝试经签名自检的 Android Keystore Ed25519。否则使用软件 Ed25519，以不可导出的 Android Keystore AES-256-GCM key 包装 32 字节 seed，明文 seed 用完即清理，JS 仅拿公钥与签名。读取已有设备身份时核对元数据、密钥与公钥。缺失、损坏或无法核实时保留原记录并停止，禁止自动生成替代身份。

`platformSecureGet/Set/Delete/Keys` 用于平台私有存储。通知作用域和代次由 `platformNotifications*` 衔接。当前 App 设置和后台使用本进程认证过的平台绑定；旧通知和到期动作只按当前作用域处理。

## 后台连接、系统通知与控制提示

- `cancelEventNotification({ loginKey, targetKey, eventId })` 只清当前已验证登录下的匹配事件，覆盖单项、聚合标签、点击凭据、待交付事件和内存线索。返回值表示被取消的系统通知是否仍在展示。
- 旧进程通知不能授权操作。启动清理前，[审批点击收件箱](android/src/main/java/dev/dshmobile/nativemod/ApprovalTapInbox.kt)仅在内存保留受限定位坐标。点击匹配原凭据后再次核对设备、开机标识、期限和已验证登录，以新的一次性编号交付 `open-hint`。新版关闭时丢弃。启用时 App 用当前连接查原题和原卡，仍待处理、未撤销且实际可见后才清读。离线、跨设备重启、过期、权限变化或目标丢失时不恢复操作。
- `syncBackgroundState({ enabled, hostNames })` 启停独立 `specialUse` 前台服务，返回实际 `enabled/running`。服务只维持用户启用的既有连接运行时，不复用更新下载的 `dataSync` 服务，不注册开机启动，也不承诺进程回收后恢复。启用时持有有期限并续期的 partial wake lock；关闭、服务销毁、模块销毁均释放。
- React Native 暂停 Activity 后会暂停普通 JS timers。调用方必须在启动前注册 `AppRegistry.registerHeadlessTask("CetusBackgroundConnection", () => async () => new Promise(() => {}))`；原生按服务生命周期启动/结束同一 ReactContext 的 Headless task，仅维持现有心跳/重连定时器，不创建新的会话或扩大控制租约。
- `notificationPermission()` / `requestNotificationPermission()` 返回系统通知许可、`canAskAgain`、各 Android 通道实际状态、`backgroundRunning/backgroundRestricted/batteryOptimizationIgnored`。通知或对应通道关闭时 `showNotification` 拒绝，不将未显示写成成功。`openNotificationSettings/openBackgroundSettings` 只打开设置，由调用方返回后重读实际状态。
- `showNotification({ id, title, body, hostId, bindingId, kind, sessionId?, pendingId?, expiresAt?, revision?, actions? })` 使用结果、交互、连接和控制四类通道。`control` 允许来源 ID 同时为空表示本地助手，其余远端消息必须有双身份。最多三个快捷操作；带操作必须有 1–128 字符 revision。通知内容默认私密锁屏展示。
- 内容点击使用直接 launcher Activity PendingIntent，不走 receiver 启动 Activity 的 trampoline。快捷操作使用未导出的 receiver、不可变 PendingIntent、随机 256-bit 一次性凭据；身份、目的地和 revision 从私有记录读取，拒绝过期、身份变更、伪造及重复选择。更新/取消通知使旧凭据失效。锁屏不执行审批/回答/授权快捷操作，需解锁后再处理。
- `onNotificationAction` 是唤醒信号，`drainNotificationActions()` 读取 AtomicFile 保存的未确认收件箱，不删除；调用方串行去重、核对当前绑定/请求/revision，受理或明确失效后调用 `ackNotificationActions(eventIds)`。普通内容 `actionId=open`；原生控制停止 `kind=control-stopped` 附 taskId/sourceId；服务异常停止 `kind=background-stopped`，主动关闭不生成此事件。
- 原生屏幕操作在实际观察/动作前显示自己的 accessibility overlay 和持续通知。提示不获取或延长任何资源授权/UI lease；仅精确识别自己的提示窗，其他未知遮挡仍拒绝。图像坐标动作不能点击提示范围。“立即停止”先撤销原生上下文，再投递 JS 结算事件；结束、撤销、断线、租约过期时清理提示。没有可显示的提示时不开始操作。
- `scripts/test-control.ps1` 包含控制、权限及通知凭据/锁屏/revision 纯 JVM 回归。FGS 生命周期、Headless timers、通知冷热启动、overlay 截图/触控与 HyperOS 省电仍需真机验收。

## APK 后台下载与安装

- `requestUpdateManifest()` 向原生平台传输已配置的 Gateway 发出匿名请求。`downloadUpdateApk(fileUrl, expectedSha256, expectedSizeBytes)` 接收签名清单中的单段 APK 路径，由同一 Gateway 提供下载；ready 时返回 `path/sha256/sizeBytes`，failed 时拒绝 Promise。下载与完整文件校验由独立 `dataSync` foreground service 工作线程执行，不占 Expo 串行 native 队列。同一活动任务重复调用会等待同一结果，不同任务返回 `ERR_UPDATE_BUSY`。
- `getUpdateDownloadState(): Promise<NativeUpdateDownloadState | null>` 恢复当前 Gateway 的最新快照。`onUpdateDownloadEvent` 使用同一结构，包含 `origin/fileUrl/expectedSha256/expectedSizeBytes/status/receivedBytes/totalBytes/bytesPerSecond`，附带 `taskId/eventSequence/updatedAt/attempt`、ready 的 `path/sha256/sizeBytes`、失败的 `errorCode/message`，有效 APK 可附带 `versionName/versionCode`。普通进度每 350ms 发布一次，状态变化立即发布。
- Application singleton 保存状态/监听器；模块销毁只解绑其事件与待决 Promise，服务继续运行。snapshot 与最近 32 条事件用 `AtomicFile` 保存到 app `noBackupFilesDir`。JS 重建后读取 snapshot；OS 普通过程回收后 `START_STICKY` 或前台 `getState` 可恢复任务。用户 force-stop、Android 后台启动限制及 Android 15+ dataSync 时限仍受系统约束，失败后可从应用重试。
- 清单与 APK 复用平台的系统 CA、主机名校验和无重定向 HTTPS 策略，下载按实际 part 长度发 `Range: bytes=start-` 与 `Accept-Encoding: identity`。严格校验 206 的 Content-Range；200 重置文件；416 重置后有限重试。网络/408/429/5xx 最多 4 次尝试（1/2/4 秒等待），普通网络失败保留 part；TLS/协议/完整性错误不自动重试。完整 SHA-256+size 通过后才原子提升为 `cache/updates/<sha256>.apk`，完整性失败清理该 digest 文件。
- `installUpdateApk(path)` 只接受当前 Gateway 的已校验 digest 缓存，每次在独立线程重读整文件校验；只响应前台 JS 的显式安装操作。Android 8+ 未允许安装来源时打开系统设置并 reject `ERR_UPDATE_INSTALL_PERMISSION`，返回后由 JS 再次调用安装。下载完成不会自动打开 installer。
- `clearUpdateFiles()` 跳过正在下载/校验及安装校验中的 digest。缓存 ready 可再次安装；若升级后安装版本已变化且达到 APK versionCode，只清旧 snapshot，保留可复用 artifact。
- 服务通知包含下载进度，完成后点击回应用。Android 13+ 通知授权由 JS 适配层在用户操作时申请；拒绝通知不会阻止 FGS 下载，但通知栏不会显示完成提醒。权限、`dataSync` service 和 `updates/` FileProvider 路径随模块 manifest/resources 合并。

原生验证：`scripts/test-updater.ps1` 使用现有 Gradle 依赖缓存、JDK17 和 Android36 编译全部 Kotlin，运行独立 JVM 回归（输出到模块 `android/build/updater-jvm`）。常规 Android 检查：`:dsh-mobile-native:compileDebugKotlin :app:processDebugMainManifest`。JVM 回归覆盖续传/断流、200/206/416、错误 Range/长度、有限重试、Gateway origin 和 APK 路径校验、TLS 错误不重试及缓存篡改；屏幕关闭/进程回收/实际 installer 与 OEM 行为仍需设备验收。

## 验证入口

- Windows 上可在[隔离原生验证](../../../../tools/android-env/personal-debug/README.md#在-windows-单独核验原生模块)中显式指定本次 AAR，编译 Kotlin 并运行个人身份、授权切换、通知及原有传输策略测试。不会覆盖此模块的构建目录。
- 更新 Go 接口后，先从仓库根目录运行 `pwsh -File tools/android-env/build-tailnet.ps1` 重新生成 AAR，再编译原生模块。
- 在生成的 Android 工程执行 `:dsh-mobile-native:testDebugUnitTest` 运行 Tailnet TLS 回归。测试使用 JDK `keytool` 生成临时证书，在本机回环验证 OkHttp HTTPS/WSS 的固定 SPKI、SOCKS 认证、工作台与 Bot 探测目标隔离及取消行为。Windows 离线入口 [test-tailnet-tls.ps1](scripts/test-tailnet-tls.ps1) 使用缓存的依赖运行同一套用例。默认网络更换通知由 [test-control.ps1](scripts/test-control.ps1) 覆盖。
- [平台 HTTPS、存储及入网回归](scripts/test-platform.ps1)、[平台通知作用域](scripts/test-platform-notification.ps1)、[手机控制与通知](scripts/test-control.ps1)、[语音权限与会话](scripts/test-speech.ps1)和 [APK 更新](scripts/test-updater.ps1)分别运行独立 JVM 回归。
- 在生成的 Android 工程执行 `:dsh-mobile-native:compileDebugKotlin :app:processDebugMainManifest`。设备验收覆盖公网 CA/SNI、内嵌节点、锁屏/切网、错误 pin、录音、无障碍及系统安装器。
