# 移动端控制界面视觉规范（ChatGPT / Codex 风格）

> 参考：OpenAI ChatGPT 手机版主界面（用户提供的 1200x2670 截图）。
> 目标：以「手机控制电脑」为首页主线，显示电脑在线状态、待处理审批/提问、
> 会话列表与新建任务输入；点击会话后进入已有的聊天详情页继续任务。
> 2026-10-20 用户明确选择 ChatGPT 的 Codex 远程控制页作为逻辑与风格参考；
> 移除此前新增的彩色工作台口号、统计卡片、会话图标底块和装饰性投影。
> 旧的新拟物（Neumorphism）皮肤（见 git 历史里的 docs/mobile-ui-style.md）已弃用。

## 1. 结构对照（截图 -> 实现）

| 截图元素 | 实现位置 |
|---|---|
| 顶栏 菜单 / 鲸鱼娘头像（纯图标）/ 搜索 | src/ui/codex/AppBar.tsx -> CodexAppBar（`avatar`）+ src/ui/brand/WhaleAvatar.tsx（`variant="plain"`） |
| 搜索输入条 | CodexSearchBar（同一文件） |
| 横向设备胶囊：全部 / 圆点+电脑名 / 添加电脑 | CodexChipRail + src/ui/codex/view-model.ts#buildDeviceChips |
| 灰色说明句「连接到你的电脑，以加载最近的对话串。」 | CodexControlScreen 离线分区 |
| 「无法连接 · NOMIT / DAISY」列表行 | CodexControlScreen 离线分区（ListRow） |
| 底部悬浮胶囊：+ / 空输入框 / 麦克风或发送 | src/ui/codex/Composer.tsx |
| 滑出侧栏（左上菜单） | src/ui/codex/Sheet.tsx -> Drawer（`brand` 槽位放锁标） |
| 底部弹层（快速操作、快捷控制） | CodexSheet + SheetRow |
| 助手回复署名（头像 + 产品名 + 实时状态） | src/ui/brand/WhaleAvatar.tsx -> ReplySignature |

参考截图的产品名是 OpenAI 的 "Codex"，而本 App 控制的是 DeepSeek Harness。
所有出现产品名的位置都换成 DSH 自己的品牌资产，规则见 §6。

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
- 首页输入始终先创建并打开一个新会话，再发送 `queue` 指令；不会自动选最近会话并打断它。
- 新建失败、订阅失败或创建过程中切换电脑时，不发送指令；已有会话从列表进入，在聊天详情页继续。
- 设备胶囊选择具体电脑时切换连接；再次选择当前离线电脑会重连。非当前电脑的已知网关在线状态保留。
- 「全部」表示显示全部配对电脑；当前协议一次订阅一台电脑，会话与输入明确归属于当前连接的电脑，不宣称跨电脑汇总。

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

## 6. 品牌资产（DSH 鲸鱼标记 / 锁标 / 鲸鱼娘）

参考截图的顶栏、侧栏标题和助手署名原样叫 "Codex"，在 DSH 上会造成"这是另一个
产品"的割裂感。三处已按 DSH 品牌替换：

| 位置 | 替换为 | 组件 |
|---|---|---|
| 首页顶栏标题（原 "Codex"） | 鲸鱼娘头像**纯图标**（无状态环/徽标/文字） | `WhaleAvatar variant="plain"` + `CodexAppBar avatar` |
| 侧栏（抽屉）标题（原 "Codex"） | `deepseek` `HARNESS` 官方锁标 | `BrandLockup` + `Drawer brand` |
| 助手回复署名（原 "Codex" 文字） | 鲸鱼娘头像（带状态环）+ DeepSeek Harness + 实时状态 | `ReplySignature` |
| 输入框占位「问问 Codex」 | 直接**去掉**，不换成任何提示语 | `viewModel#composerPlaceholder` |

顶栏是**纯图标**：只有一个角色头像，没有状态环、没有徽标、没有产品名文字，也没有下拉箭头——
`CodexAppBar` 在有 `avatar` 时直接不渲染标题文字。头像是**静态展示**，不可点击：
切换电脑由下方设备胶囊承担（`全部` / 各电脑），顶栏再放一个入口只是重复，而且去掉箭头后
会变成"看不见的可点击区域"（点头像莫名弹出面板），所以整个 `onTitlePress` 与对应弹层都已移除。

头像有两种变体，按位置选择：

| 变体 | 外观 | 用在哪 |
|---|---|---|
| `plain`（默认） | 透明背景的纯角色图 | 顶栏——角色本身就是产品标记 |
| `disc` | 透明图 + 强调色圆环 + 状态徽标 | 聊天页顶栏、回复署名——这些位置要说明 agent 在干什么 |

判据是"这个位置要不要表达状态"：顶栏问的是"这是什么 App"，所以纯图标；
聊天里问的是"它现在在干嘛"，所以带环。头像 PNG 本身四角全透明，`plain` 直接用
`resizeMode="contain"` 铺满，不会出现底色方块。

首页无"当前会话"，顶栏头像按整机汇总：离线 > 任一代办待处理 > 任一 `session.running`；
`running` 来自电脑端投影，不在这屏根据事件猜。

官方鲸鱼标记（`BrandMark` 单体版）在顶栏改头像后已无使用，随该组件一并移除；
矢量数据仍保留在 `dsh-brand-geometry.ts` 里供锁标和预览使用。

