# dsh-mobile-native（Android 本地 Expo Module）

当前原生模块（起源于 P2）：为 DSH Mobile 提供 **pinned TLS/WSS 传输** 与 **私钥不出安全存储的 Ed25519 设备身份**。

依据文档：

- `docs/shared/protocol.md` §2.1（WSS + SPKI 固定，禁止明文降级）、§2.4（只收文本帧）、§2.5（心跳/超时上限由协议层执行）、§3.1（Ed25519 身份与 `deviceId` 派生）、§3.3（V2 签名上下文与握手）、§2（帧预算）；§14 仅为旧版本记录
- `docs/archive/design/security-v1-draft.md` §5.1（设备密钥存安全存储）、§11（签名在原生、禁 trust-all、pin 失败不降级）、§17（P1 安全状态与残余风险）
- `docs/archive/reports/p2-spikes.md` §2.4/§2.5（Android Keystore 不支持 Ed25519 的 AOSP 源码结论；软件 Ed25519 + Keystore AES-GCM 包装方案）

对应契约（只读）：`apps/mobile/src/contracts/transport.ts`、`apps/mobile/src/contracts/crypto.ts`。
JS 适配器：`apps/mobile/src/native/index.ts`（`createNativeTransport()` / `createNativeCrypto()`）。

---

## 1. 目录与自动链接

```
apps/mobile/modules/dsh-mobile-native/
├── package.json               # 本地模块标记（autolinking 扫描 modules/*/package.json）
├── expo-module.config.json    # platforms: ["android"] + modules: [dev.dshmobile.nativemod.DshMobileNativeModule]
├── index.ts                   # 原生 bridge 的 TS 类型（供 src/native 使用）
├── README.md
└── android/
    ├── build.gradle           # com.android.library + expo-module-gradle-plugin
    └── src/main/
        ├── AndroidManifest.xml            # INTERNET 权限（与 app 合并）
        └── java/dev/dshmobile/nativemod/
            ├── DshMobileNativeModule.kt   # Expo Module 定义（AsyncFunction/Events/OnDestroy）
            ├── PinnedTls.kt               # 每 pin 的 X509TrustManager + OkHttp client
            ├── PinnedTransport.kt         # pinned HTTPS 请求 + pinned WSS 事件
            ├── DeviceIdentityStore.kt     # 身份持久化、Keystore AES-GCM 包装、降级策略
            ├── SoftwareEd25519.kt         # BouncyCastle 轻量 API（RFC 8032）
            └── Base64Url.kt               # base64url/SHA-256 工具（protocol §14.1）
```

`expo-modules-autolinking` 会在 Gradle 配置阶段扫描 `<app>/modules`（Expo SDK 58 默认行为），**不需要**在 `app.json` 里加 plugin，也**不需要**修改 app 的 `package.json`。前提是：

- 构建的是 **development build / release APK**（`npx expo prebuild` + Gradle），不是 Expo Go；
- 目录下存在 `package.json` 与 `expo-module.config.json`（已具备）。

## 2. 构建要求与命令

- Expo SDK 58 / React Native 0.88；`compileSdk=36`、`minSdk=24`（由 expo-module-gradle-plugin 从 root extra 读取，未设置时默认 36/24）。
- JDK 17（本仓库 Windows 环境：`D:\dev\jdk-17`；Android SDK：`D:\dev\android-sdk`）。
- 网络可访问 Maven Central（Gradle 首次构建下载 OkHttp/BouncyCastle）。

