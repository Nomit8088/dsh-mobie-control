# P2 技术 spike 报告：pinned TLS/WSS、Hermes Ed25519、凭据存储、Expo SDK 58 构建

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 状态：**spike 完成 + 2026-10-19 模拟器设备验收回填**。证据脚本在 [tools/mobile-spikes/](../../../tools/mobile-spikes/README.md)，
> 机器可读输出在 `tools/mobile-spikes/out/*.json`；设备验收证据在本机 `.tmp/android-env/acceptance-*/`（git-ignored，不进仓库）。
> 本文只回答「P2 怎么做、依据是什么、还有什么没验证」；协议线格式不变，仍以
> [protocol.md](../../shared/protocol.md) 与 [security.md](../design/security-v1-draft.md) 为准。与本文冲突的旧表述以本文的
> 「建议改文档」清单（§5.3）交 Lead 裁决。

| 项 | 值 |
|---|---|
| 日期 | 2026-10-18（spike） / **2026-10-19（模拟器验收回填）** |
| 仓库/分支 | `dsh-mobile`（P1 验收后、P2 实现中） |
| 环境 | Windows + PowerShell，Node **v24.18.0**，pnpm workspace；spike 时本机无 Android SDK/JDK（仅 Node 证据），**验收阶段**已用 JDK 17 + Android SDK（AVD `dsh_p2` **API 36 x86_64**）+ 真实 bridge + 真实 APK `dev.dshmobile.app` 完成设备侧验证 |
| 证据 | `tools/mobile-spikes/{tls,static,hermes}/**` + `out/*.json`（Node/静态/CLI）；`.tmp/android-env/acceptance-*/{result.json,logcat.txt,acceptance.log}`（模拟器，git-ignored）；Hermes 引擎为官方 `facebook/hermes` Windows CLI，RN 0.88 的 `hermesc` 取自 `hermes-compiler@260318099.0.4` |
| 状态标记 | ✅已运行验证 / ✅设备实测 / ✅源码确认 / ⏳待验证 / 【建议】 |

## 0. 结论摘要（TL;DR）

| # | 问题 | 结论 | 状态 | 证据 |
|---|---|---|---|---|
| A | 手机端如何做 LAN 自签证书 + SPKI pin 的 HTTPS/WSS？ | **Expo dev build + 自研 local Expo Module（Kotlin/OkHttp）**，自带 `X509TrustManager`（校验 leaf SPKI SHA-256）与**独立 OkHttpClient**；**不用** RN 的全局 fetch/WebSocket，**不用** react-native-ssl-pinning。pin 失败 = TLS 握手抛错，客户端不会写出任何 HTTP 请求/WS upgrade/设备身份帧。 | ✅ Node 参考 9/9 + **✅ 模拟器设备实测**（正向 5 个 bridge 进程；负向 `fp` 翻转 → TLS 层中止、bridge 零 claim/零 binding） | §1、`out/pin-lab-report.json`、`.tmp/android-env/acceptance-*/` |
| B | Hermes 无 WebCrypto，Ed25519 怎么办？ | JS 侧只用 **@noble/ed25519 v3 同步 API + @noble/hashes SHA-512/SHA-256**（纯 JS）做**验签**与派生；**设备签名在原生模块内完成**（BouncyCastle 1.78.1），私钥永不过 JS bridge。 | ✅ 真实 Hermes CLI 跑通 RFC 8032/§3.3.4 + Node/OpenSSL 逐字节互验；RN 0.88 `hermesc` 编译通过；**✅ 模拟器 APK 内 Hermes v1 实际运行 selftest/reducer** | §2、`out/hermes-ed25519-report.json`、`.tmp/android-env/acceptance-*/` |
| C | Android Keystore 能装 Ed25519 私钥吗？ | **不能，任何 API 级别都不行**（含 API 33/36）。AOSP `KeyProperties.KeyAlgorithmEnum` 只有 RSA/EC/XDH/AES/HMAC（Android 14/15/main 均如此），`AndroidKeyStoreKeyFactorySpi` 也只处理 RSA/EC。**降级方案（已实现）**：软件 Ed25519（BouncyCastle 1.78.1，native 内签名）用 **Keystore AES-256-GCM 包装 seed** 后落盘；私钥不出 App 私有存储/不暴露给 JS。 | ✅ AOSP 源码确认 + **✅ 设备实测**：best-effort 尝试后走 BC 软件签名 + Keystore 包装，跨冷启动身份复用；**❌ 非硬件级**（卸载清除仍 ⏳） | §2.4/§2.5、`.tmp/android-env/acceptance-*/` |
| D | expo-secure-store 能存什么？ | Android = `AndroidKeyStore` 的 AES-256-GCM 密钥加密后存 `SharedPreferences`；**卸载即删除**；备份需 config plugin 排除（`configureAndroidBackup`）；`requireAuthentication=true` 会要求每次操作都过用户认证且生物识别变更后失效。**只建议存绑定证书/主机列表等公开数据；设备私钥 seed 不放这里**。 | ✅ 文档 + 包源码；**✅ 设备实测**：多轮 `pm clear` 后重新生成身份、host 绑定持久化/读取正常；⏳ 卸载/重装保留语义与真机 | §3、`.tmp/android-env/acceptance-*/` |
| E | Expo SDK 58 Android 构建要求？ | JDK **17**、Gradle **9.4.1** wrapper、AGP **9.2.1**、Kotlin **2.2.0**、compileSdk **37**、targetSdk **36**、minSdk **24**、build-tools **37.0.0**、NDK **27.1.12297006**、Hermes v1、newArch。 | ✅ 本地 SDK 包内文件确认 + **✅ debug APK 已构建并在 API 36 模拟器运行**；⏳ release/R8 | §4、`.tmp/android-env/{build*.log,app-debug.apk}` |
| F | local Expo Module 放哪、怎么被链接？ | `apps/mobile/modules/<module>/`（`create-expo-module --local` 生成的 `expo-module.config.json` + `android/` + `src/` + `index.ts`）；autolinking **默认扫描 app 根的 `./modules`**，无需改 `settings.gradle`；必须重新 `expo prebuild` 生成 `android/`。 | ✅ 源码确认（expo-modules-autolinking）+ 官方文档 + ✅ 实际构建使用 | §4.3 |


**P2 采用方案一句话**：Expo prebuild（dev build）+ 一个 local Kotlin Expo Module `dsh-mobile-native`，
同时实现 `contracts/transport.ts` 的 `PinnedTransport`（OkHttp HTTPS + WSS，独立 client、自定义
`X509TrustManager`）和 `contracts/crypto.ts` 的 `DeviceCrypto`（Keystore AES-GCM 包装的软件
Ed25519，签名/密钥生成全在原生）；JS 侧用 pin + @noble 验签补齐校验，按 protocol §3.3.4 生成签名上下文文本后
交给原生签名。**不新增 npm 依赖**（@noble 已在 `apps/mobile/package.json`），原生只引入 OkHttp（与 RN 0.88
的 `okhttp:4.9.2` 对齐）和一个小型纯 Java Ed25519 实现（见 §2.5）。

### 0.1 给 Lead/native-dev 的三条最终口径（2026-10-19 设备验收后更新）

1. **Hermes/Ed25519 结论 = ✅（真实引擎 + 设备运行时均跑通）**：官方 facebook/hermes Windows CLI（自报 0.12.0/HBC 96）里，
   @noble/ed25519 同步 API + @noble/hashes SHA-512 完成了 RFC 8032 test1 的 sign/verify，并按 protocol §3.3.4 产出
   pair-claim/hello-auth 签名，与 Node/OpenSSL **逐字节一致**；hostProof/绑定证书验签通过、篡改失败。同一 bundle 由
   RN 0.88 的 `hermesc`（`hermes-compiler@260318099.0.4`）编译通过。**2026-10-19 设备验收进一步确认**：模拟器 APK
   （AVD `dsh_p2` API 36）内 **Hermes v1 实际运行 selftest/reducer**（basic/reconnect/dual-host 全 PASS），
   `pair.claim`/`hello_ok` 通过 ⇒ 设备端 JS 侧的 hostProof/绑定证书验签（@noble）与原生 BC 签名链路均成立。
2. **Android Keystore Ed25519 结论 = ❌ 不可用（任何 API level；含 API 33/36）**：AOSP `KeyProperties`/`KeyFactorySpi`
   没有 Ed25519（android14/android15/main 均查，见 §2.4）。**API 36 模拟器设备实测一致**：native best-effort 尝试后
   走 BouncyCastle 1.78.1 软件签名 + Keystore AES-256-GCM 包装 seed，`ensureIdentity/signText/verifyText` 全链路通过、
   身份跨进程复用、无异常暴露给用户；仍**非硬件级**（卸载/重装清除未在本轮验证 ⏳）。best-effort 仍需保持「探测失败即降级」，
   不得吞异常/留半初始化 alias；若某 ROM 真创建成功也必须保留降级路径（OEM 扩展不可依赖）。
3. **TLS pin 结论 = ✅ 选定方案 + 设备实测（正向/负向均通过）**：RN 0.88 源码确认 JS 无法配置 trust store（§1.2）；选定
   「Expo dev build + 自研 OkHttp Expo Module（自定义 `X509TrustManager` + 独立 client）」。**设备实测**：
   （a）正向：**5 个独立 bridge 进程**（不同 `hostBootId`/证书）下 pinned HTTPS `pair/claim` 与 pinned WSS 均成功，
   selftest `tls.pin PASS peer SPKI matched…`、`handshake.hello_ok PASS … tls-pinned`；
   （b）负向：把 pairing URI 的 `fp` 最后一位翻转后，App 在 **TLS 层中止**（`selftest.fatal FAIL TLS 证书指纹不匹配…`），
   bridge 侧 `bindingCount=0`、`claimReachedBridge=False`（claim 未到 bridge）。完整证据见 §1.5.1。


