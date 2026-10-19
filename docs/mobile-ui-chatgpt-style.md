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

    node tools/ui-preview/render.mjs offline dark     # 截图里的离线态
    node tools/ui-preview/render.mjs connected dark   # 在线控制态
    node tools/ui-preview/render.mjs offline light    # 浅色

输出 tools/ui-preview/out/control-*.html（已加入 .gitignore）。生成器直接
import palette.ts，因此预览与 App 的颜色/间距不会漂移。窗口按 1200x2670
设计稿尺寸渲染，便于与截图逐项对照。

## 6. 与旧皮肤的差异（为什么删掉这些文件）

- 删除 screens/HostsScreen.tsx / screens/SessionsScreen.tsx：
  两个页面合并为单一 CodexControlScreen（对应截图只有一屏 + 侧栏/弹层）。
- 删除 screens/ChatScreen.tsx、ui/neu/NeuBubble.tsx、ui/components/ToolCard.tsx：
  产品范围改为「手机控制」，不再在手机上阅读/输入长对话。
- theme/neumorphism.ts 的 Neu* 命名保留（组件与测试仍引用），但色板换成
  中性灰阶，surfaceStyle() 改为「纯色 + 1px 描边」，不再产生阴影。
- NeuSheet / NeuInput / NeuSegmented / NeuSwitch 同步去掉立体感，
  供设置、配对、审批中心复用。