```powershell
cd apps/mobile
$env:JAVA_HOME = 'D:\dev\jdk-17'
$env:ANDROID_HOME = 'D:\dev\android-sdk'
pnpm exec expo prebuild --platform android --no-install
cd android
.\gradlew.bat :app:assembleDebug -x lint
# APK: apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

验证本模块是否被 autolinking 发现（不需要 JDK，也可以单独跑）：

```powershell
cd apps/mobile
.\node_modules\.bin\expo-modules-autolinking.CMD resolve -p android
# 输出（Node util.inspect 文本）中应包含 packageName: 'dsh-mobile-native'、
# classifier: 'dev.dshmobile.nativemod.DshMobileNativeModule'
```

### 新增的 Gradle 依赖（只在本模块的 `android/build.gradle` 内）

| 依赖 | 版本 | 原因 |
|---|---|---|
| `com.squareup.okhttp3:okhttp` | 4.12.0 | pinned HTTPS + WebSocket；RN 0.88 catalog 为 4.9.2，Gradle 冲突解析只会保留一个版本（4.12 与 4.9 同主版本、二进制兼容）；若 Lead 希望与 RN 完全对齐可降为 4.9.2（本模块用到的 API 在 4.9.2 均存在） |
| `org.bouncycastle:bcprov-jdk15to18` | 1.78.1 | 软件 Ed25519（Android 平台无可用 Keystore Ed25519）；jdk15to18 为单 release jar，D8 兼容性优于 jdk18on |

BouncyCastle 会增大 debug APK（~8 MB 未压缩依赖；release R8 会裁剪未用类，需补 keep 规则验证）。
`docs/archive/reports/p2-spikes.md` §2.5 建议更小的 `net.i2p.crypto:eddsa:0.3.0`（~100 KB）；P2 按 Lead 裁决沿用 BouncyCastle（已用
RFC 8032 向量验证），若后续需要减包可在 P3 替换并重新跑同一组向量。

不会注册 JCA Provider，不与 Android 内置的 `com.android.org.bouncycastle` 冲突；不使用 `androidx.security` 依赖。

## 3. 原生 API（JS bridge）

`requireNativeModule("DshMobileNative")`，经 `apps/mobile/src/native/index.ts` 包装为契约实现。

| 方法 | 返回 | 说明 |
|---|---|---|
| `request(url, expectedSpkiB64, method, headers, body)` | `{ status, text, tls: { protocol, cipher, peerSpkiB64 } }` | 仅 `https://`；TLS 对端 SPKI 必须等于 pin；GET/POST |
| `openSocket(url, expectedSpkiB64, socketId)` | `null` | 仅 `wss://`；`socketId` 由 JS 生成，事件通过 `onSocketEvent` 回传 |
| `sendSocket(socketId, text)` | `null` | 文本帧；队列满/已关闭时 reject（不静默丢帧，protocol §2.5） |
| `closeSocket(socketId, code, reason)` | `null` | 幂等；保留码 1005/1006/1015 或非法值改用 cancel |
| `ensureIdentity()` | `{ deviceId, publicKeyB64url, storageMode }` | 首次调用生成身份，幂等 |
| `getIdentity()` | 同上或 `null` | 不生成 |
| `deleteIdentity()` | `null` | 删除身份与 Keystore 条目（forget/reinstall 流程） |
| `signText(context)` | `string`（base64url 64B 签名） | 原生签名，JS 拿不到私钥 |
| `verifyText(publicKeyB64url, context, signatureB64url)` | `boolean` | 畸形输入返回 false，不抛错 |
| `randomBytes(length)` | `string`（base64url） | `SecureRandom`；JS 适配器解码为 `Uint8Array` |

事件 `onSocketEvent`：

```jsonc
{ "socketId": 1, "event": "open" }
{ "socketId": 1, "event": "text", "text": "{\"t\":\"challenge\",...}" }
{ "socketId": 1, "event": "error", "errorCode": "ERR_TLS_PIN_MISMATCH", "message": "...", "expectedSpkiB64": "...", "actualSpkiB64": "..." }
{ "socketId": 1, "event": "close", "code": 1006, "reason": "connection-failed" }
```

语义：

- 每个 socket 一定以一次 `close` 结束；`error` 后必跟 `close(1006)`（浏览器 WebSocket 语义）。原生在 close/failure 时移除 socket 句柄，不泄漏。
- `errorCode` 取值：`ERR_TLS_PIN_MISMATCH`、`ERR_TRANSPORT`、`ERR_UNEXPECTED_BINARY_FRAME`、`ERR_SOCKET_SEND_FAILED`、`ERR_SOCKET_UNKNOWN`、`ERR_INVALID_ARGUMENT`、`ERR_URL_NOT_SECURE`、`ERR_IDENTITY_NOT_INITIALIZED`、`ERR_IDENTITY_STORAGE`、`ERR_NATIVE`。
- Promise 拒绝的 JS `Error` 上带 `code` 字段；`ERR_TLS_PIN_MISMATCH` 的 `message` 是实际观测到的 SPKI pin（供适配器构造 `TlsPinMismatchError(expected, actual)`）。

