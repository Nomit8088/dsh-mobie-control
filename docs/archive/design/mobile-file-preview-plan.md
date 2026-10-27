# 手机端预览 DSH 交付物文件：实现方案（Lead 综合稿）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> **状态**：设计稿（未实施）。
> **需求**：DSH 在会话里「列出来的文件」（`present` 交付物卡片，如那四个 `.md`）**要在手机 App 里能正常预览**——即截图里 Web 端那种卡片 + 打开/预览能力，手机侧要有对应物。
> **关联**：这是 [feature-matrix.md](./feature-matrix.md) 里 **S16（图片/文件预览与下载）** 与 **S21（文件浏览只读）** 的具体化，也依赖 [device-capability-plan.md](./device-capability-plan.md) 里同一套「主机→手机」通道思路（但方向相反：那条是手机读手机，这条是手机读电脑）。
>
> **证据基座**：
> - 主机/协议侧 → [research/file-preview-host.md](../research/file-preview-host.md)（**协议与主机缝以此为准**）
> - App 侧 → [research/file-preview-phone.md](../research/file-preview-phone.md)（**App 设计以此为准**）
>
> DSH 事实基准 `@deepseek-ai/dsh@0.2.1-rc.2`；`docs/shared/protocol.md` 正被并行工作流改动，本文对它**只作语义引用、不引行号**。所有 `文件:行号` 均由 Lead 抽查过；对我自己两处错误假设的修正见 §7。

---

## 0. 结论先行（TL;DR）

1. **手机其实已经收到交付物事件，只是被静默丢弃**：`deliverables/presented` 早在 `apps/mobile/src/chat/parse.ts:67` 的 `SILENT_EVENT_TYPES`（注释原文 *"Event types this reducer intentionally consumes but never renders"*）里，落到 reducer `default` 分支后在 `reducer.ts:703` 直接 `return`——**不产生聊天行，也不计 `unknownEvents`**。所以截图那张卡片在手机上**完全没有对应物**。→ 需求的第一半是「把它渲染出来」，成本比想象的低。
2. **事件本身不含可预览所需的元数据**：payload 只有 `{turn, callId, files:[{path, description?}]}`（`dsh-tool-present/lib/types/types.d.ts:13-17`），**没有 size / mediaType / mtime**。而 `path` 是主机规范化后的**绝对路径**（`dsh-tool-present/lib/index.js:99`，即 `ctx.fs.processPath(target)`）。→ 必须有一次 `stat` 往返才能决定「能不能预览、用什么渲染器」。
3. **本仓库当前没有任何「主机→手机」的字节通道**（只有反向上传 `attachment/begin|chunk|commit`）。→ 需要新增 `file/*` 帧；**不要复用 `attachment/*`**（方向相反、会整文件缓冲、30 分钟 TTL，见 §3.3）。
4. **主机侧读文件用 `ctx.fs`**：`resolve()` → `contains()` → `stat()` → **`readByteRange({offset,length})`**（`dsh-fs/lib/types/index.d.ts:94,131,138,197`）。`readByteRange` 是一次只传一个字节窗口、后端**永不缓冲整个文件**的原语——正好匹配「手机按窗口拉取」。
5. **安全模型的关键结论（会推翻直觉做法）**：`present` **自身不做工作区包含校验**（`dsh-tool-present/lib/index.js:78-112` 只校验「是普通文件」）。因此「桥接层强制限制在会话工作区内」会**直接废掉本需求**（合法的交付物完全可能在 workspace 之外）。正确模型是 **「声明即能力」+ 坐标寻址**：手机只发 `{sessionId, seq, index}`，路径由主机从自己的持久事件里解析（见 §4）。
6. **手机侧预览不需要新增任何依赖**：`markdown.ts` **不是** Markdown 渲染器（只是围栏代码块切分器，`markdown.ts:28,34-73`）——这是首要工程量；而 PDF/Office 可用已装的 `expo-file-system@58.0.10` 的 `File.canPreview()` / `File.preview()`（Android 即 `ACTION_VIEW`）降级交给系统；断点续传可用 `FileHandle` 带 `offset` 随机写 + `File.digest('SHA-256')` 做缓存键。

