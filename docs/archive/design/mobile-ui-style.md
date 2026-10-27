# DSH Mobile 视觉规范：Neumorphism（新拟物）适配 Android

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> **[已弃用 / SUPERSEDED]** 2026-10-19 起，移动端控制界面改为 ChatGPT 手机版
> 风格的中性灰阶纯平设计，规范见 [mobile-ui-chatgpt-style.md](../../app/ui-style.md)。
> 本文仅保留用于解释 `Neu*` 组件命名与历史决策；其中关于双重阴影、
> 「凸起/凹陷」交互的规则**不再适用**（`surfaceStyle()` 现在只输出纯色 + 1px 描边）。

> 来源：用户风格包 `D:\dev\source\neumorphism-style-pack`（StyleKit · Neumorphism 1.0.0：
> tokens.json / globals.css / variables.css / shadcn-theme.json / tailwind-preset.js / SKILL.md）。
> 官网风格参考：<https://www.stylekit.top>（风格包内标注）。
> 本文把 Web 版风格翻译成 **React Native（Expo）可执行** 的 token 与组件规范。

## 1. 风格原则（必须遵守）

- 元素与背景同色系（浅灰），靠**双重阴影**塑造「从背景凸起/凹陷」的立体感，不用边框。
- 光源固定：**左上亮（-x -y 白色高光）、右下暗（+x +y 灰影）**；禁止反向。
- 交互：按下从「凸起」变「凹陷」（内阴影）；**禁止 translate 位移**、禁止 hover 放大阴影。
- 圆角大（12–24）；禁止直角、粗边框、渐变背景、纯黑/纯白大面积背景。
- 强调色 `#6d5dfc` 只用于主按钮/选中态/关键数字，不做大面积色块。

## 2. Design Tokens（移动端）

```ts
// apps/mobile/src/theme/neumorphism.ts（计划落地）
export const neuLight = {
  bg: '#e0e5ec',        // 页面/卡片同色背景
  bgSoft: '#f0f0f3',    // 次级面板
  bgSecondary: '#d1d9e6',
  text: '#333333',
  textMuted: '#6b7280',
  accent: '#6d5dfc',
  accentInk: '#ffffff',
  danger: '#ff6b6b',
  info: '#4ecdc4',
  warn: '#ffe66d',
  shadowDark: '#b8bcc2',
  shadowLight: '#ffffff',
  radiusSm: 12, radiusMd: 16, radiusLg: 24,
  space: { x1: 4, x2: 8, x3: 12, x4: 16, x5: 20, x6: 24, x8: 32 },
  font: {
    // 英文/数字：Inter；中文回退系统字体（PingFang SC / Noto Sans SC）
    ui: 'Inter_400Regular',
    uiMedium: 'Inter_500Medium',
    uiSemi: 'Inter_600SemiBold',
    mono: 'JetBrainsMono_400Regular',
    size: { xs: 12, sm: 14, base: 16, lg: 18, xl: 20, h2: 24, h1: 30 },
  },
};

// 深色新拟物（风格包 dark 变量是常规 shadcn 暗色，不含新拟物阴影；这里补一套）
export const neuDark = {
  bg: '#2a2f38',
  bgSoft: '#30353f',
  bgSecondary: '#232830',
  text: '#e6e9ef',
  textMuted: '#9aa3b2',
  accent: '#7b6cff',
  shadowDark: '#1e2228',
  shadowLight: '#363c47',
  // radius/space/font 同 light
};
```

对比度检查：正文 `#333` on `#e0e5ec` ≈ 9.6:1，够用；`textMuted #6b7280` ≈ 3.9:1，仅用于辅助信息。

## 3. 阴影公式（RN 实现）

Web 的双阴影：
`8px 8px 16px #b8bcc2, -8px -8px 16px #ffffff`（凸起）；`inset …`（凹陷）。

React Native 侧：
- **优先用 RN 0.83 New Architecture 的 `boxShadow`**：可写多阴影字符串（与 CSS 接近）：
  ```ts
  boxShadow: '8px 8px 16px #b8bcc2, -8px -8px 16px #ffffff'
  ```
  ⚠️ `inset` 支持随 RN 版本/平台而异，需先在目标 Android 上做一次能力探测。
- **内凹（inset）不可用时的兜底**：`expo-linear-gradient` 双层叠加模拟——
  外层 View 圆角裁剪 + 渐变 `to bottom right`（#b8bcc2 → transparent）与 `to top left`（#fff → transparent），
  低透明度（6%–12%）叠加在 `bg` 之上；再放内容层。视觉可接受，成本低。
- **列表性能**：滚动列表（FlashList）里的行不要逐行实时阴影；用静态 `boxShadow` 或在
  `ScrollView` 外层做区块卡片，避免低端 Android 掉帧。
- 阴影尺寸：小控件 4/8，卡片 8/16，浮动面板/弹层 12/24；层级越高阴影越大、但最多两级。

