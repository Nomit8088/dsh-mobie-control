# 端侧 Agent 运行时调研（期望 3：App 不依赖远端 DSH 也能执行操作）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 调研范围：**端侧 Agent 运行时**的可行性与取舍——即"设置备忘录 / 找照片 / 订票"这类操作，能否以及如何由 App 自身（而非电脑上的 DSH）完成。
> 目标读者：要在 `apps/mobile` 内落地端侧工具层与 agent 循环的工程师。
> 工作语言：中文。
> 时间基线：2026-10-24（所有 URL 均为该日期抓取；版本号/机型列表随时效变化）。

## 来源标注规则

- 【官方文档】= 已核实的官方文档页面，附 URL。
- 【真实项目源码/README】= 已核实的仓库源码、包元数据或 README，附 URL 或本地路径。
- 【本机实测】= 本次调研在开发机上直接读取/度量得到的事实（可复现命令见文末）。
- 【推断】= 基于以上三类事实的推理，**未经实机验证**。
- 「未核实」= 本次调研未能确认，落地前必须自行验证。

> 本文与同级文档 [`device-capabilities-android.md`](./device-capabilities-android.md) 的分工：
> 该文档负责**文件访问 / 权限 / 存储接入 / MountPlan**；本文负责**运行时与 agent 循环**。
> 该文档第 5 节「后台存活约束」（Doze、phantom process killer、FGS type、`dataSync` 超时）此前是 TODO，
> 本文 §1.5 给出 phantom process killer 的完整事实，可直接回填。

---

## 0. 结论速览

**一句话推荐（期望 3 该怎么实现）**：
不要试图把官方 `@deepseek-ai/dsh` 原样搬进手机。正确做法是**在 App 内自建一个"工具层 + agent 循环"**：以**纯确定性技能**（Intent / ContentProvider / 快捷方式 / 小组件）作为永不离线的底座，叠加**云端 DeepSeek 直连 + 自建 tool-calling 循环**（有网时覆盖"订票"这类开放任务），再用**端侧小模型**（`llama.rn`）做意图路由与离线降级；`proot` 里跑官方 DSH 只作为**开发者/极客可选的 Tier 4**，不进主路径。

**六个硬结论**：

1. **官方 dsh 原样搬进手机：技术上有路（proot Linux aarch64），工程上不划算。** 本机实测该 npm 包安装后 **693.6 MB**，其中 `@deepseek-ai` scope 占 **479.7 MB**（单是 LibreOffice 一个平台包就 **182.0 MB**）。它依赖多个**平台相关的原生 addon**（koffi、node-addon-require-builtin、node-pty、sharp、ripgrep、sherpa-onnx）。
2. **Termux 原生（非 proot）装 dsh 大概率失败。** Termux 的 `nodejs-lts` 是 **Bionic** 构建（`--dest-os=android`），而 `sharp` 的 linux-arm64 预编译包**显式声明 `libc: ["glibc"]`**，`node-addon-require-builtin` 只有 `-gnu` / `-musl` 两个 Linux 变体——**都不匹配 Bionic**。proot 里的 Ubuntu/Debian 才提供 glibc。
3. **Termux 能跑 shell 的秘诀是"故意不升级 targetSdk"。** `termux-app/gradle.properties` 里 `targetSdkVersion=28`，从而绕开 Android 10 起对 API 29+ 应用的 W^X 限制。**而本仓库的真实产物 Manifest 是 `targetSdkVersion=36` / `minSdkVersion=24`**（已实测，见 §1.6）——**不可能照抄这一招，且无法调优绕过**。这是"内置 Termux / 内置 proot"路线最根本的阻塞点。
4. **Android 12+ phantom process killer 让"常驻引擎"不可靠。** 默认上限 **32 个 phantom 进程，且是所有 App 合计**；`settings_enable_monitor_phantom_procs` 可用 adb 关闭，但**不能作为产品依赖**（需用户开 adb、且会被 device_config 重置）。参考截图里"引擎运行中 / 后台保活"那种体验，在 Android 上只能靠**前台服务（FGS）**支撑，不能靠无界子进程。
5. **Gemini Nano 明确不支持"后台跑引擎"。** ML Kit GenAI 文档写明：仅当应用是**顶部前台应用**时才允许推理，否则返回 `ErrorCode.BACKGROUND_USE_BLOCKED`；且有**按应用配额**（`BUSY` / `PER_APP_BATTERY_USE_QUOTA_EXCEEDED`）。
6. **"订票"这种开放任务，端侧小模型做不了，只有云端档能做。** 端侧 1–2B 模型（Gemma3-1B / Qwen3-1.7B，经 `llama.rn`）能做到的是**受约束的意图路由 + 槽位填充 + JSON/GBNF 约束输出**，适合"找照片 / 建备忘录"；多步、跨 App、需真实网页交互的"订票"必须走云端模型 + 工具循环。

---

## 1. 端侧跑 Node / DSH 本体

### 1.1 本机 DSH 包实测事实（核心证据）

