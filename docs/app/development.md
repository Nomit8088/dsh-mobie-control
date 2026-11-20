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

托管版 App 不再在设置页提供“远程网络”手工登录、连接、暂停和退出入口；节点由平台 overlay 在审核通过后自动以一次性 `StartWithAuthKey(authKey, hostname)` 启动，前台驱动轮询，进程重启后复用已有节点状态。手工 `connect()`、暂停与退出仍保留在原生模块，供独立 bridge 构建和回归使用。每次安装共用一个进程级用户态节点，前台与 Headless 使用同一所有者；不注册 `VpnService`。入网不等于获得业务权限，实例授权仍由平台授予。

[Go 模块](../../apps/mobile/modules/cetus-tailnet-go/README.md)记录锁定的 Tailscale/Go/gomobile、NDK、ABI、原生接口和升级约束。[网络构建脚本](../../tools/android-env/build-tailnet.ps1)使用仓库内独立缓存，校验依赖、执行离线 Go 回归，再生成双 ABI AAR 并验证 ELF LOAD 段的 16 KiB 页兼容；Android 构建入口会先执行这一步。初次构建需要下载锁定工具链与模块，默认 Go 下载镜像可由脚本参数调整；不会启动或注册真实节点。发布前还需随产品交付上游依赖的许可和 notices。

```powershell
# 只构建原生网络库，不启动节点
pwsh -File tools/android-env/build-tailnet.ps1

# 独立 JVM 回归：代理认证、主机名、暂停代次
pwsh -File apps/mobile/modules/dsh-mobile-native/scripts/test-tailnet.ps1

# 实际 OkHttp HTTPS/WSS：正确/错误 pin、取消、退出与迟到结果
pwsh -File apps/mobile/modules/dsh-mobile-native/scripts/test-tailnet-tls.ps1
```

网络状态保存在 `noBackupFilesDir` 的专用目录，与设备私钥和电脑绑定分离；用户暂停先持久化并退役在途连接，退出还停止状态写入并清理本地网络凭据。启动/登录只有当前原生操作代次可生效。SDK 的日志与 logtail 上传关闭，登录 URL 只短暂交给经校验的系统浏览器入口，不进入业务日志、二维码或诊断。Android 启动前仍须创建可写的私有 `TS_LOGS_DIR` / `TMPDIR`：锁定 SDK 的 `NewLocalBackend` 即便关闭上传，也会调用 `logpolicy.LogsDir`；0.6.3 缺少该环境曾在模拟器复现 `panic: no safe place found to store log state` / SIGABRT。0.6.4 在进入 JNI 前保存活动会话标记，异常退出或进程终止后的下一次启动停用自动恢复，需手动点“连接网络”；旧版启用标记同样不自动恢复，配对与节点登录状态不清空。

受认证的 loopback SOCKS 仅承载 tailnet TCP；不暴露 LocalAPI，不提供公网、LAN、出口节点或通用代理服务。`100.64.0.0/10`、Tailscale IPv6 及当前网络图中的精确 `.ts.net` 名称进入用户态拨号，其他业务端点直接拒绝，不回退系统网络；独立 APK 更新下载仍走自己的更新传输。DNS 在内嵌网络解析，OkHttp 仍校验真实 bridge 的 SPKI；连接池按 pin 和节点代次分开，暂停、退出与旧代次取消 HTTP/WSS，不重放未知业务。`PinnedRequestOptions.signal` 同时贯穿 Node 与 Android 原生取消。

