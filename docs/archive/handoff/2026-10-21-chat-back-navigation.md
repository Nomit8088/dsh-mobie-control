# 2026-10-21 · 会话返回导航修复（空会话页死锁）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

## 1. 元信息

- 触发：用户反馈截图与描述——「点进会话以后再点击返回，会返回一个空的会话页面，此时再点击返回也不能返回，会一直卡在这个页面」。
- 范围：`apps/mobile/src/store/store.ts`、`apps/mobile/src/screens/ChatScreen.tsx`、`apps/mobile/src/screens/AppNavigator.tsx`、`apps/mobile/test/store.app.test.mjs`、`docs/archive/changelog.md`。无协议/桥接改动，无 wire 语义变化。
- 代码 commit：未提交（工作区改动）。

## 2. 缺陷复现路径（源码推导）

1. 初始导航栈是 `[{ name: "hosts" }]`（`INITIAL_STATE.routes`）。
2. `openSession()` 只要当前栈顶是 `hosts` / `sessions` / `chat` 就走 `replaceTop(openRoute)`。
   从控制页进入时栈顶是 `hosts`，于是整个栈被替换为 `[{ name: "chat" }]`——根路由消失。
3. 在会话页点返回：`ChatScreen.handleBack()` 先 `await closeSession()`（清空 `activeSessionId`/`chat`）再 `back()`。
4. `back()` 在 `routes.length <= 1` 时直接 `return`；Android 返回键在 `AppNavigator` 里同样因
   `routes.length <= 1` 返回 `false`（交回系统）。
5. 结果：会话数据已清空但 `chat` 路由仍在栈顶 → 渲染出「有标题、无内容」的空会话页，且再也退不出去。

同一根因还会产生 `[hosts, chat, chat]`：`openPendingSession()` 在已有活动会话时无条件 `navigate(chat)`，
第一次返回只弹掉一层，第二次才回到列表——表现为「返回了一次没退出」。

## 3. 修复内容

| 位置 | 变更 |
|---|---|
| `store.openSession()` | 只有**栈顶已经是 `chat`** 才 `replaceTop`（会话间切换不堆栈）；从控制页进入改为 `navigate` push，保证 chat 下面永远有一层可返回的列表。 |
| `store.leaveChat()`（新增） | 统一「退出会话页」：栈顶不是 chat 时 no-op；否则弹栈（若 chat 是唯一条目则兜底回 `sessions`）并 `closeSession()`。 |
| `store.back()` | 根路由是残留 `chat` 时重置为 `sessions` 并关闭会话；普通弹栈命中 `chat` 时释放订阅。 |
| `store.navigate()` | 禁止把第二个 `chat` 叠到 `chat` 上（改为替换栈顶），避免返回一次只换会话。 |
| `store.openPendingSession()` | 仅当栈顶不是 `chat` 时才 push，避免重复层。 |
| `ChatScreen` | 顶栏返回改调 `leaveChat()`；当 `activeSessionId` 已被释放（只有 `closeSession`/换电脑会这样，重同步瞬间不会）时自动 `leaveChat()`，不再渲染幽灵会话页。 |
| `AppNavigator` | 系统返回键在 `chat` 上无条件走 `leaveChat()`，不再受 `routes.length <= 1` 限制。 |

## 4. 回归测试

`apps/mobile/test/store.app.test.mjs` 新增 4 例：

- `opening a session from the control surface pushes chat on top of it`：从控制页进入后栈必须是 `[hosts, chat]`，`leaveChat()` 后回到 `[hosts]` 且会话关闭。
- `chat can always be left, even from a stale single-route chat stack`：人为构造旧版缺陷栈 `[chat]`，`leaveChat()` 与 `back()` 都必须回到 `[sessions]` 并关闭会话。
- `back() from chat releases the subscription but never pops past the root`：正常栈返回只弹一层且释放订阅，根路由返回是安全 no-op。
- 既有 `switching sessions keeps the control surface a single route` 继续覆盖「会话间切换不堆栈」。

## 5. 验证状态

- ✅ `node --test apps/mobile/test/store.app.test.mjs`：**25/25 通过**（含新增的 4 个回归用例）。
- ✅ `node --test apps/mobile/test/*.test.mjs`：**318/318 通过**（完整移动端套件，无连带回归）。
- ✅ `pnpm typecheck:mobile`（`tsc --noEmit`）与根 `pnpm typecheck`：均无错误。
- ⏳ 未做模拟器/真机手工验证（`pwsh -File tools/android-env/dev-ui.ps1` 手动走「进入会话 → 返回 → 返回」）；未生成 release APK。
- 备注：本轮最初 shell 因工作区目录所有权前置检查无法启动，切到完全权限后完成了上述测试；测试是在真实 Node 运行时执行，不是静态推断。

## 6. 风险与未做

- 未真机/模拟器验证；未生成 release APK。
- `leaveChat()` 与 `closeSession()` 都是 async 但返回 `void` 调用（fire-and-forget），与既有 `dispose()`/`handleBack()` 的调用风格一致；若 `client.closeSession` 失败已在内部 `catch` 吞掉，不影响导航。
- 历史 changelog 中「导航收敛：openSession 改为 replaceTop」的结论已在原处标注被推翻，避免后续会话继续沿用错误口径。