---

## 1. Spike A：pinned TLS/WSS

### 1.1 协议/安全要求（不变量）

来自 [protocol.md](../../shared/protocol.md) §2.1/§3.3.1/§14.4 与 [security.md](../design/security-v1-draft.md) §4.1/§17.1：

1. 产品路径强制 `wss://` + TLS 1.2+；**不提供**「忽略证书 / 降级明文」开关。
2. P1 固定的是**证书 leaf 的 SPKI SHA-256**（QR `fp`，base64url 无 padding），不是 CA 链。
3. **pin 校验失败必须中止连接，并且不得发送任何设备身份帧**（`hello`/`pair/claim` body 都不能出去）。
4. LAN 路径不依赖主机名校验（LAN IP 会变），身份由「TLS pin + host Ed25519 公钥/hostProof」双重固定。
5. relay（P3）路径的手机 TLS 对端是 Gateway：只走系统 CA/主机名校验，**不得**拿主机 `tlsFp` 去比 Gateway 证书。

### 1.2 事实：RN/Expo 的 JS 层无法配置 TLS trust store（✅源码确认）

`tools/mobile-spikes/static/check-rn-and-build-facts.mjs` 对已安装的 `react-native@0.88.0`/`expo@58.0.14`
逐处断言（PASS 18/18），关键证据：

| 事实 | 证据（安装包内文件:行） |
|---|---|
| JS `WebSocket` 只向原生传 `url/protocols/{headers, unstable_devToolsRequestId}`，**没有任何 TLS/trust/cert 选项** | `react-native/Libraries/WebSocket/WebSocket.js:148–153`；其构造参数类型见 `:103`（只有 `headers/origin`，其它键仅告警） |
| Android `WebSocketModule.connect` 用 **进程级** `OkHttpClientProvider.getOkHttpClient()`，只允许改 headers/cookie/origin | `ReactAndroid/.../modules/websocket/WebSocketModule.kt:108–119`（`getOkHttpClient().newBuilder()`）、`:101–167` |
| 存在 `WebSocketModule.setCustomClientBuilder(@JvmStatic)`，但它是 **Java 静态 API**，JS 无法调用；且会改**所有** RN WebSocket 行为 | `WebSocketModule.kt:448–460` |
| `fetch`/XHR 走 `NetworkingModule`，同样用 `OkHttpClientProvider.createClient(...)`（进程级默认 client），配置入口只有 native 静态 `setCustomClientBuilder` | `ReactAndroid/.../modules/network/NetworkingModule.kt:145/158/175`、`:1158–1169`；`OkHttpClientProvider.kt:20–67` |
| RN 0.88 自带 OkHttp **4.9.2**（`android` catalog），自定义模块应对齐，避免两个 OkHttp 版本共存 | `react-native/gradle/libs.versions.toml`（`okhttp = "4.9.2"`, `okio = "2.9.0"`） |

**结论**：要么在 native 层拥有自己的 OkHttpClient（推荐），要么改 RN 全局 client（不推荐）。JS 层
`fetch(url, {headers})`、`new WebSocket(url, protocols, {headers})` 都不可能把「信任某张自签证书/某个 SPKI」
传下去。`static` 报告中 `rnWebSocketJs.optionsOnlyHeaders`、`rnWebSocketAndroid.usesGlobalOkHttpClient`、
`rnFetchAndroid.customClientBuilderNativeOnly` 等断言即为此结论。

### 1.3 方案评估（✅选定 / ❌否决）

| 方案 | 能力 | 评价 | 结论 |
|---|---|---|---|
| **A. Expo prebuild + 自研 local Expo Module（OkHttp）** | HTTPS + WSS 都能用自定义 `X509TrustManager`/`SSLSocketFactory`；pin 在 TLS 层失败；可完全隔离 RN 全局 client | 依赖少（OkHttp 已随 RN 存在），行为可控、可测；需要写 Kotlin，且必须 dev build（Expo Go 不支持） | ✅ **选定** |
| B. `react-native-ssl-pinning@1.6.0` | JS 只有 `fetch/getCookies/removeCookieByName`，**无 WebSocket API**；Android 用 assets 里**静态 .cer**（`OkHttpUtils.initSSLPinning`）或静态 `CertificatePinner`；`disableAllSecurity` 选项存在 | 旧库：`android/build.gradle` 写死 **AGP 2.3.0、compileSdk 30、无 namespace**（AGP 8+/9.2 无法直接构建）、jcenter/JitPack 依赖、无新架构 codegen；**不能用于 WSS，也不能用 QR 动态 fp** | ❌ 否决 |
| C. native module 调 RN 的 `setCustomClientBuilder`/`OkHttpClientProvider.setOkHttpClientFactory` | 能给 RN 全局 client 注入自定义 trust | 仍要写 native；影响**全部** RN 网络请求（含未来任何第三方 SDK），无法按 host 隔离；Pin 只应作用于 bridge | ❌ 否决（全局副作用） |
| D. Android `network_security_config.xml` | 可声明 `<pin digest>` / 信任锚 | 静态构建期配置；`<pin>` 仍要求 CA 链校验，不能用于自签；不能从 QR 运行时取值，换主机 = 重新出包 | ❌ 否决 |
| E. `react-native-tcp-socket` / WebView / 第三方 WSS 库 | 自己搓 TLS/WSS | 需要自己实现 WS 握手/帧、没有现成 OkHttp 行为；维护成本/安全面远大于 A | ❌ 否决 |

### 1.4 安全契约（native-dev 必须逐条实现，可验收）

【协议定义】以下是与 platform 无关的硬要求，Android 实现须在模块内完成：

1. **Pin 先于一切应用字节**：TLS 握手期间由 `X509TrustManager` 校验 leaf 证书 `sha256(SPKI DER)`
   （常量时间比较）与 QR `fp`；不等 ⇒ `throw CertificateException`。等价于 Node 参考实现里
   `secureConnect` 后校验失败即 `socket.destroy()`：**握手失败 ⇒ OkHttp 不会发送 HTTP 请求行，也不会发 WS upgrade**。
2. **禁止全局 trust-all**：不调用 `OkHttpClientProvider.setOkHttpClientFactory`；不修改
   `network_security_config`；不提供「跳过证书」开关；JSON/配置里不得出现 `rejectUnauthorized:false`
   对应物（Android 上是 `TrustManager` 全接受 / `HostnameVerifier` 单独 true）。
3. **hostnameVerifier 的处理**：按 protocol §2.1，LAN 身份由 pin + hostPubKey 固定，**不依赖主机名**。
   实现为 `HostnameVerifier { _, _ -> true }` 是允许的，但**必须同时满足**：自定义 TrustManager 已完成 SPKI pin
   校验，且该 verifier 只挂在 pin client 上（不污染全局）。如果 pin 校验放在 verifier 里（先握手成功再校验）
   就属于「先建链后校验」——与 Node 参考实现同构，但必须保证校验失败发生在**任何业务字节写出之前**；
   推荐把校验放在 TrustManager（平台在握手阶段回调，天然先于 OkHttp 写请求）。
4. **只对 LAN 分支 pin**：`transport.kind === 'lan'` 用 `tlsFp`；P3 relay 分支改为系统 CA + 主机名校验
   （和 protocol §3.3.1/§14.4 一致）。pin 值只能来自 QR/绑定记录，禁止 URL/HTTP header 传递。
5. **失败即中止、不降级、不回退到明文**：pin 失败 → 关闭 socket/清连接池 → JS 抛 `TlsPinMismatchError`
   （`contracts/transport.ts`）→ 客户端不发送 `hello`、不发送 `pair/claim`、不重试同一 pin。绝不能
   「pin 失败后改用系统校验再连一次」。
6. **独立 client**：每个 `(host, port, pin)` 一个 `OkHttpClient`（可缓存），`connectionSpecs` 限 TLS 1.2+，
   不共享 RN 的 client；连接池清理由模块负责。`TlsInfo`（`protocol/cipher/peerSpkiB64`）由模块回传，
   JS 侧再做一次常量时间比对是纵深防御（不可替代 native 校验）。
7. **WebSocket 只承载协议帧**：`onText` 一帧一 JSON；`send()` 只能在 `onOpen` 后调用（契约层 guard）；
   pin 失败不会有 `onOpen`，因此**不存在**「先缓存帧等连上再发」的实现空间。
8. **TLS 1.2+**：`ConnectionSpec` 禁用 TLS 1.0/1.1 与明文；自签证书 SAN 含当前 LAN IP + `localhost`
   （桥接端已有做法），但手机端不依赖 SAN。

### 1.5 Node 参考证据（✅已运行验证）

`node tools/mobile-spikes/tls/pin-lab.mjs` → **PASS 9/9**（`out/pin-lab-report.json`）。要点：

- 正确 pin：HTTPS `pair/claim` 200、WSS upgrade 成功并回显 1 帧；TLS 1.3 协商
  （`TLS_AES_256_GCM_SHA384`），peer pin 与预期相等（示例 pin：`nnpTSgSoTCzlQnLY4VNOjTvugTXQQEkYojiFj2Xya-A`）。
- 错误 pin：HTTPS 阶段即抛 `ERR_TLS_SPKI_PIN_MISMATCH`；服务端计数 `httpRequests` **前后不变**（请求体
  `{"t":"hello",...}` 设备身份帧从未写出）。WSS 阶段同样抛 `ERR_TLS_SPKI_PIN_MISMATCH`，
  服务端 `wsUpgrades` / `wsFrames` **前后均为 0**。