## 后台连接、系统通知与控制提示

- `syncBackgroundState({ enabled, hostNames })` 启停独立 `specialUse` 前台服务，返回实际 `enabled/running`。服务只维持用户启用的既有连接运行时，不复用更新下载的 `dataSync` 服务，不注册开机启动，也不承诺进程回收后恢复。启用时持有有期限并续期的 partial wake lock；关闭、服务销毁、模块销毁均释放。
- React Native 暂停 Activity 后会暂停普通 JS timers。调用方必须在启动前注册 `AppRegistry.registerHeadlessTask("CetusBackgroundConnection", () => async () => new Promise(() => {}))`；原生按服务生命周期启动/结束同一 ReactContext 的 Headless task，仅维持现有心跳/重连定时器，不创建新的会话或扩大控制租约。
- `notificationPermission()` / `requestNotificationPermission()` 返回系统通知许可、`canAskAgain`、各 Android 通道实际状态、`backgroundRunning/backgroundRestricted/batteryOptimizationIgnored`。通知或对应通道关闭时 `showNotification` 拒绝，不将未显示写成成功。`openNotificationSettings/openBackgroundSettings` 只打开设置，由调用方返回后重读实际状态。
- `showNotification({ id, title, body, hostId, bindingId, kind, sessionId?, pendingId?, expiresAt?, revision?, actions? })` 使用结果、交互、连接和控制四类通道。`control` 允许来源 ID 同时为空表示本地助手，其余远端消息必须有双身份。最多三个快捷操作；带操作必须有 1–128 字符 revision。通知内容默认私密锁屏展示。
- 内容点击使用直接 launcher Activity PendingIntent，不走 receiver 启动 Activity 的 trampoline。快捷操作使用未导出的 receiver、不可变 PendingIntent、随机 256-bit 一次性凭据；身份、目的地和 revision 从私有记录读取，拒绝过期、身份变更、伪造及重复选择。更新/取消通知使旧凭据失效。锁屏不执行审批/回答/授权快捷操作，需解锁后再处理。
- `onNotificationAction` 是唤醒信号，`drainNotificationActions()` 读取 AtomicFile 保存的未确认收件箱，不删除；调用方串行去重、核对当前绑定/请求/revision，受理或明确失效后调用 `ackNotificationActions(eventIds)`。普通内容 `actionId=open`；原生控制停止 `kind=control-stopped` 附 taskId/sourceId；服务异常停止 `kind=background-stopped`，主动关闭不生成此事件。
- 原生屏幕操作在实际观察/动作前显示自己的 accessibility overlay 和持续通知。提示不获取或延长任何资源授权/UI lease；仅精确识别自己的提示窗，其他未知遮挡仍拒绝。图像坐标动作不能点击提示范围。“立即停止”先撤销原生上下文，再投递 JS 结算事件；结束、撤销、断线、租约过期时清理提示。没有可显示的提示时不开始操作。
- `scripts/test-control.ps1` 包含控制、权限及通知凭据/锁屏/revision 纯 JVM 回归。FGS 生命周期、Headless timers、通知冷热启动、overlay 截图/触控与 HyperOS 省电仍需真机验收。

## APK 后台下载与安装

