# App 开发、构建与交付

状态：当前维护。适用 `apps/mobile`。版本规则见[独立发布](../releases.md)。

## 环境与入口

推荐 Node.js 24、pnpm 11.7.0；依赖固定在根 lockfile。技术栈为 Expo 58 / React Native 0.88 / React 19 / Zustand 5，原生模块通过 Expo Modules 接入。使用自有 Kotlin 能力，需要 development build 或正式 APK。

从仓库根目录运行：

```powershell
pnpm install --frozen-lockfile
pnpm build:app
pnpm typecheck:app
pnpm test:app
```

`build:app` 先构建共享 protocol，再调用 Windows PowerShell 原生脚本生成 Release APK，需要 JDK/SDK 与发布签名配置。仅验证 JS 导出时使用 `pnpm --filter @dsh-mobile/mobile export:android`，JS 导出不是 APK。根 `pnpm typecheck` 只覆盖 packages/tools，完整类型检查需加 App 检查。

## 开发与原生构建

[Android 环境工具](../../tools/android-env/README.md)负责 SDK/JDK、模拟器、Metro 和 Gradle。脚本默认 Windows 路径可用参数覆盖。当前 RN 依赖的 compileSdk/build tools/NDK 以安装后的构建配置为准；环境工具 README 的 P2 版本表属于原验收环境。

```powershell
# 初次配置 Android 工具链
pwsh -File tools/android-env/setup-android-sdk.ps1

# Metro + 实际 Android 调试界面
pwsh -File tools/android-env/dev-ui.ps1

# debug APK；显式 -Install 才安装
pwsh -File tools/android-env/build-android.ps1

# release APK，内嵌 JS bundle
pwsh -File tools/android-env/build-android.ps1 -Release
```

`apps/mobile/android/` 是生成目录。修改 native module、Expo plugin、app.json 或版本后，先 prebuild 再构建；现有构建脚本会先 prebuild。纯 TS/TSX 开发走 Metro；release APK 使用构建时内嵌的 JS。

仓库构建脚本将 Git 短提交号和 UTC 构建时间注入 `EXPO_PUBLIC_CETUS_BUILD`，用于区分相同 versionCode 的验收包。在设置的“关于”和本地诊断预览中可核对该标识。更新通道仍按 Android versionCode 判断升级。

常规输出在 `apps/mobile/android/app/build/outputs/apk/{debug,release}/`。构建后核对实际 APK 的 versionName/versionCode 和签名，再决定发布。

## 应用内 Tailscale 与平台代发入网

托管版 App 不再提供“远程网络”手工登录、连接、暂停和退出界面；节点由平台 overlay 在审核通过后自动以一次性 `StartWithAuthKey(authKey, hostname)` 启动，前台驱动轮询，进程重启后复用已有节点状态。手工 `start()`、暂停与退出仍保留在原生模块，供原生回归使用。每次安装共用一个进程级用户态节点，前台与 Headless 使用同一所有者；不注册 `VpnService`。入网不等于获得业务权限，实例授权仍由平台授予。

[Go 模块](../../apps/mobile/modules/cetus-tailnet-go/README.md)记录锁定的 Tailscale/Go/gomobile、NDK、ABI、原生接口和升级约束。[网络构建脚本](../../tools/android-env/build-tailnet.ps1)使用仓库内独立缓存，校验依赖、执行离线 Go 回归，再生成双 ABI AAR 并验证 ELF LOAD 段的 16 KiB 页兼容；Android 构建入口会先执行这一步。初次构建需要下载锁定工具链与模块，默认 Go 下载镜像可由脚本参数调整；不会启动或注册真实节点。发布前还需随产品交付上游依赖的许可和 notices。

```powershell
# 只构建原生网络库，不启动节点
pwsh -File tools/android-env/build-tailnet.ps1

# 独立 JVM 回归：代理认证、主机名、暂停代次
pwsh -File apps/mobile/modules/dsh-mobile-native/scripts/test-tailnet.ps1

# 实际 OkHttp HTTPS/WSS：正确/错误 pin、取消、退出与迟到结果
pwsh -File apps/mobile/modules/dsh-mobile-native/scripts/test-tailnet-tls.ps1
```