- 反例证明「只跳过校验」是伪安全：`rejectUnauthorized:false` 且**不做** SPKI 校验时会接受任意自签证书
  （`tls.skipVerifyAloneAcceptsAnyCert`）；默认校验则拒绝自签证书（`DEPTH_ZERO_SELF_SIGNED_CERT`）。
  **本 lab 里的 `rejectUnauthorized:false` 仅用于「先完成握手、再校验 SPKI，失败立即 destroy」**，
  与 Android 自定义 TrustManager 的语义一致，不是跳过校验；pinned 客户端不会在 pin 校验前写任何字节。
- 脚本注释与 `out/pin-lab-report.json.notes` 明确记录了该等价关系，防止后续被误改成
  `rejectUnauthorized:false` 直连。

#### 1.5.1 ✅ 设备实测（2026-10-19，AVD `dsh_p2` API 36 x86_64，真实 APK `dev.dshmobile.app`，真实 bridge）

| 用例 | 结果 | 证据 |
|---|---|---|
| pin 正向：pinned HTTPS `pair/claim` + pinned WSS | ✅ **5 个独立 bridge 进程**（不同 `hostBootId`/TLS 证书）全部成功；`handshake.hello_ok PASS generation=… caps=15 tls-pinned`、`tls.pin PASS peer SPKI matched the pinned value (native transport enforced)`（各轮 `hostBootId` 如 `hb_074fe1791fee8345`、`hb_849fb237db9afe79`、`hb_42c23dce6c88861c`） | `.tmp/android-env/acceptance-basic/result.json`、`acceptance-reconnect/result.json`、`acceptance-dual-host/result.json`、`acceptance-revoke/result.json`、`*.log`/`logcat.txt` |
| pin 负向：把 pairing URI 的 `fp` 最后一位翻转 | ✅ App 在 **TLS 层中止**，设备身份帧未发出：`selftest.fatal FAIL TLS 证书指纹不匹配：可能连接到了错误的电脑或被劫持`；bridge 侧 `bindingCount=0`、`claimReachedBridge=False`；`result.json` `{pinRejected:true,bindingCount:0,claimReachedBridge:false,ok:true}` | `.tmp/android-env/acceptance-pin-negative/result.json`、`acceptance-pin-negative/`（`logcat.txt`、`final-screen.png`）；复现脚本 `run-emulator-acceptance.ps1 -Mode pin-negative` |
| 正/负向之间 | 负向用例首轮曾出现 `pinRejected=False`（脚本/时序未触发，bridge 仍零 binding），**重跑后 `ok=true`**；如实记录，不影响「pin 不匹配必须中止」的实现结论，但提示验收脚本存在一次 flaky，复测需保留两次运行记录 | `.tmp/android-env/acceptance.log`（00:25:37 失败、00:26:23 通过两次结果） |

> 以上设备证据位于本机 `.tmp/android-env/`（`.tmp` 已被 gitignore，**不进 git**；`docs/handoff` 的报告可引用路径与结论）。
> 设备侧「零帧」判据是 bridge 端 `bindingCount=0` + `claimReachedBridge=False`（bridge 日志/管理面），与 §1.5 Node 的
> `httpRequests/wsUpgrades/wsFrames` 计数等价；bridge 侧没有收到 claim，说明客户端连 HTTP 请求体都未写出。

### 1.6 native-dev 实现要点（Kotlin/OkHttp）

```kotlin
// 每个 pin 一份；不要动 RN 的 OkHttpClientProvider
val tm = object : X509TrustManager {   // 实际实现用两参回调（OkHttp），未使用 Extended 三参回调
  override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) =
    checkPin(chain, expectedSpkiB64)
  override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) =
    throw CertificateException("client certs not used")
  override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
  // checkPin: 取 chain[0].encoded → CertificateFactory → publicKey.encoded(SPKI DER) → SHA-256 → base64url
  //           MessageDigest.isEqual(actual, expected) 常量时间；不等抛 SSLPeerUnverifiedException 子类 → OkHttp abort 握手
}
val sslContext = SSLContext.getInstance("TLS").apply { init(null, arrayOf(tm), SecureRandom()) }
val client = OkHttpClient.Builder()
  .sslSocketFactory(sslContext.socketFactory, tm)
  .hostnameVerifier { _, _ -> true }   // 身份改由 SPKI pin + hostPubKey 保证（protocol §2.1）
  .connectionSpecs(listOf(ConnectionSpec.MODERN_TLS))
  .build()
// HTTPS: client.newCall(Request...).execute()；WSS: client.newWebSocket(Request(url), listener)
```

- 不要用 `CertificatePinner` 单独实现：它会先按系统 CA 校验证书链，自签桥接证书在 pin 之前就已失败；
  如果为了绕过而 trust-all 再用 `CertificatePinner`，等于把「是否有链校验」交给库里一个容易被误删的配置，
  不如自定义 TrustManager 语义唯一。
- 错误映射：`CertificateException`/`SSLPeerUnverifiedException`/pin 不等 → JS `TlsPinMismatchError`
  （`expected/actual` 可回传 actual 供诊断，但**不重试、不降级**）。
- 依赖：`implementation("com.squareup.okhttp3:okhttp:4.9.2")`（与 RN 0.88 catalog 对齐；
  4.9.2 已含 WebSocket；如需新版本，先验证与 RN 的依赖收敛 ⏳）。
- 测试（**已执行，见 §1.5.1**）：本机自签服务/bridge + debug APK + 指纹错误/正确两组；设备侧以 bridge 端
  `claimReachedBridge=false`、`bindingCount=0` 证明错误 pin 时零帧（与 §1.5 Node 结果对齐）。

### 1.7 验收状态（2026-10-19 设备回填）

**✅ 已关闭**

- Android（模拟器 API 36）OkHttp 自定义 TrustManager 的**零帧中止**：`acceptance-pin-negative/result.json` `ok=true`；
  App TLS 层中止、bridge 零 claim/零 binding（见 §1.5.1）。**首轮 flaky 已记录**（重跑通过）。
- WSS 上 pin 正确时 challenge/hostProof/hello 全链路：basic/reconnect/dual-host/revoke 四类场景 `hello_ok … tls-pinned` 全 PASS。
- OkHttp 4.9.2 与 AGP 9.2.1 / API 36 debug 构建共存：debug APK 已构建并运行（见 §4.4）。

**⏳ 仍开放（不阻塞 P2 debug 验收，但影响 release/真机结论）**

- 真机（非模拟器）与三星/小米等 ROM 的 `X509TrustManager` 回调差异（模拟器只覆盖 AOSP 行为）。
- 证书轮换（重新配对）与 pin 缓存清理的设备侧行为。
- release/R8 构建与混淆后的 TLS/WS/签名行为（本轮只验证 debug）。
- 系统后台冻结/Doze 下的重连与 pin 校验（模拟器前台场景；真机后台见 §7）。


---

## 2. Spike B：Hermes 无 WebCrypto + Ed25519 + Keystore 支持矩阵

### 2.1 事实：Hermes/RN/Expo 没有 WebCrypto（✅已运行验证 + ✅源码确认）

- Hermes 是**纯 JS 引擎**（官方 README：面向 RN 的 JS 引擎，AOT 优化 + 紧凑字节码，未提供 WebCrypto/Node API）。
  真实 Hermes CLI 中 `typeof crypto === 'undefined'`、`typeof globalThis.crypto === 'undefined'`
  （`hermes-ed25519-entry.mjs` 的 `engine.noWebCrypto` 检查 ✅）。
- RN 0.88 包内 **0 处** `getRandomValues|crypto.subtle`；Expo 58 包内也是 **0 处**；Expo「winter」运行时安装的
  全局只有 `TextDecoderStream/TextEncoderStream/URL/URLSearchParams/DOMException/structuredClone/fetch`，
  **没有 crypto**（`static` 报告 `expoWinter.doesNotInstallCryptoGlobal`，证据
  `expo/build/winter/runtime.native.js:9–35`）。
- @noble/ed25519 v3 README 明确写了 React Native 需要 `getRandomValues` + `sha512` polyfill
  （见 §8 引用），与我们实测一致：`ed.utils.randomSecretKey()` 在 Hermes 抛
  `crypto.getRandomValues must be defined, consider polyfill`；默认 `signAsync` 抛
  `crypto.subtle must be defined, consider polyfill`。

### 2.2 Hermes 引擎证据（✅已运行验证）

`node tools/mobile-spikes/hermes/run-hermes-spike.mjs` → **PASS 9/9**（`out/hermes-ed25519-report.json`）：