- `downloadUpdateApk(url, expectedSpkiB64, expectedSha256, expectedSizeBytes, fileName)` 保留原参数与 Promise 语义：ready 后 resolve（包含 `path/sha256/sizeBytes`），failed reject；下载与完整文件校验由独立 `dataSync` foreground service 工作线程执行，不占 Expo 串行 native 队列。同一活动任务重复调用会等待同一结果，不同任务返回 `ERR_UPDATE_BUSY`。
- `getUpdateDownloadState(): Promise<NativeUpdateDownloadState | null>` 恢复最新 snapshot；`onUpdateDownloadEvent` 的 payload 就是同一 snapshot：`url/expectedSpkiB64/expectedSha256/expectedSizeBytes/fileName/status/receivedBytes/totalBytes/bytesPerSecond`，附带 `taskId/eventSequence/updatedAt/attempt`、ready 的 `path/sha256/sizeBytes`、失败的 `errorCode/message`，有效 APK 可附带 `versionName/versionCode`。普通进度每 350ms 发布一次，状态变化立即发布。
- Application singleton 保存状态/监听器；模块销毁只解绑其事件与待决 Promise，服务继续运行。snapshot 与最近 32 条事件用 `AtomicFile` 保存到 app `noBackupFilesDir`。JS 重建后读取 snapshot；OS 普通过程回收后 `START_STICKY` 或前台 `getState` 可恢复任务。用户 force-stop、Android 后台启动限制及 Android 15+ dataSync 时限仍受系统约束，失败后可从应用重试。
- 每个任务使用独立 pinned TLS client（与普通请求相同的 `PinnedClient` 信任规则，禁止重定向/明文回退），按实际 part 长度发 `Range: bytes=start-` 与 `Accept-Encoding: identity`。严格校验 206 的 Content-Range；200 重置文件；416 重置后有限重试。网络/408/429/5xx 最多 4 次尝试（1/2/4 秒等待），普通网络失败保留 part；pin/协议/完整性错误不自动重试。完整 SHA-256+size 通过后才原子提升为 `cache/updates/<sha256>.apk`，完整性失败清理该 digest 文件。
- `installUpdateApk(path)` 只接受有保存 manifest 元数据的 digest 缓存，每次在独立线程重读整文件校验；只响应前台 JS 的显式安装操作。Android 8+ 未允许安装来源时打开系统设置并 reject `ERR_UPDATE_INSTALL_PERMISSION`，返回后由 JS 再次调用安装。下载完成不会自动打开 installer。
- `clearUpdateFiles()` 跳过正在下载/校验及安装校验中的 digest。缓存 ready 可再次安装；若升级后安装版本已变化且达到 APK versionCode，只清旧 snapshot，保留可复用 artifact。
- 服务通知包含下载进度，完成后点击回应用。Android 13+ 通知授权由 JS 适配层在用户操作时申请；拒绝通知不会阻止 FGS 下载，但通知栏不会显示完成提醒。权限、`dataSync` service 和 `updates/` FileProvider 路径随模块 manifest/resources 合并。

原生验证：`scripts/test-updater.ps1` 使用现有 Gradle 依赖缓存、JDK17 和 Android36 编译全部 Kotlin，运行零额外依赖的 15 项 JVM 回归（输出到模块 `android/build/updater-jvm`）。常规 Android 检查：`:dsh-mobile-native:compileDebugKotlin :app:processDebugMainManifest`。JVM 回归覆盖续传/断流、200/206/416、错误 Range/长度、有限重试、pin 错误不重试及缓存篡改；屏幕关闭/进程回收/实际 installer 与 OEM 行为仍需设备验收。

## 4. TLS pin 设计（protocol §2.1 / §3.3.1）

- 每个 pin 一个 `OkHttpClient`：`PinnedTrustManager(expectedPin)` 在 `checkServerTrusted` 中计算
  `base64url(sha256(peerCert.publicKey.encoded))` 并与 pin 做常量时间比较，不相等抛
  `TlsPinMismatchException`（`SSLPeerUnverifiedException` 子类），TLS 握手即中止 —— HTTP 不会发出请求体，
  WSS 不会完成 upgrade，因此不会发送任何设备身份帧。
- **没有全局 trust-all**：信任库随 pin 而变，所以不存在"全局允许所有证书"的 OkHttpClient；`hostnameVerifier`
  返回 true 使用固定公钥身份模型（当前业务端点仍须通过 tailnet 地址校验，主机身份由 TLS pin + 主机 Ed25519 `hostPubKey`/`hostProof`
  双重固定，证书 SAN 不可信），注释中已写明，且证书公钥仍必须等于 pin。
