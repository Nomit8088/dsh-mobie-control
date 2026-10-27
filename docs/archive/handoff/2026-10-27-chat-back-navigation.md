# 2026-10-27 · 会话过程中无法返回首页（根因与修复）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

## 1. 元信息

- 触发：用户反馈「会话过程中不允许返回到首页操作，排查一下逻辑是为什么」。要求在会话页（尤其 Agent 正在生成时）能退回首页并继续操作。
- 范围：`apps/mobile/src/store/store.ts`（`leaveChat` / `closeSession` 及控制标志）、
  `apps/mobile/src/screens/AppNavigator.tsx`（硬件返回键）、
  `apps/mobile/src/screens/ChatScreen.tsx`（顶栏返回命中区）、
  `apps/mobile/src/ui/codex/session-info.ts`（标签渲染不可抛）。
- 无协议/桥接改动，无 wire 语义变化。

## 2. 根因（四条，均可用测试或可执行证据复现）

上一轮修复（[2026-10-21](./2026-10-21-chat-back-navigation.md)）只解决了「栈里只剩 `chat`」这一种形态。
本轮的四条与它无关，是**新的独立缺陷**，叠加后表现为「返回不动 / 回去了也不能操作」。

### 2.1 `leaveChat()` 在 chat 的子路由在栈顶时是静默 no-op（主因）

旧实现要求**栈顶必须正好是 `chat`**：

```ts
const top = routes[routes.length - 1];
if (top?.name !== "chat") return;   // ← 静默退出
```

但会话页自己会往栈上压子路由——交付物预览
（`ChatScreen.onOpenDeliverable` → `navigate({ name: "file_preview" })`），
栈变成 `[hosts, chat, file_preview]`。此时：

- 顶栏返回、`ChatScreen` 的 `sessionReleased` effect 都会调 `leaveChat()`；
- `leaveChat()` 因栈顶是 `file_preview` 直接 `return`，**什么都没发生**；
- 用户看到的是「点了返回没反应」，而且只要这个子路由还在栈顶就永远退不出去。

同一缺陷还有第二条触发路径：会话被释放（吊销 / 换电脑 / `clearTransientForHostSwitch`
只把 `activeSessionId` 置 null）时，`ChatScreen` 的 effect 想自动退出，
但栈顶是子路由 → no-op → 停在子路由上，会话数据已没了。

**修复**：`leaveChat()` 改为「离开整个会话区」——从栈顶向下找到最后一个 `chat`，
弹到它的父路由为止；找不到 `chat` 才 no-op。

```ts
let chatIndex = -1;
for (let index = routes.length - 1; index >= 0; index -= 1) {
  if (routes[index]?.name === "chat") { chatIndex = index; break; }
}
if (chatIndex < 0) return;                       // 不在会话区
const parent = routes.slice(0, chatIndex);
set({ routes: parent.length > 0 ? parent : [{ name: "sessions" }] });
void get().closeSession();                        // 始终释放订阅
```

一次返回必定落到「打开会话的那一屏」（首页或待处理中心），且订阅一定被释放。

### 2.2 硬件返回键被吞掉（`return true` 但没有效果）

旧 `AppNavigator` 监听器：

```ts
if (top?.name === "chat") { state.leaveChat(); return true; }   // 无论是否真的离开
if (state.routes.length <= 1) return false;
state.back(); return true;
```

`leaveChat()` 是 no-op 时（2.1 的状态），**按键仍被消费**。返回 `true` 表示
「这次返回由 App 处理」，系统不会再做任何事——与界面卡死无法区分，正是用户说的
「按了没反应」。根路由同理：`length <= 1` 之外的路径无条件消费。

**修复**：只在路由**确实变化**时消费按键，否则交还系统（背景/退出由系统决定）。

```ts
const before = state.routes;
... state.leaveChat() / state.back() ...
return store.getState().routes !== before;
```

### 2.3 控制标志跨会话残留，首页「看得到但用不了」

`ChatScreen` 每 5 秒轮询 `refreshSessionSettings` / `refreshSessionMetrics`，
期间 `controlsLoading` / `controlsSaving` 为 true；`performSend` 期间 `sending` 为 true。
`CodexControlScreen` 的撰写栏是 `disabled={!online || creatingSession || sending}`，
`sendNewThreadCommand` 在 `creatingSession || sending` 时直接返回 `"busy"` 并只弹 toast。

所以：**在一次发送或一次设置写入仍在途中时退回首页，首页短暂可见但拒绝输入**
（输入胶囊灰掉 / 发指令只弹「忙」）。这正对应「会话过程中不允许返回到首页**操作**」。

