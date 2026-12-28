# Windows 隔离 Android 构建检查

从仓库根目录执行。使用本机已安装的 Node.js 26、pnpm 工作区、Expo 58、本地 `D:/dev/jdk-17` 与 `D:/dev/android-sdk`。每次执行均在 `.tmp/cet078-*` 下新建独立项目。工具不执行安装、设备访问、发布或上传。

```powershell
node --test --test-isolation=none tools/release/personal-debug.test.mjs tools/release/android-platform.test.mjs apps/mobile/test/private-backup.test.mjs apps/mobile/test/access-switch.test.mjs apps/mobile/test/access.test.mjs
node tools/android-env/personal-debug/prepare.mjs
node tools/android-env/personal-debug/prepare.mjs --bundle
node tools/android-env/personal-debug/prepare.mjs --resources
node tools/android-env/personal-debug/prepare.mjs --autolink
node tools/android-env/personal-debug/prepare.mjs --link
node tools/android-env/personal-debug/ndk-probe.mjs
node tools/android-env/personal-debug/prepare.mjs --assemble
node tools/android-env/personal-debug/prepare.mjs --assemble-make .tmp/cet078-aar-local/cetus-tailnet.aar
```

| 入口 | 可确认的内容 |
| --- | --- |
| 默认 | [只复制源码和资源](isolation.mjs)，调用已安装 Expo 的[预构建函数](prebuild.mjs)，验证生成的 `assets/cetus-platform.json` 精确匹配 `schema=1`、`kind=none`。跳过 CLI 的事件记录套接字。 |
| `--bundle` | 同一副本先用 `managed` 测试预设，再切换到 `none`。使用不可路由的 `.invalid` 测试域和虚构 issuer。每次经 Expo 的嵌入式 Android 导出接口、单工作线程 Metro 和本机 Hermes 编译器生成独立产物，并[校验两种输出](bundle.mjs)。不使用签名或 Gradle。 |
| `--resources` | 用 Build Tools 37.0.0 的 AAPT2 编译生成的资源。把预构建清单中的退役索引摘要和备份配置连同两份 XML、预设资产放入独立 `testOnly` 无代码测试包。一次性调试签名后，核对证书、预设、二进制清单、资源 ID 引用和三套规则各自的九个排除域。无 Activity，不能替代完整合并清单和 App 功能验收。 |
| `--autolink` | 独立运行 [Expo 与 React Native 自动链接检查](autolink.mjs)。在临时 App 下复制原生依赖，重新解析并逐项比较两份清单。可单独排查模块缺失、版本变化及插件或 CMake 路径越界，不启动 Gradle。 |
| `--link` | 离线运行 Gradle 的 `processDebugResources`、`mergeProjectDexDebug`、`mergeLibDexDebug`、`mergeDebugAssets`。用 AAPT2 读回真实调试应用的二进制清单、退役索引和备份规则。用 `dexdump` 确认应用入口及个人传输、撤权、服务、通知、保存目录选择类均在对应输出中唯一定义。随后用 Expo 插件的预设写入函数在同一工程从空预设切至托管测试预设再清空，逐次重新合并并核对字节。没有签名、APK、C++ 编译或设备运行。 |
| [NDK 探测](ndk-probe.mjs) | 直接用 NDK 27.1.12297006 对 CMake 3.22.1 的 C 与 C++ ABI 探测源码分别编译和链接。核对 arm64-v8a、x86_64 两种架构、指针宽度、字节序与 16 KiB 对齐。不启动 Ninja，不执行产出的 Android 代码。 |
| `--assemble` | 包含 `--autolink` 检查。使用现成的 Tailnet AAR、Gradle 9.4.1 本地分发和 `.tmp/gradle-home/caches` 只读依赖缓存，离线尝试 `:app:assembleDebug`。成功后核验 APK 的调试签名与预设。调试包依赖 Metro，不包含 Release 的 JS 包检查。旧缓存 AAR 不能证明新 Go 代码已编入。 |
| `--assemble-make` | Windows 上 Ninja 停在 ABI 探测时，可在私有工程用 [NDK 自带 Make](make.mjs) 调度 CMake。先链接真实应用资源、生成自动链接代码和 DEX，再编译双架构应用、SVG 和 Expo 目标，最后让 Gradle 从调试源集打包。核对原生库条目、机器架构、对齐与可执行段。此入口只使用空预设。 |

若已在仓库 `.tmp/` 下独立构建并检查本次 Go 源码的 `cetus-tailnet.aar`，可以把该文件作为 `--link`、`--assemble` 或 `--assemble-make` 的唯一附加参数，例如 `node tools/android-env/personal-debug/prepare.mjs --link .tmp/cet078-aar-local/cetus-tailnet.aar`。工具只复制到本轮私有项目并逐字节核对，不覆盖原工程的 AAR。该路径仅为示例，不能指向其他文件名、链接或外部目录。

`--assemble-make` 使用本机锁定的 React Native 0.88.0、Expo 58、Prefab CLI 2.1.0、Android API 24、NDK 27.1.12297006 和 CMake 3.22.1。依赖及参数来自该版本 Gradle 调试工程。变更工具链后需重新核对。两个架构均核验完成才在本次 App 和 Expo 原生模块副本的 Gradle 配置末尾加入调试源集配置，禁止在线和其他任务。Expo 自带的核心库继续由其调试源集打包，WebView 的对象文件由应用目标链接。最终逐个比对应用、SVG、Expo 模块及 Go 库与 APK 中的可执行代码。不能据此推断原始 Ninja 调度、正式签名、独立启动或实机加载通过。