| 检查 | 结果 |
|---|---|
| 真实 Hermes 引擎 | 官方 `facebook/hermes` Windows CLI：`Hermes release version: 0.12.0` / `HBC bytecode version: 96`（release asset 是 v0.13.0，二进制自报 0.12.0，如实记录） |
| RFC 8032 Test 1 | pubkey/sig 与规范逐字节一致（`e5564300…7a100b`），tamper 后 verify=false |
| device/host 身份派生 | `deviceId = d_56475aa75463474c0285df5dbf2bcab7`，`hostId = h_d1f4d25836f6e71068ff41ab676c6804`（`sha256(pubKey)` 前 32 hex，满足 protocol §3.1） |
| §3.3.4 配对 claim | 设备签名与 **Node/OpenSSL Ed25519 逐字节相同**：`taspLYz_0uFw5m3cR1RDBBX9_mo-ZwoBcMiMCjrQuMGA7pFVyloGJtCchMpO2f7GiSE2VR7AaZgvs20M1NtZBQ` |
| §3.3.4 hello 认证 | 同上逐字节相同：`yRga6bmLYknQarO7poTNdnnXX1JVnkDm92qRBwfQwzWmMlpWWC1WOF6Kx06UlvbiQ1Jh0mVqKOmoIL7ZZPD9Ag` |
| hostProof / 绑定证书验签 | Node/OpenSSL 生成的 host 签名在 Hermes/noble 中验签通过；篡改 nonce/deviceId 后为 false |
| 熵/异步路径 | `randomSecretKey()` 失败提示需要 native entropy；未接 `sha512Async` 前异步 API 失败，接上纯 JS SHA-512 后同步/异步 API 均可用 |
| 构建工具链 | 同一份 bundle 用 **RN 0.88/Expo 58 的 `hermesc`**（`hermes-compiler@260318099.0.4`，`Hermes release version: 1.0.0` / HBC 99）`-emit-binary` 编译成功：71520 B，sha256 `1e60b1ff…74dd` |

> 说明：Hermes v1（RN 0.88 设备运行时）没有 Windows CLI；本 spike 先用官方 CLI（老版本）证明
> **@noble 代码在真实 Hermes 语义下**可用，再用 RN 0.88 的 hermesc 证明**同一源码可被 Expo 58 的构建编译器接受**。
> **2026-10-19 设备验收已补上 Hermes v1 实际运行证据**（见 §2.2.1）。

#### 2.2.1 ✅ 设备运行时证据（Hermes v1，2026-10-19）

- 真实 APK `dev.dshmobile.app`（AVD `dsh_p2` API 36 x86_64）内 **Hermes v1 实际运行** selftest 与 reducer：
  `acceptance-basic/reconnect/dual-host/revoke/result.json` 均 `ok=true`（selftest SUMMARY：basic pass=11、
  reconnect pass=14、dual-host pass=16、revoke pass=7；各自 `SUMMARY-SUITE ok=true`）。
- `pair.claim`/`hello_ok` 成功 ⇒ 设备端 JS 侧对 challenge 的 `hostProof`/绑定证书验签（@noble/ed25519 同步 API +
  @noble/hashes SHA-512，运行于 Hermes v1）通过；`deviceId`/`hostId` 派生一致。
- 证据：`.tmp/android-env/acceptance-*/result.json`（每行均含 selftest 原文）与 `logcat.txt`；仍属**端到端**证据：
  未在设备上单独跑「noble-only 逐字节 fixture」单测，若 P2 报告需要更细粒度，可在 App 内补一个 selftest 断言 §9 向量 ⏳。


### 2.3 签名上下文与规范化（与 protocol §3.3.4 / §14.1 完全一致）

以下四类上下文由 **JS 组装 UTF-8 文本**，原样交给原生 `signText(context)`/由 JS noble `verify` 验证；
**不做任何隐式规范化**（不 trim、不转小写、不加长度前缀、不做二进制 nonce）：

| 场景 | 签名者 | 文本（LF=`\n`，UTF-8） |
|---|---|---|
| 配对 claim | 设备 | `DSHMOBILE-PAIR-CLAIM-V1\n{code}\n{hostId}\n{deviceId}`，`{code}` 为 QR/展示形式（含连字符） |
| hello 认证 | 设备 | `DSHMOBILE-AUTH-V1\n{nonce}\n{hostId}\n{deviceId}\n{bindingId}\n{authEpoch}`（`authEpoch` 十进制字符串） |
| challenge 主机证明 | 主机 | `DSHMOBILE-HOST-PROOF-V1\n{nonce}\n{hostId}\n{transportKind}`，手机用绑定 `hostPubKey` 验签 |
| 绑定证书 | 主机 | `DSHMOBILE-CERT-V1\n{固定字段序 JSON 文本}`（无空白、无额外字段；§14.1） |
| P3 relay 准入【P3】 | 设备 | `DSHMOBILE-RELAY-AUTH-V1\n{nonce}\n{gatewayId}\n{hostId}\n{deviceId}\n{bindingId}` |

编码规则（§3.3.4/§14.1，本 spike 已按此实测）：
`nonce` = 32B 随机的 base64url（无 padding）文本，签名输入就是该文本；公钥 = raw 32B base64url；
签名 = Ed25519 raw 64B base64url（无 padding）；字段值 = wire 上的文本/十进制数字，**不额外加长度前缀/二进制化**。
实现建议：在 protocol 包提供唯一 `buildSigningContext(kind, fields)` 供 App 与测试复用，禁止散落字符串拼接。

### 2.4 Android Keystore 对 Ed25519 的支持矩阵：**不支持（任何 API level）**（✅源码确认 + ✅设备实测）

查证方式：AOSP `frameworks/base` 源码（`android14-release` / `android15-release` / `main` 三个分支均查）。

| 证据 | 内容 |
|---|---|
| `keystore/java/android/security/keystore/KeyProperties.java`（main，`:194–242`） | `@KeyAlgorithmEnum` 只含 `RSA, EC, XDH, AES, HMAC_SHA1/224/256/384/512`；**没有 `KEY_ALGORITHM_ED25519`**；`toKeymasterAsymmetricKeyAlgorithm`（`:251–260`）只接受 EC/XDH/RSA。android14/android15 分支同样无 Ed25519。 |
| `keystore/java/android/security/keystore2/AndroidKeyStoreKeyFactorySpi.java`（main） | 只处理 `AndroidKeyStorePrivateKey/PublicKey` 与 `ECPublicKeySpec/RSAPublicKeySpec/X509EncodedKeySpec/PKCS8EncodedKeySpec`（RSA/EC 两类），没有 EdDSA。 |
| `EcCurve` 映射（KeyProperties 内） | 只支持 P-224/P-256/P-384/P-521；**没有 Curve25519/Ed25519**。 |

因此结论是：
- **不存在「Android 33+ 就支持 Keystore Ed25519」这回事**；从 Android 14/15（以及 AOSP main，2026）看，
  `KeyGenParameterSpec` 无法生成 Ed25519 密钥，Keystore 不能为 Ed25519 提供不可导出私钥。
- 额外证据：AOSP Conscrypt provider（`external/conscrypt` main 与 android14 的 `OpenSSLProvider.java`）没有
  注册 `Ed25519` 签名算法 ⇒ **也不要依赖平台 `Signature.getInstance("Ed25519")` 在所有 OEM 上可用**
  （不同 OEM/系统版本差异大，属 ⏳ 设备矩阵验证项）。
- StrongBox（API 28+）同样只覆盖 Keystore 支持的算法，不能解决 Ed25519。

**与 native-dev 实现的衔接（2026-10-18 通报 → 2026-10-19 设备实测回填）**：

- 官方结论不变：**Keystore 无法创建 Ed25519 密钥**（上表 AOSP 源码；API 33/34/35/36 与 AOSP main 都没有该 key algorithm）。
- **API 36 模拟器实测（✅ 2026-10-19）**：native 实现按 best-effort 尝试后**未获得 Keystore Ed25519 能力**，随即走
  BouncyCastle 1.78.1 软件签名 + Keystore **AES-256-GCM 包装 seed** 的降级路径；`ensureIdentity/signText/verifyText`
  全链路通过（`claimProof` 被 bridge 校验、`hello` 被 bridge 验签），身份跨进程/冷启动复用，用户侧无异常。
  结论与 AOSP 源码一致：**API 36 上 Keystore Ed25519 不可用**，best-effort 伪成功/半初始化必须显式处理。
- best-effort 仅可作为「探测/尝试」：`KeyGenParameterSpec`/`KeyGenerator.getInstance(...)` 对 Ed25519 的调用失败时
  应 catch（`NoSuchAlgorithmException` / `InvalidAlgorithmParameterException` / `ProviderException`）后**立即走
  §2.5 的软件密钥降级**，探测结果缓存一次即可；不得把失败暴露给用户，也不得留下半初始化的 Keystore alias。
- 若**真机/其他 ROM** 成功创建 Ed25519 Keystore key，说明是 OEM/ROM 扩展或系统版本超前于 AOSP 证据：可 best-effort 使用，
  但**同一 APK 仍必须保留软件密钥降级路径**（minSdk 24 + 其他 ROM 必须能工作），并把实测结果回填本文 ⏳。
- ⚠️ 无论 Keystore 能力如何，**当前实现都不是硬件级密钥**（签名在软件中完成），对外措辞见 §2.6。


### 2.5 选定方案：软件 Ed25519 + Keystore AES-GCM 包装 + 原生签名

【建议，P2 采用】设备身份密钥不放 JS、也不强求放进 Keystore 的「不可导出非对称密钥」（Android 不支持），
而是在原生模块内实现如下流程：

```text
首次启动（native, 单线程）:
  1) SecureRandom 生成 32B Ed25519 seed 与 12B IV（randomized encryption）
  2) AndroidKeyStore 生成 AES-256 密钥 K：
       KeyGenParameterSpec.Builder(alias, PURPOSE_ENCRYPT|PURPOSE_DECRYPT)
         .setBlockModes(AES/GCM/NoPadding)
         .setEncryptionPaddings(NONE)
         .setUserAuthenticationRequired(false)   // 允许后台重连，设备身份不是高风险操作
  3) ciphertext = AES-GCM(K, IV, seed)（GCM tag 96+ bit）
  4) {v:1, alg, iv, ciphertext, keyAlias} 写入 App 私有存储（SharedPreferences/内部文件；不导出）
  5) seed 用后清零（ByteArray.fill(0) / CharArray）

签名（native, AsyncFunction，串行化）:
  seed = AES-GCM-decrypt(K, stored)
  sig  = Ed25519.sign(contextUtf8, seed)   // raw 64B；见下面的实现选择
  清零 seed
  return base64url(sig)    // 私钥/seed 从不经过 JS bridge

公钥：首次生成后公钥可公开缓存；deviceId = "d_" + lowercaseHex(sha256(pubKey))[0:32]
```