---

## 1. 现状取证（两端各自缺什么）

| 环节 | 现状 | 证据 |
|---|---|---|
| DSH 产生交付物 | `present` 工具：1..8 个文件，`lstat` + `resolve` + `stat` 后把 **`processPath` 绝对路径**写进结果，并在工具成功后 `session.append("deliverables/presented", {turn, callId, files})` | `dsh-tool-present/lib/index.js:78-112,114-124` |
| 事件到达手机 | ✅ 到达。bridge 原样转发 durable 事件、不做 DTO 白名单 | `apps/mobile/src/chat/parse.ts:1-7` 注释 |
| 手机渲染 | ❌ **静默丢弃**：`SILENT_EVENT_TYPES` 命中 → `default` → `return` | `parse.ts:43-44,67,131-136`、`reducer.ts:665-712`（尤其 `:703`） |
| 手机取字节 | ❌ 无通道。`contracts/chat.ts:24-26` 注释明确把按需取字节（`session/attachment`）标为**后续 S16** | `apps/mobile/src/contracts/chat.ts:24-26` |
| 手机渲染器 | ⚠️ 只有纯文本 + 围栏代码块；无 Markdown 富文本、无图片查看器、无 PDF | `markdown.ts:28,34-73` |
| 原生模块 | 无通用文件读写；15 个 `AsyncFunction` 里唯一落盘是 APK 专用的 `downloadUpdateApk` | `DshMobileNativeModule.kt:175-190`（→ **预览不要扩它**） |
| 可用现成能力 | `expo-file-system@58.0.10`：`File.write` / `FileHandle`(offset) / `Directory.list` / `File.digest('SHA-256')` / `Paths.cache` / `File.canPreview()`+`File.preview()` | `File.d.ts:167-191` 等 |

**一句话**：需求 = ①渲染已是送达的事件 + ②新增一条受控的窗口读通道 + ③补齐渲染器。①几乎零风险，②是主工程量，③可按类型分期。

---

## 2. 端到端数据流（设计）

```
DSH 会话 ──present──▶ deliverables/presented 持久事件（{turn, callId, files:[{path(绝对), description?}]}）
        │
        ├─ bridge 原样转发（现有行为，不改）
        ▼
手机 reducer ──新增 case──▶ 交付物卡片进聊天流（标题=basename、描述、类型图标；大小/类型**待 stat 后补**）
        │ 用户点击
        ▼
App 发【坐标】{sessionId, seq, index}   ← 绝不发路径
        ▼
bridge `file/stat(sessionId, seq, index)` ──▶ 主机从自己的持久事件取 path
        ├─ ctx.fs.resolve(path) → target
        ├─ ctx.fs.lstat / stat → {type, size, version}      ← 权限/类型/大小判定
        └─ 返回 {name, size, kind, previewable, version, inWorkspace}
        ▼
App 选渲染器；需要字节时按窗口拉：
bridge `file/read(sessionId, seq, index, offset, length)` ──▶ ctx.fs.readByteRange(target,{offset,length})
        └─ 返回 {offset, data(base64), eof, version}
        ▼
App 落盘（Paths.cache，FileHandle 带 offset 可续传）→ 预览 / 交给系统 App / 仅下载
```

**为什么先 `stat` 后 `read`**：`deliverables/presented` 不含 size/mediaType（§0.2），而「能不能预览」必须依赖大小与类型；把判定放在主机侧可以避免手机下载 200 MiB 二进制后才发现打不开。

---

## 3. 主机侧设计

### 3.1 选 `ctx.fs` 而不是 `ctx.workspaceFiles`