## 4. 组件规范

| 组件 | 默认 | 按下/激活 | 说明 |
|---|---|---|---|
| `NeuCard` | 凸起：bg + 8/16 双阴影，radius 16 | — | 会话列表项、设备卡、审批卡；内容 padding 16 |
| `NeuButton`（主） | 凸起 5/10，bg 同背景，文字 `#333` | 内凹 5/10 + 轻触感 | 主要动作用 accent 底 + 白字（保留双阴影） |
| `NeuIconButton` | 圆形/圆角 12，凸起 4/8 | 内凹 4/8 | 顶栏返回、发送、更多 |
| `NeuInput` | **内凹** 5/10，focus 时内影**变浅**（6→2） | 聚焦时外圈 accent 1px 描边可选 | 聊天输入、配对码输入 |
| `NeuBadge` | 凸起 3/6，radius 8 | — | 未读数、在线点（圆点用 accent/绿） |
| `NeuTab/切换器` | 轨道内凹，选中项凸起 | 滑块切换动画 200–300ms | 设备切换、会话筛选 |
| `NeuSheet` | 从底部上滑，凸起 12/24 | 背景遮罩半透明 | 设备切换器、审批详情 |
| `NeuFab` | 圆形凸起 8/16，accent 底 | 内凹 | 新建会话/刷新 |
| `NeuBubble`（assistant） | 凸起 4/8，bg 同背景 | — | 助手消息；用户消息用 accent 底白字（仍带柔和阴影） |
| `NeuBubble`（user） | accent 底 + 8/16 柔影 | — | 保证文字对比 |
| `NeuDivider` | 1px `#d1d9e6` 且不投影 | — | 禁止粗分割线 |

### 动效
- 所有过渡 `200–300ms ease-in-out`（RN `Animated`/`Reanimated`，`withTiming(220)`）。
- 按下：阴影切换 + `expo-haptics` 轻震动（`impactAsync(Light)`）；**不用 scale/translate**。
- 加载：骨架屏用 `neuDark` 低透明度色块，避免 shimmer 高对比。

## 5. 页面级应用（首版）

1. **设备页**：整页 bg `#e0e5ec`；当前设备卡凸起；设备列表为内凹轨道 + 凸起选中项；「添加电脑」FAB。
2. **会话列表**：分组标题用 `textMuted`；每项凸起卡，未读 badge 凸起 accent 底；下拉刷新用内凹指示。
3. **会话详情**：消息气泡按上表；工具调用卡用**内凹**（表示"机器在内部执行"）；审批卡凸起 + accent 边框感（用双层阴影强化）；
   输入区底部固定凸起面板，输入框内凹，发送按钮圆形凸起。
4. **审批中心**：卡片凸起，风险等级用 `danger` 小徽章；同意按钮 accent，拒绝按钮浅色内凹。
5. **配对页**：二维码卡片凸起；"手填"入口内凹 input；步骤条用内凹轨道 + 凸起节点。

## 6. 可访问性与性能底线

- 正文最小 14sp；聊天气泡 15–16sp；行高 1.45–1.6；点击目标 ≥ 44dp。
- 新拟物低对比，**正文/关键按钮必须满足 WCAG AA**；辅助信息才用 `textMuted`。
- 深色模式：默认跟随系统；深色下阴影可见度降低，可把 accent/文字对比调高、阴影差值缩小。
- 低端机（Android Go/旧 GPU）：可全局开关「简化阴影」（单阴影或纯色块），在设置页提供。
- 动效尊重系统「减少动态效果」开关（`AccessibilityInfo.isReduceMotionEnabled`）。

> **P2 实现注记（2026-10-18）**：因 Windows 260 字符构建路径限制，P2 移除了 `react-native-safe-area-context`
> （其 C++ codegen 在长 node_modules 路径下不可构建）。顶部安全区暂用 `StatusBar.currentHeight`，底部用固定
> `12dp` inset；⏳ P2+ 恢复真正的 safe-area/原生 insets（真机刘海与手势导航适配）。其余 Neumorphism token/阴影/
> 深色/字号/简化阴影按本文实现（`apps/mobile/src/theme/neumorphism.ts`、`src/ui/neu/*`）。

## 7. 与风格包的行号对照（便于核对）

- 色板/阴影：`neumorphism-tokens.json`（colors/shadow）、`neumorphism-globals.css:1-56`、
  `neumorphism-SKILL.md:18-47,49-88,90-138`
- shadcn 变量：`neumorphism-variables.css:1-76`、`neumorphism-shadcn-theme.json`
- Tailwind 预设：`neumorphism-tailwind-preset.js`

> 注：风格包是 Web 生成物；RN 不做 1:1 CSS 复刻，以上为等价设计语言映射。后续组件实现放在
> `apps/mobile/src/ui/neu/*`，先在 Expo Go 里做静态预览，再上真机校色。