网络状态保存在 `noBackupFilesDir` 的专用目录，与设备私钥和平台登录态分离；停用手机或退出时先持久退役在途连接，再停止状态写入并清理本地网络凭据。启动只有当前原生操作代次可生效。SDK 的日志与 logtail 上传关闭，登录 URL 只短暂交给经校验的系统浏览器入口，不进入业务日志、二维码或诊断。Android 启动前仍须创建可写的私有 `TS_LOGS_DIR` / `TMPDIR`：锁定 SDK 的 `NewLocalBackend` 即便关闭上传，也会调用 `logpolicy.LogsDir`；0.6.3 缺少该环境曾在模拟器复现 `panic: no safe place found to store log state` / SIGABRT。0.6.4 在进入 JNI 前保存活动会话标记，异常退出或进程终止后的下一次启动停用自动恢复，需手动重连；旧版启用标记同样不自动恢复，平台登录与节点状态不清空。

受认证的 loopback SOCKS 仅承载 tailnet TCP；不暴露 LocalAPI，不提供公网、LAN、出口节点或通用代理服务。`100.64.0.0/10`、Tailscale IPv6 及当前网络图中的精确 `.ts.net` 名称进入用户态拨号，其他业务端点直接拒绝，不回退系统网络；独立 APK 更新下载仍走自己的更新传输。DNS 在内嵌网络解析，OkHttp 仍校验真实 bridge 的 SPKI；连接池按 pin 和节点代次分开，暂停、退出与旧代次取消 HTTP/WSS，不重放未知业务。`PinnedRequestOptions.signal` 同时贯穿 Node 与 Android 原生取消。

