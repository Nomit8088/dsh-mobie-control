# 移动端控制界面视觉规范（ChatGPT / Codex 风格）

> 参考：OpenAI ChatGPT 手机版主界面（用户提供的 1200x2670 截图）。
> 目标：**只做「手机控制电脑」这一面**——不实现聊天阅读/输入体验，只把
> 「电脑在线状态、待处理审批/提问、会话控制、指令下发」按 ChatGPT 的视觉语言重做。
> 旧的新拟物（Neumorphism）皮肤（见 git 历史里的 docs/mobile-ui-style.md）已弃用。

## 1. 结构对照（截图 -> 实现）

| 截图元素 | 实现位置 |
|---|---|
| 顶栏 菜单 / "Codex" + chevron / 搜索 | src/ui/codex/AppBar.tsx -> CodexAppBar |
| 搜索输入条 | CodexSearchBar（同一文件） |
| 横向设备胶囊：全部 / 圆点+电脑名 / 添加电脑 | CodexChipRail + src/ui/codex/view-model.ts#buildDeviceChips |
| 灰色说明句「连接到你的电脑，以加载最近的对话串。」 | CodexControlScreen 离线分区 |
| 「无法连接 · NOMIT / DAISY」列表行 | CodexControlScreen 离线分区（ListRow） |
| 底部悬浮胶囊：+ / 问问 Codex / 麦克风或发送 | src/ui/codex/Composer.tsx |
| 滑出侧栏（左上菜单） | src/ui/codex/Sheet.tsx -> Drawer |
| 底部弹层（标题切换、快速操作、快捷控制） | CodexSheet + SheetRow |

## 2. 颜色与形状

颜色只有一套**中性灰阶 + 单色墨**，没有强调色填充（在线点用绿色，危险用红色）：

- 画布 #000000（深色）/ #ffffff（浅色）；卡片 #121214 / #ffffff
- 分隔线 #18181b（深色）/ #f0f0f1（浅色），1px
- 胶囊：未选中 #121214 + #27272a 边框，选中 #27272a + #3f3f46 边框
- 主按钮 = 白底黑字（浅色主题下反转为黑底白字）
- 圆角：胶囊 18 / 卡片 16 / 弹层 24 / 输入胶囊 28
- **禁止**：渐变、双层投影、描边发光、大面积强调色块

数值与文字色统一在 src/ui/codex/palette.ts（纯数据，Node 与 RN 共用）；
运行时通过 useCodexColors()（src/ui/codex/tokens.ts）取当前主题调色板。

## 3. 交互

- 任何一行列表点按：整行 bgRow 轻微提亮，不做位移/缩放。
- 会话行：标题 + 运行中/当前徽标 + 「刚刚 · …/目录」，右侧细箭头。
- 待处理卡：审批只有「允许一次 / 拒绝」两种答案；提交中不等于成功（协议 7.5）。
- 底部胶囊：有文字时右侧变发送箭头，无文字时是麦克风（快捷控制）。
- 指令发送走 session/steer；未选中会话时自动新建或挂到最近会话。

## 4. 可访问性

- 所有图标按钮都有中文 accessibilityLabel。
- 触摸目标 >= 44dp；芯片高 36dp 但带 hitSlop。
- 文本对比度：正文 #ffffff/黑底 或 #0d0d0d/白底；次要文本仍达 WCAG AA。
- 图标是 View 现画的线性图标（不引入图标字体依赖）。

## 5. 设计预览（无模拟器时）

### 5.1 静态预览（秒级，不需要 Android 环境）

    node tools/ui-preview/render.mjs offline dark     # 截图里的离线态
    node tools/ui-preview/render.mjs connected dark   # 在线控制态
    node tools/ui-preview/render.mjs empty dark       # 未配对空态
    node tools/ui-preview/render.mjs offline light    # 浅色

输出 tools/ui-preview/out/control-*.html（已加入 .gitignore）。生成器直接
import palette.ts，因此预览与 App 的颜色/间距不会漂移。窗口按 1200x2670
设计稿尺寸渲染，便于与截图逐项对照。

需要 PNG（贴 PR / 对比截图）时用本机 Edge 无头截图，不必装 puppeteer：

```powershell
$edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
& $edge --headless=new --disable-gpu --hide-scrollbars --no-first-run `
  --user-data-dir="$env:TEMP\dsh-edge-shot" --window-size=1200,2670 `
  --screenshot="tools/ui-preview/out/shot-offline-dark.png" `
  "file:///D:/dev/agentPrograms/dsh_mobie/tools/ui-preview/out/control-offline-dark.html"