**Ed25519 实现选择（native 侧）**：
- **实现现状（Lead 2026-10-18 通报）**：native-dev 已选用 **BouncyCastle 1.78.1**（`org.bouncycastle` 的 Ed25519 实现）
  做原生签名，与本建议的 RFC 8032 raw 64B 输出等价；验收仍以 §9 fixture 逐字节对拍为准（BC 的
  `Ed25519Signer`/JCA BC provider 输出 raw 64B，注意不要误用带 X.509/ASN.1 包装的 API）。
- 可选替代：优先尝试平台 `Signature.getInstance("Ed25519")`（若某 OEM 提供，返回 raw 64B）；但**不能作为唯一实现**
  （见 §2.4 的 Conscrypt 证据）。
- 另一个可选替代：`net.i2p.crypto:eddsa:0.3.0`（EdDSA-Java，public domain，ref10 移植、经第三方审计，~100 KB，
  Java 7+，支持 RFC 8032 的 `EdDSAEngine`）。BouncyCastle 与 EdDSA-Java 二选一即可，无需同时打包。
- 签名输出必须是 **RFC 8032 raw 64B**；编码（base64url）在 Kotlin/TS 侧统一，避免库的 ASN.1 编码差异。

**实测状态（2026-10-19 模拟器 API 36）**：

- ✅ 生成：`SecureRandom` seed + AndroidKeyStore AES-256-GCM 包装后落盘；**跨冷启动/跨进程身份复用**（`ensureIdentity`
  返回同一 `deviceId`/公钥；bridge 侧 `claimProof`/`hello` 验签通过）。
- ✅ 签名：BouncyCastle 1.78.1 Ed25519 输出 raw 64B，`hello-auth`/`pair-claim` 上下文被 bridge 验签通过；
  `verifyText` 可用（JS @noble 与原生双路径）。
- ✅ 清除语义：`pm clear` 后重新生成新身份 + 空 host 列表（预期行为，旧 binding 在 host 侧变孤儿 → 桌面可吊销）。
- ⏳ 未测：GCM 篡改失败路径（可单测）、卸载/重装后的 Keystore key 丢失自检（fail closed → 重新配对）、备份恢复、
  seed 清零/内存窗口的定量评估、低端机性能。


**完整性/反篡改**：GCM 认证标签保证 ciphertext 被篡改时解密失败 ⇒ 视为凭据损坏（fail closed，引导重新配对），
不得「解密失败就用新 seed 覆盖」（否则会静默换身份，旧 binding 变孤儿）。设备密钥损坏/丢失 = 新 `deviceId`
= 重新配对（security §5.4）。

**Keystore 密钥失效场景**：用户改锁屏/生物识别不会使非认证密钥失效；但 **卸载/清除数据会删除 Keystore 密钥**
⇒ seed 不可解 ⇒ App 首次启动自检失败 ⇒ 重新配对（与 protocol §3.1「换机/重装 Keystore 失效 ⇒ 新 deviceId」一致）。

### 2.6 残余风险（必须如实写进安全文档/UI，不能宣称硬件级）

1. **软件密钥**：seed 在原生进程内存中明文存在短暂窗口；root/恶意进程/调试器可读内存或 hook 签名函数。
   Keystore 只保护「静态存储的 seed」，不提供「签名操作不可导出」的硬件保证。
2. **无硬件 attestation**：不能向 bridge 证明密钥在 TEE/StrongBox 中；协议 v1 也没有 attestation 字段。
3. **AES-GCM 包装的边界**：Keystore 密钥不可导出，但 App 进程可请求解密；对已 root 且能注入 App 进程的攻击者，
   等价于拿到签名能力（与「app 内软件密钥」相比只是提高了静态提取门槛）。
4. **Uninstall/备份**：卸载删 Keystore key + 私有存储；若用户用第三方工具恢复旧 SharedPreferences 而 Keystore
   key 已丢，会得到「无法解密」——必须 fail closed 重新配对，不能静默重置（否则同一 binding 下出现新 deviceId）。
   2026-10-19 已实测 `pm clear` 会清掉身份（重新生成）；**卸载/重装路径仍 ⏳**。
5. **回滚/降级**：不支持把 Ed25519 降级到 ECDSA 而不改协议；v1 协议只认 Ed25519，任何算法迁移需
   protocol 增加 `alg` 协商（P3+，不要现在做）。
6. **性能**：纯 Java/BouncyCastle EdDSA 在低端机单次签名耗时未实测（⏳）；不要放在 UI 热路径循环里。

### 2.7 验收状态（2026-10-19 设备回填）

**✅ 已关闭**

- 原生 Ed25519（BouncyCastle 1.78.1）端到端可用：`pair.claim`/`hello` 被真实 bridge 验签通过；
  `ensureIdentity/signText/verifyText` 全链路通过（设备侧「noble-only 逐字节 fixture」单测未单独跑，属可选增强 ⏳）。
- Keystore AES-256-GCM 包装 seed：生成/读回/签名/跨冷启动复用 ✅；`pm clear` 后重新生成新身份 + 空 host 列表 ✅。
- Hermes v1 设备运行时实际执行 selftest/reducer ✅（§2.2.1）。

**⏳ 仍开放**

- GCM 篡改（ciphertext/iv/tag）失败路径的显式单测与「凭据损坏 → fail closed 重新配对」提示。
- 卸载/重装后 Keystore key 丢失 → 凭据自检失败 → 重新配对（模拟器 `adb uninstall`；真机）。
- 平台 `Signature("Ed25519")` 在 API 24/28/33/35/37 的可用性（仅可选优化；BC 路径已覆盖，不阻塞）。
- 签名耗时/并发（AsyncFunction 串行化后）、低端机性能。
- best-effort Keystore 探测在真机/其他 ROM 的表现（API 36 模拟器已确认不可用，符合 AOSP 结论）。

---

## 3. Spike C：expo-secure-store（Android）

### 3.1 能力与行为（✅官方文档 + ✅包源码）

版本：Expo SDK 58 绑定 `expo-secure-store@~58.0.2`（`expo/bundledNativeModules.json`）。Android 实现源码
（本次 `npm pack expo-secure-store@58.0.2` 解包核对）：

| 行为 | 事实 | 依据 |
|---|---|---|
| 存储形态 | `SharedPreferences`（SecureStore 专属文件）里存 `{ct, iv, tlen}` JSON；值用 **AES-256-GCM** 加密 | `SecureStoreModule.kt:88–120`、`AESEncryptor.kt:34–150` |
| 密钥来源 | `AndroidKeyStore` 内生成的 AES-256 密钥；alias = `AES:<keychainService>:<authenticated|unauthenticated>` | `AESEncryptor.kt:35–74` |
| 写/读/删 | `setItemAsync/getItemAsync/deleteItemAsync`（另有阻塞 JS 线程的 sync 变体） | 官方 API 文档 |
| `requireAuthentication` | Android 等价 `KeyGenParameterSpec.setUserAuthenticationRequired(true)`；**所有操作**都要求用户认证；生物识别变更会使密钥失效（`KeyPermanentlyInvalidatedException`，读到 null/抛错）；**无法后台使用** | 官方文档 + `AESEncryptor.kt:60–65`、`SecureStoreModule.kt` |
| `requireConfirmation` | Android 提示系统是否需要用户确认 | 官方文档 |
| `keychainService` | Android 相当于密钥 alias 的一部分；换 service 读不到旧值 | 官方文档 |
| 卸载 | **Android 卸载即删除数据**（Keystore key 也随 App 删除）；iOS 会跨卸载保留 | 官方文档「Data persistence」 |
| 备份/多设备迁移 | 必须把 SecureStore 的 SharedPreferences 从 Auto Backup/Device Transfer 排除；config plugin `configureAndroidBackup`（默认 true）会写 `fullBackupContent/dataExtractionRules` 指向 `secure_store_backup_rules.xml`（排除 `SecureStore`） | 官方文档 + `plugin/src/withSecureStore.ts:40–68` + `res/xml/secure_store_*_rules.xml` |
| 大值 | 官方明确「大 payload 可能被平台拒绝」（iOS 历史 ~2048B），不要存大对象 | 官方文档 |
| 可用性检查 | `isAvailableAsync()`、`canUseBiometricAuthentication()` | 官方 API |

### 3.2 对本项目的建议（P2）

| 数据 | 存放 | 理由 |
|---|---|---|
| 绑定证书（公开字段 + host 签名）、`hostId/bindingId/role/authEpoch/tlsFp`、当前 host、P3 token/refresh（将来） | `expo-secure-store`（每 host 一个 key 或一个 JSON，保持小体积） | 公开/可恢复数据；卸载后 rediscover 即重新配对；无 JS 不可见要求 |
| **设备 Ed25519 seed** | **不放 expo-secure-store**；放原生模块自己的 Keystore AES-GCM 包装存储（§2.5） | secure-store 的值可被 JS 读取/导出；`requireAuthentication` 会阻断后台自动重连；seed 一旦进 JS 就违反 `contracts/crypto.ts` 的「私钥不出原生安全存储」 |
| 配对码/QR 明文、日志 | 不落盘 | security §12.2 |