| 候选 | 结论 | 证据 |
|---|---|---|
| **`ctx.fs`（`@deepseek-ai/dsh-fs`）** | ✅ **推荐**：`resolve` / `processPath` / `contains` / `stat` / `lstat` / `readBytes` / **`readByteRange`** / `streamText` 齐备，且 `contains(parent, child)` 提供**后端无关的规范化包含判定** | `dsh-fs/lib/types/index.d.ts:94,106,131,138,183,197` |
| `ctx.workspaceFiles` | ❌ 不适合当桥的下载缝：它是给浏览器端的 Typert Remote 服务，且**文件读刻意不做工作区约束**（原文明写 *"File reads follow the composed filesystem's read access, including paths outside the workspace"*），只有目录列举/变更观察是工作区受限 | `dsh-api-workspace-files/lib/types/index.d.ts:2-14`、`:82,91,99,107` |
| `ctx.fileUploads` | ❌ 纯上传服务，无读/下接口 | file-preview-host §2.4 |

> 顺带可取：`workspaceFiles` 的**限额模型**很值得照抄——「单页 `maxBytes`」「整文件 `maxFileBytes`（超限**拒绝而非截断**）」「`maxLines`」「`maxEntries`」（`dsh-api-workspace-files/lib/types/index.d.ts:46-61`），以及「`read` 拒绝 symlink」的纪律。

### 3.2 主机侧读文件的推荐调用序

```
workspaceTarget = await ctx.fs.resolve(sessionWorkspaceRoot)      // 每会话一次
fileTarget      = await ctx.fs.resolve(declaredPath)              // 或带 {cwd}
if (phoneSuppliedRawPath && !ctx.fs.contains(workspaceTarget, fileTarget)
    && !declaredByThisSession(declaredPath)) → file/outside-workspace
info = await ctx.fs.stat(fileTarget)                              // {type,size,version}
if (info === undefined) → file/not-found
if (info.type !== 'file') → file/not-previewable
data = await ctx.fs.readByteRange(fileTarget, {offset, length})   // 窗口读，永不整文件缓冲
```

**注意 `contains()` 的存在是重要正确性收益**：不需要自己手写 `realpath` + 字符串前缀比较（后者在大小写、symlink、`..`、Windows 盘符/UNC 上都容易写错）。

### 3.3 为什么不复用 `attachment/*` 分片

`attachment/*` 是**上传**状态机：客户端先声明 `byteLength`、主机把整文件缓冲进内存、`commit` 后产生可被 prompt 引用的 `attachmentId`，带 64 MiB 暂存预算与 30 分钟 TTL。
本需求是**相反方向**（主机持文件、客户端按窗口拉），复用会带来无意义的暂存占用与 TTL 语义。**建议新增无状态 `file/*` 分帧**，但沿用其限额命名风格与「只记 id/字节数、永不记内容」的日志纪律。

帧清单、参数、错误码（`file/not-found`、`file/too-large`、`file/outside-workspace`、`file/binary-unsupported`、`file/revoked`、`file/conflict` …）、幂等与断线语义 → 见 [file-preview-host.md](../research/file-preview-host.md) §4。

### 3.4 与既有安全机制的关系

- **吊销自动继承**：`checkConnectionAuthorization` 在 `switch (frame.method)` **之前**执行（`packages/dsh-mobile-bridge/src/bridge.ts:769`，实现 `src/auth.ts:110`；switch 在 `:793`）⇒ 新增 `file/*` 方法天然继承 binding/epoch/lease 检查，**无需新代码**。
- **审计永不记内容**：沿用仓库既有纪律（只记 id 与字节数）。
- ⚠️ **路径安全判定不得依赖 `fs.realpathSync`**：本仓库对它做了全局 monkeypatch（`packages/dsh-mobile-bridge/src/patch-realpath.ts:1-12`，把默认实现换成 `.native`），Windows 上的大小写/8.3 短名/符号链接语义会与预期不同。**一律用 `ctx.fs.contains()` 做包含判定**，并且**不要解析 `FsTarget.targetKey`**（契约明写它是后端不透明身份，`dsh-fs/lib/types/types.d.ts:9-14`）。
- **权限闸**：若后续要「只读之外的写回」（S21 的只读版之外），直接复用 [device-capability-plan.md](./device-capability-plan.md) §1.3 的四道闸，不要另造。