Android 网络观察通过公开的 `ConnectivityManager` / `LinkProperties` 同步初始默认接口并通知 SDK 切网；不读取隐藏 API，不绕过其他 VPN。离线 Go/JVM 与 Kotlin 编译不证明真实网页授权、撤销、Clash、切网、锁屏和进程恢复；按[方案原型门槛](../bridge/plans/tailscale-multi-device-isolation.md#35-单-apk-内嵌网络架构与原型门槛)完成目标设备验收，并记录 APK、内存和电量成本。普通 `fetch`、WebView、NAS 与独立 APK 更新下载器尚未自动接入此网络。

## 平台登录、手机接入与托管连接

构建时同时设置 `EXPO_PUBLIC_PLATFORM_ORIGIN` 和 `EXPO_PUBLIC_PLATFORM_ID`，App 启动即进入强制登录门禁；两者缺一时显示“平台配置或安全存储不可用”，不进入任何业务页面。这两个值是公开构建配置，分别对应唯一的公网 HTTPS origin 和 Gateway 的平台标识。平台 HTTPS 使用 Android 系统网络、系统 CA 和主机名校验，拒绝 3xx；这只走系统网络，不经内嵌 Tailnet。电脑直连使用专用 SPKI pin 和精确 `/mobile/v3` 路径。

门禁实现在[App 入口](../../apps/mobile/App.tsx)：`AccountGate` 用 `useSyncExternalStore(client.subscribeSession, client.getAuthorizedSession)` 订阅平台会话，未登录时只渲染登录页，并在前台恢复与过期定时器上复核绝对到期时间；登录后 `ManagedSession` 驱动 overlay 前台轮询，再由 [`PlatformAdmission`](../../apps/mobile/src/ui/PlatformAdmission.tsx) 承载登记与审核进度，未就绪时只显示“手机接入”。审核通过后 overlay 状态机（[`platform-overlay.ts`](../../apps/mobile/src/agent/platform-overlay.ts) 第 4 行的 idle/unregistered/pending/blocked/enrolling/reporting/ready/retrying）领取一次性 key、启动节点并上报设备，`ready` 才挂载首页。

托管版导航只保留首页（实例与会话面板）、本地助手、设备控制与设置。独立 bridge 的扫码配对、电脑管理和按电脑通知没有恢复；聊天、草稿、队列、附件、目标、定时计划、插件卡片、语音和导出都做在托管会话面板内（见[使用说明](usage.md)）。切换实例或登出会清理业务连接、订阅、预览与待保存文件。原生侧 `PlatformApiTransport.kt` 只用 Android 系统网络做平台 HTTP，`tailnet.go:94` 的 `StartWithAuthKey` 校验 `tskey-auth-` 前缀与主机名后启动，并在 `tailnet.go:104` 拒绝 `TS_AUTHKEY`、`TS_AUTH_KEY`、`TS_CLIENT_SECRET` 等环境覆盖；这些能力只由回归夹具使用。

设置页支持登录、手机登记、实例查询、租约申请及本地退出，并展示主业务直连状态。平台业务只有经独立 binding 校验、真实 `/mobile/v3` 握手与持久 scope 后才发布。可信时间与信任锚先持久化成功才生效，登出或切换先持久退役意图并立即围栏内存凭据。缺实例成员与缺手机授权按中心结构化 `reason` 区分显示。设备和宿主启用条件见[阶段 C 实施证据](../gateway/plans/unified-platform-user-permissions/phase-c-evidence.md)。

- 独享仍拒绝携带共享操作权限的握手响应。共享实例验证成功且宿主公布 `session/access/v1` 时，所有者可以按账号 ID 编辑接收者，以读取时的修订提交。接收者只读。界面分别提示生效、修订冲突、权限丢失、中心不可用和结果未确认。新建、分叉和共享写入随请求发送原始操作 ID。结果不明时先刷新核对，客户端不自动重发。共享分叉的确认文案说明创建者拥有默认私有副本，撤销源访问后已复制历史仍然保留。[业务 store](../../apps/mobile/src/store/platform-business.ts) · [共享界面](../../apps/mobile/src/ui/codex/PlatformBusinessPanel.tsx)
- 单会话撤销只淘汰当前认证连接中受影响的会话，清除其历史、待处理项、通知和原生操作，关闭当前会话详情、订阅及内存预览，并拒绝迟到或重放的数据。其他会话继续使用当前连接。重新授权后通过新的认证连接重新读取。同一运行进程中的相同登录及 scope 重连时带上通知游标，合格补收静默入库。原生先核验通知来源 scope、代次、系统启动标记和过期时间，再由前台接收一次性打开动作。冷启动走正常中心授权、绑定和直连握手，在共享模式重新核验通知所带的会话访问修订，通过才定位到设置页的平台会话。系统通知只提供打开操作。审批和问题在 App 内接收实时新增与关闭，可回答当前仍授权的待处理项。[业务 store 回归](../../apps/mobile/test/platform-business-store.test.mjs) · [原生通知](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusNotifications.kt)
- 设置页在宿主公布跟进能力时自动订阅当前会话。订阅请求 `assistantStream: true`，快照和实时帧进入 [chat reducer](../../apps/mobile/src/chat/index.ts)，文本块按约 60ms 合并发布；订阅结束且原因不是主动退订时标记需要重同步并重新订阅。宿主没有跟进能力时 `chat` 保持空，面板退回纯文本历史。工作区交付物支持文本预览、完整文件下载和 PDF 查看。宿主提供 Office 转换时可查看转换后的 PDF。所有窗口在当前会话授权下按发布坐标读取并校验版本。下载先保存在内存，经用户选择 Android 目录后才写出副本。切换会话或账号、断开连接和撤销权限会清理 App 中的预览和待保存数据。用户明确保存到目录的副本由该目录管理。[平台会话界面](../../apps/mobile/src/ui/codex/PlatformBusinessPanel.tsx)
- 阶段 D 的共享接入和撤销证据来自隔离夹具。App 回归使用实际握手实现验证状态与围栏，业务响应和传输使用测试夹具。Bridge 的共享准入依赖受协调的测试权威。生产共享与双向转换仍受 A-04/A-05、C20 及宿主阶段 D 条件约束。Android 系统通知、锁屏、进程终止和 Headless 启动仍待真机验收。[App 回归](../../apps/mobile/test/platform-business-store.test.mjs) · [Bridge 隔离准入](../../packages/dsh-mobile-bridge/src/platform-plane.ts) · [启用门槛](../gateway/plans/unified-platform-user-permissions.md)

## 托管面板与文件预览

[托管首页](../../apps/mobile/src/screens/PlatformHomeScreen.tsx)列出平台授权的实例；连接后由[会话面板](../../apps/mobile/src/ui/codex/PlatformBusinessPanel.tsx)承载工作区筛选、会话搜索与管理、流式对话、发送队列、附件、草稿、阅读位置、审批与提问、目标与活动、命令和技能、定时计划、插件卡片、语音输入、Markdown 导出、文件预览与保存、共享账号和通知定位。会话与文件状态在[平台业务 store](../../apps/mobile/src/store/platform-business.ts) 中按登录与 scope 隔离。定时计划与插件变更不附带 `operationId`，因为 bridge 会拒绝多余字段；`schedule/run` 与插件调用返回 unknown 时不自动换新请求重试。独立 bridge 客户端没有恢复。bridge 与协议接口仍按[共享协议](../shared/protocol.md)保留。

文件查看器代码在 [viewer](../../apps/mobile/src/preview/viewer) 中，通过 [构建脚本](../../apps/mobile/tools/build-preview.mjs)把 DOMPurify、Markdown、Prism、表格 Worker、PDF.js Worker 与字体/CMap/解码数据编入离线资源；修改查看器源码或依赖后，从仓库根运行：

```powershell
pnpm --filter @dsh-mobile/mobile build:preview
pnpm --filter @dsh-mobile/mobile test:preview:browser
pnpm typecheck:app
pnpm test:app
pnpm --filter @dsh-mobile/mobile export:android
```

浏览器回归需要本机 Chrome，可用 `CHROME_PATH` 指定可执行文件；脚本使用独立临时 profile 和本地测试服务，结束时释放。它验证浏览器渲染和沙箱，不等于 Android WebView 真机验证。`build` 与 `export:android` 会先重建离线资源；直接用 Android 构建脚本或 Metro 开发前需手动运行 `build:preview`。生成的 [viewer.generated.ts](../../apps/mobile/src/preview/viewer/viewer.generated.ts)随源码交付，不手改。

HTML 资源发现阶段仅解析 DOM，带随机 nonce 返回受限资源清单；App 完成读取后重新挂载 WebView，渲染阶段不设置 `onMessage`，因此不向子框架暴露原生消息桥。交互 HTML 使用不含 `allow-same-origin` 的沙箱，脚本/CSS 的 Blob 在该框架内创建；所有查看器禁止外网请求与外部导航。文件读取权威仍在 bridge，HTML 脚本没有运行时文件读取回调。

`react-native-webview` 是新增原生依赖，需要 prebuild 和新 APK；JS 导出不能证明旧安装包具有 WebView。目标 Android System WebView 的兼容、内存、触摸缩放、PDF 文字选择、表格保真度及实际 Office 宿主服务均需真机/宿主验收。表格为只读数据预览，不提供 Excel 的绘图、图片、条件格式和完整样式保真，也不重新计算公式。

## 版本源与构建号

App 的 package.json、app.json `expo.version` 与 `APP_VERSION_FALLBACK` 同步；Android 安装版本最终由 APK 决定。versionCode 每次发布新 APK 递增。用版本工具预览/更新，避免手改遗漏：

```powershell
pnpm release:version app 0.6.5 --android-version-code 18
# 确认预览后才写入版本元数据
pnpm release:version app 0.6.5 --android-version-code 18 --write
pnpm --filter @dsh-mobile/mobile prebuild
pnpm release:check app
```

更新工具不改生成的 Android 工程，也不重建旧 APK。版本检查会在生成工程仍持有旧版本时提示重新 prebuild。

## APK 签名与在线更新

发布配置见[keystore 示例](../../apps/mobile/keystore.properties.example)。签名私钥保存在仓库之外，实际配置不入 Git。

1. 更新 App 版本、versionCode 和[CHANGELOG](../../apps/mobile/CHANGELOG.md)。
2. 构建 release APK，核对版本与 APK 签名。
3. 使用[离线发布工具](../../tools/release/publish.mjs)生成签名清单与 APK 发布目录；清单按实际 APK 构建号生成。
4. 在 Gateway `/console/releases` 上传原 APK 与签名清单，校验后发布并保存操作 ID。通过实际更新地址核对两个下载的字节，见[网关运维](../gateway/operations.md)。
5. 真机校验查询更新、下载校验和覆盖安装；保留产物摘要及验证结果。

```powershell
node tools/release/publish.mjs --help
```

APK 签名与更新清单签名是两层不同身份。更换安装签名需要专门迁移，不能仅更换清单公钥解决 Android 覆盖安装要求。

App 0.6.5 / vc18 已构建并激活到网关更新通道，但 bridge 与 Gateway 服务未替换、手机未安装；该 APK 仍是包含独立 bridge 界面的旧版本。源码已改为托管版并删除旧界面，下一次构建发布前需核对版本号与验收结果。更新源与平台登录、业务连接相互独立；源码只保存公开 HTTPS origin 与 43 位 SPKI，不导入任何业务凭据。

独立[更新源](../../apps/mobile/src/update/source.ts)只接受 `https:` origin 与 SPKI，不来自业务连接或旧电脑。更新下载走原生桥，不经过内嵌 Tailnet。

## 手机任务暂停与原 owner 续接

[统一服务](../../apps/mobile/src/device/control-service.ts)只向手机管理界面开放带 expectedGeneration 的 pauseTask/resumeTask。暂停同步围栏旧工作，使用非终态原生 invalidateTask，推进 generation 并清理内容/请求/旧凭据、释放租约；副作用不明按 unknown 结算。恢复复核原来源、连接租约、策略、任务期限及有效资源，进入 waiting_continuation，复用既有一次性凭据供原 owner 消费，不引入远端暂停/恢复 RPC。

[本地 owner](../../apps/mobile/src/agent/task-owner.ts)保留逻辑目标并中断当前模型 turn，抑制旧结果/历史回调；续接后新模型上下文要求观察，离线技能不自动重放。任务页按钮与服务均校验代次；全局暂停仍终止任务。托管版只接线本机来源，远端 DSH 来源的暂停/续接随旧独立界面删除。该链路不保证进程死亡后的恢复，真实模型、权限和设备竞争另验。

## 本地诊断

[诊断契约](../../apps/mobile/src/contracts/diagnostics.ts)与[纯运行时](../../apps/mobile/src/diagnostics/runtime.ts)使用固定枚举和标量白名单，事件环最多 200 条、JSON 最多 128 KiB。各来源独立超时、失败降级，对挂起来源保持单个在途读取；[接线适配器](../../apps/mobile/src/native/diagnostics-integration.ts)只投影 App 版本与构建号、系统开关、原生网络读数、设备控制来源/任务/请求计数及生命周期事件，不传入原始帧、控制结果、输入或历史。销毁 store 会清理订阅和诊断事件。

原生[网络读数](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusNetworkStatus.kt)按模块生命周期注册/注销默认网络回调，API 29+ 的本应用阻断读数由实际回调提供；只输出布尔值，未知省略，不推断 ROM 开关原因、不改变重连策略。

[原生导出](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DiagnosticExporter.kt)再次校验固定 schema 2，重新编码后才通过 `ACTION_CREATE_DOCUMENT` 写到用户选择的单个 document URI；不创建内部缓存、不保存 URI 授权、不返回路径、不上传。旧 APK 缺少可选原生方法时可查看诊断摘要，但不能假定导出可用。

## 验证层级

- App Node 测试覆盖托管 store、平台业务投影、聊天事件投影、设置/诊断/更新授权逻辑与 UI 模型。
- `node node_modules/typescript/bin/tsc -p apps/mobile/tsconfig.json --noEmit` 与 `node --test apps/mobile/test/*.test.mjs` 是主要静态与单元检查；失败、跳过与未执行需分别记录。
- Kotlin / Gradle 编译与[原生 JVM 测试](../../apps/mobile/modules/dsh-mobile-native/scripts/test-control.ps1)覆盖原生构建和纯逻辑；JVM 脚本依赖本机 JDK 与 Gradle 已缓存的 Kotlin 编译器；实际 ROM、系统选择器、无障碍、Doze/网络恢复仍需设备实测。
- `pnpm --filter @dsh-mobile/mobile export:android` 只验证 JS 导出，不等于 APK、设备或公网平台验收。

## 已删除的独立 bridge 界面

2026-11-20 起，托管版 App 删除独立 bridge 客户端：扫码配对与电脑管理、按电脑消息提醒与后台连接、后台设置向导，以及当时挂在旧 store 上的聊天、草稿、队列、附件、目标、定时计划、插件、语音和导出。bridge、共享协议与 Host 扩展的实现按其模块文档保留，历史验收记录保留在[历史交接](../archive/handoff/README.md)与模块 CHANGELOG 中，不再作为 App 现状描述。上述聊天体验随后只接回托管会话面板，不恢复旧 host、配对、手工 Tailscale 或旧通知运行时。

历史证据见[手机控制 v2](../archive/handoff/2026-10-27-phone-control-v2.md)与[开屏记录](../archive/handoff/2026-10-27-splash-appearance.md)。发布时记录本次命令、基线、结果及未覆盖环境。