- 只接受 `https://` / `wss://`；`http://`/`ws://` 直接 `ERR_URL_NOT_SECURE`（产品路径禁止明文）。
- 响应里回传实际观测到的 `tls.{protocol, cipher, peerSpkiB64}`，配对流程可据此核对 `tlsFp` 并持久化。
- TLS 版本下限由 OkHttp `MODERN_TLS`（TLS 1.2/1.3）保证。不校验证书有效期/主机名/SAN，也不做 AIA/OCSP：
  自签证书作为 SPKI 承载体；更新下载使用独立 HTTPS 更新源及 pin。

## 5. 设备身份设计（protocol §3.1/§3.3.4，security §5.1/§11）

### 5.1 优先：AndroidKeyStore Ed25519（best-effort）

`tryCreateKeystoreEd25519Identity()`（API 33+）尝试
`KeyPairGenerator.getInstance("Ed25519", "AndroidKeyStore")` + `KeyGenParameterSpec(PURPOSE_SIGN|PURPOSE_VERIFY,
DIGEST_NONE)`，并做一次签名自检后才采用。

**现实结论（源码已确认，运行时 ⏳）**：AOSP `KeyProperties` 的公开常量没有 `ED25519`（KeyMint algorithm 也只有
EC/RSA/AES/HMAC；`KeyMint EcCurve.CURVE_25519` 只用于 X25519 key agreement），`AndroidKeyStoreKeyFactorySpi` 也只处理
RSA/EC（见 `docs/archive/reports/p2-spikes.md` §2.4 的源码行号）。因此该分支在现有 Android 上预期抛异常，模块自动删除 alias 并降级。
即使某些 OEM 暴露了平台 `Signature.getInstance("Ed25519")`，也不能作为唯一实现（spike §2.4）；本模块的降级路径不依赖它。
若未来平台补上 Keystore Ed25519，代码路径无需改动即可升级为不可导出密钥。

### 5.2 降级：软件 Ed25519 + Keystore AES-256-GCM 包装（P2 实际路径）

1. `SecureRandom` 生成 32B Ed25519 seed；BouncyCastle 轻量 API 派生 raw 32B 公钥；
2. `AndroidKeyStore` 生成不可导出的 AES-256-GCM key（alias `dsh_mobile_device_seed_wrap_v1`，无用户认证、随机 IV；
   `setRandomizedEncryptionRequired(true)`），把 `iv‖ciphertext` 以 `v1:<base64url>` 存入 app-private
   `SharedPreferences("dsh_mobile_device_identity")`；
3. 只有 `sealedSeed` 落盘；明文 seed 仅在签名/解密瞬间存在 native 内存，用完立即 `fill(0)`；
4. 签名始终在 Kotlin 完成，JS 只拿到 base64url 签名与公钥。Keystore 私钥/包装 key 均不可导出。

关键派生与编码（protocol §3.1/§14.1）：

- `deviceId = "d_" + lowercaseHex(sha256(rawPublicKey))[0:32]`（`loadIdentity` 每次都复核该派生关系）；
- 公钥/签名/base64 均 base64url 无 padding；签名是 raw 64B；
- 签名内容 = 调用方传入的 UTF-8 文本（协议层按 §3.3.4 拼好 `DSHMOBILE-...-V1\n...` 后交给 `signText`）。

### 5.3 生命周期与失败语义

- `ensureIdentity`：有身份直接返回；`SharedPreferences` 元数据或 SharedPreferences+Keystore 自检失败（例如
  卸载重装/备份恢复导致 Keystore key 丢失）则清空身份并**重新生成新 `deviceId`** —— 语义上等于换机，必须重新配对
  （security §5.4），不会假装旧身份可用。
- `deleteIdentity`：清空 SharedPreferences + 删除 Ed25519/Wrap 两个 Keystore 条目。
- 卸载 APK 时 AndroidKeyStore 条目随应用销毁，重装后自检失败 → 新身份 → 重新配对（⏳ 需 emulator 实测）。
- 不把私钥/seed 写日志、崩溃报告、备份（`allowBackup` 由 app 配置决定；即使被备份，Keystore key 不可备份，
  恢复后自检失败按上面处理）。

## 6. 验证状态