---

## 4. 授权模型：「声明即能力」+ 坐标寻址（本方案最关键的一处）

**事实**：`present` 只要求「是普通文件」，**没有**工作区包含校验（`dsh-tool-present/lib/index.js:78-112`，全文无 `contains` 调用）。

**推论**：
- 若桥接层硬加「必须在会话工作区内」，**合法交付物会被误杀**（agent 完全可以 present 工作区外的文件，这正是它 `maxFiles=8` 的用途之一）⇒ 需求被废掉，而不是被加固。
- 若桥接层接受手机传来的**任意路径**，则手机端被攻破后可读主机任意文件（含密钥）⇒ 过度授权。

**推荐模型（两头都避开）**：

| 规则 | 说明 |
|---|---|
| **手机只发坐标** `{sessionId, seq, index}` | 路径解析权 100% 留在主机；手机**没有任何机会**拼接路径。这与官方 Web 客户端做法一致（file-preview-host §5.1 引用了 Web 的同一套坐标） |
| **声明即能力** | 主机从**自己的持久事件**里取该 `seq` 的 `files[index]`；能取到 ⇒ 该文件已被本次会话「声明」过，等价于用户在卡片上看见并主动点了它 |
| 例外：手机显式给路径时 | 必须满足「工作区包含 **∨** 本会话已声明过该路径」，否则 `file/outside-workspace` |
| 每次读取仍过 | `stat` 复核 + 逐请求授权（§3.4）+ 单次窗口上限 + 单文件总上限 |
| 审计 | 记 `{sessionId, seq, index→path 的哈希, bytes, 结果}`；**永不记文件内容** |

> 这条模型同时解释了「为什么不需要为预览新增一套权限 UI」：信任决策已经发生在用户点卡片那一刻，桥接层要做的是**不扩大**这个信任，而不是重新发明一个更严但会误杀的规则。

**⚠️ 威胁模型（评审后补，必须随实现落地）**：「声明即能力」意味着**模型可单方面扩大手机可取的文件集合**——`present` 接受主机上任意可读文件（上游 README 明示含 `/tmp`、Downloads；`dsh-tool-present/README.md:30`），官方 Web 同语义且无确认（`dsh-client-ui-deliverables/lib/index.js:144-168`）。但 Web 是**同机打开**，本方案是**跨设备传出字节**（`dsh-api-workspace-files/lib/types/index.d.ts:17-19` 自述 "a different level of exposure"）。攻击链：提示注入 → `present ~/.ssh/id_rsa` → 手机卡片 → 用户点击 → 私钥落手机缓存。防线（三条，随实现交付）：
> 1. `file/stat` 返回 **`inWorkspace`**（与 `file/list` 对齐；缺失即无法差异化提示）；
> 2. **非工作区交付物**首次 `purpose:"download"` 前弹显式确认，展示**完整路径**而非仅 basename；
> 3. 审计条目带 out-of-workspace 标志（主机侧也可见）。
> 残余风险（接受）：模型伪造 description 诱导点击——由 basename 如实展示 + 上述确认兜底。

---

## 5. 手机侧设计

### 5.1 聊天流里的交付物卡片（低风险、先做）

在 reducer 的 `default` **之前**新增具名 `case "deliverables/presented"`（`reducer.ts:665-701` 的 switch），把它变成一条可渲染项：文件名（`basename`）、`description`、类型图标、以及「大小未知 → 点击后补」。同时把 `parse.ts:67` 里的 `deliverables/presented` 从 `SILENT_EVENT_TYPES` **移除**（否则两边语义打架）。
渲染组件放 `apps/mobile/src/ui/codex/`，走既有新拟物 primitives（`src/ui/neu/*`）与 G4 的无障碍/深色/大字号要求；**不要引入 expo-router**（当前是 `src/screens/AppNavigator.tsx` 自研轻量导航，顺着它加一个预览 route）。