来源：**本机实测**，读取 `C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\`。

| 事实 | 值 |
|---|---|
| 包名 / 版本 | `@deepseek-ai/dsh` **0.2.1-rc.2** |
| 模块形态 | `"type": "module"`（纯 ESM），`bin: lib/bin.js` |
| `package.json` 自身 `engines` | **无**（但依赖树里有硬门槛，见下） |
| 直接 runtime 依赖条数 | ~87 条 `dependencies` + ~57 条 `devDependencies` |
| 已安装的 `@deepseek-ai/*` 子包数 | **304** |
| 顶层 `node_modules` 条目数 | **195** |
| **整包磁盘占用** | **693.6 MB** |
| 其中 `@deepseek-ai` scope | **479.7 MB** |
| 其中 `@deepseek-ai/libreoffice-kit-win32-x64` | **182.0 MB** |
| 其中 `node-pty` | 26.8 MB |
| 其中 `sherpa-onnx-win-x64` | 22.4 MB |
| 其中 `@img`（sharp / libvips） | 19.0 MB |
| 其中 `@vscode`（ripgrep） | 5.2 MB |
| 其中 `@koromix`（koffi FFI） | 1.0 MB |
| 其中 `node-addon-require-builtin-win32-x64-msvc` | 0.3 MB |

**它需要什么运行时能力（从依赖与 README 读出的）**：

- **可写 `$DSH_HOME`**：README 明确 `dsh <name>` 会在 **`$DSH_HOME/profiles/<name>`** 下引导 profile；`bin.js` 从 `@deepseek-ai/dsh-home-paths` 取 `resolveDshHome()`，并 `mkdir`/`writeFile`。【真实项目源码/README】
- **需要 pnpm 子进程**：README 写明 `dsh plugin --profile <name> <pnpm args>` 是"**转发给 pnpm**"；profile 目录自带 `node_modules`。→ 插件管理要能**执行外部进程**。【真实项目源码/README】
- **文件系统 + 文件监视**：`chokidar`（`dsh-fs-local`）做 HMR 监视。
- **子进程 / PTY**：`execa`、`node-pty`（`dsh-subprocess-local`）、`@xterm/headless`。
- **网络**：`dsh-llm-deepseek`（`eventsource-parser` 走 SSE）、`dsh-http-proxy`、`dsh-mcp-client`（`@modelcontextprotocol/client`）。
- **原生 addon（关键阻塞点）**：`koffi`（FFI）、`node-addon-require-builtin`（DeepSeek 自研 N-API addon）、`sharp`、`sherpa-onnx-node`、`@vscode/ripgrep`。

**原生依赖的归属（实测 `package.json` 反查）**：

| addon | 被谁依赖 | 是否 CLI 生产依赖 |
|---|---|---|
| `koffi` | `dsh-fs-local`、`dsh-session-persistence-jsonl`、`dsh-subprocess-local`、`dsh-host-directory-picker-native`、`dsh-win32-process` | **是**（`dsh-fs-local` 在 `dependencies`） |
| `node-addon-require-builtin` | `dsh-app-boot`、`dsh-hmr` | **是**（`dsh-app-boot` 在 `dependencies`） |
| `node-pty` | `dsh-subprocess-local` | 否（devDependency 侧，但 profile 可引入） |
| `sharp` | `dsh-attachment-local` | 否（附件功能） |
| `sherpa-onnx-node` | `dsh-experimental-speech-to-text-sensevoice` | 否（语音功能） |
| `@vscode/ripgrep` | `dsh-tool-fs-search` | 否（搜索工具） |
| `@deepseek-ai/libreoffice-kit` | `dsh-skill-office`、`dsh-office-to-pdf` | **是**（`dsh-skill-office` 在 `dependencies`） |

> 也就是说：**即使只要最小可启动，也必须让 `koffi` 与 `node-addon-require-builtin` 两个原生 addon 能加载。**

### 1.2 linux-arm64 上这些 addon 拿得到吗（逐个核实）

我用 npm registry 元数据逐个核实了 Linux/arm64 变体是否存在：

| 包 | Linux arm64 变体 | 关键约束 | 结论 |
|---|---|---|---|
| `@koromix/koffi-linux-arm64` | ✅ 存在，`3.3.3`，`os:["linux"] cpu:["arm64"]`，解包 **2,328,919 B ≈ 2.2 MB** | 无 `libc` 字段（Koffi 官方称支持 glibc/musl，**本机未核实 bionic**） | glibc 环境可用 |
| `node-addon-require-builtin-linux-arm64-gnu` | ✅ 存在（列在 `optionalDependencies`） | 另有 `-musl` 变体；**无 bionic 变体** | glibc 可用，Termux 不可用 |
| `@img/sharp-linux-arm64` | ✅ 存在，`0.35.5`，解包 542,174 B | **`libc:["glibc"]`，`config.glibc:">=2.28"`，`engines.node:">=20.9.0"`** | 仅 glibc |
| `@vscode/ripgrep-linux-arm64` | ✅ 存在，`1.18.0`，解包 4,772,942 B ≈ 4.6 MB | — | 可用 |
| `sherpa-onnx-linux-arm64` | ✅ 存在（列在 `optionalDependencies`） | — | 可用 |
| `node-pty` | ✅ 自带 `prebuilds/linux-arm64/pty.node`（本机树中已含） | glibc | glibc 可用 |
| `@deepseek-ai/libreoffice-kit` | ❌ **没有 linux 原生变体**（只有 `win32-x64` / `win32-arm64` / `darwin-x64` / `darwin-arm64` / `-wasm`） | 回落到 **`@deepseek-ai/libreoffice-kit-wasm`：解包 152,367,411 B ≈ 152 MB，`engines.node:">=22.19.0"`** | Linux 走 WASM，仍然很大 |

**Node 版本门槛**：`@deepseek-ai/libreoffice-kit` 与 `libreoffice-kit-wasm` 均声明 `engines.node >= 22.19.0`；依赖树中另有 5 个包要求 `>=22.19.0`、2 个 `>=20.19.0`。「未核实」`@deepseek-ai/dsh` 本体是否在启动时强校验 Node 版本（`bin.js` 前 40 行与 `dsh-app-boot` 中只搜到 `engines.dsh`（**插件对 DSH 的版本要求**）校验，未搜到 Node 版本校验逻辑）。

### 1.3 两条端侧 Linux 路线

#### 路线 A：Termux 原生（`pkg install nodejs-lts` 后 `npm i -g @deepseek-ai/dsh`）

Termux 侧的实测事实：

- **`nodejs-lts` 当前版本 = 24.22.1**（`TERMUX_PKG_VERSION=24.22.1`）。【真实项目源码/README：[packages/nodejs-lts/build.sh](https://github.com/termux/termux-packages/blob/master/packages/nodejs-lts/build.sh)】
- **它是 Bionic 构建**：`--dest-os=android`，依赖 `libc++, openssl, c-ares, libicu, libsqlite, zlib`；build.sh 里还专门注明"**不使用共享 libuv**，因为 Android 链接器在 `dlopen()` 时不解析共享库符号"。【同上】
- 因此 Termux 的 Node **没有 glibc**。

**推论（【推断】，置信度高）**：在纯 Termux 里 `npm i -g @deepseek-ai/dsh`，`koffi` 与 `node-addon-require-builtin` 会各自去取 `linux-arm64` 的 **glibc/musl** 预编译包，**在 Bionic 上加载失败**；`sharp` 更是在 npm 元数据层面就声明了 `libc:["glibc"]`。**结论：纯 Termux 路线不可行**（除非自行编译 Bionic 版 addon，成本高且 DSH 每次升级都要重做）。「未核实」：Termux 上是否存在可用的 bionic 兼容 shim（本次未验证）。

#### 路线 B：proot-distro（Termux 内跑 Ubuntu/Debian aarch64）

【真实项目源码/README：[termux/proot-distro README](https://github.com/termux/proot-distro)】

- 能力：**无需 root** 的 chroot-like 环境，直接拉 Docker/OCI 镜像（`proot-distro install ubuntu:24.04`）。
- 原理：`proot` 用 **ptrace** 拦截并改写系统调用路径；不是内核命名空间隔离。
- **它能提供 glibc** → 正好补上 §1.2 里所有 `-gnu` 变体的需求。**这是官方 dsh 在手机上唯一现实的运行环境。**
- README 明确列出的**限制**（对本任务都是硬伤）：
  - **性能**：`proot` 拦截每个系统调用，文件系统密集负载（编译、包管理）明显更慢。
  - **无 systemd / 服务监管**："No background services"——**不能装 init 系统**，只能跑单个长驻进程。
  - **无 cgroups / 命名空间**。
  - **不能嵌套**：proot-distro 拒绝在另一个 proot 内运行。
  - **Android 上部分 `/proc` 被拦**（`/proc/stat`、`/proc/uptime`、`/proc/loadavg`、`/proc/vmstat` 返回固定值）。
- 存储位置（Termux 模式）：`$TERMUX__PREFIX/var/lib/proot-distro/`，其中 `TERMUX__PREFIX` **默认 `/data/data/com.termux/files/usr`**。

**关于"必须内置 Termux"的现实问题（【推断】）**：`proot-distro` 是 **Termux 的 `pkg` 包**，不是可嵌入的库；它假定 `$PREFIX` 在 `com.termux` 的私有目录下。要在自己的 App（`dev.dshmobile.app`）里用它，等于要**自己内置 bootstrap + proot 二进制**，并自建一套 prefix。这是社区"内置终端"类 App 的通行做法，但工作量远超"加个依赖"。

### 1.4 为什么 Termux 必须以自己的包名发布

这是**权限沙箱**决定的，不是品牌选择：

- Android 的 App 私有目录是 **`/data/data/<packageName>/`**。Termux 的整个运行时前缀被**硬编码**为 `/data/data/com.termux/files/usr`。【真实项目源码/README：proot-distro README 的 `TERMUX__PREFIX` 默认值；[termux-app/app/build.gradle](https://github.com/termux/termux-app/blob/master/app/build.gradle) 中 `manifestPlaceholders.TERMUX_PACKAGE_NAME = "com.termux"`】
- bootstrap 与 App 代码**互相绑定**。`build.gradle` 原注释：

  > "Bootstrap of a different variant must not be manually installed by the user after app installation by replacing `$PREFIX` since **app code is dependant on the variant used to build the APK**."

- 不同 App 的私有目录**互不可读/不可写**（UID 隔离）。所以 Termux 只能作为**独立 App** 存在；你无法把它的运行时装进另一个 App 的私有目录并期待路径语义不变。
- 连 Google Play 版都必须是独立包：Termux 因 Play 政策停更多年，**2024-06 起才以 `com.termux` 回到 Play（限 Android 11+）**，且由**单独的 org [`termux-play-store`](https://github.com/termux-play-store)** 维护一个**打过补丁的 `termux-exec`**。【官方文档：[Termux Wiki – Termux Google Play](https://wiki.termux.com/wiki/Termux_Google_Play)】

### 1.5 `termux-exec` 与 bootstrap 机制

- **`termux-exec`**：提供"**一个 `execve()` wrapper**，用于修复 `execve(2)` 与 shebang 的问题"，并以 **`$LD_PRELOAD` 预加载共享库**的方式让 Termux 执行环境正常工作。【真实项目源码/README：[termux/termux-exec](https://github.com/termux/termux-exec)；[termux-play-store/termux-exec](https://github.com/termux-play-store/termux-exec)】
  - 为什么需要：Android 的 `linker` 路径与 shebang（`#!/usr/bin/env ...`）语义和常规 Linux 不同，脚本容易找不到解释器。`termux-exec` 在 `execve` 层面把 `$PREFIX/bin` 补回去。
- **bootstrap 机制**：bootstrap 是**构建期下载并打进 APK** 的压缩包。
  - `build.gradle` 的 `downloadBootstraps()` 从
    `https://github.com/termux/termux-packages/releases/download/bootstrap-<version>/bootstrap-<arch>.zip`
    下载，**校验 SHA-256**，落到 `src/main/cpp/bootstrap-<arch>.zip`。
  - 当前（`apt-android-7` 变体）bootstrap 版本为 **`2026.02.12-r1+apt.android-7`**，提供 `aarch64 / arm / i686 / x86_64` 四个架构并各带独立校验和。【真实项目源码/README：同上】
  - 首次启动时 App 把 bootstrap 解压到 `$PREFIX`。

### 1.6 Android 10+ W^X：应用私有目录不能 exec

- **限制本身**【官方文档】：Android 10（API 29）起，面向 API 29+ 的应用**不能执行位于应用私有目录（可写数据目录）中的可执行文件**。→ [Behavior changes: apps targeting API 29+](https://developer.android.com/about/versions/10/behavior-changes-10)（本次抓取该页被截断，**具体条目原文未核实**；但下述两条独立证据已足够确认该限制存在）。
  - 旁证 1：Wine 上游补丁标题即 "[wineandroid: **lower targetSdkVersion to avoid Android 10 W^X restrictions**](https://list.winehq.org/hyperkitty/list/wine-gitlab@list.winehq.org/message/MYB4FSTR3BXY4EQ6BIX3VRQG3KDPF33V/)"。
  - 旁证 2：Termux 主动维持 `targetSdkVersion=28`（§1.6 下）——如果这条限制不存在，没有理由这么做。
- **Termux 的规避方式 = 不触发它**：`termux-app/gradle.properties` 实测为
  `minSdkVersion=21`、**`targetSdkVersion=28`**、`compileSdkVersion=36`。【真实项目源码/README：[gradle.properties](https://github.com/termux/termux-app/blob/master/gradle.properties)】
  因为该限制**只对 targetSdk >= 29 的应用生效**，targetSdk 28 的 Termux 仍可在私有目录 exec。
- **本仓库的实测值（决定性）**：从真实产物 `apps/mobile/android/app/build/intermediates/merged_manifests/release/processReleaseManifest/AndroidManifest.xml` 读到

  ```xml
  android:minSdkVersion="24"
  android:targetSdkVersion="36"
  ```

  【本机实测】即 **targetSdk = 36（Android 16）**，远高于豁免阈值 29。
  → **同一个 App 里"内置 Termux"是结构性不可行的**：只要 targetSdk 是 36，私有目录里的可执行文件就不能 `exec`；而把 targetSdk 降到 28 又会让 Play 上架与 Android 15/16 的行为合规全部失效（Termux 自己能这么做，是因为它作为"开发者工具"长期走 F-Droid 分发）。
  → **这是"内置 Termux / 内置 proot"路线最根本的阻塞点，且无法通过调优绕过。**
- **常见规避手法（社区）**：
  1. **放进 `nativeLibraryDir`**：`/data/app/.../lib/arm64/` 是**只读且可执行**的。把二进制伪装成 `lib*.so` 随 APK 分发（需 `android:extractNativeLibs="true"`，或在打包时用 `jniLibs` 放置）。Termux 自身也走这条路分发 `libtermux-exec.so`。
  2. **用 `linker64` 显式加载**：`/system/bin/linker64 /path/to/exe`，绕过内核对该路径 `execve` 的检查。**具体行为与 Android 版本相关性：本次未核实**（唯一找到的中文长文是 AIGC 垃圾内容，已丢弃，不作为来源）。
  3. **只把"可写数据"放私有目录，把"可执行文件"放只读位置** —— 这也是 proot 场景下的标准做法。
- **对 proot 路线的影响（【推断】）**：proot 需要 exec 容器内的 `/bin/sh` 等。若容器 rootfs 位于应用私有目录（必然如此），则必须让**真正被 exec 的那一层**落在可执行位置。**这是内置 proot 方案的头号工程风险，「未核实」是否已在 Android 14/15/16 上被进一步收紧。**

### 1.7 Android 12+ phantom process killer

来源：**[agnostic-apollo/Android-Docs – Phantom, Cached And Empty Processes](https://github.com/agnostic-apollo/Android-Docs/blob/master/en/docs/apps/processes/phantom-cached-and-empty-processes.md)**（Termux 维护者整理，逐条附 AOSP commit 链接；【真实项目源码/README】级社区权威资料）。

- **机制**：Android 12 起（AOSP commit [`15755084`](https://cs.android.com/android/_/android/platform/frameworks/base/+/157550849f0430181fa53c8e1b63112c59c6937b)）框架开始**追踪 App fork 出的子进程**（`Runtime.exec()`、JNI `execvp`、`daemon()` 三种来源），并杀掉超限的。
- **上限 = 32，且是所有 App 合计**：`ActivityManagerConstants.DEFAULT_MAX_PHANTOM_PROCESSES = 32`，原注释：

  > "By default we allow up to **32** such processes; the process with the worst oom adj score of their parents will be killed if there are too many of them."

  **不是**"每 App 32 个"。杀进程的 logcat 关键字：`Trimming phantom processes`。
- **另外还有"过度 CPU"杀**：`checkExcessivePowerUsage()` 每 **`POWER_CHECK_INTERVAL`（默认 5 分钟）** 检查一次，logcat 关键字 `excessive cpu`。
- **裁剪顺序**：按**父 App 进程的 oom adj** 排序，同 adj 时**旧进程先被杀**。实测复现：Termux 里 `for i in $(seq 40); do sha256sum /dev/zero & done`，结果**最旧的 `bash` 与被挤出的 9 个进程一起被 SIGKILL**，表现为 `[Process completed (signal 9)]`。
- **关闭方式（不可依赖）**：Android **12L beta 3** 起加入 settings flag（AOSP commit [`09dcdad`](https://cs.android.com/android/_/android/platform/frameworks/base/+/09dcdad5ebc159861920f090e07da60fac71ac0a)），可用

  ```sh
  adb shell settings put global settings_enable_monitor_phantom_procs false
  ```

  关闭。**但**：需要 adb（普通用户不会用）、属于 `device_config` 可被系统重置、且社区明确指出"完全关闭会让乱起进程的 App 耗电"。
- **对本仓库的含义（【推断】）**：
  - "引擎内置 + 后台保活"**不能**建立在"随便 fork 子进程"之上。proot/Node 跑起来本身就是多进程（Node 主进程 + 可能的 worker + proot 子进程），容易撞上限或"过度 CPU"。
  - 参考截图那种"引擎状态：运行中"的体验，在 Android 上**必须用前台服务（FGS）**承载，并且要把 oom adj 保持在较低值（前台服务 `PERCEPTIBLE_APP_ADJ = 200`，优于纯后台）。**FGS type 在 Android 14+ 是强制的**（`dataSync`/`specialUse` 等），Android 15 对 `dataSync` 还有超时限制——[device-capabilities-android.md](./device-capabilities-android.md) §5.5 记为 **6 小时/24h**（同样未经官方页正文核实，两文统一按「待复核」对待），落地前必须查证并回填。

### 1.8 APK / 首次安装体积

- 【本机实测】官方 dsh 的 Node 依赖树在 win32-x64 上 **693.6 MB**（§1.1）。
- 【真实项目源码/README】Linux 上会**换成** linux-arm64 变体（koffi 2.2 MB / sharp 0.5 MB / ripgrep 4.6 MB / sherpa-onnx / node-pty），但 **`libreoffice-kit` 无 Linux 原生包，回落 `libreoffice-kit-wasm` = 152 MB**。→ linux-arm64 的整树大小**未核实**，但量级仍在 **数百 MB**（释放掉 182 MB 的 win32 LibreOffice、换成 152 MB WASM，净变化很小）。
- 【真实项目源码/README】Termux 把 bootstrap **打进 APK**（`src/main/cpp/bootstrap-<arch>.zip`，四架构各一份）。Termux APK 的实际体积数字**未核实**。
- 【真实项目源码/README】MediaPipe 文档明确：LLM 模型"**too large to be bundled in an APK**"，必须在运行时下载（§2.2）。
- 【推断】因此**任何"端侧引擎"方案都不应把运行时/模型打进 APK**，而应走"首启下载 + 校验"（Termux bootstrap 和 llama.rn 都是这个模式）。Google Play 对单次下载体积有上限，**具体数值未核实**。

### 1.9 常驻与耗电

- 【真实项目源码/README】`proot` 用 ptrace 拦截**每个**系统调用，官方直说文件系统密集负载"noticeably slower"。Node 启动 + 加载 300+ 包的 plugin tree 属于典型的"大量小文件读取"，是 proot 最不擅长的负载。
- 【推断】常驻成本 = Node 运行时基线（V8 堆 + ICU 数据）+ proot 的 ptrace 开销 + 可能的 sherpa-onnx/ONNX Runtime 常驻。**具体内存与电量数字未核实**（需在目标机型实测）。
- 【官方文档】`expo-background-task` 走 WorkManager，**最小间隔 15 分钟**，且**不满足条件就不跑**："A background task will only run if the battery has enough charge ... and the network is available"；用户杀进程后任务停止。→ **它不能用来实现"常驻引擎"**，只能做周期性任务。

### 1.10 结论：能不能把官方 dsh 原样搬进手机跑

| 维度 | 判断 |
|---|---|
| glibc 原生依赖（koffi / node-addon-require-builtin / sharp） | ✅ proot Ubuntu aarch64 下可得（`-gnu` 变体齐全） |
| 无 Linux 原生包的组件（libreoffice-kit） | ⚠️ 回落 152 MB WASM，功能可用但更慢 |
| Node 版本 | ✅ Termux `nodejs-lts` 已是 24.x；proot 内可自装 22.19+ |
| W^X（私有目录 exec） | ❌ **未解决**：现代 targetSdk 的 App 无法在私有目录 exec；需 nativeLibraryDir / linker64 手法，**风险最高、未核实** |
| phantom process killer | ⚠️ 32 进程上限（全机），Node+proot 属高风险负载 |
| 体积 | ❌ 数百 MB 运行时，必须首启下载 |
| 常驻/耗电 | ⚠️ 需 FGS + 把 oom adj 压低；proot ptrace 开销叠加 |
| 可维护性 | ❌ DSH 是 0.2.1-rc.2 的**快速演进插件树**（304 个子包），每个版本都可能有新原生依赖 |

**结论**：**"能不能原样搬进手机跑"——技术上能在 proot Linux aarch64 里跑通，但不建议作为产品主路径。**
理由是三条**结构性**的，而不是调优问题：(1) 现代 targetSdk 下的 W^X 阻塞；(2) 32 phantom 进程上限与"常驻"诉求冲突；(3) 数百 MB 运行时 + ptrace 开销 + 304 个子包的升级维护面。
**建议定位：Tier 4，仅面向愿意开 adb / 用开发者选项的极客用户，作为"把完整 DSH 装进口袋"的可选实验特性。**

---

## 2. 端侧小模型

### 2.1 Gemini Nano（AICore / ML Kit GenAI APIs）

来源：**【官方文档】[ML Kit GenAI overview](https://developers.google.com/ml-kit/genai)**（页面标注最后更新 2026-10-21）。

- **定位**：ML Kit GenAI API 构建在 **AICore**（Android 系统服务）之上，由 **Gemini Nano** 驱动，**完全在设备上运行**。
- **功能集**：Summarization、Proofreading、Rewriting、Image Description、Speech Recognition(alpha)、**Prompt API(beta)**。
- **机型门槛（官方明确列出）**——这是最关键的一张表：
  - **Prompt API** 按 Nano 版本分档：
    - `nano-v2`：Honor Magic V5/7/7 Pro、iQOO 13、Motorola Razr 60 Ultra / Razr Ultra 2025、OnePlus 13/13s、OPPO Find N5、POCO F7 Ultra/F8 Pro/F8 Ultra/X7 Pro/X8 Pro、realme GT 7 Pro、Samsung Z Fold7 / Z TriFold、vivo X200 FE / T4 Ultra、小米 14T Pro / 15 / 15T / 15T Pro / 15 Ultra / 17 / 17 Ultra / Pad Mini
    - `nano-v3`：Pixel 9 系列、Pixel 10 系列、Honor Magic 8 Pro、iQOO 15、Lenovo Idea Tab Pro Gen 2 / Legion Tab Gen 5、Motorola Signature、OnePlus 15/15R、OPPO Find X8/X9 系列、realme GT 7T、**Samsung S26 系列**、Sharp AQUOS R11、Sony Xperia 1 VIII、vivo X200/X200T/X200 Pro/X300/X300 Pro、……
    - `nano-v4`：Pixel 11 系列、Samsung Z Flip8 / Z Fold8 / Z Fold8 Ultra
  - 功能型 API（Summarization 等）的机型列表略有不同，且**语言支持取决于设备配置与已下载模型**。
- **必须知道的四条硬约束**：
  1. **只能在前台推理**："GenAI API 仅当应用是**顶部前台应用**时才允许推理。应用不在前台时调用会返回 **`ErrorCode.BACKGROUND_USE_BLOCKED`**。"
     → **直接否定"Gemini Nano 当后台常驻引擎"**，与参考截图"后台保活"的设想冲突。
  2. **按应用配额**：AICore 对每个 App 强制推理配额，短时间大量请求返回 **`ErrorCode.BUSY`**（建议指数退避）；超过长期配额（如每日）返回 **`ErrorCode.PER_APP_BATTERY_USE_QUOTA_EXCEEDED`**。
  3. **模型共享、无需下载**：因走 AICore 共享设备上已存在的 Gemini Nano，**不需下载模型、不占额外存储**——这是它相对 llama.cpp 的最大优势。
  4. **要签额外协议**：文档首段写明"**使用 GenAI API 时适用 [ML Kit GenAI API 附加服务条款](https://developers.google.com/ml-kit/genai-terms)**"，并声明"开发者对其 API 客户端与用户体验的安全负全部责任"。（**协议的具体合规义务本次未核实**，需法务/产品确认。）
- **关键取舍**：有**结构化输出（structured-output, alpha）**、system instructions、prefix caching、thinking mode。【官方文档，见 ML Kit GenAI 导航】→ 对 tool calling 有用，但**受机型白名单 + 前台 + 配额三重限制**。
- 【推断】对本仓库：Gemini Nano 适合做**"用户在前台时"的本地意图理解/摘要**，**不能**作为"引擎运行中/后台保活"的承载。

### 2.2 MediaPipe LLM Inference API / LiteRT-LM

来源：**【官方文档】[LLM Inference guide for Android](https://developers.google.com/edge/mediapipe/solutions/genai/llm_inference/android)**。

- **重要状态**：文档顶部警告——

  > "The MediaPipe LLM Inference API is in **maintenance-only mode**. We recommend migrating your Android projects to **[LiteRT-LM Android (Kotlin) API](https://developers.google.com/edge/litert-lm/android)**."

  → **新项目不要选 MediaPipe LLM Inference**，直接看 LiteRT-LM。
- **依赖坐标**：`com.google.mediapipe:tasks-genai:0.10.27`。
- **硬件门槛**："optimized for **high-end Android devices**, such as **Pixel 8 and Samsung S23 or later**, and **does not reliably support device emulators**"。
- **模型**：官方指引用 **Gemma-3 1B 4-bit 量化**，来源 [litert-community/Gemma3-1B-IT](https://huggingface.co/litert-community/Gemma3-1B-IT)。
- **体积事实**（官方原文）："**The model is too large to be bundled in an APK**" → 开发期用 `adb push`，发布期**运行时下载**。
- 支持流式（`generateResponseAsync()` + `setResultListener`）。
- 【推断】与 §2.1 相比，它**没有机型白名单、没有前台限制、没有按应用配额**——换来的代价是**你要自己承担模型体积与内存**。这使它成为"真·离线后台引擎"的合理底座（若接受内存成本）。

### 2.3 llama.cpp / `llama.rn`（对本仓库最顺手的一条）

来源：**【真实项目源码/README】[mybigday/llama.rn](https://github.com/mybigday/llama.rn)**（llama.cpp 的 React Native 绑定）。

- **为什么它是本仓库的首选**：本仓库是 **Expo SDK 58 + RN 0.88 + Hermes + `newArchEnabled: true`**（`app.json` 实测），而 **`llama.rn` 自 v0.10 起要求 RN 新架构**——版本条件正好满足。它提供 **Expo config plugin**，CNG 下可直接用。
- **Android 平台约束**（README 原文）：
  - 仅支持 **`arm64-v8a` / `x86_64`**（32 位不可用）；推荐 64 位（可分配更多内存）。
  - **GPU（OpenCL）**：需设备具备 OpenCL GPU，**当前仅支持 Qualcomm Adreno 700+**；manifest 需加 `<uses-native-library android:name="libOpenCL.so" android:required="false" />`。
  - **NPU（Hexagon HTP，实验性）**：需 Qualcomm **SM8450+（8 Gen 1 或更新）**；manifest 需加 `libcdsprpc.so`；用 `devices: ['HTP0']` 启用。
  - OpenCL 后端**仅限 Q4_0 / Q6_K 数据类型**。
- **安装形态**：`npm install llama.rn` 后，`postinstall` 从对应 GitHub Release 下载预编译的 `android/src/main/jniLibs`，**每个包做 SHA-256 校验**（这与本仓库"pinned 依赖 + 校验"的风格一致）。
- **工具调用（tool calling）**：README 明确"**Tool Calling**: Universal function calling support via **Jinja templates**"，底层是 [minja](https://github.com/google/minja) + llama.cpp 的 `chat.cpp`。API 形如：

  ```js
  const { text, tool_calls } = await context.completion({
    tool_choice: 'auto',
    tools: [{ type: 'function', function: { name, description, parameters: {/* JSON Schema */} } }],
    messages: [...],
  })
  ```

  README 提示：只有 [chat.cpp 中列出的模型](https://github.com/ggml-org/llama.cpp/blob/master/common/chat.cpp)有原生 tool calling 支持，否则**回落到 `GENERIC` 类型**（输出恒为 JSON 对象，未决定用工具时形如 `{"response": "..."}`）。
- **grammar / JSON 约束输出**：内置 **GBNF** 支持，并提供 **JSON Schema → GBNF** 的转换函数（`response_format` 的 `json_schema` 就是这么实现的）。→ **即使模型没有原生 tool calling，也能用 grammar 强制它输出合法 JSON**。这是端侧做 agent 的关键安全网。
- **其它可用能力**：多模态（vision/audio，需 `mmproj` 投影文件，且 `ctx_shift: false`）、embedding/rerank（可配 [op-sqlite](https://github.com/OP-Engineering/op-sqlite) + sqlite-vec 做本地 RAG）、session 保存/加载（省去重复 prefill）、parallel decoding、推测解码（MTP / draft-simple）。
- **真实使用方**：PocketPal AI、ChatterUI、BRICKS、**Airgap**（开源 RN 离线客服框架，用 `llama.rn` 本地跑 Gemma）。
- **同类选项**：`llama.node`（Node 版绑定，API 同构）——若将来走 proot/Node 路线可复用同一套 prompt/工具定义。

### 2.4 内存与首 token 速度门槛

- 【官方文档】MediaPipe/Google：定位"high-end devices（Pixel 8 / S23 或更新）"。
- 【真实项目源码/README】`llama.rn` 的 TTS 测试表里有一条**直接可用的内存观测**：**MOSS-TTS-Realtime 在 12 GB Android 设备上因需内存超过设备可给，被 Android 低内存杀手在加载期终止**（HTP 与 CPU 均如此）。→ 说明 **12 GB 级别设备对"超出 1–2B 参数 + 长上下文"的模型仍会 OOM**。
- 【推断，未实测】Gemma3-1B / Qwen3-1.7B 的 4-bit 量化权重约在 **0.6–1.1 GB** 量级，加上 KV cache 与运行时，**建议至少 6 GB RAM 机型**；`n_ctx` 应保守（2048 起，按需上调）。
- **⚠️ 具体数字门槛**：**首 token 时延、tokens/s、峰值 RSS 本次均「未核实」**——这类数字强烈依赖机型/量化/后端，**必须在目标机型上实测**（见 §6 Phase C 验收标准）。

### 2.5 函数调用与 grammar 约束输出的可行性（小结）

| 方案 | tool calling | 约束输出 | 结论 |
|---|---|---|---|
| Gemini Nano / ML Kit GenAI | 有 structured output(alpha) + Prompt API | structured output(alpha) | 受机型白名单 + **仅前台** + 配额限制 |
| MediaPipe / LiteRT-LM | Prompt API 形态，需自行封装 | 需自行封装 | maintenance-only，转 LiteRT-LM |
| **`llama.rn`** | **原生（Jinja / chat.cpp）+ GENERIC 回落** | **GBNF + JSON Schema→GBNF** | **端侧首选**，能力最完整、约束最硬 |

### 2.6 离线能力边界

- **完全可以离线**：意图分类、槽位抽取、对**本地**工具（日历/联系人/相册/短信/应用内数据）的受约束调用、本地 embedding 检索（找照片）。
- **离线做不了**：任何需要**外部信息或外部交互**的任务——订票、查快递、比价、网页表单填写。**这不是模型大小问题，而是信息可得性问题。**
- **Gemini Nano 的"离线"要打折扣**：即使有网，也受"仅前台 + 配额"约束；**不在前台就不可用**。

---

## 3. 云端模型直连（App 内直接调 DeepSeek API + 自建 tool-calling 循环）

### 3.1 与"远端 DSH"的本质区别

| | 现状（远端 DSH） | 期望 3 的直连档 |
|---|---|---|
| 依赖 | 电脑在线 + 局域网/中继可达 | **只依赖网络** |
| 算力 | 电脑（可跑完整 DSH 插件树 + shell + 文件系统） | 手机本地工具层 |
| 能力上限 | 高（全量工具） | 中（只有 App 内实现过的工具） |
| 断网 | 完全不可用 | 完全不可用（但可降级到 Tier 0，见 §5.5） |
| 密钥 | 在电脑上 | **在手机 Keystore 内** |

**一句话**：直连档解决了"不依赖电脑"，但**没有解决"不依赖网络"**。

### 3.2 DeepSeek API 的工具调用能力（已核实）

来源：**【官方文档】[DeepSeek API – Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion)** 与 [Your First API Call](https://api-docs.deepseek.com/)。

- `base_url`：`https://api.deepseek.com`（OpenAI 兼容）或 `https://api.deepseek.com/anthropic`（Anthropic 兼容）。
- 模型：**`deepseek-flash`**（由 DeepSeek-V4.1-Flash-1017 提供）与 **`deepseek-v4-pro`**。旧名 `deepseek-v4-flash`、`deepseek-v4-flash-vision-exp` 仍被接受但底层模型已退役。
- **`tools`**：仅支持 `type: "function"`；`function.parameters` 为 **JSON Schema**；工具名最长 128 字符。
- **`tool_choice`**：`none` / `auto` / `required` / 具名 `{"type":"function","function":{"name":"..."}}`。默认无工具时 `none`、有工具时 `auto`。
  - **⚠️ 重要限制**：**`required` 与具名 tool choice 在 thinking 模式下不支持，会返回 400** —— 必须先关闭 thinking 模式。