### 在 Windows 单独核验原生模块

在项目根目录把 `-Aar` 换成本轮实际构建并核对过的本机 AAR。以下命令只依赖本机 JDK 17、Android API 36、已缓存的 Gradle 依赖、Expo 核心模块调试类及原生模块资源 ID。可通过 `-JdkRoot`、`-SdkRoot`、`-GradleCache` 指定本机工具路径。缺少依赖时终止，不会下载或回落到旧的 Tailnet 类。

```powershell
pwsh -File tools/android-env/personal-debug/test-native.ps1 -Aar .tmp/cet078-aar-local/cetus-tailnet.aar
```

[离线 JVM 入口](test-native.ps1)在新目录中提取依赖，核对 `Node` 和 `Tailnet` 类的唯一来源，编译 `main` 与 `pushNone` 的 Kotlin 源码，运行接入、扫码、撤权、提醒及既有传输策略测试。识别类和编译 Kotlin 无法验证 Android 的 JNI 实际运行、FCM、系统密钥库或安装包。

[入口](prepare.mjs)停用 dotenv，使用独立工具用户目录和清空后按需填入的环境变量。Node 预构建仅能写入副本、临时目录和专属用户目录。每轮检查实际生成的 Android 清单、旧版备份、云备份和设备迁移排除规则，及预设资产目录。身份与本地偏好仍在原位置，系统备份和设备迁移不再包含这些数据。OEM 设备的实际行为仍需真机复验。

双预设导出沿用 App 的 Metro 配置，将模块查找和文件图指向已安装的只读 pnpm 依赖及协议包。禁用文件监听，不启动开发服务。检查 JS 和 Hermes 字节码中的原生预设读取、安装探测和切换方法，拒绝旧平台环境变量名、测试预设值和私钥头。输出分别保存在本轮副本的 `tmp/managed`、`tmp/none`，以相同相对文件名编译后，JS 和 Hermes 字节码须各自逐字节一致，只有独立预设资产随模式改变。资源检查仅覆盖资产清单与已知标记，无法代替全量安全审查。

存在 `.tmp/gradle-user-home/caches/modules-2/metadata-2.107` 时，[离线缓存准备](cache.mjs)复制这份仓库索引和依赖，再用 `.tmp/gradle-home/caches` 补齐缺少的实体。每份实体按 Gradle 内容地址核对，避免硬链接、旧锁和共享写入。内容地址仅校验缓存一致性，依赖来源仍须可信。缺少辅助缓存时直接使用原只读缓存。

Gradle 按仓库标识区分缓存。同一坐标即使已有 JAR，也可能缺少当前仓库的索引。临时初始化脚本强制离线，仅为本次 Android 根工程及其子项目加入已有的阿里云 Maven `google` 和 `public` 仓库标识，供本地索引匹配。没有配置在线回退、替换依赖版本或复制旧初始化脚本。

预构建结束时还没有 Gradle 生成的自动链接清单。工具先在临时工程运行 `resolve` 和 `react-native-config`，再复制原生源码、代码生成输入、插件和本地 Maven 库。跳过旧构建、嵌套依赖和本机签名配置。再次运行同样的解析命令，仅允许包路径按预定位置变化。React Native SDK 和 Node 工具仍从本机依赖读取。自有原生模块必须来自本次 App 副本。

[构建程序](assemble.mjs)还会单独复制 React Native 和 Expo 自动链接插件源码，替换临时工程的两处插件来源。Gradle 会检查所有包含工程、项目目录和构建输出位于本次副本内。路径检查失败时，应定位缺少的私有副本，不能放行原依赖目录。即使插件 JAR 无需更新，Gradle 也可能重写共享依赖的编译类和执行记录。正常退出会断开依赖联接并移除一次性密钥和 Expo 解包模板内的调试密钥副本。临时目录保留供本次核查，清理时只处理已核实的本次目录。

完整调试包通过 Gradle 后，还须对照当次唯一临时证书，用 AAPT2 回读合并清单和备份资源，核对包名、版本、调试位、相机和网络权限、个人服务与通知入口不导出、任务结束时停止个人服务、FCM 组件禁用且不导出。核对预设，逐份比对 DEX 与 Gradle 的应用、库、外部依赖及全局合成类输出，运行 `zipalign -c -P 16 4`。[原生库检查](native.mjs)核对包内每份库的架构和 ELF 加载段的 16 KiB 对齐，另比对 AAR 与 APK 的 Go 可执行段地址和内容。Make 路径下，用同版 NDK `llvm-strip --strip-unneeded` 独立处理 CMake 产物，再与包内对应库逐字节比较。上述检查通过后仍需在设备实际加载 JNI。

签名覆盖、系统授权、真机安装、冷启动和首条消息需另行授权并按[现场验收](../../mobile-e2e/cet078/README.md)留证。正式 APK 走[既有构建流程](../../../docs/app/development.md#android-开发与构建)。
