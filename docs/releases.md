# 三模块独立版本与发布

状态：当前规范。monorepo 内分别发布 DSH 插件、Android App 和 Gateway；根包及共享 protocol 不形成第四个产品发布。

## 版本与 tag

| 产品 | 包 | 当前源码版本 | Tag |
| --- | --- | --- | --- |
| DSH 插件 | `@dsh-mobile/bridge` | 0.2.0 | `bridge/v0.2.0` |
| Android App | `@dsh-mobile/mobile` | 0.6.5 / versionCode 18 | `app/v0.6.5` |
| Gateway | `@dsh-mobile/gateway` | 0.0.0 | `gateway/v0.0.0` |

上表记录当前源码版本及对应 tag 命名，不表示已经创建 tag 或完成发布。实际创建 tag 要指向包含版本、构建产物与变更记录的已验证 commit；提交、Git 推送、tag、APK 上传和服务部署分别记录授权与结果。

当前工作区已完成 mobile/v2 / tailnet / host-local 的破坏性改造，App 源码随本次发布升到 0.6.5 / versionCode 18；bridge 与 Gateway 源码版本不变（0.2.0 / 0.0.0），bridge 需用本次源码重建并在电脑安装。以下 0.6.3/0.6.4 及其他版本记录保留当时发布事实，历史分发 APK 不包含本轮改造且与新版 bridge 不互通。

### 2026-11-16 App 0.6.5 / versionCode 18 内嵌 Tailscale 破坏性发布

用户授权把 mobile/v2 / tailnet-only 改造打成 0.6.5 / versionCode 18 发到网关更新通道并提交推送。App 从 0.6.4 / vc17 升到 0.6.5 / vc18（执行 `tools/release/module-release.mjs version app 0.6.5 --android-version-code 18 --write`，同步 package.json、app.json 与 `APP_VERSION_FALLBACK`），Expo prebuild 重新生成 Android 工程后构建签名 Release APK。bridge 源码仍为 0.2.0（本次改造随提交进入源码，但未构建发布、未替换运行中插件），Gateway 源码仍为 0.0.0（更新分发与旧认证表清理随提交进入源码，服务未重启、未部署）。源码提交 `f4671be` 已推送到 `origin/master`。