| 项 | 状态 | 证据 |
|---|---|---|
| Ed25519 实现（BouncyCastle 1.78.1 轻量 API） | ✅ | JDK 17 + 同版本 jar 跑 RFC 8032 Test 1/2/3 全 PASS；`DSHMOBILE-AUTH-V1...` 上下文确定性签名/验签 PASS；base64url 公钥与 `deviceId` 派生与规范一致 |
| Kotlin 代码编译（6 个文件，Kotlin 2.2.21） | ✅ | 两路验证：a) 独立 kotlinc 编译（android.jar API36 + okhttp-4.12.0 + okio-jvm-3.6.0 + bcprov-1.78.1 + kotlin-stdlib 2.2.21）EXIT=0；b) 真实 Gradle `:dsh-mobile-native:compileDebugKotlin` 产出全部 class（含 25 个 AsyncFunction 内联类） |
| TypeScript 适配器类型检查（`src/native`、`modules/dsh-mobile-native/index.ts`） | ✅ | `tsc --noEmit` 无本模块错误 |
| autolinking 发现本地模块 | ✅ | `expo-modules-autolinking resolve -p android` 输出 `packageName: dsh-mobile-native`、`classifier: dev.dshmobile.nativemod.DshMobileNativeModule`；Gradle 构建日志中包含 `- dsh-mobile-native (0.1.0)` |
| Expo 运行时模块注册 | ✅ | Gradle 构建生成的 `expo/android/build/generated/expo/src/main/java/expo/modules/ExpoModulesPackageList.kt` 的 `modulesMap` 含 `dev.dshmobile.nativemod.DshMobileNativeModule::class.java to null`（`requireNativeModule("DshMobileNative")` 依赖此表） |
| Gradle 配置 / Kotlin 编译 / dex 打包 / APK | ✅ | 真实 Gradle build（Lead）：`BUILD SUCCESSFUL in 3m39s`，194 tasks。产物 APK：`D:\m\apps\mobile\android\app\build\outputs\apk\debug\app-debug.apk`（短路径工作区，规避 Windows 260 字符路径限制；64.3 MB）。APK `classes14.dex` 中确认包含 `DshMobileNativeModule`、`dev/dshmobile/nativemod`、`Ed25519Signer`、`TLS SPKI pin mismatch`、`dsh_mobile_device_seed_wrap_v1` |
| emulator（AVD `dsh_p2`，API 36 x86_64）验收 | ✅ | Lead `tools/android-env/run-emulator-acceptance.ps1` 全模式通过（证据在 `.tmp/android-env/acceptance-*/`）：basic `pass=11 fail=0`；reconnect `pass=14 fail=0`（R1 断线重连 + §6.6 恢复）；revoke `pass=7 fail=0 skip=1`（bye 4001 / phase revoked）；dual-host `pass=16 fail=0`；**pin-negative `ok=true, pinRejected=true, claimReachedBridge=false, bindingCount=0`**（TLS pin 错误 → 客户端 `TLS 证书指纹不匹配`，bridge 未收到 claim、未创建 binding，即未发送设备身份帧）。每轮均含 `pair.claim PASS` / `handshake.hello_ok PASS ... tls-pinned` / `tls.pin PASS` |

> Java 包名是 `dev.dshmobile.nativemod`（`native` 是 Java 关键字，不能用作包名段）；对 JS 暴露的模块名仍是
> `DshMobileNative`，`requireNativeModule("DshMobileNative")` 不变。

## 7. 已知限制 / 未验证项（⏳）

1. **AndroidKeyStore Ed25519 实际不可用**（见 §5.1）；P2 的"私钥不出原生安全存储"依赖软件 seed + Keystore AES-GCM
   包装，属于 security.md §5.1 允许的 P1/P2 软件密钥方案，**不能宣传为硬件级/StrongBox**；root/内存取证仍是残余风险。
2. 未做 WebSocket 层的 TLS 会话复用/证书链/有效期校验（P1 设计只固定 SPKI）。
3. release 构建的 R8/ProGuard 未验证（当前只要求 debug 可编译；OkHttp 自带 consumer rules，BouncyCastle 轻量类若被
   shrink 需补 keep 规则）。
4. ~~未写 Android instrumentation 测试~~：未写独立 instrumentation 测试，但 pin 失败路径已由模拟器 pin-negative 模式实测
   （`pinRejected=true / claimReachedBridge=false / bindingCount=0`），证实 TLS 层中止且 bridge 未收到任何设备身份帧；Node
   tls-lab 提供同类对照证据。