### 5.2 预览页按类型分派

| 类型 | 方案 | 依赖 |
|---|---|---|
| Markdown | **需要新写**渲染器（标题/列表/链接/粗体/表格/行内代码）或引入轻量 md 库；可复用 `markdown.ts` 的围栏切分做代码块 | 新增（本需求最大一块前端工作） |
| 纯文本 / 代码 / JSON | 复用现有围栏切分 + 等宽渲染；JSON 可折叠 | 无 |
| 图片 | 按窗口拉取落盘后用 RN `Image` 渲染（注意超大图缩放） | 已装 |
| **PDF / Office** | `File.canPreview()` → `File.preview()`（Android `ACTION_VIEW`）交给系统 App；不能预览则「仅下载 + 分享」 | `expo-file-system@58.0.10` 已装 |
| 其他二进制 | 只下载不预览 | — |

### 5.3 字节落地、缓存与离线

- **缓存键**：`sha256(hostId + sessionId + seq + index + version)`；`version` 来自主机 `file/stat`，是**不透明令牌、只能做相等性判断**（上游明确「消费者不得解释它」，`dsh-api-workspace-files/lib/types/types.d.ts:26-27`）。
- **容量与淘汰**：落 `Paths.cache`，**上限 256 MiB + LRU**；**已缓存项离线可看**（这是本功能对「地铁里看交付物」的真实价值）。
- **断点续传**：`FileHandle` 带 `offset` 可 seek + `FileWriteOptions.append` ⇒ 断线后从已落盘长度继续，不必整文件重下。
- **原生模块不动**：`downloadUpdateApk` 是 APK 专用路径，预览不要扩它（避免把「通用任意文件下载」塞进原生层）。

### 5.4 两条硬约束（一条安全、一条协议）

1. **🚫 禁用 `File.downloadFileAsync`**：它的 `DownloadOptions` **没有 SPKI 固定钩子**，会**绕开本 App 的 TLS pin**——而 pin 是本仓库整个安全模型的地基（对照 `docs/archive/design/security-v1-draft.md`、`modules/dsh-mobile-native` 的 `PinnedTransport`）。字节获取**必须**走 `file/read` 窗口拉取 + `File.write/FileHandle` 落盘，不得用系统下载器走捷径。
2. **二进制一律 `purpose:"download"`**：主机对 `kind==="binary"` 且 `purpose:"preview"` 的请求**直接拒绝**（`file/binary-unsupported`）。即 **`kind` 决定 purpose，扩展名只决定手机端用哪个渲染器**——不要把两者混为一谈。

> 这条也解释了为什么「预览」在协议上是**两段式**：先 `file/stat` 拿 `kind`（内容判定，不是猜扩展名），再据此决定 `purpose` 与渲染器。

### 5.5 两端已对稿的统一数值（避免各写一套）

`preview-host` 与 `preview-phone` 已交叉核对并统一为同一组常量，实施时**直接采用、不要再各定一套**：

| 项 | 值 | 说明 |
|---|---|---|
| `fileReadChunkBytes` | **256 KiB** | 原始字节；base64 后 ≈341 KiB，安全落在 1 MiB 帧上限内（§5.6） |
| `fileReadMaxInFlight` | **4** | 预览循环的在途上限（不依赖未被强制执行的 `maxInFlight=16`） |
| `filePreviewMaxBytes` | **8 MiB** | 超过则「仅下载不预览」 |
| `fileMaxBytes` | **64 MiB** | 单文件总下载上限，**超限拒绝而非截断** |
| 能力位 | 单一位 `"file"` | 主机未广告时，卡片「打开」置灰（不出现假按钮，延续本仓库既有原则） |

### 5.6 帧与限额（含已核实的桥接硬约束，**这是本功能最容易踩死的地方**）

桥接的帧上限是**不对称的**，而 `file/read` 的两个方向正好各撞一边：