- **`strict: true`（Beta）**：强制工具调用输出**遵守 JSON Schema**。→ 这是端侧能拿到"可信参数"的关键开关。
- **流式**：`stream: true` 走 **SSE**（`data: [DONE]` 结束）；`stream_options.include_usage` 可在最后一 chunk 拿 usage。
- **`response_format`**：`{"type":"json_object"}` 保证输出是合法 JSON；但文档明确警告**必须同时在 system/user 消息里要求输出 JSON**，否则可能一直吐空白到撞 token 上限，且 `finish_reason="length"` 时内容可能被截断。
- **`thinking` / `reasoning_effort`**：`reasoning_effort` 取 `none|low|high|max`（`none` 关闭 thinking）；**`temperature` 在 thinking 模式无效**，`top_p` 仅在 thinking 模式生效且下限 0.95。
- **`max_tokens`**：1 ~ **384K**；未设时非 thinking 默认 8K、thinking 默认 64K（`max` 时 128K）。
- `frequency_penalty` / `presence_penalty` **已废弃**。
- 响应里 `choices[].message.tool_calls[]` 给出 `id` / `function.name` / `function.arguments`（**JSON 字符串**）。文档明确警告：

  > "the model does not always generate valid JSON, and may hallucinate parameters ... **Validate the arguments in your code** before calling your function."

  → **所有工具参数必须过 schema 校验，这是端侧的硬性工程要求。**