- [下载 0.6.5 / vc18 APK](https://114.132.184.78:8443/v1/updates/apk/dsh-mobile-18.apk)。109346819 字节，SHA-256 `80c66fe4fd61a734cae31cc7f7aab0f98df24f11403a91c57c151d6a5d8eedc0`。JDK 17 + Android SDK 37 的 `:app:assembleRelease -x lint` 通过（10 分 54 秒）；aapt2 核对 `dev.dshmobile.app` / 0.6.5 / vc18、minSdk 24、targetSdk 36；apksigner 验签通过，v2 签名、唯一签名者，证书 SHA-256 `8b57bfdadcca3036b7d380b4f8acc4e01e0d50f65af0c2aba072eca80d68ac26`，与原 Release 证书一致；`zipalign -c -P 16 4` 通过。
- 分发：离线更新清单 598 字节、SHA-256 `dad369c68d2e8c07eb32649ad3bca8b6b197ac2c00eff404f6d5eea2352f1e0e`，自验通过后在网关从 vc17 stage/activate 到 vc18，未重启服务。固定 TLS SPKI `0EdLNe1wtrfaUVFmXm0fo_4A-E0vDHNVTeuIZhsda4o` 下公网清单与本地逐字节一致，并通过 `verifyApkUpdate`：vc17 可更新、vc18 返回 `not-newer`；完整下载 APK 摘要与字节数一致；Range 0–1023 返回 206 且内容匹配；旧 vc17 APK HEAD 返回 200（109519119 字节）；`/health` 200。清单有效期至 2027-02-14T11:40:02.276Z。
- 交付边界：本版升级会清理旧电脑绑定、旧凭据、远端手机授权及部分本地会话缓存，并要求重新扫码配对；本地助手、模型设置、DSH 会话/项目与交付物目录保留，未知副作用不重放。手机尚未安装，运行中 bridge/Gateway 未替换，生产数据迁移与真实节点、双手机、Clash 验收未执行。未创建 tag。自动化结果见[App 变更记录](../apps/mobile/CHANGELOG.md)。

### 2026-11-16 App 0.6.4 / versionCode 17 恢复发布

用户安装 0.6.3 后报告点击“连接网络”闪退并持续复现。Android 36 x86_64 模拟器在同一按钮路径复现 `panic: no safe place found to store log state` / SIGABRT：SDK 即使关闭日志上传也要求可写的日志状态目录。0.6.4 在 SDK 启动前建立和验证应用私有目录，并把未正常结束的网络会话标记为需要手动恢复，阻止保存的启用状态重复触发原生崩溃。

- [下载 0.6.4 / vc17 APK](https://114.132.184.78:8443/v1/updates/apk/dsh-mobile-17.apk)。109519119 字节，SHA-256 `4d5968b7d83abe0c2b9122e829b5aaed5b84039838bd3ab676bf4e3b9b3715ef`。aapt2 核对 `dev.dshmobile.app` / 0.6.4 / vc17，minSdk 24、targetSdk 36；apksigner v2 及 `zipalign -c -P 16 4` 通过，签名证书与原版本相同。最终 APK 两种 ABI 均包含私有目录修复，Go AAR 双 ABI 16 KiB ELF 检查通过。
- 保留 0.6.3 崩溃数据覆盖安装：升级后未再循环退出；真实界面点击连接进入 SDK“等待网络登录”；强制结束再启动停留在可操作的失败状态，手动连接后再次进入等待登录。2 项 Android 界面回归、9 项 JVM 回归及 Go 离线/SDK 实际目录选择测试通过。真实手机、网页授权与跨网连接仍待用户复测；本轮没有登录账号或批准节点。
- 沿用已授权的网关手机更新通道，从 vc16 stage/activate 至 vc17。固定 TLS SPKI 下公网清单与本地 521 字节逐字节一致，清单 SHA-256 `91f8b819a27a0632c5f1bc8456983f5edb33aa2c20e8581351c29b9728d89160`；完整 APK 下载摘要与字节数一致，Range 0–1023 返回 206 并匹配本地，旧 vc16 下载及健康检查均为 200。清单对 vc16 可更新，对 vc17 返回 `not-newer`，有效期至 2027-02-14T09:03:57.774Z。
- 如果旧 App 已无法打开，直接覆盖安装恢复 APK，保留应用数据。设置中先点“连接网络”，再点“登录网络”；浏览器返回不代表已联网。异常进程退出后需要手动再次连接。覆盖更新保留原机器绑定，电脑插件未重置，原局域网/Gateway 连接继续有效，不表示已通过 Tailscale。

本次未重启 bridge/Gateway，未创建 Git commit/tag 或推送。本机构建首轮因内存耗尽失败，停止模拟器并改成单 worker 后 Release 构建成功；测试时另行启动隔离的模拟器数据镜像，没有清除原 AVD 或手机数据。

### 2026-11-16 App 0.6.3 / versionCode 16 发布状态

用户要求把本次单 APK 内嵌 Tailscale 网络原型的 App 推到网关供手机更新。App 版本从 `0.6.2` / vc15 升到 `0.6.3` / vc16 并上传生产网关，网关从 vc15 激活至 vc16；随后用户授权提交并推送，源码提交 `71002c1` 已推送到 `origin/master`。未创建 tag；bridge 源码仍为 `0.2.0`，运行中的电脑插件未替换或重启；Gateway 仍为 `0.0.0`，仅使用更新通道 stage/activate，未重启服务。手机尚未安装。

- [下载 0.6.3 / vc16 APK](https://114.132.184.78:8443/v1/updates/apk/dsh-mobile-16.apk)，[签名更新清单](https://114.132.184.78:8443/v1/updates/apk/manifest)。APK 109519119 字节，SHA-256 `b06ff0cbd259cf9a5c00afe379d3a1453be4c575e6834c33619c32f7f504857d`。aapt2 核对包名 `dev.dshmobile.app`、versionName `0.6.3` / versionCode `16`、minSdk 24、targetSdk 36。apksigner 验签通过，v2 签名、唯一签名者，证书 SHA-256 `8b57bfdadcca3036b7d380b4f8acc4e01e0d50f65af0c2aba072eca80d68ac26`，与旧版一致。
- 本版新增内嵌 Tailscale 用户态网络：APK 只带 `arm64-v8a` 与 `x86_64`，两者 `libgojni.so` 的 ELF `LOAD` 段 `p_align` 均为 16384，`zipalign -c -P 16 4` 通过，可适配 16 KiB 页设备。
- 更新清单离线签名自验、网关 stage/activate 及公网回读通过。公网清单与本地逐字节一致：555 字节，SHA-256 `99e7812e62199af7f17753e7ff0f6da4484691ed7ad04e82e67fa9ca84f2ed62`。固定 TLS SPKI `0EdLNe1wtrfaUVFmXm0fo_4A-E0vDHNVTeuIZhsda4o` 下完整下载 APK 的摘要及字节数一致；Range 0–1023 返回 206 并匹配本地，旧 vc15 APK 仍为 200 / 103101040 字节，健康检查 200。清单对 vc15 验签可更新，对 vc16 返回 `not-newer`。有效期至 2027-02-14T06:55:37.333Z。
- 发布时默认签名私钥目录在本机不存在，按工具提示用 `--secrets` 显式指定现有目录；签名公钥与 App 内置的 `UPDATE_SIGNING_PUBLIC_KEY` 一致，未发生密钥轮换。

本轮 APK 是 S1a 原型：真机授权登录、单 APK 访问电脑、Clash 与 Android 后台策略等现场验收仍未完成，完整 S1 的缓存与多手机范围也未收口。

### 2026-11-15 App 0.6.2 / versionCode 15 发布状态

用户授权提交并推送当前改动，再把 App `0.6.2` / vc15 的签名 APK 推送生产网关。源码提交 `7b2f08f` 已推送到 `origin/master`。网关从 vc14 激活至 vc15；bridge 源码仍为 `0.2.0`，其中第一条消息前的技能列表改动随源码提交，但运行中的电脑插件未替换或重启。Gateway 仍为 `0.0.0` 且未重启。不创建 tag。手机尚未安装。

- [下载 0.6.2 / vc15 APK](https://114.132.184.78:8443/v1/updates/apk/dsh-mobile-15.apk)，[签名更新清单](https://114.132.184.78:8443/v1/updates/apk/manifest)。APK 103101040 字节，SHA-256 `e8e946e60a52b99b4775b0e1595e39a034d55df8def82f81b59c88ec7f0e3bb8`。aapt 核对包名 `dev.dshmobile.app`、versionName `0.6.2` / versionCode `15`，最终 APK 包含 `RECORD_AUDIO` 与 `android.speech.RecognitionService` 查询。apksigner 验签通过，v2 签名、唯一签名者，证书 SHA-256 `8b57bfdadcca3036b7d380b4f8acc4e01e0d50f65af0c2aba072eca80d68ac26`，与旧版一致。
- 更新清单离线签名自验、网关 stage/activate 及公网回读通过。公网清单与本地逐字节一致：654 字节，SHA-256 `5d13ca2b44398603c85d1cd4e53f8976ee42061cc6be4826613e82b32ee05d48`。固定 TLS SPKI `0EdLNe1wtrfaUVFmXm0fo_4A-E0vDHNVTeuIZhsda4o` 下完整下载 APK 的摘要及字节数一致；Range 0–1023 返回 206 并匹配本地，旧 vc14 APK 仍为 200 / 103096592 字节，健康检查 200。有效期至 2027-02-13 10:33:59.894 UTC。

第一条消息前的技能列表要等电脑端实际加载本次 bridge 改动后才生效。语音服务、ROM 和真机安装另行验收。本轮 Release 构建在工作区 Gradle 缓存和临时目录中完成，因为当前 Java 进程不能写用户目录下的 Gradle 家目录和系统临时目录。

### 2026-11-11 App 0.6.1 / versionCode 14 发布状态

用户授权提交当前改动，并把 App `0.6.1` / vc14 的签名 APK 推送生产网关。网关从 vc13 激活至 vc14；bridge 源码仍为 `0.2.0`，其中运行中切换权限的改动随本次提交，但运行中的电脑插件未替换或重启。Gateway 仍为 `0.0.0` 且未重启。不创建 tag、不推送 Git，手机尚未安装。

- [下载 0.6.1 / vc14 APK](https://114.132.184.78:8443/v1/updates/apk/dsh-mobile-14.apk)，[签名更新清单](https://114.132.184.78:8443/v1/updates/apk/manifest)。APK 103096592 字节，SHA-256 `d91be70fb7c23d6ad1ee7825ccb8c0d269ccae00c9a5630256a5dcec704b89cc`。aapt2 核对包名 `dev.dshmobile.app`、versionName `0.6.1` / versionCode `14`，最终 APK 包含 `RECORD_AUDIO` 与语音识别服务查询。apksigner 验签通过，v2 签名、唯一签名者，证书 SHA-256 `8b57bfdadcca3036b7d380b4f8acc4e01e0d50f65af0c2aba072eca80d68ac26`，与旧版一致。
- 更新清单离线签名自验、网关 stage/activate 及公网回读通过。公网清单与本地逐字节一致：576 字节，SHA-256 `5a77f2b39fb636d32810f6e9b60e1caa20413cd8ec51fc7d420b62212b3251cf`。固定 TLS SPKI `0EdLNe1wtrfaUVFmXm0fo_4A-E0vDHNVTeuIZhsda4o` 下完整下载 APK 的摘要及字节数一致；Range 0–1023 返回 206 并匹配本地，旧 vc13 APK 仍为 200 / 103089004 字节，健康检查 200。清单对 vc13 验签可更新，对 vc14 返回 `not-newer`。有效期至 2027-02-09 02:42:10.121 UTC。

聊天历史缓存只存在 App 进程内存；运行中权限切换要等电脑端实际加载本次 bridge 改动后才生效。语音服务、ROM 和真机安装另行验收。

### 2026-11-05 App 0.6.0 / versionCode 13 发布状态

用户授权完成定时任务查看/管理及可信插件交互、提交并将新 APK 推送网关。功能提交 `c08ca2b`，最终 APK 源码基线 `b2d9df7`（补齐 Expo 合并后的语音录音权限）。App `0.6.0` / vc13 已通过签名 Release 构建并在网关从 vc12 激活至 vc13；bridge `0.2.0` 源码及 `lib` 已提交，Gateway 沿用 `0.0.0` 且未重启。不创建 tag、不推送 Git。手机尚未安装，42 项[真机验收清单](app/acceptance-0.6.0.md)均待用户执行。

- [下载 0.6.0 / vc13 APK](https://114.132.184.78:8443/v1/updates/apk/dsh-mobile-13.apk)，[签名更新清单](https://114.132.184.78:8443/v1/updates/apk/manifest)。APK 103089004 字节，SHA-256 `7f719ebce0f3cfc926ee3459417c6adb6459ceb8f6fc9aab603bbeec01aff4b9`。aapt2 核对包名 `dev.dshmobile.app`、versionName `0.6.0` / versionCode `13`，最终 APK 包含 `RECORD_AUDIO` 与语音识别服务查询。apksigner 验签通过，唯一签名证书 SHA-256 `8b57bfdadcca3036b7d380b4f8acc4e01e0d50f65af0c2aba072eca80d68ac26`，与旧版一致。
- 更新清单离线签名自验、网关 stage/activate 及公网回读通过。公网清单与本地逐字节一致：613 字节，SHA-256 `36c66d78987a22b962c1794baf4dea4338d6e5eb719026607bf332e6645235d9`。使用既有固定 TLS SPKI 校验，完整下载 APK 的摘要及字节数一致；Range 0–1023 返回 206 并匹配本地，旧 vc12 APK 仍为 200 / 102953840 字节，健康检查 200。清单在当前 vc12 验签可更新，当前 vc13 返回 `not-newer`。有效期至 2027-02-03 03:26:23.476 UTC。
- 自动化结果：App 1801 项、protocol 80 项、bridge 458 项、Gateway 85 项、发布工具 58 项通过；App / bridge / Gateway 类型检查、版本预检及文档链接检查通过。宿主扩展在真实模块副本的 10 项测试及 bridge 集成验证通过；既有原生逻辑 JVM 回归基线 156 项通过，最终原生实现另经 Release 编译验证。首次成品检查发现录音权限缺失，该成品未上传；修复后真实 Expo 插件链的 3 项权限配置回归纳入最终 App 全量测试，并重新构建及检查上述最终 APK。

完整计划启停、立即运行及 CAS 删除仍需在电脑端实际加载新版 bridge，并按[调度扩展指南](../tools/host-extensions/schedule-v1/README.md)停止宿主、备份代码与数据、安装对应 `0.2.1-rc.2` 扩展后重启；本轮没有更改运行中的宿主或自动重启它。交互卡片需要会话有可信 provider 注册，可按[bridge 开发指南](bridge/development.md)加载测试演示。APK 更新不代替电脑端安装，也不表示 ROM、语音提供商、复制、无障碍或后台真机验收通过。

### 2026-11-03 App 0.5.7 / versionCode 12 发布状态

本轮仅发布 App，bridge 仍为 0.1.0，Gateway 仍为 0.0.0。手机在 0.5.6 上打开交付物失败后重新构建 APK 并上传网关；不创建 tag、不推送 Git。签名 Release 构建、aapt2 版本核对、release 证书核对、离线清单自验及网关 stage/activate 已完成，网关由 0.5.6 / vc11 激活至 0.5.7 / vc12，旧 APK 保留，网关未重启。公网清单、完整 APK 下载摘要与字节数均与本地一致。产物记录在[App 变更记录](../apps/mobile/CHANGELOG.md)。[下载 0.5.7 / vc12 APK](https://114.132.184.78:8443/v1/updates/apk/dsh-mobile-12.apk)，[签名更新清单](https://114.132.184.78:8443/v1/updates/apk/manifest)。0.5.6 在缓存改名完成前读取了文件大小，因此提示 `cached deliverable byte count does not match download`。本轮只跑了交付物回归，没有安装到真机。

### 2026-11-03 App 0.5.6 / versionCode 11 发布状态

本轮仅发布 App，bridge 仍为 0.1.0，Gateway 仍为 0.0.0。用户授权修复加密握手后重新构建 APK 并上传网关；不创建 tag、不推送 Git。签名 Release 构建、aapt2 版本核对、release 证书核对、离线清单自验及网关 stage/activate 已完成，网关由 0.5.5 / vc10 激活至 0.5.6 / vc11，旧 APK 保留，网关未重启。公网清单、完整 APK 下载摘要与字节数均与本地一致。产物记录在[App 变更记录](../apps/mobile/CHANGELOG.md)。[下载 0.5.6 / vc11 APK](https://114.132.184.78:8443/v1/updates/apk/dsh-mobile-11.apk)，[签名更新清单](https://114.132.184.78:8443/v1/updates/apk/manifest)。0.5.5 在 Hermes 上生成加密临时密钥时缺少 `crypto.getRandomValues`，只会影响已声明 `e2ee/v1` 的电脑端；本版改为使用 `expo-crypto`。真机安装另做。

### 2026-11-03 App 0.5.5 / versionCode 10 发布状态

本轮仅发布 App，bridge 仍为 0.1.0，Gateway 仍为 0.0.0。用户授权构建 APK 并上传网关；不创建 tag、不推送 Git。签名 Release 构建、aapt2 版本核对、release 证书核对、离线清单自验及网关 stage/activate 已完成，网关由 0.5.4 / vc9 激活至 0.5.5 / vc10，旧 APK 保留，网关未重启。公网清单、完整 APK 下载摘要与字节数均与本地一致。产物记录在[App 变更记录](../apps/mobile/CHANGELOG.md)。[下载 0.5.5 / vc10 APK](https://114.132.184.78:8443/v1/updates/apk/dsh-mobile-10.apk)，[签名更新清单](https://114.132.184.78:8443/v1/updates/apk/manifest)。本版包含 vc9 之后尚未发布的草稿/阅读恢复/引用导出，以及只读工具卡片、通知预览隐藏和可选帧加密。旧 APK 不声明 `e2ee/v1`，已重启电脑端对旧客户端保持明文；卡片、预览隐藏和加密需要安装本 APK。真机安装与小米 15 验收另做。

### 2026-10-30 App 0.5.4 / versionCode 9 发布状态

本轮仅发布 App，bridge 仍为 0.1.0，Gateway 仍为 0.0.0。用户授权构建 0.5.4 APK 并上传网关；不创建 tag。签名 Release 构建、版本与签名核对、离线清单自验及网关 stage/activate 已完成，网关由 0.5.3 / vc8 激活至 0.5.4 / vc9，旧 APK 保留。公网清单逐字节一致、TLS SPKI、签名、完整 APK 字节数及摘要、Range 下载均已验证通过，网关健康检查正常且未重启；产物与测试证据集中记录在[App 变更记录](../apps/mobile/CHANGELOG.md)。[下载 0.5.4 / vc9 APK](https://114.132.184.78:8443/v1/updates/apk/dsh-mobile-9.apk)，[签名更新清单](https://114.132.184.78:8443/v1/updates/apk/manifest)。验证基线为 `9a340b4` 加本次版本元数据与记录。

本版包含 vc8 之后的本地诊断包、ROM 后台向导、屏幕出站脱敏，以及动作核验、流式合并、RPC 预算、附件卡片、电脑管理和本地草稿等已合入未发布能力。旧电脑端仍可聊天；屏幕脱敏与诊断导出需要新 APK。真机安装与小米 15 验收另做。

### 2026-10-28 App 0.5.3 / versionCode 8 发布状态

本轮仅发布 App，bridge 仍为 0.1.0，Gateway 仍为 0.0.0。用户授权提交当前改动并将新 APK 上传网关；不创建 tag、不推送 Git。签名 Release 构建、版本与签名核对、离线清单自验及网关 stage/activate 已完成，网关由 0.5.2 / vc7 激活至 0.5.3 / vc8，旧 APK 保留。公网清单逐字节一致、TLS SPKI、签名、完整 APK 字节数及摘要、Range 下载均已验证通过，网关健康检查正常且未重启；产物与测试证据集中记录在[App 变更记录](../apps/mobile/CHANGELOG.md)。[下载 0.5.3 / vc8 APK](https://114.132.184.78:8443/v1/updates/apk/dsh-mobile-8.apk)，[签名更新清单](https://114.132.184.78:8443/v1/updates/apk/manifest)。验证基线为 `4016cb1` 加本次已验证工作区，变更与证据纳入此次提交。

本版包含 vc7 后新增的首期消息/后台连接、会话目标管理、输入区与队列交互等变化，详见[App 变更记录](../apps/mobile/CHANGELOG.md)。完成提醒要求电脑端广告 `notification/subscribe`，目标管理按 `session/goal/get` / `session/goal/update` 能力开放；旧电脑端仍可聊天并处理已有审批/提问。若宿主仍加载旧 bridge 产物，更新 App 不会自行更新或重启宿主插件。

真实小米 15 的锁屏、Doze、切网、后台持续时间、通知点击与快捷处理、手机控制提示和停止仍待真机验收；本轮构建或网关投递不等于已在手机安装或通过设备验收。首期不含超级岛、MiPush 和进程回收后的独立推送。

三个产品分别按稳定 `X.Y.Z` 管理，不强制同步版本。独立发布命令目前只接受稳定版本；预发布标记需后续扩展工具。Android versionCode 单调递增；同一 versionName 的内部重建仍需更高构建号，正式发布 tag 不复用、不覆盖，已占用时升新的产品版本。

## 模块命令

从根目录执行：

```powershell
pnpm release:list
pnpm release:check
pnpm release:check app --json
```

检查包版本与运行时常量；App 另外检查 Expo 配置、构建号和现有生成 Android 工程；bridge/Gateway 已有 `lib/types.js` 时检查其中的编译版本。检查不会执行构建或证明旧 APK 的版本。

| 模块 | 构建 | 类型检查 | 测试 |
| --- | --- | --- | --- |
| bridge | `pnpm build:bridge` | `pnpm typecheck:bridge` | `pnpm test:bridge` |
| App | `pnpm build:app` | `pnpm typecheck:app` | `pnpm test:app` |
| Gateway | `pnpm build:gateway` | `pnpm typecheck:gateway` | `pnpm test:gateway` |

模块 build 会先构建 protocol。App build 调用 Windows PowerShell 生成 Release APK，需要 Android 工具链与签名；仅导出 JS 用 `pnpm --filter @dsh-mobile/mobile export:android`。共享协议改动需额外跑 `pnpm test:protocol` 和全部消费者测试。发布工具自测 `pnpm test:release`，文档检查 `pnpm docs:check`。

## 更新版本

版本命令默认只预览，显式 `--write` 才修改版本源：

```powershell
pnpm release:version bridge 0.2.1
pnpm release:version bridge 0.2.1 --write

pnpm release:version app 0.6.3 --android-version-code 16
pnpm release:version app 0.6.3 --android-version-code 16 --write
pnpm --filter @dsh-mobile/mobile prebuild

pnpm release:version gateway 0.1.0
```

这些是下一版本的示例，不表示需要同时发布。App 同步 package.json、app.json 和版本 fallback；bridge/Gateway 同步 package.json 与版本常量。更新后重建并检查跟踪的 `lib`，不直接修改生成 Android 工程或旧 APK。

运行时版本对齐仅修正元数据来源，不自动重启已安装插件/网关，也不覆盖手机安装包。

## 发布顺序

1. 只选择本次要发布的模块，更新其 CHANGELOG 和文档；列清共享协议、宿主及其他模块的兼容要求。
2. 更新版本元数据，按上述顺序构建、类型检查、测试。Android 另做 APK 版本/签名检查和对应真机验收；Gateway/bridge 做需要的宿主、连接或部署验证。
3. 记录测试环境、commit 基线、产物摘要、失败/跳过和剩余限制。构建产物与版本变更一起评审并提交。
4. 在已提交的干净工作区运行准备命令：

   ```powershell
   pnpm release:prepare bridge
   pnpm release:prepare app --json
   pnpm release:prepare gateway --ref HEAD
   ```

   每次只需为实际发布的模块执行。prepare 校验目标为当前 HEAD、工作区干净、commit 内版本一致以及 tag 尚未存在；输出精确 commit 与人工 tag 命令，不自动执行 Git 变更，也不自动运行测试。
5. 按输出为已验证 commit 创建对应模块的 annotated tag。推送、发布包、上传 APK 和部署是独立显式动作。

prepare 的 `checks: not-run` 表示仅做版本/Git 预检，不是测试通过证明。未跟踪文件也会使发布准备失败；应先判断并整理文件，不能为通过预检自动删除用户文件。任意构建更新了产物都需提交后重新 prepare。

## 产品交付内容

- **bridge**：当前 bundle 元数据、client 和 `lib`；保留 `workspace:*` 依赖构建/打包要求，实际分发前核对依赖与 DSH `engines`。安装与真实宿主验证见[插件指南](bridge/development.md)。
- **App**：已签名 APK、版本和构建号、摘要、离线签名更新清单。使用 [publish](../tools/release/publish.mjs) 在本地产生签名清单；具备当前管理员身份后从 `/console/releases` 将 APK 和原始清单上传到同一草稿。Gateway 验证更新清单签名、APK 实际 `android:versionCode`、Android 包签名和预期证书。按[网关运维](gateway/operations.md#发布写者与下载接管)配置 `apksigner` 与公钥信任。校验后记录操作 ID 并提交发布，立即走匿名更新检查和下载，比对签名与实际字节。撤回使用新操作 ID。响应丢失按原 ID 对账。旧 [upload CLI](../tools/release/upload.mjs) 已停用。
- **Gateway**：当前编译产物与 protocol 依赖、运行配置与部署资产。数据库迁移/备份、在线连接和凭据处理见[网关运维](gateway/operations.md)。

相关文件：[发布工具](../tools/release/module-release.mjs)、[版本检查测试](../tools/release/module-release.test.mjs)、[兼容规则](shared/compatibility.md)。