### 资产来源与再生成

`tools/brand-assets/build.mjs` 从**已安装的 DSH Web GUI 包**里提取官方矢量
（`FISH_LOGO_PATH` 与 `BrandWordmark` 组件的 SVG path），而不是手抄或截图裁切：

- `apps/mobile/src/ui/brand/dsh-brand-geometry.ts`：精确矢量数据（生成文件，勿手改）
- `apps/mobile/assets/brand/brand-mark{,-invert}.png`：只为 `<Image>` 用的位图
- `apps/mobile/assets/brand/brand-lockup{,-invert}.png`：同上
- `apps/mobile/assets/brand/whale-maid.png`：来自 `coucou/design/avatars/bundle/png/whale-maid-256.png`

```sh
node tools/brand-assets/build.mjs            # 重新提取 + 重新栅格化
node tools/brand-assets/inspect-source.mjs   # 查看上游组件结构（排查用）
```

注意点（踩过的坑）：

- 截图必须传 `--default-background-color=00000000`，否则 Chrome 会把透明背景
  合成成白底，深色主题下露出一块白方块；`trim()` 会拒绝全不透明的产物。
- 鲸鱼标记在锁标里是**平移**进 `23.16 × 17.04` 的槽位，不是缩放。
- HARNESS 徽章是"填充药丸 + 反色字形 + clipPath"三层，只画字形会得到白底白字。
- `j_="M…"` 的正则必须停在 `";`：停在 `",` 会把后面的组件源码一起吞进路径。

### 鲸鱼娘状态（动作设计）

参考 `coucou/desktop/src/mochi/engine.ts` 的 `BOT_STATES`：桌宠用「眼睛形状 +
染色 + 徽标 + 运动」表达 agent 状态。手机只有一个位图，所以保留颜色/徽标/运动三样，
眼睛形状放弃。映射在 `apps/mobile/src/ui/brand/avatar-state.ts`：

| 状态 | 触发条件 | 强调色 | 徽标 | 动作 | 周期 | 幅度 |
|---|---|---|---|---|---|---|
| 电脑未连接 | `phase !== ready` | 灰蓝 | 无 | 呼吸（最慢） | 6000ms | 3% |
| 等待你确认 | 有 approval | 琥珀 | `!` | 弹跳（最急） | 1400ms | 7% |
| 有提问待回答 | 有 question | 青 | `?` | 左右歪头 | 2800ms | ±5° |
| 出错了 | 回合失败 | 红 | 圆点 | 颤抖 | 1600ms | 3% |
| 正在检索 | 工具在读/搜 | 靛蓝 | `···` | 左右扫视 | 2600ms | 5% |
| 正在思考 | 只有 reasoning | 紫 | `···` | 呼吸 | 3200ms | 2.5% |
| 正在处理 | 有正文输出 | 蓝 | `···` | 呼吸（偏快） | 2400ms | 3.5% |
| 已完成 | 上一回合成功结束 | 绿 | 圆点 | 弹一下 | 1200ms | 9% |
| 空闲 | 其它 | 灰 | 无 | 呼吸 | 3600ms | 1.5% |

**每个状态都在动**——静止的头像会让人以为渲染坏了。但幅度都压在 10% 以内（歪头 ≤8°），
因为这些头像会在会话列表里反复出现；桌宠那种大动作属于刘海区，不适合滚动列表。

**节奏本身就带语义**：周期越短越急。`等待确认(1400) < 完成(1200~) < 出错(1600) < 处理(2400)`
`< 检索(2600) < 思考(3200) < 空闲(3600) < 睡着(6000)`。空闲比睡着快，因为"在等"是醒着的、
"离线"才是睡着了——这条由测试守着，防止有人把两个周期写反。

动作定义只有一份，在 `AVATAR_MOTION`（`apps/mobile/src/ui/brand/avatar-state.ts`）。
App 用 `Animated` 播放，预览页把它当数据读进来生成 `--dur` / `--amp` 与 `motion-*` 类，
CSS 的 `@keyframes` 只负责形状。改一处，两边同步。

优先级写死在 `AVATAR_RULES` 列表里：**离线 > 待用户处理 > 正在进行 > 上次结果 > 空闲**。
HTML 预览不能 import 这个模块（它是被序列化进页面的），所以预览拿到的也是这份
规则列表并同样遍历；`ui.brand-avatar.test.mjs` 穷举 8 个布尔信号的全部 256 种组合，
断言"App 的推导"与"预览的推导"结果一致，并校验动作字段能完整穿过 JSON 序列化。


## 7. 与旧皮肤的差异（为什么删掉这些文件）

- 删除 screens/HostsScreen.tsx / screens/SessionsScreen.tsx：
  两个页面合并为单一 CodexControlScreen（对应截图只有一屏 + 侧栏/弹层）。
- 删除 screens/ChatScreen.tsx、ui/neu/NeuBubble.tsx、ui/components/ToolCard.tsx：
  产品范围改为「手机控制」，不再在手机上阅读/输入长对话。
- theme/neumorphism.ts 的 Neu* 命名保留（组件与测试仍引用），但色板换成
  中性灰阶，surfaceStyle() 改为「纯色 + 1px 描边」，不再产生阴影。
- NeuSheet / NeuInput / NeuSegmented / NeuSwitch 同步去掉立体感，
  供设置、配对、审批中心复用。