- 【官方文档】DeepSeek 另有 **Responses API**、**FIM Completion**、**Search / Fetch API**（`/guides/search`），后者对"订票"这类需要检索的任务可能有用。**具体接口细节本次未核实。**

### 3.3 密钥放 Android Keystore

- 【官方文档】[Android KeyStore 系统](https://developer.android.com/privacy-and-security/keystore)：提供密钥材料的**硬件支持存储与使用**，私钥不进入应用进程地址空间。
- **本仓库已具备**：`apps/mobile/package.json` 实测已依赖 **`expo-secure-store` `~58.0.2`**，且 `app.json` 已配置 `expo-secure-store` plugin（`configureAndroidBackup: true`）。→ **无需新增依赖**。
- **落地要点（【推断】）**：
  - `SecureStore` 存 **API key**（建议同时用 `requireAuthentication` 或至少 `WHEN_UNLOCKED` 级别）。
  - **明文密钥绝不能进 JS bundle**：`EXPO_PUBLIC_*` 环境变量会被**内联进 bundle**，等于公开——禁止用于 API key。
  - **日志/Tool result 里要脱敏**（本仓库已有审计相关的既有约定，见 `docs/archive/design/security-v1-draft.md`）。
  - **模型供应商选择**：直连 DeepSeek 时，密钥泄漏风险集中在客户端；可考虑"**自建极薄网关**"（本仓库已有 `docs/archive/design/p3-selfhost-gateway.md`）作为替代——但那就又回到"依赖外部服务"了，属于 §6 的取舍。

### 3.4 开源参考实现

- 【真实项目源码/README】**[X-PLUG/MobileAgent](https://github.com/X-PLUG/MobileAgent)**（阿里）：手机 GUI agent 的代表性开源实现，包含"截图 → 模型 → 操作"的多步循环与操作历史压缩。可作为**循环结构 + 上下文管理**的参考（其模型通常不在端侧跑）。
- 【真实项目源码/README】**Airgap**（[xmpuspus/airgap](https://github.com/xmpuspus/airgap)）：RN 离线客服框架，**本地跑 Gemma**，是"RN + 本地模型 + 工具"最接近本仓库形态的开源实现。
- 【真实项目源码/README】**PocketPal AI**（[a-ghorbani/pocketpal-ai](https://github.com/a-ghorbani/pocketpal-ai)）：端侧模型加载/内存管理的工程参考。
- 【真实项目源码/README】**`llama.rn` 的 `example/`** 项目：tool calling 与 grammar 的可运行范例。

---

## 4. 纯确定性技能（无 LLM）

这是**"离线可用"的关键**，也是期望 3 最应该先做的一层。本仓库是 Expo 应用，很多能力**已有一方模块**（`Expo SDK` 导航实测包含 Calendar / Contacts / MediaLibrary / IntentLauncher / SecureStore / TaskManager / BackgroundTask / Widgets / SMS 等）。

### 4.1 哪些高频动作完全不需要模型

| 用户话术 | 确定性实现 | 需不需要模型 | 离线 |
|---|---|---|---|
| "给张三点个提醒/加个日程" | `expo-calendar`（CalendarContract）或自建本地 SQLite | ❌ 模板即可（"时间 + 内容"两槽位） | ✅ |
| "找我上个月拍的照片" | `expo-media-library`（MediaStore）按 `dateTaken` + `ALBUM` 过滤 | ❌ 时间/相册是结构化条件 | ✅ |
| "找我在上海拍的照片" | MediaStore 元数据（如 EXIF GPS）或**本地 embedding 检索** | ⚠️ 语义检索需端侧 embedding（非 LLM） | ✅ |
| "打开设置 / 打开 12306 / 连 Wi-Fi" | `expo-intent-launcher`、`Linking`、Android `Intent` | ❌ 应用名→包名映射表 | ✅ |
| "给张三发条消息：我晚点到" | `expo-sms` 或 `Intent` 预填 | ❌ | ✅ |
| "扫这个二维码" | `expo-camera` | ❌ | ✅ |
| "把这张图裁一下" | `expo-image-manipulator` | ❌ | ✅ |
| "打开这个链接" | `expo-web-browser` / `Linking` | ❌ | ✅ |
| 定时任务 / 到点提醒 | `expo-background-task`（≥15 min）、`Notifications` 调度、小组件 | ❌ | ✅ |
| 桌面一键"记一笔/看今天日程" | `expo-widgets` / AppWidgetProvider + 静态快捷方式 | ❌ | ✅ |
| "订周五去上海的高铁票" | — | ✅ **必须** | ❌ |

### 4.2 四个确定性入口（按落地成本排序）

1. **应用内模板 / 规则编排**（成本最低、覆盖最广）
   把高频动作做成"意图模板 + 槽位"，用**正则/关键词 + 本地实体词典**匹配，而不是 LLM。这就是所谓的"Tasker 类编排"在 App 内的形态。
   → 【推断】能覆盖**大多数日常动作**；它不需要任何模型，**永远可用**。
2. **Android 静态快捷方式 + 小组件**
   - 【官方文档】[Create shortcuts](https://developer.android.com/develop/ui/views/launch/shortcuts)：静态（`shortcuts.xml`）/ 动态 / 固定快捷方式。
   - 【官方文档】[App widgets overview](https://developer.android.com/develop/ui/views/appwidgets/overview)；Expo 侧有 `expo-widgets`（SDK 58 导航实测存在）。
   → 好处：**用户零输入**直达动作，且天然是"离线可用"。
3. **标准 Intent / ContentProvider**（跨 App，不需要对方配合）
   - 【官方文档】[Common intents](https://developer.android.com/guide/components/intents-common)：`ACTION_SEND`、`ACTION_VIEW`、`ACTION_DIAL`、`ACTION_INSERT`（日历事件）等。
   - 【官方文档】[`CalendarContract`](https://developer.android.com/reference/android/provider/CalendarContract)、[`ContactsContract`](https://developer.android.com/reference/android/provider/ContactsContract)、[`MediaStore`](https://developer.android.com/reference/android/provider/MediaStore)。
   → **这是"找照片 / 建备忘录"最正统的实现**，且 `expo-calendar` / `expo-media-library` / `expo-contacts` 已把它们包装好。
4. **App Actions（`shortcuts.xml` capability）**
   - 【官方文档】[App Actions overview](https://developer.android.com/guide/app-actions/overview)。
   - **⚠️ 时效风险**：Google 正在把 Assistant 迁移到 Gemini，App Actions 的**具体存续状态与替代方案本次未核实**。→ 【推断】**不要把 App Actions 作为核心路径**；静态快捷方式 + 小组件是更稳的等价物。

### 4.3 为什么这一层对期望 3 最重要（【推断】）

参考截图的卖点是"**打开 App 时自动启动、后台保活、引擎运行中**"。但用户真正要的是**"说一句话，手机就把事办了"**。而在 Android 上：

- 一个**常驻 LLM 引擎**要付出：内存（GB 级）、电量、FGS 常驻通知、OEM 杀后台风险。
- 一个**确定性技能层**的边际成本几乎为零：**不占内存、不耗电、不受 phantom killer 影响、断网照常工作**。

**因此正确的产品顺序是：先把确定性技能做厚（覆盖 80% 高频动作），再让模型只负责"把自然语言映射到这些技能"。** 这样即使模型不可用（无网/配额/低端机），产品仍然可用。

---

## 5. 端侧 agent 循环的工程形态

### 5.1 在 RN / Hermes 里做 tool loop 的限制

来源：**【真实项目源码/README】[Hermes Features.md](https://github.com/facebook/hermes/blob/main/doc/Features.md)** + **【官方文档】Expo SDK 58 文档**。

| 限制 | 事实 | 对设计的后果 |
|---|---|---|
| **没有 `eval()`** | Hermes 官方 "Excluded From Support" 列表含 **"Local mode `eval()`"**，另有 `with` 语句、Realms、`Symbol.species`、`Symbol.unscopables` | 工具参数**必须 JSON.parse + schema 校验**；不能"让模型写代码然后 eval"。这是**安全优势**，不是缺陷 |
| **没有 Node API** | RN 无 `node:fs` / `node:child_process` / `node:crypto` 等 | 端侧 MCP 只能用 **HTTP 类 transport**（见 §5.4）；文件操作走 `expo-file-system` |
| **网络能力是够的** | 【官方文档】`expo/fetch` 是 **WinterCG 兼容** 实现，**支持流式**：`resp.body.getReader()`；SDK 58 在 Android/iOS 上**默认把它装成全局 `fetch`**（想用回 RN 自带 fetch 需设 `EXPO_PUBLIC_USE_RN_FETCH=1`） | **SSE 流式渲染可行**，不需要额外 polyfill |
| **Web Streams 齐备** | 【官方文档】全局 `ReadableStream` / `WritableStream` / `TransformStream` 可用 | 可直接接 SSE 解析循环 |
| **编码 API 齐备** | 【官方文档】`TextEncoder` 由 Hermes 提供；**`TextDecoder` 自 SDK 58 / RN 0.88 起由 Hermes 提供**（支持 UTF-8/UTF-16/windows-1252） | 解析 SSE/字节流无需第三方 polyfill；**最低版本要求已满足** |
| **`structuredClone` 可用** | 【官方文档】全平台内置（`transfer` 选项未实现） | 深拷贝会话状态可用 |
| **包体积** | `llama.rn` 的 Android 预编译 so 由 postinstall 下载；模型必须运行时下载 | 首启流程要设计**下载进度 + 校验 + 断点续传 + 存储不足处理** |

### 5.2 流式渲染

【官方文档】用 `expo/fetch` 拿 `ReadableStream`，逐 chunk 解析 SSE（`data: {...}\n\n`），把 `delta.content` 增量推到 UI。
实现要点（【推断】）：

- 用 **`AbortController`** 支持"停止生成"，并把它接到 UI 的取消按钮。
- **tool_calls 的增量拼装**：OpenAI 兼容流式里 `tool_calls[].function.arguments` 是**分片到达的字符串**，必须按 `index` 累积后再 `JSON.parse`。
- 渲染层要把"thinking 内容 / 正文 / 工具调用卡片"分成不同通道（DeepSeek 有 `reasoning_content`、`reasoning_tokens`）。

### 5.3 上下文 / 历史管理

- 【推断】端侧上下文预算是**双约束**：云端受 `max_tokens`/上下文长度限制；端侧受**内存**限制（KV cache 与 `n_ctx` 线性相关）。
- 可复用的工程思路：
  - **tool result 剪枝 + 压缩**：DSH 自己就有 `dsh-compaction-basic` 与 `dsh-compaction-tool-result-pruner` 两个包，说明"压缩历史"是 agent 循环的必需件。
  - **会话持久化**：本地 SQLite（`expo-sqlite`）；`llama.rn` 另有 **session save/load**，可跳过重复 prefill。
  - **只回灌结构化摘要**：把长 tool result 换成"结论 + 引用 ID"，避免把原始 JSON 反复喂回。

### 5.4 端侧 MCP client 可行性

来源：**【真实项目源码/README】[modelcontextprotocol/typescript-sdk](https://github.com/modelcontextprotocol/typescript-sdk)**。

- **v2（`main` 分支，稳定线）**：包拆分为 **`@modelcontextprotocol/server`** 与 **`@modelcontextprotocol/client`**，实现 **2026-07-28 MCP 规范**。README 明确运行时支持 **Node.js / Bun / Deno**——**未列出 React Native**。
- **v1**（`@modelcontextprotocol/sdk`）在 **v2 发布（2026-07-27）后至少 6 个月内**继续收 bug fix 与安全更新。本仓库 DSH 的 `dsh-mcp-client` 依赖的是 `@modelcontextprotocol/client`（**v2 线**）。
- **transport 可行性判定**：
  - **stdio transport → 端侧不可行**：需要 `child_process`，RN 没有。
  - **Streamable HTTP transport → 端侧可行**（基于 fetch/HTTP，`expo/fetch` 已支持流式）。
  - 【推断】SDK 未官方声明支持 RN，可能存在零散的 Node 内置模块引用；**接入前必须在 RN 里实测**，必要时改用 v1 或自行实现极简 client（MCP 的 `initialize` / `tools/list` / `tools/call` 三个方法本身是很薄的 JSON-RPC）。
- **架构建议（【推断】）**：
  - **不要**让端侧 agent 去连远端 MCP server 当主路径（那就又依赖网络了）。
  - **应该反过来**：把**本地确定性技能暴露成 MCP server 形态**（工具名 + JSON Schema），让"端侧 LLM / 云端 LLM / 远端 DSH"三档**共用同一套工具定义**。这样工具层只写一次，谁来做决策都能用。
  - 与本仓库既有文档的关系：`dsh-mcp-client` 与 `@deepseek-ai/dsh-mcp-resources` 已存在于 DSH 侧，**工具 schema 可以对齐**。

### 5.5 权限确认卡与审计日志

【推断】+ 本仓库既有约定：

- **每个工具带风险等级**：`read`（读取相册/日历）→ 静默；`write-local`（建日程）→ 卡片确认；`external`（发短信、打开支付类 App、执行 Intent）→ **强确认 + 展示完整参数**。
- **确认卡必须展示"模型将要做什么"的结构化参数**，而不是模型自己写的自然语言描述——因为后者可被注入（§5.6）。
- **审计日志**：append-only 本地表（时间 / 会话 / 工具名 / 参数摘要 / 结果 / 是否用户确认 / 模型来源档位）。与 `docs/archive/design/security-v1-draft.md` 的既有约定保持一致。
- **密钥/敏感参数脱敏**后才落日志。

### 5.6 本地优先 / 云端兜底的降级阶梯

| 档 | 名称 | 依赖 | **断网时还能做什么** | 能做"订票"吗 |
|---|---|---|---|---|
| **T0** | 确定性技能层 | 无 | **全部**：建备忘录/日程、找照片（时间/相册/地点元数据）、打开 App、发短信草稿、快捷方式/小组件、定时任务 | ❌ |
| **T1** | 端侧小模型路由 | `llama.rn` + 本地模型文件 | **意图识别 + 槽位填充 + 受约束工具调用**（对 T0 工具）；简单问答 | ❌ |
| **T2** | **云端模型直连** | 网络 + DeepSeek API + Keystore 密钥 | 无（但**自动回落到 T1/T0**） | ✅ **本档才可行** |
| **T3** | 远端 DSH（现状） | 网络/LAN + 电脑在线 | 无（回落同上） | ✅ 且能力最强（有 shell/文件系统） |
| **T4** | 端侧 proot DSH | 内置 Termux+proot+bootstrap，需授权 | 理论上可，但**受 §1 全部风险约束** | ⚠️ 需联网抓网页，且依赖用户开 adb 等 |

**降级策略（【推断】）**：

```
用户输入
  ├─ T0 规则/模板直接命中？ ──是──▶ 直接执行（零延迟、零成本、离线可用）
  ├─ 需语义理解？
  │    ├─ 在线？ ──是──▶ T2 云端 tool loop（覆盖开放任务）
  │    └─ 离线 / 配额超限 / 用户选择"仅本地"？
  │           ├─ 端侧模型可用？ ──是──▶ T1 本地 tool loop（覆盖 T0 工具子集）
  │           └─ 否 ──▶ 明确告知"需要网络"，并给出可用动作清单
```

**关键产品决策（【推断】）**：**离线时不要假装能完成任务。** 应把"离线能力清单"显式呈现给用户（例如："离线状态下我可以：记备忘、找照片、打开应用"）——这比一个会失败的自然语言输入框体验更好，也直接回应了期望 3。

---

## 6. 推荐组合 + 取舍表 + 3 阶段落地

### 6.1 推荐组合

```
┌──────────────────────────────────────────────────────┐
│ UI 层（RN / Hermes）                                  │
│   对话流式渲染 · 权限确认卡 · 离线能力横幅 · 审计日志   │
├──────────────────────────────────────────────────────┤
│ Agent 循环层（TS，共用）                               │
│   意图路由 → 工具选择 → 参数 schema 校验 → 执行 → 回灌  │
├──────────────────────────────────────────────────────┤
│ 决策档（可切换）                                       │
│   T1 llama.rn（离线） │ T2 DeepSeek API（在线） │ T3 远端 DSH │
├──────────────────────────────────────────────────────┤
│ 工具层（一套定义，多档共用）  ← 端侧 MCP server 形态     │
│   T0 确定性技能：Calendar / MediaStore / Intent /       │
│      Shortcuts / Widgets / Notifications / SMS        │
├──────────────────────────────────────────────────────┤
│ 存储与密钥：expo-sqlite（会话/审计）· expo-secure-store（Key）│
└──────────────────────────────────────────────────────┘
```

**取舍表**：

| 维度 | T0 确定性 | T1 端侧小模型 | T2 云端直连 | T3 远端 DSH | T4 proot DSH |
|---|---|---|---|---|---|
| 不依赖电脑 | ✅ | ✅ | ✅ | ❌ | ✅ |
| 不依赖网络 | ✅ | ✅ | ❌ | ❌ | ⚠️（任务本身多需网） |
| 开放任务（订票） | ❌ | ❌ | ✅ | ✅ | ⚠️ |
| 内存占用 | ~0 | **高**（GB 级） | 低 | 低 | **很高** |
| 耗电 | 无 | 中高 | 低 | 低 | 高 |
| APK 增量 | 小 | 中（so 库）+ **模型另下载** | ~0 | ~0 | **数百 MB** |
| 首启等待 | 无 | 需下载模型 | 无 | 无 | 需装 Linux + npm |
| OEM/系统风险 | 低（仅 FGS/后台） | 中（内存被杀） | 低 | 低 | **高**（W^X/phantom/OEM 杀后台） |
| 机型门槛 | 无 | 中高端 / arm64 | 无 | 无 | 无（但体验差） |
| 可维护性 | 高 | 中 | 高 | 高 | **低** |
| **建议定位** | **必做，第一优先** | **Phase C** | **Phase B** | 保留现状 | **可选实验** |

### 6.2 明确回答「订票这种开放任务」

- **哪一档能做**：**只有 T2（云端模型直连）和 T3（远端 DSH）**。
  原因：订票需要（a）访问**外部实时信息**（车次/余票），（b）多步交互（查询→选择→填单→支付），（c）跨 App/网页操作。**这三条没有一条是"模型够聪明就能解决"的——T0/T1 缺的不是智能，是信息与执行通路。**
- **哪一档只能做确定性动作**：**T0 和 T1**。
  - T0 只能做**已实现模板**的动作（离线可用）。
  - T1 能做**"把自然语言映射到 T0 工具"**（离线可用），但**不能**凭空获得外部信息。
- **【推断】现实的"订票"落地形态**：不是"端侧 agent 自己下单"，而是——
  1. T2 模型理解意图并抽取槽位（出发地/目的地/日期/车次偏好）；
  2. 打开目标 App / 网页并**预填查询条件**（Intent / deep link / `expo-web-browser`）；
  3. **把最终确认与支付留给用户**。
  这样既覆盖了开放任务，又不把支付权限交给模型——与 §5.5 的权限分级一致。

### 6.3 三阶段落地顺序（每阶段可独立验收）

#### Phase A：确定性技能层（T0）+ 工具契约 + 权限/审计

- **范围**：把 §4.1 表中标 ❌ 的行全部实现；定义统一的工具描述（name / description / JSON Schema / 风险等级）；实现权限确认卡与审计日志。
- **写入范围**：`apps/mobile/src/**`（工具层与 UI）、`docs/`（协议文档）。**不碰** `apps/mobile/modules/dsh-mobile-native`（Phase A 不需要新原生能力）。
- **验收标准**（可机械验证）：
  1. **飞行模式下**可完成：建日程/提醒、按时间/相册/地点找照片、打开指定应用、生成短信草稿、从桌面快捷方式与小组件直达。
  2. 每个 `external`/`write-local` 工具都有确认卡，且卡片展示的是**结构化参数**而非模型自然语言。
  3. 审计日志在 App 重启后仍可查询，且不含明文密钥。
  4. 工具定义可导出为 **MCP `tools/list` 兼容的 JSON**（为后续三档共用做准备）。
- **风险**：低。**这一阶段完全不引入模型**，可独立交付并对用户产生价值。

#### Phase B：云端直连 agent 循环（T2）+ 降级阶梯

- **范围**：`expo/fetch` 流式 + DeepSeek tool-calling 循环；`strict`/schema 校验；Keystore 密钥；T0↔T2 降级。
- **写入范围**：`apps/mobile/src/agent/**`、`expo-secure-store` 接入（`app.json` 已配 plugin）。
- **验收标准**：
  1. 有网时可完成"帮我订周五下午去上海的高铁票"直到**打开目标 App/网页并预填查询条件**（支付由用户完成）。
  2. **拔网**后自动降级到 T0/T1，且 UI 明确展示"当前离线，可做这些事"。
  3. API key 仅存 Keystore；`git grep` 不到任何明文 key；日志/审计中已脱敏。
  4. 模型返回非法 JSON / 幻觉参数时，**被 schema 校验拦截并给出可读错误**，不执行任何工具。
  5. 支持"停止生成"（AbortController）。
- **风险**：中（网络依赖、密钥治理）。**建议同时评估本仓库已有的自建网关方案**（`docs/archive/design/p3-selfhost-gateway.md`）作为密钥不落客户端的替代。

#### Phase C：端侧小模型（T1）+（可选）T4 可行性验证

- **范围**：接入 `llama.rn`；模型按需下载 + 校验；本地意图路由 + 槽位填充；GBNF/JSON Schema 约束输出。
- **写入范围**：`apps/mobile/modules/dsh-mobile-native`（如需自定义下载/FGS）、`apps/mobile/src/agent/local/**`。
- **验收标准**：
  1. **飞行模式**下，"给张三点个提醒""找我上个月的照片"等**模板化任务**可由本地模型正确路由到 T0 工具。
  2. 输出**始终是合法 JSON**（GBNF 约束生效），非法输出率 = 0。
  3. 在目标机型上实测并记录 **首 token 时延 / tokens·s⁻¹ / 峰值 RSS**（本次调研的这些数字**均未核实**，必须实测）。
  4. 内存不足或模型不可用时，**优雅降级到 T0 而非崩溃**。
  5. （可选）单独产出 **T4 判定报告**：在**至少 2 台不同 OEM 的 Android 14+ 真机**上验证 proot 的 W^X 可执行性与 phantom killer 影响，给出 go/no-go。**未通过则永久放弃 T4，只保留文档。**

### 6.4 明确不建议的做法

1. **不要**把模型或 Node 运行时打进 APK（体积 + Play 限制；官方文档也说模型"too large to be bundled in an APK"）。
2. **不要**把 API key 放进 `EXPO_PUBLIC_*` 或任何进 bundle 的位置。
3. **不要**依赖 `settings_enable_monitor_phantom_procs false` 或任何需要 adb 的开关作为产品前提。
4. **不要**用 Gemini Nano 实现"后台保活引擎"（官方明确 `BACKGROUND_USE_BLOCKED`）。
5. **不要**为 T4 投入产品级工期，除非 Phase C 的 T4 报告给出明确 go。

---

## 附录 A：未核实清单

> 落地前必须逐条验证。

1. `@deepseek-ai/dsh` **本体**是否在启动时强校验 Node 版本（只搜到 `engines.dsh` 插件校验，未搜到 Node 校验）。
2. ~~Expo SDK 58 生成的 Android 工程实际 `targetSdkVersion`~~ → **已核实：`targetSdkVersion=36`、`minSdkVersion=24`**（证据：`apps/mobile/android/app/build/intermediates/merged_manifests/release/processReleaseManifest/AndroidManifest.xml` 第 8–9 行）。
   来源为 `android/build.gradle` 的 `apply plugin: "expo-root-project"` 注入的 `rootProject.ext.*`；**定义该 ext 数值的插件源码位置本次未定位**（`node_modules` 内未搜到字面量），但产物 Manifest 已是权威事实。
   建议回填至 [`device-capabilities-android.md`](./device-capabilities-android.md) §0 的"未核实"项（该项当前写着 targetSdk 未核实）。
3. **Android 10 "execute permission" 限制的官方原文**：`developer.android.com/about/versions/10/behavior-changes-10` 抓取被截断，仅用 Wine 补丁标题与 Termux `targetSdk=28` 作为旁证。
4. **`linker64` 显式加载绕过 W^X 在 Android 14/15/16 上的现行有效性**（找到的中文资料为 AIGC 内容，已丢弃，未采信）。
5. **koffi 在 Bionic（Termux）下是否可加载**：`@koromix/koffi-linux-arm64` 元数据无 `libc` 字段，Koffi 官方自述支持 glibc/musl，**bionic 未核实**。
6. **官方 dsh 在 linux-arm64 上的实际安装体积**（本机 693.6 MB 是 win32-x64 数据；Linux 侧估算需实测）。
7. **Termux APK 的实际体积**、以及把 bootstrap 打进本仓库 App 后的大小增量。
8. **Google Play 对单次下载体积的具体上限**。
9. **`expo-background-task` / FGS 的实测行为**：Android 14+ FGS type 强制要求的具体类型选择、Android 15 `dataSync` 超时时限、各 OEM 杀后台表现（参考 [dontkillmyapp.com](https://dontkillmyapp.com)）。
10. **端侧模型的性能数字**：首 token 时延、tokens/s、峰值 RSS、各机型可用性——**必须实机实测**。
11. **MCP TypeScript SDK 在 React Native 中的实际可用性**（SDK 只声明 Node/Bun/Deno；Streamable HTTP transport 是否零改动可用未验证）。
12. **App Actions 在 Gemini 迁移后的存续状态与替代方案**。
13. **ML Kit GenAI API 附加服务条款的具体合规义务**（是否影响商用/上架）。
14. **DeepSeek `Search` / `Fetch` API 的详细规格**（对"订票"类检索任务可能关键）。
15. **`@deepseek-ai/libreoffice-kit` 在 Linux 上是否还有未公开的原生变体**（registry `optionalDependencies` 仅有 win32/darwin/wasm）。

## 附录 B：来源清单（全部 URL）

**官方文档**

- ML Kit GenAI overview（Gemini Nano / AICore / 机型 / 配额 / 前台限制）：https://developers.google.com/ml-kit/genai
- ML Kit GenAI API 附加条款：https://developers.google.com/ml-kit/genai-terms
- MediaPipe LLM Inference for Android（maintenance-only、`tasks-genai:0.10.27`）：https://developers.google.com/edge/mediapipe/solutions/genai/llm_inference/android
- LiteRT-LM for Android（MediaPipe 的推荐迁移目标）：https://developers.google.com/edge/litert-lm/android
- DeepSeek Chat Completions API（`tools` / `tool_choice` / `strict` / SSE / `json_object`）：https://api-docs.deepseek.com/api/create-chat-completion
- DeepSeek 快速开始（base_url、模型名）：https://api-docs.deepseek.com/
- Android KeyStore 系统：https://developer.android.com/privacy-and-security/keystore
- Android 10 behavior changes（API 29+）：https://developer.android.com/about/versions/10/behavior-changes-10
- Android Common intents：https://developer.android.com/guide/components/intents-common
- Android App widgets overview：https://developer.android.com/develop/ui/views/appwidgets/overview
- Android Create shortcuts：https://developer.android.com/develop/ui/views/launch/shortcuts
- Android App Actions overview：https://developer.android.com/guide/app-actions/overview
- `CalendarContract`：https://developer.android.com/reference/android/provider/CalendarContract
- `ContactsContract`：https://developer.android.com/reference/android/provider/ContactsContract
- `MediaStore`：https://developer.android.com/reference/android/provider/MediaStore
- WorkManager：https://developer.android.com/topic/libraries/architecture/workmanager
- Expo `expo`（`expo/fetch` 流式、Web Streams、TextEncoder/Decoder、`structuredClone`）：https://docs.expo.dev/versions/latest/sdk/expo/
- Expo BackgroundTask（WorkManager、最小 15 分钟、条件约束）：https://docs.expo.dev/versions/latest/sdk/background-task/
- MCP 规范：https://modelcontextprotocol.io/specification/latest

**真实项目源码 / README**

- Termux `gradle.properties`（`targetSdkVersion=28`、minSdk 21、compileSdk 36）：https://github.com/termux/termux-app/blob/master/gradle.properties
- Termux `app/build.gradle`（bootstrap 下载与 SHA-256 校验、`com.termux` 占位符、bootstrap 与 App 代码绑定）：https://github.com/termux/termux-app/blob/master/app/build.gradle
- Termux `nodejs-lts/build.sh`（Node 24.22.1、`--dest-os=android`、Bionic 依赖、不用共享 libuv）：https://github.com/termux/termux-packages/blob/master/packages/nodejs-lts/build.sh
- `termux-exec`（`LD_PRELOAD` 共享库、execve wrapper）：https://github.com/termux/termux-exec
- `termux-play-store/termux-exec`：https://github.com/termux-play-store/termux-exec
- `proot-distro` README（原理、存储布局、Limitations）：https://github.com/termux/proot-distro
- Termux Wiki – Termux Google Play（2024-06 回归 Play、限 Android 11+）：https://wiki.termux.com/wiki/Termux_Google_Play
- agnostic-apollo/Android-Docs – Phantom, Cached And Empty Processes（32 进程上限、AOSP commit、关闭方式）：https://github.com/agnostic-apollo/Android-Docs/blob/master/en/docs/apps/processes/phantom-cached-and-empty-processes.md
- AOSP `PhantomProcessList.java`（Android 12.0.0_r4）：https://cs.android.com/android/platform/superproject/+/android-12.0.0_r4:frameworks/base/services/core/java/com/android/server/am/PhantomProcessList.java
- `llama.rn`（RN 新架构要求、Android arm64、OpenCL/Hexagon、tool calling、GBNF、Expo plugin）：https://github.com/mybigday/llama.rn
- `llama.cpp` chat.cpp（原生 tool calling 支持的模型列表）：https://github.com/ggml-org/llama.cpp/blob/master/common/chat.cpp
- MCP TypeScript SDK（v2 包拆分、Node/Bun/Deno）：https://github.com/modelcontextprotocol/typescript-sdk
- Hermes Features（`eval()` 明确不支持）：https://github.com/facebook/hermes/blob/main/doc/Features.md
- Gemma3-1B-IT（LiteRT 社区量化版）：https://huggingface.co/litert-community/Gemma3-1B-IT
- PocketPal AI：https://github.com/a-ghorbani/pocketpal-ai
- Airgap（RN 离线 + 本地 Gemma）：https://github.com/xmpuspus/airgap
- MobileAgent（GUI agent 循环参考）：https://github.com/X-PLUG/MobileAgent
- Wine 补丁（"lower targetSdkVersion to avoid Android 10 W^X restrictions"，W^X 旁证）：https://list.winehq.org/hyperkitty/list/wine-gitlab@list.winehq.org/message/MYB4FSTR3BXY4EQ6BIX3VRQG3KDPF33V/

**npm registry 元数据（本机 web 抓取核实）**

- `@koromix/koffi-linux-arm64` 3.3.3：https://registry.npmjs.org/@koromix/koffi-linux-arm64/latest
- `node-addon-require-builtin` 0.1.9（`optionalDependencies` 全平台清单）：https://registry.npmjs.org/node-addon-require-builtin/latest
- `@img/sharp-linux-arm64` 0.35.5（`libc: glibc`、`glibc>=2.28`）：https://registry.npmjs.org/@img/sharp-linux-arm64/latest
- `@vscode/ripgrep-linux-arm64` 1.18.0：https://registry.npmjs.org/@vscode/ripgrep-linux-arm64/latest
- `sherpa-onnx-node` 2.0.0：https://registry.npmjs.org/sherpa-onnx-node/latest
- `@deepseek-ai/libreoffice-kit` 0.2.2（无 Linux 原生变体）：https://registry.npmjs.org/@deepseek-ai/libreoffice-kit/latest
- `@deepseek-ai/libreoffice-kit-wasm` 0.2.2（152,367,411 B，`node>=22.19.0`）：https://registry.npmjs.org/@deepseek-ai/libreoffice-kit-wasm/latest

## 附录 C：本机实测的可复现命令

```powershell
$p = "C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh"

# 整包体积
"{0:N1} MB" -f ((Get-ChildItem $p -Recurse -Force -File -EA SilentlyContinue |
  Measure-Object -Property Length -Sum).Sum/1MB)

# 包形态与版本
Get-Content "$p\package.json" -Raw

# 原生 addon 清单
Get-ChildItem $p -Recurse -Filter *.node -EA SilentlyContinue | Select-Object FullName

# 平台相关大件体积
foreach ($d in @("@img","@koromix","@vscode","sherpa-onnx-win-x64","node-pty",
                 "@deepseek-ai\libreoffice-kit-win32-x64","@deepseek-ai")) {
  $f = Join-Path "$p\node_modules" $d
  if (Test-Path $f) {
    "{0,-46} {1,10:N1} MB" -f $d,
      ((Get-ChildItem $f -Recurse -Force -File -EA SilentlyContinue |
        Measure-Object Length -Sum).Sum/1MB)
  }
}

# 谁依赖原生包
Get-ChildItem "$p\node_modules" -Recurse -Filter package.json -Depth 3 -EA SilentlyContinue |
  ForEach-Object { try { $j = Get-Content $_.FullName -Raw | ConvertFrom-Json } catch { return }
    $d = @(); if ($j.dependencies) { $d += $j.dependencies.PSObject.Properties.Name }
    $hit = $d | Where-Object { $_ -match 'koffi|node-pty|sharp|ripgrep|sherpa|libreoffice|node-addon-require-builtin' }
    if ($hit) { [PSCustomObject]@{Pkg=$j.name; Deps=($hit -join ", ")} } } |
  Sort-Object Pkg | Format-Table -AutoSize -Wrap

# 本仓库真实 targetSdk / minSdk（从已构建产物的合并 Manifest 读取）
Select-String -Path `
  "D:\dev\agentPrograms\dsh_mobie\apps\mobile\android\app\build\intermediates\merged_manifests\release\processReleaseManifest\AndroidManifest.xml" `
  -Pattern 'targetSdkVersion|minSdkVersion'
```

> 注：本机 `npm view` 因沙箱限制无法写入 npm 缓存（`EPERM`），所有 registry 元数据均通过 HTTPS 直接抓取 registry 获得。