**修复**：`closeSession()` 统一把这些标志归零（`controlsSaving` / `sending` /
`stopping` / `lastSendAttempt`，并清空 `settingsFlight` / `metricsFlight` / `saveFlight`），
在途请求的结算不得把标志写回已关闭的会话。

### 2.4 未校验的主机标签可让整棵导航树消失（最少见但最致命）

`control/catalog` 与 `workspace/list` 在客户端是**强制 cast、不做深校验**
（`app-client.ts` `controlCatalog`）。而 `buildSessionInfoRows` 直接
`input.presetLabel?.trim()`——非字符串会抛 `trim is not a function`。

抛出发生在 **ChatScreen 渲染期间**，于是 `App.tsx` 的根 `ErrorBoundary`
用「界面渲染出错 / 重试」整屏替换掉 `AppNavigator`——**此时页面里根本没有返回按钮**，
点「重试」会再次抛出。这是字面意义上的「回不到首页」。

**修复**：`session-info.ts` 新增 `labelOr()`，非字符串/空白一律降级为占位符
（`未提供` / `—`），合法字符串行为完全不变；`ChatScreen` 侧同样收敛
`presetLabel` / `workspaceLabel` 为字符串，作为纵深防御。
头栏是唯一可见的回家入口，绝不能是抛出的那一处。

## 3. 修复清单

| 位置 | 变更 |
|---|---|
| `store.leaveChat()` | 离开整个会话区：弹到 `chat` 的父路由；找不到 `chat` 才 no-op；始终 `closeSession()` |
| `store.closeSession()` | 归零 `controlsSaving` / `sending` / `stopping` / `lastSendAttempt` 并清空三个 flight 句柄 |
| `AppNavigator` | 是否消费硬件返回键由「路由是否真的变化」决定；新增 `device_control` 路由分支 |
| `ChatScreen` 顶栏返回 | 命中区从裸 chevron（约 19dp 宽）改为 44dp 标准按钮，并补 `accessibilityHint` |
| `session-info.ts` | `labelOr()`：标签渲染对任意输入都不抛 |
| `ChatScreen` 头栏 | `presetLabel` / `workspaceLabel` 收敛为字符串后再交给 `buildSessionInfoRows` |

## 4. 回归测试

`apps/mobile/test/store.navigation.test.mjs`（13 例，全部通过）：

- 生成中顶栏返回 / 生成中硬件返回 → 落到首页且首页**可操作**；
- 发送在途时离开 → 首页不被 `sending` 阻塞；离开后发送迟到失败也不阻塞；
- 首页根路由的返回键不吞（交还系统）；会话区内每次返回都改变路由；
- 残留单路由 `[chat]` 可一键回首页；
- **chat 子路由在栈顶时一次返回离开整个会话区**；会话释放后不会被 stranded 在子路由；
- 待处理中心进入的会话返回待处理中心，再返回首页；
- `controlsLoading` 在途不阻塞导航且事后不滞留；`controlsSaving` 不跨会话残留；
- 离开生成中的会话后，首页撰写栏立即能新建会话（`sendNewThreadCommand → "sent"`）。

`apps/mobile/test/ui.session-info.test.mjs` 新增 1 例：
非字符串标签（`123` / `{}` / `[]` / `true` / `null` / `undefined`）降级为占位符而不抛，
合法字符串行为不变。

## 5. 验证状态

- ✅ `node --test apps/mobile/test/*.test.mjs`：**1083/1083 通过，0 失败**。
- ✅ `cd apps/mobile && npx tsc --noEmit`：**0 error**；根 `npx tsc -p tsconfig.base.json --noEmit`：0 error。
- ⏳ 未做真机/模拟器手工验证（本轮环境无 adb 设备、无 Android SDK 模拟器）。
  待人工确认项：真机上「生成中按返回」的手感、44dp 返回键的可点性、
  以及键盘弹出时顶栏是否被 `adjustResize` 压缩（`KeyboardViewport` 只压缩其内部块，理论上不影响顶栏）。

## 6. 风险与未做

- 2.4 的修复使标签渲染变为 total，但**没有**在客户端为 `control/catalog` / `workspace/list`
  增加契约级校验——那属于协议层改动，本轮不做；此处只保证「头栏不再因主机数据抛出」。
- `leaveChat()` 现在会弹掉 chat 之上的一切路由（含 `file_preview`）。这是有意的：
  「离开会话」语义即离开整个会话区；子路由自身没有独立于会话的意义。
- 未改动 `navigate` / `back` / `resetTo` / `replaceTop` 的既有语义，避免影响其他入口。