| 常量 | 值 | 证据 | 对本功能的影响 |
|---|---|---|---|
| `MAX_INBOUND_FRAME_BYTES`（手机→bridge） | **256 KiB** | `packages/mobile-protocol/src/constants.ts:113` | **请求**方向（坐标 + offset/length）很小，天然够用 |
| `maxFrameBytes`（bridge→手机） | **1 MiB** | `packages/mobile-protocol/src/constants.ts:7` | **响应**方向（真正的字节）受此限制 |
| 超限后果 | **直接关连接**（`transport/frame-too-large`，且在 `FATAL_CODES` 内） | `packages/dsh-mobile-bridge/src/transport.ts:310`、`packages/mobile-protocol/src/errors.ts:165` | ⚠️ 一个过大的数据帧**不是让这次调用失败，而是掐断整条连接** ⇒ 分片大小必须保守**且由服务端强校验** |
| 出站缓冲 | `OUTBOUND_BUFFER_MAX_BYTES = 2 MiB` / `2000` 帧 | `constants.ts:142-143` | 快速循环 `file/read` 会顶到背压 |
| `maxInFlight` | `16`，但**全仓无强制执行点** | `constants.ts:12`（file-preview-host §3 记录为「未找到强制点」） | ⚠️ 预览循环是**新的资源消耗面**：建议在 bridge 侧为 `file/read` 补在途上限与串行化，不要依赖既有 `maxInFlight` |

**据此的限额建议（最终数值见 §5.5，两端已对稿统一）**：
- 单窗口原始字节 **256 KiB**（base64 后 ≈341 KiB，留足 JSON 与信封余量；**不要贴着 1 MiB 走**）。落地前仍须**先核实 relay/Gateway 是否另有更小帧上限**（§8.1）。
- 服务端**对 `length` 做上限裁剪并拒绝越界请求**，绝不把「客户端要求的长度」直接换算成帧大小。
- 可**预览**上限 `filePreviewMaxBytes = 8 MiB`；超过则「仅下载不预览」，并给出明确提示而不是静默失败。
- 单文件总下载上限 `fileMaxBytes = 64 MiB`，**超限拒绝而非截断**（照抄 `workspaceFiles` 语义，`dsh-api-workspace-files/lib/types/index.d.ts:56-57`，避免用户拿到半个文件还以为完整）。
- 顺带：`attachmentMaxBytes = 20 MiB`、`attachmentTtlMs = 30 分钟`（`constants.ts:20,23`）——这是**上传**侧的既有预算，正说明不应把预览塞进这套状态机（§3.3）。

---

## 6. 最小可验收切片（建议作为 D5）

**第一个 PR 只做**：卡片进流 + **文本类预览**（MD/纯文本/代码/JSON）+ 缓存骨架（上限 8 MiB 走 `filePreviewMaxBytes`）。
**不做**：图片查看器、PDF/Office 预览、写回、目录浏览（后者是 S21，安全面更大）。
**可并行**：这一片的验收 1–3（卡片/导航/路由）**不依赖主机侧**，主机未就绪时按能力位 `"file"` 把「打开」置灰即可先行合并（不出现假按钮）。

**验收（可在模拟器机械验证）**：
1. 让远端 DSH 跑一个 `present` 出 4 个 `.md`（就是本文档这套）→ 手机聊天流出现 4 张卡片，标题正确；
2. 点第一张 → 看到完整 Markdown 内容（与主机文件逐字节一致，可用 `sha256` 抽查）；
3. **发送 `{sessionId, seq, index}` 而非路径**（抓帧断言：任何 `file/*` 帧里**不出现主机绝对路径**）；
4. 拔网重进 → 已缓存项仍可看，未缓存项给出明确失败（不是空白/假按钮）；
5. 断线中途重连 → 续传后文件哈希与主机一致；
6. 吊销 binding 后点卡片 → 立即 `file/revoked`（证明继承 §3.4）；
7. ⚠️ **完整性只做三重弱校验**：`size` + `version` + `eof`。因为 `file/stat` **不提供内容摘要**，端到端哈希不可证——这是当前设计的已知缺口（§8.9），**不要**在验收里把它当成"内容一致性已验证"。

