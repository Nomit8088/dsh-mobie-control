# 2026-10-19 · 前端新风格「是否必须真机才能看」的验证 + 黑底隐形文字修复

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 状态标记：✅已运行验证（模拟器真实渲染）/ ✅源码确认 / ⏳真机未验

## 1. 元信息

- 日期：2026-10-19（Asia/Shanghai）
- 触发问题：用户问「当前项目更新了前端风格，一定要在手机上才能看到效果吗？」
- 结论：**不需要真机**。有两级本地预览（静态 HTML、Android 模拟器），但两者能力不同；
  本次正因为在模拟器上跑，才发现静态预览掩盖的一处真实渲染缺陷。
- 代码改动：
  - `apps/mobile/src/ui/codex/Primitives.tsx`：`TextOptions.color` 改为必填（类型层根治）
  - `apps/mobile/src/screens/CodexControlScreen.tsx`：4 处文字补颜色（+8/-4）
  - `apps/mobile/test/ui.codex-text-color.test.mjs`（新增，3 例）：裸 `<Text>` 扫描兜底
  - `apps/mobile/test/chat.fixtures.test.mjs`：修正 s29 断言读取的字段
  - `tools/android-env/dev-ui.ps1`（新增）：模拟器 + Metro 一条命令
- 文档改动：`docs/app/ui-style.md` §5 重写、`tools/android-env/README.md`、
  `docs/archive/changelog.md` 追加两条

> **更正**：本文件上一版与 changelog 曾把 `chat.fixtures.test.mjs` 的失败归因为
> 「缺 `tools/reducer-fixtures/real/` 本地数据」——**这是错的**。夹具文件（含
> `s29-tool-long-text.json`，4.2MB）都在。真因是测试读 `data.isError`，而真实事件里
> `isError` 在 `data.message.isError`，断言恒取 `undefined`、恒判 `done`；reducer 本身
> 正确算出 `error`。已改为复用 `extractToolResult()`，21/21 通过。

## 2. 完成度

| 项 | 状态 |
|---|---|
| 静态预览可复现（4 个状态 → HTML） | ✅ |
| 无头 Edge 转 PNG | ✅ |
| 模拟器真实渲染新 UI | ✅ API 36 / AVD `dsh_p2` |
| 发现并修复渲染缺陷 | ✅ 4 处 |
| **结构性防回归（类型必填 + 测试扫描）** | ✅ 两条防线均做过「故意写错」验证 |
| **模拟器热更新开发循环** | ✅ 实测改文案 1 秒内生效，无需重编 |
| 真机验证（相机扫码 / Doze / Wi-Fi） | ⏳ 与本次问题无关，仍未做 |

## 3. 关键发现：静态预览证明不了什么

`tools/ui-preview/render.mjs` 是**重新用 HTML 画的**，不是 RN 渲染。本次实测差异：

- 静态预览里空态标题是白色（CSS 写死 `colors.text`）；
- 模拟器上同一标题**不可见**。

根因：`src/ui/codex/Primitives.tsx` 的 `text()` 只在调用方显式传 `color` 时设色，
未传则 RN 回落默认黑色，而深色画布 `bg = #000000`。

受影响 4 处（全部在实际使用路径上）：

1. `CodexControlScreen.tsx` 空态「尚未配对电脑」——新用户第一次打开的唯一引导
2. 当前电脑卡片内的主机名
3. 离线主机行「无法连接 · NOMI」/「已吊销 · …」
4. `SessionRow` 会话标题——会话列表主信息

已全部补 `color: colors.text`，并用脚本复核 `apps/mobile/src` 下所有 `text()` 调用点，
缺色调用为 0。

## 4. 推荐做法（回答用户问题）

- **只调颜色/间距/文案** → `node tools/ui-preview/render.mjs <state> <scheme>`，秒级，不需要 Android 环境；
- **调布局/字体/RN 默认样式/手势** → headless 模拟器 + Metro：
  `pwsh -File tools/android-env/dev-ui.ps1`，改代码**热更新**，不用重编也不用重启；
- **只有这些才真的需要真机**：相机扫码配对、Doze/真实 Wi-Fi 网络、卸载后凭据清除、release 签名包。

## 5. 环境事实（本机，已验证）

| 组件 | 路径/版本 |
|---|---|
| AVD | `%USERPROFILE%\.android\avd\dsh_p2`（API 36，Pixel 7） |
| SDK / JDK | `D:\dev\android-sdk` / `D:\dev\jdk-17` |
| 加速 | WHPX 可用 |
| 调试 APK | `.tmp/android-env/app-debug.apk`（64MB，**无** `assets/index.android.bundle`） |
| Metro | `pwsh -File tools/android-env/dev-ui.ps1`（内含 `adb reverse`） |

踩坑（都实测过，`dev-ui.ps1` 已处理前三项）：

1. 给 `expo start` 传 `CI=''`（空字符串）会让 `getenv` 抛
   `GetEnv.NoBoolean: is not a boolean` 并秒退；必须**删除**该环境变量而不是置空。
2. 旧 Metro 占着 8081 时新实例起不来：先杀端口占用者。
3. 忘记 `adb reverse tcp:8081` 会看到旧 bundle 或白屏。
4. 模拟器冷启动后偶发 “System UI isn't responding”：点 Wait，或
   `adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS`。
5. 改 `apps/mobile/modules/*` 或 `app.json` plugins 属于原生层，热更新不生效，
   必须 `build-android.ps1 -Install`。

## 6. 验证命令与结果

```powershell
node --test apps/mobile/test/*.test.mjs                     # 166/166 pass
pnpm --filter @dsh-mobile/mobile exec tsc --noEmit          # 0 error
node --test apps/mobile/test/ui.codex-text-color.test.mjs   # 3/3（新增守护）
```

反证（证明防线真的会拦住，而不是空转）：

- 手动删掉一处 `text()` 的 `color` → `tsc` 报 `TS2345 ... Property 'color' is missing`；
- 投放一个 `<Text style={{ fontSize: 12 }}>` 探针文件 → 守护测试失败并打印 `文件:行号`，
  删除后恢复 3/3。

## 7. 起手步骤（下一个会话）

1. 读本文件 + [mobile-ui-chatgpt-style.md](../../app/ui-style.md) §5；
2. 想看效果：`pwsh -File tools/android-env/dev-ui.ps1`，然后直接改 JS 看热更新；
3. 若继续 P3：模拟器验收模式见 `tools/android-env/run-emulator-acceptance.ps1`。

## 8. 未完成 / 风险

- ~~`text()` 缺少默认色是结构性隐患~~ → **已修**：`TextOptions.color` 必填（编译期拦截）
  + 源码扫描测试（覆盖裸 `<Text>`）。后续新增代码若漏色，`tsc` 或 `pnpm test:mobile` 会直接失败。
- `text()` 仍是纯函数、无默认色，这是**有意为之**：色值必须来自当前主题的 palette，
  写死默认色会在浅色主题下出错。调用方从 `useCodexColors()` 取色即可。
- 真机项仍未验证（与本次问题无关）。
- 模拟器 System UI 偶发 ANR 是本机环境问题，不影响 App 本身。