```

### 5.2 静态预览的盲区（必须用模拟器兜底）

静态预览是**重画**的 HTML，不是 RN 渲染，因此它证明不了：

| 证明不了的事 | 例子（2026-10-19 实际踩到） |
|---|---|
| RN 默认样式兜底 | `text()` 未显式给 `color` 时 RN 用默认黑色，黑底上文字隐形；静态预览里颜色被 CSS 写死，看不出问题 |
| 布局引擎差异 | flex 计算、`numberOfLines` 截断、字体度量、`StatusBar.currentHeight` 内边距 |
| 原生模块依赖 | 启动即走 `DshMobileNative`（pinned TLS/Ed25519），浏览器跑不了 |
| 交互与手势 | 抽屉、底部弹层、`hitSlop`、Android 返回键 |

### 5.3 模拟器预览（真实 RN 渲染，仍不需要真机）

模拟器已装好（`tools/android-env/`），调试 APK **不内嵌 JS bundle**（`assets/` 里没有
`index.android.bundle`），界面完全由 Metro 提供。**改代码会热更新到已运行的 App**，
不需要重新编译、也不需要重启。

一条命令搞定（推荐）：

```powershell
pwsh -File tools/android-env/dev-ui.ps1     # 有窗口的模拟器 + 自动起 App + Metro
```

**默认是「有窗口」模式**：模拟器会像普通程序一样在你的桌面上出现一个窗口，
你在电脑上就能直接看到并操作 App。如果窗口没冒到最前面，去任务栏找
「Android Emulator - dsh_p2」；它不是浏览器页面，是真正的 Android 屏幕。

脚本依次处理：删掉会导致 expo 启动失败的 `CI`/`NO_COLOR` → 杀掉占用端口的旧 Metro →
`adb reverse` → **先等 Metro 就绪** → 再拉起 App（顺序反了会红屏 `Unable to load script`）。

常用变体：

```powershell
pwsh -File tools/android-env/dev-ui.ps1 -SkipEmulator   # 模拟器已开，只起 Metro + App
pwsh -File tools/android-env/dev-ui.ps1 -Install        # 首次/改了原生模块，先编译安装
pwsh -File tools/android-env/dev-ui.ps1 -Screenshot     # 顺便截图到 .tmp/android-env/shots/ui.png
pwsh -File tools/android-env/dev-ui.ps1 -Headless       # 不开窗口，只为截图/CI
pwsh -File tools/android-env/dev-ui.ps1 -Stop           # 关模拟器 + Metro
```

> 之前默认无窗口（`-no-window`），所以你只能靠截图看效果。想在电脑上看，
> 必须用有窗口模式；已经以无头模式跑着的话，`-Stop` 后重新运行即可。

手动等价步骤（想自己控制终端时）：

```powershell
pwsh -File tools/android-env/start-emulator.ps1 -Windowed   # 注意 -Windowed
pwsh -File tools/android-env/build-android.ps1 -Install     # 首次或原生模块变更后
adb reverse tcp:8081 tcp:8081
pnpm --filter @dsh-mobile/mobile exec expo start --dev-client --port 8081
adb shell am start -n dev.dshmobile.app/.MainActivity
```

**热更新验证（2026-10-19 实测）**：改 `src/ui/codex/view-model.ts` 里的一句文案，
保存后约 1 秒内模拟器上的文字就变了，Metro 日志出现 `Android Bundled ... (1 module)`；
再改回去同样立刻生效。全程没有重新编译。

失效时的排查顺序（都实测过）：

| 现象 | 原因 | 处理 |
|---|---|---|
| 打印 `Emulator already running.` 但接着 `adb.exe: device 'emulator-5554' not found` | 旧版脚本用 `get-state` 输出匹配 `device`，而错误文本 `error: device '...' not found` 也含 `device` | **已修**：改用 `adb devices` 精确匹配 `<serial>  device` |
| 打印 `STOP: ... is not installed` 并退出 | 模拟器里没装 App，Metro 空转无意义 | 跑一次 `dev-ui.ps1 -Install` |
| expo 秒退，`GetEnv.NoBoolean: is not a boolean` | `CI`/`NO_COLOR` 被设成空字符串 | **删除**变量（不是置空），`dev-ui.ps1` 已内置 |
| 界面是旧代码 | Metro 没连上 / bundle 没更新 | 确认 `adb reverse tcp:8081 tcp:8081` 成功 |
| 改了原生代码（`modules/*`、`app.json` plugins）没反应 | JS 热更新只覆盖 JS | 重新 `build-android.ps1 -Install` |
| 首启后弹 “System UI isn't responding” | 模拟器冷启动时 SystemUI 卡顿 | 点 Wait，或 `adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS` |
| 想看某一屏 | — | `adb shell input tap <x> <y>` / `input keyevent 4`（返回），再 `adb exec-out screencap -p` |

> Metro 打印的二维码和 `dshmobile://?__expo_url=...` 是给**物理手机**用的；
> 模拟器走 `adb reverse`，忽略它即可。

> 屏幕坐标按 1080x2400 取；`screencap` 前建议先 `force-stop` 再 `am start`，
> 保证截到的是干净的首屏。

### 5.4 三者怎么选

- **只调颜色/间距/文案** → 5.1 静态预览足够快；
- **调布局、字体、RN 默认样式、手势** → 5.3 模拟器（真机才需要的只剩相机扫码、Doze/Wi-Fi 真实网络、卸载清除凭据）。

## 5.5 防止「文字隐形」回归

`text()` 的 `color` 现在是**必填**（`TextOptions.color: string`），漏写直接 `tsc` 报错。
裸 `<Text style={{...}}>` 绕过了这个 helper，所以另有
`apps/mobile/test/ui.codex-text-color.test.mjs` 扫描源码兜底（已纳入 `pnpm test:mobile`）。
两条防线都做过「故意写错 → 确认报错」的验证。

## 6. 与旧皮肤的差异（为什么删掉这些文件）

- 删除 screens/HostsScreen.tsx / screens/SessionsScreen.tsx：
  两个页面合并为单一 CodexControlScreen（对应截图只有一屏 + 侧栏/弹层）。
- 删除 screens/ChatScreen.tsx、ui/neu/NeuBubble.tsx、ui/components/ToolCard.tsx：
  产品范围改为「手机控制」，不再在手机上阅读/输入长对话。
- theme/neumorphism.ts 的 Neu* 命名保留（组件与测试仍引用），但色板换成
  中性灰阶，surfaceStyle() 改为「纯色 + 1px 描边」，不再产生阴影。
- NeuSheet / NeuInput / NeuSegmented / NeuSwitch 同步去掉立体感，
  供设置、配对、审批中心复用。