Android 网络观察通过公开的 `ConnectivityManager` / `LinkProperties` 同步初始默认接口并通知 SDK 切网；不读取隐藏 API，不绕过其他 VPN。离线 Go/JVM 与 Kotlin 编译不证明真实网页授权、撤销、Clash、切网、锁屏和进程恢复；按[方案原型门槛](../bridge/plans/tailscale-multi-device-isolation.md#35-单-apk-内嵌网络架构与原型门槛)完成目标设备验收，并记录 APK、内存和电量成本。普通 `fetch`、WebView、NAS 与独立 APK 更新下载器尚未自动接入此网络。

## 平台登录、手机接入与托管连接

构建时同时设置 `EXPO_PUBLIC_PLATFORM_ORIGIN` 和 `EXPO_PUBLIC_PLATFORM_ID`，App 启动即进入强制登录门禁；两者缺一时显示“平台配置或安全存储不可用”，不进入任何业务页面。这两个值是公开构建配置，分别对应唯一的公网 HTTPS origin 和 Gateway 的平台标识。平台 HTTPS 使用 Android 系统网络、系统 CA 和主机名校验，拒绝 3xx；这只走系统网络，不经内嵌 Tailnet。电脑直连使用专用 SPKI pin 和精确 `/mobile/v3` 路径。

门禁实现在[App 入口](../../apps/mobile/App.tsx)：`AccountGate` 用 `useSyncExternalStore(client.subscribeSession, client.getAuthorizedSession)` 订阅平台会话，未登录时只渲染登录页，并在前台恢复与过期定时器上复核绝对到期时间；登录后 `ManagedSession` 驱动 overlay 前台轮询，再由 [`PlatformAdmission`](../../apps/mobile/src/ui/PlatformAdmission.tsx) 承载登记与审核进度，未就绪时只显示“手机接入”。审核通过后 overlay 状态机（[`platform-overlay.ts`](../../apps/mobile/src/agent/platform-overlay.ts) 第 4 行的 idle/unregistered/pending/blocked/enrolling/reporting/ready/retrying）领取一次性 key、启动节点并上报设备，`ready` 才挂载首页。

托管版导航只保留首页（实例与会话面板）、本地助手、设备控制与设置；旧独立电脑配对、电脑管理、旧聊天页与定时计划界面源码保留但不再有入口（见[使用说明](usage.md)）。切换实例或登出会清理业务连接、订阅、预览与待保存文件。原生侧 `PlatformApiTransport.kt` 只用 Android 系统网络做平台 HTTP，`tailnet.go:94` 的 `StartWithAuthKey` 校验 `tskey-auth-` 前缀与主机名后启动，并在 `tailnet.go:104` 拒绝 `TS_AUTHKEY`、`TS_AUTH_KEY`、`TS_CLIENT_SECRET` 等环境覆盖；这些能力只由回归夹具和独立构建使用。

设置页支持登录、手机登记、实例查询、租约申请及本地退出，并展示主业务直连状态。平台业务只有经独立 binding 校验、真实 `/mobile/v3` 握手与持久 scope 后才发布。可信时间与信任锚先持久化成功才生效，登出或切换先持久退役意图并立即围栏内存凭据。缺实例成员与缺手机授权按中心结构化 `reason` 区分显示。设备和宿主启用条件见[阶段 C 实施证据](../gateway/plans/unified-platform-user-permissions/phase-c-evidence.md)。

- 独享仍拒绝携带共享操作权限的握手响应。共享实例验证成功且宿主公布 `session/access/v1` 时，所有者可以按账号 ID 编辑接收者，以读取时的修订提交。接收者只读。界面分别提示生效、修订冲突、权限丢失、中心不可用和结果未确认。新建、分叉和共享写入随请求发送原始操作 ID。结果不明时先刷新核对，客户端不自动重发。共享分叉的确认文案说明创建者拥有默认私有副本，撤销源访问后已复制历史仍然保留。[业务 store](../../apps/mobile/src/store/platform-business.ts) · [共享界面](../../apps/mobile/src/ui/codex/PlatformBusinessPanel.tsx)
- 单会话撤销只淘汰当前认证连接中受影响的会话，清除其历史、待处理项、通知和原生操作，关闭当前会话详情、订阅及内存预览，并拒绝迟到或重放的数据。其他会话继续使用当前连接。重新授权后通过新的认证连接重新读取。同一运行进程中的相同登录及 scope 重连时带上通知游标，合格补收静默入库。原生先核验通知来源 scope、代次、系统启动标记和过期时间，再由前台接收一次性打开动作。冷启动走正常中心授权、绑定和直连握手，在共享模式重新核验通知所带的会话访问修订，通过才定位到设置页的平台会话。系统通知只提供打开操作。审批和问题在 App 内接收实时新增与关闭，可回答当前仍授权的待处理项。[业务 store 回归](../../apps/mobile/test/platform-business-store.test.mjs) · [原生通知](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusNotifications.kt)
- 设置页在宿主公布跟进能力时自动订阅当前会话，并渲染快照及后续事件。宿主没有跟进能力时可手动刷新历史。工作区交付物支持文本预览、完整文件下载和 PDF 查看。宿主提供 Office 转换时可查看转换后的 PDF。所有窗口在当前会话授权下按发布坐标读取并校验版本。下载先保存在内存，经用户选择 Android 目录后才写出副本。切换会话或账号、断开连接和撤销权限会清理 App 中的预览和待保存数据。用户明确保存到目录的副本由该目录管理。[平台会话界面](../../apps/mobile/src/ui/codex/PlatformBusinessPanel.tsx)
- 阶段 D 的共享接入和撤销证据来自隔离夹具。App 回归使用实际握手实现验证状态与围栏，业务响应和传输使用测试夹具。Bridge 的共享准入依赖受协调的测试权威。生产共享与双向转换仍受 A-04/A-05、C20 及宿主阶段 D 条件约束。Android 系统通知、锁屏、进程终止和 Headless 启动仍待真机验收。[App 回归](../../apps/mobile/test/platform-business-store.test.mjs) · [Bridge 隔离准入](../../packages/dsh-mobile-bridge/src/platform-plane.ts) · [启用门槛](../gateway/plans/unified-platform-user-permissions.md)

## 离线交付物查看器

[预览页](../../apps/mobile/src/screens/FilePreviewScreen.tsx)按文件扩展名选择渲染器，复用有界下载与缓存。浏览器代码在 [viewer](../../apps/mobile/src/preview/viewer) 中，通过 [构建脚本](../../apps/mobile/tools/build-preview.mjs)把 DOMPurify、Markdown、Prism、表格 Worker、PDF.js Worker 与字体/CMap/解码数据编入离线资源；修改查看器源码或依赖后，从仓库根运行：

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

## 会话消息附件

[消息附件组件](../../apps/mobile/src/ui/codex/MessageAttachments.tsx)在正文上方显示缩略图和类型卡片；[投影解析](../../apps/mobile/src/chat/parse.ts)仅保留合法持久摘要 ID，不采纳事件中的 URL、路径或内联数据。图片经可选 `session/attachment` 从当前配对的会话读取，协议限额和响应校验统一引用共享包；旧 bridge、缺失引用及非图片文件继续显示元数据。

[图片读取器](../../apps/mobile/src/attachments/message-images.ts)复核每个窗口的身份、偏移、长度、元数据和 EOF，整图 SHA-256 验证通过后生成白名单栅格图片 data URI。读取最多两个并发，缓存按编码后 JS 字符串预算限制为 16 MiB 的内存 LRU，不落盘；虚拟列表行卸载时释放图片消费者，无人使用的排队读取立即取消，在途读取在当前窗口返回后停止后续窗口，仍有其他消费者的同图读取继续共享。页面切换、绑定/连接代次变化清理缓存并阻止旧请求发布。已挂载图片的原生解码内存不属于该字符串缓存预算，实际长列表内存、图片加载和大图返回需新 APK/实际宿主验收。

## 首期通知与后台运行

[通知契约](../../apps/mobile/src/contracts/notifications.ts)隔离界面、运行时策略与 Android 展示；[通知运行时](../../apps/mobile/src/native/notification-runtime.ts)在 bootstrap 接线，复用当前主连接并为其他已启用的电脑管理独立客户端，避免同一配对的主连接与通知连接相互顶替。设置按 `hostId + bindingId` 保存，默认不启用；通知与后台运行开关独立。

用户启用后台连接后，原生前台服务和 Headless JS 定时运行维持进程存活期的心跳、重连与通知操作处理。前台服务使用 `specialUse` 类型，真实用途为用户主动开启的远端电脑连接、待处理交互及手机控制状态；后续商店分发需按当时平台政策重新核对声明和审核要求，不宣称永久保活。服务状态、通知权限与各电脑连接状态分别展示。

通知点击/按钮通过原生操作队列交给同一运行时，校验配对、请求有效期及当前权威状态后处理；导航由 store 在当前连接 ready 后打开，离线时保留目标。App 同步初始 `AppState.currentState` 及后续生命周期；启动先恢复按绑定隔离的持久暂停状态，再决定是否连接当前电脑，避免冷启动短暂复连；读取失败时保留设置页面并显示错误，不自动连接，显式选择/重试也需先成功读取设置。手动断开经运行时持久暂停，普通返回前台不能清除暂停。连续 5 次拨号失败同样写入这个暂停，并停止自动重试；会话页认证卡片下的终止连接复用同一暂停，重新连接会先恢复再拨号。未选中的电脑不会因为当前电脑离线而进入认证。

主会话完成依赖可选 `notification/subscribe`，其恢复与兼容约定见[共享协议 §5.15](../shared/protocol.md)；没有能力的电脑继续使用审批/提问通道。每台电脑可另开“隐藏通知预览”：开启后运行时把标题、正文和快捷按钮改成通用文案，避免在通知栏直接批准看不到内容的请求。原生展示无论该开关是否开启，都设置不含命令或问题的锁屏 `publicVersion`。旧 APK 会忽略未知字段，因此不能把未更新安装上的隐藏开关当成已经生效。系统通知和手机控制提示需要原生构建，JS 导出无法验证服务、通知按钮、跨 App 提示、锁屏及系统设置返回行为。小米 15、Doze、切网、省电限制、通知渠道被关闭和 App 被回收的实际表现仍需真机验收。首期没有超级岛、MiPush 或进程死亡后的独立推送。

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

App 0.6.5 / vc18 已构建并激活到网关更新通道，但 bridge 与 Gateway 服务未替换、手机未安装；旧电脑/绑定/路径偏好及远端来源授权首次升级清理，要求重扫。旧草稿、阅读位置及交付物缓存清理；本地助手、模型账户、本地来源资源与任务保留，不重放未知操作。更新源与业务配对独立。

迁移在 client/control/通知初始化前执行，完成后才写标记，失败中止启动后重试；新电脑/草稿/阅读位置隔离在 tailnet/v2 命名空间。独立[更新源](../../apps/mobile/src/update/source.ts)只保存 HTTPS origin 与 SPKI，有限提取唯一可确认的旧公开源，无业务凭据。

## 本机电脑管理

[电脑存储](../../apps/mobile/src/store/host-store.ts) 的 `index` 数组决定全部配对电脑的顺序；管理页保留完整集合，首页与侧边栏只过滤 `binding.hidden === true`，缺失字段视为显示。顺序、显示偏好和备注名保存在手机安全存储，不新增 bridge/Gateway 协议，也不据显示偏好修改当前电脑、通知连接或资源权限。

[管理页](../../apps/mobile/src/screens/HostSettingsScreen.tsx) 用有序 `hostId + bindingId` 固定手势范围，按实测行高与滚动偏移计算落点，松手预览并等待持久化；换配对、列表变化和卸载取消旧手势。局部偏好写入使用 `HostStore.update` 校验精确绑定，写入队列保护索引；连接成功的时间更新不能带回旧名称/显示字段。解除本机配对同样校验绑定，存储失败时保留页面及错误反馈。相同主机身份重新配对保留本机备注和显示偏好，身份公钥变更不沿用旧偏好。

## 本地会话草稿

[store](../../apps/mobile/src/store/store.ts) 的 `createSession` 只创建 `localDraft` 和 `draft` 路由；首次 `sendChatMessage` 才调用客户端创建接口。草稿按 `hostId + bindingId + workspaceId` 隔离，使用独立本地 ID，不伪造后端 sessionId；配置在首次创建前冻结，成功得到真实 ID 后保留到首次发送完成。`draft` 与 `chat` 渲染同一聊天组件，使物化过程保留输入和附件。

创建调用在派发前登记作用域与操作 token；在途离开、重连或响应未知时禁止普通重建，迟到结果不能清除后续操作的状态。用户显式确认另开只放弃原创建意图，不删除潜在宿主会话。设置/订阅失败复用已知 ID，发送失败沿用现有 requestId 与已提交附件进行重试。文字和创建保护标记通过[草稿仓库](../../apps/mobile/src/store/chat-drafts.ts)在独立安全存储命名空间持久化；创建派发前必须先提交保护标记。重启只恢复文字和阻止重复创建的状态，不恢复发送意图、requestId、附件 URI 或已上传引用；已知会话 ID 的原位重试仅保留在当前进程，重启后需通过既有会话进入或显式另开。不要用标题、会话列表差集或最近连接推测创建结果。

[输入持久化控制器](../../apps/mobile/src/store/composer-persistence.ts)约 500 ms 合并写入，后台/卸载尝试 flush，发送前等待保存；准备阶段立即锁定输入、附件增删及重复发送，保存失败释放锁并保留输入。异步恢复不能覆盖新输入，发送完成按正文条件清理，旧清理不能复活已发送草稿或删除新编辑。最多 30 份、单份 32768 UTF-16 字符、JSON 总量 256 KiB；优先回收旧普通草稿，创建保护记录不淘汰。损坏或未知格式保留原数据并报错，解除绑定按精确 host/binding 清理并拒绝晚到写入。UI 恢复附件时只提醒重选，不保存 URI、附件字节、上传 ID 或权限。系统突然结束进程时，尚未到达写入窗口的编辑可能丢失。

## 系统语音草稿

[语音契约](../../apps/mobile/src/contracts/speech.ts)通过可选 deps 在 bootstrap 接线；[运行时](../../apps/mobile/src/speech/runtime.ts)由每个聊天输入页持有，区分 idle/starting/listening/transcribing。requestId、电脑/绑定/路由/连接代次/会话范围和每次输入修订共同限制结果；编辑后再改回相同文字也会作废旧识别。仅终态文字在原草稿未改变时追加，经既有持久化保存，始终由用户发送。麦克风按钮先展开说明，开始按钮才请求权限。运行时区分能力探测、权限等待和原生识别：仅同一次权限等待可跨系统弹窗造成的暂时 pause，授权后还必须等待前台恢复；真正切后台、切换、发送、取消、卸载和超时退役请求，旧回调不能回写。

[原生系统识别](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusSpeechRecognizer.kt)使用 Android SpeechRecognizer，不增加识别依赖、音频文件或后台录音服务。[权限门控](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/SpeechPermissionGate.kt)在主线程以 requestId 绑定权限请求，`speechPrepare` 等待 Activity 恢复后才返回 granted；Activity stop/destroy、显式取消和超时淘汰等待。识别开始还复核前台、锁屏和实际录音权限。能力探测同时检查成品权限声明，并查询所有导出且启用的 `RecognitionService`（优先系统语音输入设置选中的组件），Android 12 起也支持系统提供的设备端识别器。没有服务时界面可打开 `android.settings.VOICE_INPUT_SETTINGS`，失败再搜索应用商店。监听与收尾分别有 60 秒/15 秒上限，服务可自行联网；页面提前披露。旧 APK 缺 `speechPrepare` 或系统无服务时明确降级，需新 APK 验证首次授权、拒绝后设置恢复、厂商回调、切后台与语种支持。入口目前仅在 ChatScreen，不宣称本地助手已有语音输入。[Expo 配置](../../apps/mobile/app.json)明确声明录音权限；最后执行的[语音权限插件](../../apps/mobile/plugins/withSpeechPermission.js)清除旧增量 prebuild 遗留的移除标记。不能将图片选择器的 `microphonePermission` 设为 `false`，否则它会强制移除原生模块的权限声明。发版须从最终 APK 核实 `RECORD_AUDIO`，源码声明或 Kotlin 编译通过不能替代此检查。

## 手机任务暂停与原 owner 续接

[统一服务](../../apps/mobile/src/device/control-service.ts)只向手机管理界面开放带 expectedGeneration 的 pauseTask/resumeTask。暂停同步围栏旧工作，使用非终态原生 invalidateTask，推进 generation 并清理内容/请求/旧凭据、释放租约；副作用不明按 unknown 结算。恢复复核原来源、连接租约、策略、任务期限及有效资源，进入 waiting_continuation，复用既有一次性凭据供原 owner 消费，不引入远端暂停/恢复 RPC。

[本地 owner](../../apps/mobile/src/agent/task-owner.ts)保留逻辑目标并中断当前模型 turn，抑制旧结果/历史回调；续接后新模型上下文要求观察，离线技能不自动重放。bridge 同样隔离暂停代次的旧响应、调用 ID、图片变换和待投递通知，成功消费原 owner 凭据后才恢复通知。任务页按钮与服务均校验代次；全局暂停仍终止任务。该链路不保证进程死亡后的恢复，真实模型、权限和设备竞争另验。

## 阅读位置与内容复用

[阅读仓库](../../apps/mobile/src/chat/reading-position.ts)只保存电脑/绑定/会话范围、消息锚点、是否跟随最新及展开行 ID，最多 64 个会话、128 KiB 和每会话 64 个展开项。hook 在退出/后台 flush，恢复最多自动取三页，再提供继续入口；标识与序号都需核对，压缩/替换后不凭邻近序号猜锚点。[聊天页](../../apps/mobile/src/screens/ChatScreen.tsx)保留 inverted FlatList，恢复到消息行，不宣称像素级稳定或真机滚动已验收。

[引用模型](../../apps/mobile/src/chat/message-quote.ts)仅接受持久用户/助手正文，插入输入框后仍由用户发送。[导出运行时](../../apps/mobile/src/chat/conversation-export.ts)只接收 `items/hasMore`，最多 1000 条、512 KiB，拒绝超限部分导出；完整预览冻结在[导出面板](../../apps/mobile/src/ui/codex/ConversationExportSheet.tsx)。不传入会话标题/身份、工具/思考/附件或流式临时内容，仍提醒正文可能包含隐私或凭据。原生通过系统 `ACTION_CREATE_DOCUMENT` 写单个 URI，不创建内部缓存、不保存授权、不返回路径；旧 APK 缺可选方法时可预览并提示更新。系统选择器的保存、取消及 ROM 生命周期需设备验收。

## 只读工具卡片

[插件卡片解析](../../apps/mobile/src/chat/plugin-view.ts)只读取工具结果 `meta` 中的 `dsh-mobile/view` 或 `dsh-go/view`。预算为 8192 字节、40 个节点、深度 6。可显示文本、状态、键值和列表；按钮、确认、图片、链接及未知结构整张回退为原结果，不执行插件代码，也不把卡片当成操作已成功。

业务连接仅 mobile/v2 / tailnet / host-local。旧帧加密握手及封装已移除，固定 SPKI 的 TLS 与 bridge 本地签名/证书校验继续执行；不提供旧端兼容。

## 聊天流式发布与 RPC 预算

远端 DSH 聊天仍逐帧交给 reducer 校验 revision、index 和持久事件；仅正常 assistant chunk 的界面状态采用约 32 ms 固定窗口合并，窗口内发布最新完整文本。开始、结束、持久事件、错误及重同步立即发布并清除旧的待发布状态。切换电脑、绑定、会话、连接代次或销毁 store 后，旧定时器不能回写新界面。调度器见 [stream-publisher](../../apps/mobile/src/store/stream-publisher.ts)，接线位于 [store](../../apps/mobile/src/store/store.ts)。此策略减少展示发布次数，不宣称真机帧率或耗电已测量改善。

[聊天历史缓存](../../apps/mobile/src/store/chat-history-cache.ts)保存原始持久事件，按电脑/绑定/hostBootId/会话隔离，不写磁盘、不保存 assistant stream 或订阅 ID。进入会话先用缓存构造预览，再重新订阅；新快照的近期记录、投影和流式基线始终权威，只合并与其连续的旧前缀，完整替换、游标回退或缺口丢弃旧前缀。LRU 最多 8 个会话、每会话 1024 条事件；序列化 UTF-16 大小估算每会话 2 MiB、总计 8 MiB，不等同于真实堆内存上限。撤销、忘记电脑和销毁 store 清理缓存。分页原始游标独立于可见消息和有界缓存推进，只有系统事件的页面及缓存淘汰不会令翻页停滞。历史分页、持久帧和 assistant 帧均校验当前订阅所有权；阅读位置恢复等待新订阅就绪，旧分页不能填入新会话或清除其加载状态。回归见 [store.chat-history-cache.test.mjs](../../apps/mobile/test/store.chat-history-cache.test.mjs)。

[历史行缓存](../../apps/mobile/src/chat/rows-cache.ts)按当前电脑、绑定、会话、连接 generation 和 hostBootId 保留一个投影窗口；immutable `items` 引用未变时只投影临时前缀，不读取历史。结构更新后完整投影并按所有展示输入的引用复用原行和工具组，翻页、压缩替换和重同步依现有 reducer 更新使缓存失效。临时前缀变化仍复制最终 FlatList 数组，不能宣称整次更新 O(1)；真机帧率/内存另验。

[ProtocolConnection](../../apps/mobile/src/protocol/connection.ts) 继续遵守服务端 `maxInFlight`，另设客户端本地 `maxQueuedRequests`，默认 64、可设为 0 禁止等待排队；该值不是新增的线协议字段。`rpc(method, args, timeoutMs?, { signal? })` 的总时限从调用入口计算，包含等待槽位、请求 ID 准备、派发和等待响应。排队满、取消、超时及连接关闭均清理等待者、计时器和槽位；迟到的异步准备不能再派发。取消只结束本地等待，不撤销已经发往电脑的操作。

本地失败通过 `RpcLocalError` 保留 `ClientProtocolError` 兼容，并在 `details` 标明 `dispatchState`（`not_started` / `unknown`）和 `stage`；派发前失败与派发后结果未知分别处理。具体错误码及重试边界见[协议 §4.2](../shared/protocol.md#42-rpc-帧)，不因队列满或本地取消重连，也不把超时当作副作用未发生。

## 本地诊断与 ROM 向导

[诊断契约](../../apps/mobile/src/contracts/diagnostics.ts)与[纯运行时](../../apps/mobile/src/diagnostics/runtime.ts)使用固定枚举和标量白名单，事件环最多 200 条、JSON 最多 128 KiB。各来源独立超时、失败降级，对挂起来源保持单个在途读取；[接线适配器](../../apps/mobile/src/native/diagnostics-integration.ts)只投影连接/通知/任务计数及受限网络元数据，不传入原始帧、控制结果、输入或历史。RPC 增加仅限 App 本地的诊断回调，不改变线协议；回调异常不能影响结算。销毁 store 会清理订阅和诊断事件。

连接快照仅在有效认证连接上发布路径和耗时，断线/切换清空，过期连接回调不能更新新连接。连接耗时覆盖 tailnet 拨号至认证握手，排除会话恢复；应用往返仅采集已有心跳的匹配 pong，不发送额外探测。原生[网络读数](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusNetworkStatus.kt)按模块生命周期注册/注销默认网络回调，API 29+ 的本应用阻断读数由实际回调提供；只输出布尔值，未知省略，不推断 ROM 开关原因、不改变重连策略。预览是采集时快照，心跳往返包含电脑处理时间。

[原生导出](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DiagnosticExporter.kt)再次校验固定 schema 2，重新编码后才通过 `ACTION_CREATE_DOCUMENT` 写到用户选择的单个 document URI；不创建内部缓存、不保存 URI 授权、不返回路径、不上传。旧 APK 缺少可选原生方法时可查看诊断摘要，但不能假定导出可用。

后台向导复用[通知运行时](../../apps/mobile/src/native/notification-runtime.ts)，系统读数和厂商手动核对项分开；厂商元数据不可读不影响系统状态刷新。小米私有设置入口只尝试固定组件，先检查可解析、导出、启用及访问权限，失败回退。manifest 仅增加两个明确的小米设置包查询，不申请广泛应用可见性。向导与系统保存选择器均需新 APK，目标 HyperOS/其他 ROM 的跳转、返回和取消必须设备验收。

## 定时计划与可信插件交互

[计划页](../../apps/mobile/src/screens/SchedulesScreen.tsx)通过[独立控制器](../../apps/mobile/src/schedules/controller.ts)管理既有计划，支持搜索/状态筛选、详情、分页投递记录和完整规则编辑，不提供创建接口。控制器把确认快照、编辑草稿和异步请求绑定电脑/配对/连接作用域；冲突刷新详情但保留草稿，不自动重放写操作。[AppClient](../../apps/mobile/src/protocol/app-client.ts)只按实际协商 caps 开放方法，返回后再次核对原连接，再解码白名单字段。CAS、时区、unknown 和 Host 依赖统一见[协议 §5.16](../shared/protocol.md#516-已有定时计划管理)。

[插件面板](../../apps/mobile/src/ui/codex/PluginInteractionsSheet.tsx)与[交互运行时](../../apps/mobile/src/plugins/interactions.ts)只接受可信 provider 的闭合字段模型；原工具卡片解析仍只读。面板绑定实际聊天会话、连接和前台状态，填入效果额外绑定 draftRevision；请求受理不延长原始点击的 3 秒效果期限。关闭时尽力取消未消费租约，取消/后台/切换后不发布迟到效果；这不能回滚 provider 已产生的副作用。处理时限和租约定义集中在[协议 §5.17](../shared/protocol.md#517-可信插件交互)。

原生 `copyPluginText` 在主线程复核原始 tapExpiresAt、App 前台及 Activity 焦点，只复制有界文字；需 prebuild 后构建新 APK，旧 APK 缺方法时明确提示不可用。当前 App 源码为 `0.6.5` / versionCode `18`，配套 bridge `0.2.0`；本版已构建、上传并激活到网关更新通道，但未安装到手机，bridge 也未替换运行中插件。Host 扩展目前只应用受控副本，运行中宿主未安装；没有本阶段截图或设备实测，不把 Node/Host 副本测试写成 Android 验收。

定向回归可从仓库根执行：

```powershell
node --test apps/mobile/test/schedules.controller.test.mjs apps/mobile/test/ui.schedules.test.mjs apps/mobile/test/plugin-interactions.runtime.test.mjs apps/mobile/test/protocol.stage3.test.mjs
```

## 验证层级

- App Node 测试覆盖 store、协议、聊天投影、UI 模型、授权和更新逻辑。
- [mobile-e2e](../../tools/mobile-e2e/README.md)启动独立真实 DSH/bridge，以 Node 传输跑 AppClient 联调；这不等于 Android UI 验收。
- [离线 UI 预览](../../tools/ui-preview/README.md)使用模拟 HTML，适合交互与排版复核。
- Kotlin / Gradle 编译与[原生 JVM 测试](../../apps/mobile/modules/dsh-mobile-native/scripts/test-control.ps1)覆盖原生构建和纯逻辑；语音授权生命周期使用 `pwsh -File apps/mobile/modules/dsh-mobile-native/scripts/test-speech.ps1`（[脚本](../../apps/mobile/modules/dsh-mobile-native/scripts/test-speech.ps1)）验证授权与恢复前台的两种顺序、后台取消及迟到响应。JVM 脚本依赖本机 JDK 与 Gradle 已缓存的 Kotlin 编译器；实际 ROM、系统选择器、无障碍、Doze/网络恢复仍需设备实测。

历史证据见[手机控制 v2](../archive/handoff/2026-10-27-phone-control-v2.md)与[开屏记录](../archive/handoff/2026-10-27-splash-appearance.md)。发布时记录本次命令、基线、结果及未覆盖环境。