落地要求（交给 Lead 改 `app.json`，属 Lead 的写入范围）：
1. `plugins` 增加 `["expo-secure-store", { "configureAndroidBackup": true }]` —— 否则备份规则不会写入合并后的
   `AndroidManifest`（**本 spike 确认 SecureStore 的 library `AndroidManifest.xml` 是空的，backup 规则由 config plugin 注入**）。
2. App 启动时做「凭据自检」：`getItemAsync` 抛 `KeyPermanentlyInvalidatedException`/解密失败 ⇒ 清除该 host 凭据
   + 引导重新配对（security §5.4），不得静默丢数据继续。
3. 每 host 绑定数据独立 key（如 `dsh.host.<hostId>`），切换 host 不覆盖；写入前做 JSON schema 校验。
4. 不把二维码/配对码/设备私钥写入 secure-store；日志/崩溃报告不出现这些值（security §12）。

**落地状态（2026-10-19）**：`app.json` 已由 Lead 添加 `expo-secure-store` 配置插件并启用
`configureAndroidBackup: true`（备份排除规则随 config plugin 注入）；设备验收时 host 绑定写入/读取正常。

### 3.3 验收状态（2026-10-19 设备回填）

**✅ 已关闭**

- 写入/读取路径：多轮 `pm clear dev.dshmobile.app` 后 App 重新生成设备身份、host 列表清空；随后重新配对、
  host 绑定写入并可读（App 重启后 host 列表仍能读取，Lead 验收脚本），说明 SecureStore 的
  SharedPreferences + AndroidKeyStore 加密路径在 API 36 上工作正常。
- 生命周期（`pm clear` = 清除数据）语义与文档一致：清除后旧凭据不可恢复，App 走「重新配对」路径。
- `app.json` 的 `configureAndroidBackup: true` 已落地（见 §3.2「落地状态」）。

**⏳ 仍开放**

- **卸载→重装**（Android 应删除数据；要求重新配对）与多设备/备份恢复：建议真机 + `adb uninstall`/`bmgr` 验证。
- `requireAuthentication` 的认证失败/取消路径、生物识别变更后 key invalidated 行为（未用于设备身份，风险低）。
- Auto Backup 实际恢复时 SecureStore 是否被正确排除（`bmgr backup/restore` 模拟器可测）。
- SDK 58 SecureStore 的 sync API 在 JS 线程上的阻塞表现（不用于热路径即可）。
- 真机 ROM 差异（小米/三星的 Keystore/指纹实现）。

---

## 4. Spike D：Expo SDK 58 构建要求 + local Expo Module autolinking

### 4.1 版本矩阵（✅本地安装包源码确认）

来源：`apps/mobile/node_modules` 内实际包文件（不是“网上抄版本”）：`react-native@0.88.0`、
`expo@58.0.14`、`expo-modules-autolinking`（Expo 58 内置）以及 `expo/template.tgz`（`expo prebuild` 模板）。

| 项 | 值 | 证据 |
|---|---|---|
| React Native | 0.88.0 | `apps/mobile/package.json` |
| Expo SDK | 58.0.14 | `apps/mobile/node_modules/expo/package.json` |
| React | 19.3.0 | `apps/mobile/package.json` |
| Node（RN 要求） | `^22.13.0 || ^24.3.0 || >= 26.0.0`；本机 v24.18.0 ✅ | `react-native/package.json` engines |
| JDK | **17**（Windows 官方文档：`choco install -y microsoft-openjdk17`）；AGP 9.2 发布说明「JDK 17」 | Expo 官方文档；AGP 9.2 release notes |
| Gradle | 9.4.1（wrapper 自动下载） | `expo/template.tgz` → `android/gradle/wrapper/gradle-wrapper.properties` |
| AGP | 9.2.1 | `react-native/gradle/libs.versions.toml` |
| Kotlin | 2.2.0（AGP 9.2 说明另注 KGP 2.2.10 兼容） | 同上 |
| compileSdk | **37**（默认；可用 `android.compileSdkVersion` 覆盖） | `expo-modules-autolinking/.../ExpoRootProjectPlugin.kt:204–208` + RN catalog |
| targetSdk | 36 | 同上 |
| minSdk | 24 | 同上 |
| Build Tools | 37.0.0（AGP 9.2 最低 36.0.0） | 同上；AGP release notes |
| NDK | 27.1.12297006（RN/Expo 默认） | `ExpoRootProjectPlugin.kt:208` |
| Hermes | 开启；RN 0.88 是 **Hermes v1**：`sdks/.hermesv1version = hermes-v260318099.0.2`；编译器依赖 `hermes-compiler@260318099.0.4`（本机实测 `hermesc` 自报 1.0.0 / HBC 99） | `react-native/package.json`、`react-native/sdks/.hermesv1version`、`expo/template.tgz` 的 `hermesCommand` |
| New Architecture | `newArchEnabled=true`、`hermesEnabled=true` | `expo/template.tgz` gradle.properties |
| AGP 9 兼容开关 | 模板保留 `android.builtInKotlin=false`、`android.newDsl=false`，**不要删** | 同上 |

> 说明：`docs/expo SDK 58` 官方环境文档仍写 Android 16/SDK 36，但本地 SDK 58 的实际默认是 compileSdk **37**
> （Expo 自动取 RN 0.88 的 version catalog）。**2026-10-19 实际 prebuild/build 已用默认 compileSdk 37 成功**
> （`.tmp/android-env/build*.log`，git-ignored），无需覆盖；若未来某机器缺 SDK platform 37，可在生成的
> `android/gradle.properties` 用 `android.compileSdkVersion=36` 覆盖（备选，未验证 ⏳）。

### 4.2 Lead/native-dev 需要装的东西（本机无关 spike 结论）

```powershell
# 1) JDK 17（当前本机无 JDK）
choco install -y microsoft-openjdk17
setx JAVA_HOME "C:\Program Files\Microsoft\jdk-17.x.x-hotspot"   # 以实际安装路径为准

# 2) Android SDK（Android Studio 或 cmdline-tools）
sdkmanager --licenses
sdkmanager "platform-tools" "platforms;android-37" "build-tools;37.0.0" "emulator" `
           "system-images;android-36;google_apis;x86_64"
setx ANDROID_HOME "%LOCALAPPDATA%\Android\Sdk"