---

## 7. Lead 复核记录（含对我自己假设的修正）

| 项 | 结论 |
|---|---|
| `deliverables/presented` payload | ✅ 抽查通过：`dsh-tool-present/lib/types/types.d.ts:13-17` = `{turn, callId, files:[{path, description?}]}`，**无 size/mediaType** |
| `present` 是否限定工作区 | ✅ **不限定**：`dsh-tool-present/lib/index.js:78-112` 只 `lstat`（非普通文件报错）+ `resolve` + `stat`（不存在报错），成功后 `:119-123` append 事件。**全文无 `contains` 调用** ⇒ §4 的模型成立 |
| `ctx.fs` 窗口读 | ✅ 存在：`readBytes(target,signal,maxBytes)` `:183`、**`readByteRange(target,{offset,length})` `:197`**、`contains(parent,child)` `:131`、`resolve` `:94`、`stat` `:138` |
| `workspaceFiles` 读不做工作区约束 | ✅ 原文核实：`dsh-api-workspace-files/lib/types/index.d.ts:6-10` 「including paths outside the workspace…Directory listings and change observations remain workspace-scoped」 |
| **我的错误假设 1** | ❌→✅ 我在派单时写「复用既有 markdown 渲染」；实际 `markdown.ts` **只是围栏代码块切分器**（`markdown.ts:28,34-73`），没有 Markdown 富文本渲染。**Markdown 渲染是本需求最大的一块前端新工作**，已据此改 §5.2/§6 |
| **我的错误假设 2** | ❌→✅ 我原以为预览应「严格限制在会话工作区内」；核对 DSH 源码后确认该规则会**误杀合法交付物**（`present` 不要求工作区内）。已改为 §4 的「声明即能力 + 坐标寻址」 |
| 帧限额（本功能最易踩死处） | ✅ 抽查通过且**不对称**：`MAX_INBOUND_FRAME_BYTES = 256 KiB`（`packages/mobile-protocol/src/constants.ts:113`）、`maxFrameBytes = 1 MiB`（`:7`）；超限**关连接**（`transport.ts:310`）且 `transport/frame-too-large ∈ FATAL_CODES`（`packages/mobile-protocol/src/errors.ts:165`）；出站缓冲 2 MiB/2000 帧（`constants.ts:142-143`） |
| `maxInFlight` 是否真的在管 | ⚠️ `constants.ts:12` 定义了 `16`，但队友在 bridge 侧**未找到强制执行点**（记为「未找到」）⇒ 本方案按「预览是新资源面、需自己补在途上限」处理（§5.6），不把它当作既有保护 |
| `realpathSync` 被全局 patch | ✅ 核实：`packages/dsh-mobile-bridge/src/patch-realpath.ts:1-12` 把 `fs.realpathSync` 换成 `.native` ⇒ §3.4 新增「不得依赖它做路径安全判定」的硬规则 |
| 队友数据的一处纠正（后经复核再修正） | ⚠️ 队友汇报的「64 MiB 暂存预算」**并非错误**：`attachments.ts` 里两个预算并存——单文件上限 `attachmentMaxBytes = 20 MiB`（`constants.ts:20`）与**全局暂存** `DEFAULT_MAX_STAGED_BYTES = 64 MiB`（`attachments.ts:159`）。引用时须写明指哪一个；结论不变：不应把预览塞进上传状态机 |
| PDF/Office 降级是否有依赖阻塞 | ✅ **无阻塞**（Lead 复核）：`expo-file-system@58.0.10` 实装版本已含 `File.canPreview()` / `File.preview()`（`node_modules/expo-file-system/build/File.d.ts:33`、`ExpoFileSystem.d.ts:22-23`）⇒ 不需要新增 expo-sharing / expo-intent-launcher |
| `File.downloadFileAsync` 的定性 | ⚠️ 记为**设计规则而非上游事实**：该 API 走平台下载栈、不经本模块的 `PinnedTransport`，因此会绕开 TLS pin。队友的「无 SPKI 固定钩子」说法方向上正确，但作为**规则**执行（§5.4.1），未被上游文档明确禁止 |
| 两端数值一致性 | ✅ 两个并行队友**交叉对稿**后统一为一组常量（chunk 256 KiB / 在途 4 / 预览 8 MiB / 单文件 64 MiB / 能力位 `"file"`）。phone 侧原先自创的 `mimeType`、`mtimeMs`、25 MiB 已废弃 ⇒ 本文 §5.5 采用统一值，避免落地时出现两套接口 |
| 该事件在协议文档里没有记载 | ⚠️ 队友全量 grep `docs/*.md` **零命中** `deliverables/presented` ⇒ 目前只有上游包源码依据（`dsh-tool-present/lib/types/types.d.ts:13-17`）。落地时应在 protocol.md 补一节（§8.11） |
| 工作区洁净度 | ⚠️ 与上一轮相同：仓库仍有并行「App 更新」工作流的未提交改动，非本次改动；`docs/shared/protocol.md` 仍在被并行修改，本文只作语义引用 |