5. `setForeground`/后台冻结后重连语义由协议客户端负责，本模块只保证 socket 生命周期与错误码。
6. `randomBytes` 走 base64url 字符串跨桥（不是 typed array），避免 Hermes/Expo 桥的 typed array 差异；JS 侧解码已验证。

## 8. 模拟器验证步骤与实测结果

> 2026-10-19 实测结果（Lead 的 `run-emulator-acceptance.ps1`）：basic / reconnect / revoke / dual-host / pin-negative
> 全部通过，证据见 `.tmp/android-env/acceptance-*/`（`result.json`、`selftest-rows.txt`、`logcat.txt`）。
> 其中 pin-negative：`pinRejected=true, claimReachedBridge=false, bindingCount=0` —— 证明 pin 错误时 TLS 层中止，
> bridge 未收到任何 claim/设备身份帧、未创建 binding。下表保留为可复现的手工验收步骤；卸载/重装后重新配对一项仍建议
> 在真机/模拟器上补测（`pm clear` 路径已被 pin-negative 使用：fresh identity + empty host list 工作正常）。

APK：仓库路径为 `apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk`（本机构建实际在短路径工作区
`D:\m` 产出以规避 Windows 260 字符路径限制；命令 `.\gradlew.bat :app:assembleDebug -x lint
-PreactNativeArchitectures=x86_64`）。

```powershell
adb devices                                   # 期望 emulator-5554
adb install -r apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk
# 协议层日志（AppClient/Connection 使用 logger，ReactNativeJS 前缀）
adb logcat -s ReactNativeJS:V *:S
# 只看本模块相关的 native 崩溃/异常
adb logcat -s AndroidRuntime:E ExpoModules:V ReactNativeJS:V
```

| # | 场景 | 步骤 | 期望 |
|---|---|---|---|
| 1 | 模块链接 | 启动 App（配对页打开即会 `createNativeCrypto()`） | 不出现 “DshMobileNative native module is not linked”；无 `NativeModuleNotFoundException` |
| 2 | 身份生成/持久化 | 首次进入配对页 → 杀进程 → 重开 | 同一 `deviceId`；`getNativeIdentityStorageMode()` 返回 `software-ed25519-keystore-wrapped`（Keystore Ed25519 预期不可用，见 §5.1） |
| 3 | 配对签名 + pin 正确 | 扫桌面 QR 配对 | bridge 收到 `pair/claim`，`claimProof` 验签通过；`response.tls.peerSpkiB64` 与 QR `fp` 一致；配对成功后 WS `hello` 验签通过 |
| 4 | pin 错误 | 用错误 `fp` 的 QR（或手填错 fp）配对 | 客户端报 `auth/tls-pin-mismatch`；**bridge 端计数：0 claim body、0 WS upgrade、0 帧**；App 不出现任何重试降级 |
| 5 | 明文 URL 拒绝 | 手填 `ws://` / `http://` 目标 | 客户端本地报 `ERR_URL_NOT_SECURE`，不发网络请求 |
| 6 | 卸载清除 | `adb uninstall dev.dshmobile.app` → 重装 → 绑定列表/身份 | 旧绑定失效（需重新配对）；新 `deviceId` 与旧不同（Keystore key 随卸载销毁，自检失败后重建） |
| 7 | 心跳/关闭 | 前台保持连接 > 25s，然后退出会话/切后台 | 无 `SocketException`/泄漏；重连按协议 §6.6；`onSocketEvent` 的 close 每 socket 恰好一次 |

排障要点：

- pin 失败但 bridge 有 upgrade 计数 ⇒ 说明请求绕过了本模块（例如 RN 全局 fetch/WebSocket）；必须修代码路径，不能降级。
- `ERR_IDENTITY_STORAGE` ⇒ Keystore/SharedPreferences 自检失败（卸载重装/备份恢复）；预期行为是重新配对，不是崩溃。
- `ERR_TLS_PIN_MISMATCH` 的 message 是实际 SPKI pin，可与 `openssl x509 -pubkey` 的结果对拍。