# 3) 构建（在 apps/mobile；Gradle wrapper 会自行下载 9.4.1）
npx expo prebuild --platform android --no-install
cd android; .\gradlew.bat :app:assembleDebug
```

注意：
- 本 spike 脚本本身不跑 gradle/emulator；**Lead 已用上述组合成功构建 debug APK 并在 AVD `dsh_p2`（API 36 x86_64）运行**
  （2026-10-19），因此 JDK 17 / SDK 37 / Gradle 9.4.1 / AGP 9.2.1 组合已由真实构建确认；release/R8 ⏳。
- AGP 9.2.1 + Gradle 9.4.1 首次构建要联网下载依赖（约数百 MB），给 CI/本机预留时间。
- JDK 不是 17 时 AGP 9 会直接失败；Node 不是 22.13+/24.3+ 时 Metro/RN CLI 也会报错。
- DSH 全局安装 0.2.1-rc.2 与本 spike 无关，未改动。

### 4.3 local Expo Module 约定（给 native-dev）

官方文档（Expo「Add a new module to an existing application」）与本地 autolinking 源码共同确认：

1. 在 **app 根目录（`apps/mobile`）** 运行：
   ```powershell
   cd apps/mobile
   npx create-expo-module@latest --local
   # 模块名建议 dsh-mobile-native；生成 modules/dsh-mobile-native/
   ```
   生成结构：
   ```
   apps/mobile/modules/dsh-mobile-native/
     android/                # Kotlin 源码 + build.gradle（Expo Modules API）
     ios/                    # P2 不用
     src/DshMobileNativeModule.ts   # 可选 TS 类型/包装
     expo-module.config.json # {"platforms":["android"],"android":{"modules":["expo.modules.dshmobilenative.DshMobileNativeModule"]}}
     index.ts                # export default requireNativeModule(...)
   ```
2. **autolinking 默认扫描 `./modules`**（`expo-modules-autolinking/src/commands/autolinkingOptions.ts:279–281`：
   未配置 `expo.autolinking.nativeModulesDir` 时回落到 `resolvePathMaybe('./modules', appRoot)`）；目录内模块由
   `expo-module.config.json` 发现，**不需要改 `settings.gradle`/`app/build.gradle`**，也不需要 `package.json`
   （该目录不是 pnpm workspace 包，不会进 root lockfile；`pnpm-workspace.yaml` 的 `tools/*` 与本模块无关）。
3. 改完 native 代码或 `expo-module.config.json` 后必须重新 `npx expo prebuild --platform android --no-install`
   （已有 `android/` 目录时也可直接 gradle rebuild），否则 Kotlin 不会进构建。
4. 模块用 **Expo Modules API**（`Module` + `ModuleDefinition` + `AsyncFunction`/`Events`）；新架构（Fabric/
   TurboModules）下同样工作，不需要旧桥接 interop 配置。
5. 依赖：OkHttp 用 `implementation("com.squareup.okhttp3:okhttp:4.9.2")`；协程可直接用（expo-modules-core 已
   `api kotlinx-coroutines`）；不要再打包第二份网络栈。
6. 建议模块名/包名：`expo.modules.dshmobilenative`（Kotlin package 与 `expo-module.config.json` 的
   class 全名一致）；JS 通过 `requireNativeModule("DshMobileNative")` 获取。
7. 模块内**不要** patch 全局 `OkHttpClientProvider`、不要注册全局 uncaught handler；每个 pin client 自持。

### 4.4 构建影响（P2）

- 需要 **dev build / prebuild**（Expo Go 无法加载自研 native 模块）；`expo prebuild` 生成 `android/` 目录（
  是否入库由 Lead 决定；Expo CNG 惯例是不入库，用 `--clean` 重建）。
- 新增一个 Kotlin 模块 + OkHttp 依赖 + BouncyCastle（1.78.1，体积约数 MB；比原建议的 eddsa ~100 KB 大，但已选用并验证）；
  APK 增量可接受。
- **不新增 npm 依赖**：TLS/WSS 不经过 JS 网络栈；@noble/ed25519、@noble/hashes 已在 `apps/mobile/package.json`。
- 构建/CI：JDK 17、Android SDK platform 37 + build-tools 37、Gradle 9.4.1 下载、模拟器镜像（Lead 已装）。
- **✅ 已实际构建/运行**：debug APK `dev.dshmobile.app` 在 AVD `dsh_p2` API 36 x86_64 构建并运行（2026-10-19，
  日志 `.tmp/android-env/build*.log`、`app-debug.apk`，git-ignored）。**⏳ release/R8** 未验证。

---

## 5. 最终建议（P2 采用方案与接口）

### 5.1 采用方案（与 protocol/security 一致）

1. **传输**：local Expo Module `dsh-mobile-native` 实现 `contracts/transport.ts`：
   - `request(url, expectedSpkiB64, {method, headers, body})` → `{status, text, json?, tls}`
   - `openSocket(url, expectedSpkiB64, handlers)` → socket 句柄（`send/close`）；事件 `onOpen/onText/onClose/onError`
   - 只用两个固定路径：`/mobile/v1/pair/claim`（HTTPS）与 `/mobile/v1`（WSS），pin 值来自 QR `fp`。
2. **设备身份**：native `DeviceCrypto`（Keystore AES-GCM 包装软件 Ed25519；签名/生成全 native；实现已选
   BouncyCastle 1.78.1，见 §2.5）；JS 侧用 `@noble/ed25519` **同步 API + @noble/hashes SHA-512** 做
   hostProof/绑定证书验签与 `deviceId/hostId` 派生（无需 JS 随机数、无需 WebCrypto）。
3. **凭据存储**：`expo-secure-store`（+ `configureAndroidBackup:true` plugin，**app.json 已配置**）只存绑定证书/host
   列表；设备 seed 在 native Keystore 包装存储；卸载/密钥失效 = 重新配对（fail closed）。
4. **不做**：react-native-ssl-pinning、RN 全局 trust 配置、network security config 动态 pin、ECDSA 迁移、WebCrypto polyfill。

### 5.2 对 native-dev 的接口建议（与 contracts 对应）

| JS（contracts） | Kotlin（Expo Module） | 备注 |
|---|---|---|
| `ensureIdentity()` | `AsyncFunction("ensureIdentity")` | 首次生成 seed+AES-GCM 包装；返回 `{deviceId, publicKeyB64url}`；损坏时抛专用错误，不得静默重建 |
| `getIdentity()` / `deleteIdentity()` | 同名单函数 | 删除只供「忘记设备/重新配对」，不提供导出 |
| `signText(context)` | `AsyncFunction("signText")` | 入参 UTF-8 文本；返回 base64url raw 64B；串行化（Mutex）；seed 用后清零 |
| `verifyText(pub, context, sig)` | `AsyncFunction("verifyText")` | 原生用 BouncyCastle 1.78.1（已端到端验证）；JS noble 同样可验（建议两边保留单测） |
| `randomBytes(n)` | `AsyncFunction("randomBytes")` | SecureRandom；返回 base64url/字节（按 contract 约定） |
| `request(...)` | `AsyncFunction("request")` | 返回 `tls:{protocol,cipher,peerSpkiB64}`；错误码映射见下 |
| `openSocket(...)` / `sendSocket` / `closeSocket` | `AsyncFunction` + `Events("DshMobileNativeSocket")` | 事件 payload：`{socketId, type:'open'|'text'|'close'|'error', ...}`；`onText` 一帧一 JSON |
| 错误 | `CodedException`/Reject code | `auth/tls-pin-mismatch`（TlsPinMismatchError）、`transport/...`、`identity/corrupted`；JS 映射到 `contracts/transport.ts`/`crypto.ts` |

失败顺序硬约束（客户端实现）：**TLS pin 通过 → challenge 校验（hostId/hostProof/证书/transport）→ 才允许发
`hello`**；pin 或 challenge 失败都不发 `hello`（protocol §3.3.1）。pair/claim 同样只在 pin 通过的连接上发。
无需额外「先探测再 pin」的路径。

### 5.3 建议修改的文档（由 Lead 裁决；本任务未改 docs 其他文件）

| 位置 | 现状 | 建议 |
|---|---|---|
| [security.md](../design/security-v1-draft.md) §5.1「P1 现实（⏳）」 | 写「P2/P3 再评估把签名移入 Android Keystore（API 对 Ed25519 的支持因版本而异）；若必须 ECDSA…」 | 改为已核实：**Android Keystore 不支持 Ed25519（任何 API level，AOSP KeyProperties 无该算法）**；P2 采用「软件 Ed25519 + Keystore AES-GCM 包装 + 原生签名」；不得对外称硬件密钥；ECDSA 迁移仍属 P3+ 且需协议 alg 协商。 |
| [security.md](../design/security-v1-draft.md) §11「签名」 | 「P2/P3 评估 Android Keystore/StrongBox；在完成前不得宣传硬件密钥」 | 补充上述结论与最终口径（软件密钥 + Keystore 包装，无硬件 attestation）。 |
| [protocol.md](../../shared/protocol.md) §3.1 表格「设备密钥」 | 写「私钥不出安全存储；P1 允许软件密钥 ⏳」 | 补充实现口径：「P2 起私钥 seed 仅存在于原生安全存储（Keystore AES-GCM 包装），签名在原生模块完成，JS 永不接触私钥；wire 格式不变」。 |
| [protocol.md](../../shared/protocol.md) §2.1 规则 | 已有 pin 失败中止/不发送身份帧 | 可加一句实现备注：「Android 用自定义 X509TrustManager 在 TLS 握手期校验 leaf SPKI；不依赖 hostname 校验；禁止全局 trust-all/降级开关」。（不改变协议语义） |
| [security.md](../design/security-v1-draft.md) §5.4「本地存储」 | 建议关闭自动备份 | 明确：需在 `app.json` 配 `expo-secure-store` plugin 的 `configureAndroidBackup`（或自定义 backup 规则），否则备份恢复会产生不可解密数据；须做凭据自检。**2026-10-19 已落地：app.json 已加 plugin（configureAndroidBackup:true）**，仅剩文档措辞更新。 |
| [implementation-facts.md](../../shared/implementation-facts.md) | 无 Android/Expo 事实（正常） | 不需要改；本 spike 的 Expo/RN 事实属工程侧，放本文即可。 |

> 与协议的一致性结论：**wire 层零改动**。本文所有结论只影响 App/native 实现与文档措辞；`protocol.md` 的
> §2.1（TLS pin 语义）、§3.3.4（签名上下文）、§14.1（规范化）均已被本 spike 证据验证可按原样实现。

---

## 6. 证据清单与复现

| 证据 | 路径 | 最近结果 |
|---|---|---|
| TLS/SPKI pin 正误对照、零帧中止、伪校验反例（Node 参考实现） | `tools/mobile-spikes/tls/pin-lab.mjs` → `out/pin-lab-report.json` | **PASS 9/9**；`httpRequests`、`wsUpgrades`、`wsFrames` 在错误 pin 场景不变 |
| RN/Expo 无法从 JS 配置 trust store；无 WebCrypto 全局；构建版本矩阵；local module 约定；secure-store/ssl-pinning 静态证据 | `tools/mobile-spikes/static/check-rn-and-build-facts.mjs` → `out/static-evidence-report.json` | **PASS 18/18** |
| 真实 Hermes 引擎 Ed25519（RFC 8032、§3.3.4 上下文、Node/OpenSSL 互验、熵/subtle 缺失、RN 0.88 hermesc 编译） | `tools/mobile-spikes/hermes/run-hermes-spike.mjs` → `out/hermes-ed25519-report.json` | **PASS 9/9**；Hermes 0.12.0/HBC96；RN hermesc 1.0.0/HBC99 → 71520 B |
| **模拟器设备验收**（TLS pin 正/负、WSS、原生身份、SecureStore、Hermes v1、reconnect/dual-host/revoke） | `.tmp/android-env/acceptance-{basic,reconnect,dual-host,revoke,pin-negative}/`（git-ignored：`result.json`+`acceptance.log`+`logcat.txt`+`final-screen.png`）；构建/安装日志 `.tmp/android-env/{build*.log,install.log,app-debug.apk}` | 5 组 `result.json` 均 ok；pin-negative `{pinRejected:true,bindingCount:0,claimReachedBridge:false,ok:true}` |
| 复现命令/临时依赖安装 | [tools/mobile-spikes/README.md](../../../tools/mobile-spikes/README.md) | — |

环境与下载 provenance：
- Node v24.18.0（Windows）；`pnpm` workspace；仓库依赖仅用已有 `selfsigned@5.5.0`/`ws@8.22.0`。
- Hermes CLI：`https://github.com/facebook/hermes/releases/download/v0.13.0/hermes-cli-windows.tar.gz`
  （实测二进制自报 `Hermes release version: 0.12.0`、HBC 96；如实记录差异）。
- RN 0.88 hermesc：`npm pack hermes-compiler@260318099.0.4` 的 `hermesc/win64-bin/hermesc.exe`
  （RN 0.88 依赖，`expo prebuild` 模板的 `hermesCommand` 正是解析该包）。
- 所有临时 npm 安装都在 git-ignored `.tmp/mobile-spikes`，**未修改仓库 `package.json`/`pnpm-lock.yaml`**。
- 设备验收：Windows + JDK 17 + Android SDK（platform 37 / build-tools 37 等）+ AVD `dsh_p2` **API 36 x86_64** +
  真实 bridge + APK `dev.dshmobile.app`；设备证据在 `.tmp/android-env/`（git-ignored，**不进仓库**，报告可引用路径）。
  验收驱动脚本 `run-emulator-acceptance.ps1`（Lead 维护，位于 `.tmp/android-env/`）。

---

## 7. ✅/⏳ 验收项总表（2026-10-19 设备回填）

| # | 项 | 状态 | 证据 / 剩余动作 |
|---|---|---|---|
| 1 | Android 自定义 TrustManager 零帧中止（错误 pin） | ✅ | `.tmp/android-env/acceptance-pin-negative/result.json`：`pinRejected:true,bindingCount:0,claimReachedBridge:false,ok:true`（首轮 `pinRejected=False` 已如实记录，重跑通过） |
| 2 | WSS pin 正确时 challenge/hostProof/hello 全链路 | ✅ | 四类场景 `hello_ok … tls-pinned`（basic/reconnect/dual-host/revoke）；见 §1.5.1 |
| 3 | 原生 Ed25519（BC 1.78.1）与 JS/Hermes 端到端 | ✅（设备级逐字节 fixture 单测可选 ⏳） | `claimProof`/`hello` 被 bridge 验签；§2.2.1/§2.5 实测状态 |
| 4 | Keystore AES-256-GCM 包装 seed：读/写/跨冷启动 | ✅（GCM 篡改失败、卸载自检 ⏳） | §2.5 实测状态；`pm clear` 后重新生成身份 ✅ |
| 5 | expo-secure-store 写入/读取/清除 | ✅（卸载重装、`requireAuthentication`、备份恢复 ⏳） | §3.3；多轮 `pm clear` + host 列表读取 |
| 6 | Expo SDK 58 debug 构建 + 运行（JDK17 / SDK37 / AGP9.2.1 / OkHttp4.9.2） | ✅ debug（release/R8 ⏳） | `.tmp/android-env/build*.log`、`app-debug.apk`、AVD API36 运行 |
| 7 | Hermes v1 设备运行时执行 selftest/reducer | ✅ | `acceptance-*/result.json` 均 `ok=true`（selftest SUMMARY：basic 11、reconnect 14、dual-host 16、revoke 7） |
| 8 | 平台 `Signature("Ed25519")` 在 API 24–37 的可用性 | ⏳ 可选（BC 已覆盖，不阻塞） | 多镜像 instrumentation（可选） |
| 9 | 签名耗时/并发/低端机性能 | ⏳ | benchmark |
| 10 | 真机：Doze/后台冻结、卸载清除、Wi-Fi/相机扫码、ROM（小米/三星）差异、生物识别 | ⏳ | 真机验收清单（P2 之后） |
| 11 | release/R8 混淆后的 TLS/WS/签名行为 | ⏳ | Lead 的 release 构建 |
| 12 | pin-negative 脚本首轮 flakiness（一次 `pinRejected=False`，bridge 仍零 binding） | ⏳ 复测稳定性 | `.tmp/android-env/acceptance.log` 保留两次运行记录 |

> 关闭项的判据一律是 `.tmp/android-env/acceptance-*/result.json` 的机器可读结果 + selftest/logcat 原文；
> 这些文件在 git-ignored 的 `.tmp` 下，**不进仓库**，报告引用路径即可（本机可复现）。


---

## 8. 参考来源（外部）

- Hermes（官方仓库/发布）：
  - https://github.com/facebook/hermes （README：Hermes 是面向 RN 的 JS 引擎；未提供 WebCrypto）
  - https://github.com/facebook/hermes/releases/tag/v0.13.0 （`hermes-cli-windows.tar.gz` 来源；实测二进制 0.12.0）
- @noble/ed25519（v3 README 的 React Native polyfill 说明 / 同步 API / RFC 8032）：
  - https://github.com/paulmillr/noble-ed25519
  - https://www.npmjs.com/package/@noble/ed25519
- React Native 源码（本地安装包实际路径；同时可用 GitHub）：
  - https://github.com/facebook/react-native/blob/v0.88.0/packages/react-native/Libraries/WebSocket/WebSocket.js
  - https://github.com/facebook/react-native/blob/v0.88.0/packages/react-native/ReactAndroid/src/main/java/com/facebook/react/modules/websocket/WebSocketModule.kt
  - https://github.com/facebook/react-native/blob/v0.88.0/packages/react-native/ReactAndroid/src/main/java/com/facebook/react/modules/network/NetworkingModule.kt
  - https://github.com/facebook/react-native/blob/v0.88.0/packages/react-native/gradle/libs.versions.toml （okhttp 4.9.2、AGP 9.2.1、Kotlin 2.2.0、SDK 版本）
- Expo 文档（SDK 58）：
  - https://docs.expo.dev/versions/latest/sdk/securestore/ （Android Keystore/SharedPreferences、卸载、备份、requireAuthentication）
  - https://docs.expo.dev/modules/get-started/ （`create-expo-module --local` 的 `modules/<name>` 结构与 prebuild）
  - https://docs.expo.dev/get-started/set-up-your-environment/ （Windows 安装 JDK 17、Android SDK 说明）
  - https://expo.dev/changelog/sdk-58 （SDK 58 = React Native 0.88、Expo Modules/Fingerprint 等）
- Android / AOSP：
  - https://developer.android.com/privacy-and-security/keystore （Android Keystore 系统；支持的密钥类型）
  - https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/keystore/java/android/security/keystore/KeyProperties.java （无 ED25519 key algorithm）
  - https://android.googlesource.com/platform/frameworks/base/+/refs/heads/android15-release/keystore/java/android/security/keystore/KeyProperties.java
  - https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/keystore/java/android/security/keystore2/AndroidKeyStoreKeyFactorySpi.java （仅 RSA/EC）
  - https://android.googlesource.com/platform/external/conscrypt/+/refs/heads/main/common/src/main/java/org/conscrypt/OpenSSLProvider.java （无 Ed25519 注册；不要依赖平台 JCA Ed25519）
  - https://developer.android.com/privacy-and-security/security-config#CertificatePinning （静态 pin 的局限；不能覆盖自签+运行时 QR pin）
  - https://developer.android.com/identity/data/autobackup （Auto Backup 语义）
  - https://developer.android.com/build/releases/gradle-plugin （AGP 9.2 发布说明：JDK 17、Build Tools 最低 36.0.0、KGP 2.2.10）
- EdDSA-Java（建议的原生兜底 Ed25519 实现）：
  - https://github.com/str4d/ed25519-java （ref10 移植、public domain、`net.i2p.crypto:eddsa:0.3.0`）
- react-native-ssl-pinning（否决依据）：
  - https://www.npmjs.com/package/react-native-ssl-pinning （1.6.0：只有 fetch/getCookies/removeCookieByName，无 WebSocket；Android AGP 2.3.0/compileSdk 30/静态 assets 证书）
- OkHttp（Android 的 pin 实现基础）：
  - https://square.github.io/okhttp/ （`OkHttpClient.Builder.sslSocketFactory`/`newWebSocket`；OkHttp 4.9.2 与 RN 0.88 对齐）

---

## 9. 附：本 spike 的关键数据（便于 native-dev 对拍）

```text
# Hermes（设备侧/原生对拍 fixture，固定测试值，仅测试用）
device seed  = 000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f
devicePub    = A6EHv_POEL4dcN0Y50vAmWfk1jCbpQ1fHdyGZBJVMbg (base64url, 32B)
deviceId     = d_56475aa75463474c0285df5dbf2bcab7
hostPub/hostId = h_d1f4d25836f6e71068ff41ab676c6804
nonce        = 00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff (base64url 文本)
pairCode     = K7Q2-M4XZ
bindingId    = b_0123456789abcdef0123456789abcdef
authEpoch    = 1
pairClaimSig = taspLYz_0uFw5m3cR1RDBBX9_mo-ZwoBcMiMCjrQuMGA7pFVyloGJtCchMpO2f7GiSE2VR7AaZgvs20M1NtZBQ
helloAuthSig = yRga6bmLYknQarO7poTNdnnXX1JVnkDm92qRBwfQwzWmMlpWWC1WOF6Kx06UlvbiQ1Jh0mVqKOmoIL7ZZPD9Ag
（同一输入若原生实现输出不同 ⇒ 上下文/编码有误，先核对 §2.3 文本与 base64url 无 padding）
```

TLS 参考：`out/pin-lab-report.json` 中 `server.pin` 示例、TLS 1.3 协商信息，以及 9 个 check 的布尔结果可直接
作为 Android 实现的对拍基准（Android 上应得到相同的「错误 pin 零帧」结论，但用 OkHttp 的日志/服务端计数验证）。

设备对拍（2026-10-19）：`.tmp/android-env/acceptance-basic/result.json` 的 selftest 行给出了设备实测的
`pair.claim`（hostId/binding/fp）、`hello_ok … tls-pinned`、`tls.pin PASS`、session/assistant/reducer 结果，
可作为 App 行为回归的基线；`acceptance-pin-negative/result.json` 给出负向基线（pin 不匹配 → TLS 中止、bridge 零 claim）。