---

## 8. 未核实 / 待定

1. ~~relay/Gateway 路径帧上限~~ **已核实（评审 2026-10-24）**：`packages/gateway/src/server.ts:17` `MAX_WS_PAYLOAD = 1024*1024`，uplink 与 connect 双 WSS 均用之（`:122-123`）——恰为 1 MiB，与直连 `maxFrameBytes` 一致；996 KiB 帧预算安全，`fileReadChunkBytes = 256 KiB` 结论不受影响。~~阻塞解除~~。
2. `file/*` 帧的**最终定稿**（是否带 `version` 一致性校验、`file/list` 是否需要、`file/stat` 是否补内容摘要）——见 file-preview-host §4 的两案取舍。
3. 多窗口并发的调度策略：串行拉取 vs 有限并发（受 §5.6 的背压与在途上限约束；数值已定 `fileReadMaxInFlight = 4`）。
4. 手机端 Markdown 渲染选型（自研 vs 引入库）与包体积影响。
5. 超大图片的缩放/内存策略（RN `Image` 解码上限）。
6. Office 文件在 Android 上「交给系统」的**实际可预览率**（依赖用户装了 WPS/Office；无则只能下载）。
7. `version` 令牌在文件被改动后的失效与重取策略（是否自动重拉还是提示「文件已更新」）。
8. 与 `docs/shared/protocol.md` 并行改动后的**行号漂移**——落地时以该文档当时版本为准。
9. ⚠️ **`file/stat` 无内容摘要 ⇒ 下载完整性不可证**：只能做 `size` + `version` + `eof` 三重弱校验。若要强完整性，需 host 侧补一个摘要字段（已作为对 host 的请求记录，见 file-preview-phone §7.2）。
10. ~~bridge 是否逐行转发 `deliverables/presented`~~ **已核实（评审）**：`packages/dsh-mobile-bridge/src/sessions.ts` 全文无 `event.type`/allowlist/whitelist 过滤（仅 `truncateEventLeaves:330` 的 128 KiB 字符串叶截断），转发无类型过滤。
11. 该事件在 `docs/*.md` 里**零记载**（U2）——目前只有上游 DSH 包源码作依据，落地时应在 protocol.md 补一节。
12. ~~`File.preview()` 是否需要 `<queries>`/FileProvider 声明（U4/U11）~~ **声明层面已就绪（评审）**：`expo-file-system` 自带 manifest 已声明 `FileSystemFileProvider` 与 `ACTION_VIEW mimeType */*` queries（注释原文 "Required for preview handler checks when targeting API 30+"），并已进入构建产物（merged manifest `:36-41,:148-156`）。实际预览率仍需真机。`FileHandle` 取得方法名（U3）与 8 MiB 文本在 Hermes 下的内存峰值（U10）仍待实测。
