# 手机端交付物预览：现状取证与设计（App 侧，S16 扩展）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 范围：`apps/mobile`（Expo SDK 58 / RN 0.88 / Hermes / New Arch）。
> 本文只负责 **App 侧**；主机侧协议见 `docs/archive/research/file-preview-host.md`（已落盘，并已与本文 §7 对齐核对）。
> 所有结论给 `文件:行号` 证据；无法核实的写入 §8。

---

## 0. 结论摘要

1. **手机已经收到 `deliverables/presented`，但被静默丢弃。** `apps/mobile/src/chat/parse.ts:67` 的表 **不是白名单**，而是「本 reducer 主动消费但永不渲染」的忽略表（`parse.ts:43-44` 注释原文 *"Event types this reducer intentionally consumes but never renders"*）。reducer 的 `default` 分支命中它后 **直接 `return`**（`apps/mobile/src/chat/reducer.ts:702-703`），既不产生聊天行、也**不累加 `unknownEvents`**、连 `ChatScreen.tsx:589-597` 的 `[系统事件 · …]` 占位卡都不会出现。→ 用户截图里那张卡片，手机上**完全没有对应物**。
2. **事件形状已在已装 DSH 包中取证**（不是猜测）：`{turn, callId, files:[{path, description?}]}`，路径是主机解析过的路径，**没有 size / mediaType / mtime / sha**。见 §2。
3. **`markdown.ts` 不是 Markdown 渲染器**，只是围栏代码块切分器（`markdown.ts:28,34-73`）。"复用既有 markdown 渲染"这一说法需要修正：标题/粗体/列表/链接/表格/行内代码**今天都不渲染**。
4. **PDF/Office 降级不需要新增任何依赖。** 已装的 `expo-file-system@58.0.10` 自带 `File.canPreview()` / `File.preview()`，Android 上就是 `ACTION_VIEW` intent（`File.d.ts:167-191`）。这消除了"必须加 expo-sharing / expo-intent-launcher"的阻塞。
5. **字节落到磁盘 + 断点续传也不需要新增依赖**：`File.write()`、`FileHandle`（可设 `offset` 的随机写）、`FileWriteOptions.append`、`Directory.list()`、`File.digest('SHA-256')`、`Paths.cache` 全部已装。
6. **原生模块没有通用文件读写/下载能力**：15 个 `AsyncFunction` 里唯一的落盘路径是 APK 专用的 `downloadUpdateApk`（`DshMobileNativeModule.kt:175-190`）。预览**不要**扩它。
7. **安全上最干净的做法：App 只传坐标 `{sessionId, seq, index}`，绝不传路径。** 这正是 Web 的做法（`client.js:311-317` → `index.js:159-162` 由 Host 做 `workspaceFiles.stat`）。路径解析权 100% 留在主机，手机没有拼路径的机会。
8. **最小切片**：卡片进流 + 文本类（MD/代码/JSON/纯文本）预览 + 主机 `filePreviewMaxBytes`（默认 8 MiB）闸门；图片用 RN 内置 `<Image>` 内联渲染；PDF/Office 用 `File.preview()` 交给系统；其余二进制只下载不预览。见 §6。
9. **接口已与 `preview-host` 对稿**：坐标寻址、`file/stat` / `file/read` / `file/read/abort`、`kind`（无 MIME）、不透明 `version`、256 KiB 分片、在途 4、8 MiB 预览 / 64 MiB 下载、单能力位 `"file"` —— 全部一致（§7.1）。**唯一残留缺口：`file/stat` 无内容摘要，下载完整性不可证**（§7.2）。

---

## 1. 取证：交付物事件在手机侧的完整路径

### 1.1 事件确实到达手机

bridge 转发原始 durable 事件、不做 DTO（`parse.ts:1-7` 注释：「The bridge forwards raw events without DTO-izing them (docs/shared/protocol.md §6.2/§6.2.1)」）。所以 `deliverables/presented` 的原始对象会到达 reducer。

### 1.2 `parse.ts:67` 的表是「已消费但永不渲染」表

```
parse.ts:43  /** Event types this reducer intentionally consumes but never renders. */
parse.ts:44  const SILENT_EVENT_TYPES: ReadonlySet<string> = new Set([
...
parse.ts:67    "deliverables/presented",
```

判定入口：

```
parse.ts:131  /** Whether a durable event type is known log-only/consumed metadata. */
parse.ts:132  export function isSilentEventType(type: string): boolean {
parse.ts:134    if (type.startsWith("plugin:")) return true;
parse.ts:135    return SILENT_EVENT_TYPES.has(type);
parse.ts:136  }
```

它**不是**白名单：白名单是反向语义（只渲染表内类型）。这张表里还有 `turn/start`、`turn/end`、`step/start`、`todo/write`、`goal/change` 等（`parse.ts:56-102`），它们**在 `default` 分支之前就已被具名 `case` 认领**（`reducer.ts:678-701` 处理 `turn/start`/`turn/end`/`step/*`/`compaction/summary`）。所以这张表是「落到 `default` 时应当静默」的兜底清单。`deliverables/presented` 在 `applyDurable` 里**没有具名 `case`**，因此必然落到 `default`。

### 1.3 reducer 里它的确切归宿：静默丢弃

```
reducer.ts:665    switch (type) {
reducer.ts:666      case "user/message":          ...
reducer.ts:669      case "assistant/message":     ...
reducer.ts:672      case "tool/call":             ...
reducer.ts:675      case "tool/result":           ...
reducer.ts:678      case "turn/start":            ...
reducer.ts:684      case "turn/end":              ...
reducer.ts:688      case "step/start":            ...
reducer.ts:694      case "step/end":              ...
reducer.ts:698      case "compaction/summary":    ...
reducer.ts:702      default: {
reducer.ts:703        if (isSilentEventType(type)) return;   // ← deliverables/presented 命中这里
reducer.ts:704        this.unknownEventsCounted();
reducer.ts:705        this.upsertItem({ kind: "unknown", id: "unknown_" + seq, seq, time, eventType: type });
reducer.ts:712        return;
```

**精确回答任务里的第一问题：**

| 问题 | 答案 | 证据 |
|---|---|---|
| 手机是否收到该事件？ | **收到**（bridge 原样转发） | `parse.ts:1-7` |
| seq 连续性是否被保留？ | **保留**；`applyDurable` 被调用，`lastSeq` 照常推进 | `reducer.ts:437-439` |
| 是否变成「未知卡片」？ | **否** | `reducer.ts:703` 在 `unknownEventsCounted()`(:704) 之前 `return` |
| 是否计数？ | **否**；`unknownEvents` 不增加 | 同上 |
| 是否被 surfaceOp 替换影响？ | **不会**；它不在 `SURFACE_EVENT_TYPES` 里 | `reducer.ts:1213-1223` |
| 最终产物 | **零个聊天行**（彻底静默） | `ChatScreen.tsx:573-598` 无任何分支可达 |

对比：真正的未知类型会走到 `reducer.ts:705` 生成 `kind:"unknown"` 行，并由 `ChatScreen.tsx:589-597` 渲染成 `[系统事件 · <type>]`。`deliverables/presented` **连这个降级都没有** —— 是"被吃掉"，不是"被降级"。

### 1.4 与 S16 注释的关系

`apps/mobile/src/contracts/chat.ts:24-27`：

```
contracts/chat.ts:23  /**
contracts/chat.ts:24   * One attachment displayed on a durable user message (protocol §5.10).
contracts/chat.ts:25   * The phone intentionally carries metadata only: image bytes are fetched from
contracts/chat.ts:26   * the host on demand (`session/attachment` is a later S16 feature), so the
contracts/chat.ts:27   * bubble renders a labelled tile instead of a blank message.
```

这条注释讲的是**用户上行附件**（`user/message` 的 `image`/`file` block，由 `parse.ts:230-257` `extractUserAttachments` 解析）只带元数据。它**不覆盖** `deliverables/presented` —— 后者连元数据 card 都没有。

---

## 2. 权威事件形状（来自已装 DSH 包，非推测）

安装位置：`C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\dsh-tool-present`。

### 2.1 类型定义

`dsh-tool-present/lib/types/types.d.ts:2-19`：

```ts
/** A declared filesystem file whose current contents remain at its source path. */
export interface PresentedFile {
    /** Original absolute path or path relative to the Session working directory. */
    path: string;
    /** Optional description supplied by the model. */
    description?: string;
}
...
'deliverables/presented': {
    turn: number;
    callId: ToolCallId;
    files: PresentedFile[];
};
```

### 2.2 产生时机与路径解析

`dsh-tool-present/lib/index.js:97-124`：工具在校验「普通文件」后把 `path: ctx.fs.processPath(target)` 写入 pending（`:99`），并在 `tools/result` 非错误时 `session.append("deliverables/presented", {turn, callId, files})`（`:114-124`）。
README 补充语义：*"resolves paths through the configured filesystem provider and checks regular-file metadata **without reading contents**"*、*"A later enclosing program failure does not revoke an already completed declaration"*、*"Blocked results publish none"*（`dsh-tool-present/README.md:54`）。

### 2.3 客户端校验规则（Web 的接受条件）

`dsh-client-ui-deliverables/lib/client.js:323-327`：

```js
function isPresentedData(value) {
  const { turn, callId, files } = value;
  return typeof turn === "number" && Number.isSafeInteger(turn) && turn >= 1
    && typeof callId === "string" && callId.length > 0 && Array.isArray(files);
}
```

`client.js:299-303`：

```js
function isPresentedFile(value) {
  const { path, description } = value;
  return typeof path === "string" && path.trim().length > 0
    && (description === void 0 || typeof description === "string");
}
```

### 2.4 设计上的三个硬约束（由形状直接推出）

1. **事件里没有 `size` / `mediaType` / `mtime` / `sha256`。** 所以卡片上的"大小/类型"**不能**从事件得到；Web 卡片也没显示大小（见 §3.2）。
2. **`path` 可能是相对会话 cwd 的路径**（types.d.ts:5 原文 *"or path relative to the Session working directory"*）。手机**不得**自行拼接或解析；必须交回主机。
3. **`files` 是数组**，一个事件可含多文件（`client.js:1701-1716` 逐项渲染），需要折叠策略。

---

## 3. Web 参考行为（对齐目标）

### 3.1 卡片是「回合尾部聚合」，不是逐事件内联行

`dsh-client-ui-deliverables/README.md:67`：浏览器半部把 deliverable 包装组件注册进 `conversation.chat.turnTail`；`deliverablesDefinition`（`client.js:1160-1253`）以 **turn 为单位**累加三类内容：`produced`（write/edit 产物）、`presented`（`deliverables/presented`）、`changes`（`workspace/changes`）。`deliverables/presented` 只贡献 `role:"update"`（`client.js:1171-1174`），真正的累积在 `client.js:1198-1215`。

→ **对手机的启示**：不必把它做成一条内联 chat row；做成「回合末尾的交付物卡组」更贴 Web。但本仓库 reducer 是线性 `items` 列表（`contracts/chat.ts:117-118`），最小切片用**内联 item（按 seq 排序）**更省改造量，Web 的 turnTail 语义可留到后续。

### 3.2 卡片字段：描述回退 = 大写扩展名，**不是文件大小**

`client.js:1550-1552`：

```js
const name = basename(file.path);
const metadata = fileExtension(name).toUpperCase() || t("presented.file");
const status = phase === void 0 ? cardDescription(file.description, metadata) : t(...);
```

`cardDescription` 还会剥掉描述结尾的括号补充（`client.js:1538-1541`）。

→ 用户截图里的 **"MD" 就是扩展名大写回退**，不是大小。手机照抄这条规则即可达成视觉对齐；**不要**在没有服务端元数据时编造大小。

卡片组成（`client.js:1553-1600+`）：`FileTypeIcon {path}` 图标 + `basename` + 描述行 + 独立 action 菜单。折叠阈值 **4**（`client.js:1607` `const COLLAPSED_PRESENTED_COUNT = 4;`，配合 `client.js:1660-1661,1718-1727` 的展开/收起按钮）。

### 3.3 "打开"是**主机侧打开**，不是浏览器下载

- 卡片正文点击 = `onPreview: () => openFile(file.path)`（`client.js:1707-1709`）→ Web 侧栏预览。
- 「打开 / 在文件管理器中显示」走 `presentedFileUrl(sessionId, seq, index)`（`client.js:311-317`，只带 **sessionId/seq/index 三个坐标**）→ 路由 `handlePresentOpen`（`index.js:144-168`）：
  - 先 `readTarget` 取到该 seq 的事件，再 `target.data.files[index]` 取文件（`index.js:153-157`）；
  - 再 `ctx.workspaceFiles.stat({sessionId, workspaceRoot: session.cwd ?? sandboxPolicy.workspaceRoot}, file.path)` 得到 `absolutePath`（`index.js:159-162`）；
  - 再 `openVerified`（`index.js:128-143`）：GET 返回可用应用列表（`workspacePathApplications`），POST 调 `sessionController.openWorkspacePath({path, action|application})`，204 无 body；
  - 路径必须能双向映射，否则 **422**（`index.js:131`）。

- 主机能力门（`client.js:290-292`）：`{name, available:boolean, fileManager: "finder"|"explorer"|"directory"|null}`；`!available` → 卡片显示"不可用"（`client.js:1693-1696`），读取失败 → 显示重试（`client.js:1683-1692`）。

→ **对手机的启示**：手机**做不到**"让主机打开"（跨设备无意义）。手机的"打开"必须变成"**取字节到本机再打开**"。这是与 Web 最大的语义分叉，也是 §5.5 字节通道存在的理由。

---

## 4. 现有可复用资产清单

### 4.1 结论先行：什么是真的、什么不是

| 资产 | 实际能力 | 证据 |
|---|---|---|
| `ui/codex/markdown.ts` | **仅**围栏代码块切分（```lang），**不是** Markdown 渲染器 | `markdown.ts:28` 正则；`:34-73` `parseMarkdownBlocks`；只产出 `{type:"text"\|"code"}`（`:14-25`） |
| `ui/codex/ChatMessageViews.tsx` | 文本块 → 扁平 `<Text>`；代码块 → `maxHeight:220` 双轴滚动卡（含语言徽章） | `:372-443`；限高 `:410` |
| `markdown.ts summarizeToolArgs` | 一行摘要（挑 `command/file_path/path/pattern/query/action/url`） | `:79-99` |
| 图标 | `FileIcon`(`icons.tsx:486`)、`GalleryIcon`(`:421`)、`ChevronRightIcon`(`:543`) 已有；**无** PDF/Office/JSON 专用图标 | — |
| 底部弹层 | `CodexSheet({visible,onClose,title?,subtitle?,children,bottomInset,scroll?})` | `Sheet.tsx:12-21` |
| 进度条范式 | `accessibilityRole="progressbar"` + received/total + B/s | `update/AppUpdateCard.tsx:77-92` |
| 导航 | 自研 `routes` 栈 + `switch`，**无 expo-router** | `store.ts:169-177`、`AppNavigator.tsx:74-99` |

**Markdown 渲染是真缺口**：`# 标题`、`**粗体**`、`- 列表`、`[链接](../../research/url)`、表格、行内 `` `code` ``、引用、图片**全部不处理**，会原样当纯文本显示。第一切片按"纯文本 + 代码块高亮"降级是诚实的；引入真渲染器是独立决策（本仓库未装任何 markdown 渲染库，见 4.2）。

### 4.2 `apps/mobile/package.json` 已装依赖（逐项核实版本）

`apps/mobile/package.json:13-30`：

| 包 | 版本 |
|---|---|
| expo | `~58.0.14` |
| expo-camera | `~58.0.10` |
| expo-crypto | `~58.0.7` |
| expo-document-picker | `~58.0.4` |
| **expo-file-system** | **`~58.0.10`** |
| expo-image-manipulator | `~58.0.15` |
| expo-image-picker | `~58.0.10` |
| expo-secure-store | `~58.0.2` |
| expo-splash-screen | `~58.0.10` |
| expo-status-bar | `~58.0.3` |
| react | `19.3.0` |
| react-native | `0.88.0` |
| zustand | `^5.0.15` |

**未安装（已用全仓库 grep 核实无引用）**：`expo-image`、`expo-web-browser`、`expo-sharing`、`expo-intent-launcher`、`expo-linking`、`react-native-pdf`、`react-native-blob-util`、`@react-native-async-storage/async-storage`、任何 Markdown 渲染库。

grep 证据：全 `apps/mobile/src` 命中 expo 文件相关 import 只有 4 处 —— `attachments/picker.ts:24`(`expo-file-system`)、`:25`(`expo-image-manipulator`)、`:26`(`expo-image-picker`)，以及 `store/deps.ts:70` 的注释。

### 4.3 `expo-file-system@58.0.10` 已装的完整能力（**本方案的主力，零新增依赖**）

安装副本经 pnpm junction 解析为 `expo-file-system@58.0.10_ex_0887d92de906fdaffa1e5b740a923999`（`apps/mobile/node_modules/expo-file-system` → `LinkType: Junction`）。

导入面（`build/index.d.ts:1-6`）：`Paths` / `File` / `Directory` / `UploadTask` / `DownloadTask`。

**(a) 系统预览（PDF / Office / 任意类型降级的关键）**

```
File.d.ts:167-179  canPreview(options?): Promise<boolean>
     "On Android, this checks whether an installed app can handle the preview
      intent for the file's MIME type."
File.d.ts:180-191  preview(options?): Promise<void>
     "On iOS, this presents Quick Look. On Android, this starts an ACTION_VIEW intent."
File.d.ts:33       static canPreview(input: File|File[], options?)
File.d.ts:53       static preview(input: File|File[], options?)
                     "Android rejects more than one file. Only iOS previews multiple files."
File.types.d.ts:51-56   FileCanPreviewOptions { mimeType?: string }
File.types.d.ts:75-84   FilePreviewOptions { title?: string; mimeType?: string }
```

→ **PDF 与 Office 的降级方案落地为：把字节写到本机缓存 → `File.preview({mimeType, title})`。** 是否需要外部 App 由 `canPreview()` 先探测；`false` 时降级为"仅下载不预览 + 显示缓存路径"。

**(b) 读 / 写 / 断点**

```
File.d.ts:146      readableStream(): ReadableStream<Uint8Array>
File.d.ts:154      writableStream(): WritableStream<Uint8Array>
File.d.ts:155,156  arrayBuffer() / json()
File.types.d.ts:124-210  FileHandle：
     :158 close()                 — 必须调用，否则文件无法删除/移动
     :173 readBytes(length)       — 从当前 offset 读，offset 自动前进
     :189 writeBytes(bytes)       — 从当前 offset 写，offset 自动前进
     :206 offset: number | null   — "Set the offset property to seek to an arbitrary position"
NativeFileSystem.types.d.ts:212  File 上可取得 FileHandle
NativeFileSystem.types.d.ts:155  write(content: string|Uint8Array|ArrayBuffer, options?): Promise<void>
NativeFileSystem.types.d.ts:160  writeSync(...)
File.types.d.ts:34-45            FileWriteOptions { encoding?: 'utf8'|'base64'; append?: boolean }
NativeFileSystem.types.d.ts:212-247  text/textSync/base64/base64Sync/bytes/bytesSync/
                                     delete/exists/create/size/digest/md5(已废弃)
File.types.d.ts:246              FileDigestAlgorithm = 'MD5'|'SHA-1'|'SHA-256'|'SHA-384'|'SHA-512'
                                 digest() 返回小写十六进制（NativeFileSystem.types.d.ts:174-179）
```

**(c) 缓存目录与容量**

```
Paths.d.ts:8    static get cache(): Directory      — 系统可回收
Paths.d.ts:16   static get document(): Directory   — 不会被系统删除
Paths.d.ts:21   static get totalDiskSpace(): number
Paths.d.ts:25   static get availableDiskSpace(): number
Directory.d.ts:34   list(): (Directory | File)[]
NativeFileSystem.types.d.ts:33,37,43,94  Directory.delete()/exists/create()/size
```

**(d) 网络下载任务（**本方案应当刻意不用**，见 §5.7 安全）**

```
File.d.ts:75    static downloadFileAsync(url, destination, options?)
File.d.ts:252   static createDownloadTask(url, destination, options?): DownloadTask
NetworkTasks.d.ts:76-191  DownloadTask: downloadAsync/pause/pauseAsync/resumeAsync/cancel/
                          state/savePausedState/fromPausedState
NetworkTasks.types.d.ts:14-34,148-181  DownloadOptions/DownloadTaskOptions
                          { headers?, idempotent?, onProgress?, sessionType? }
```

注意：`DownloadOptions`/`DownloadTaskOptions` **没有任何自定义 TLS/证书/SPKI 钩子** → 走的是平台 HTTP 栈，**绕开**本 App 的 `PinnedTransport`（`src/contracts/transport.ts`；原生实现在 `src/native/index.ts:174-265` 与 `modules/dsh-mobile-native/.../PinnedTransport.kt`）。因此**不可**用 `downloadFileAsync` 去取交付物字节，除非主机另开一路可独立固定的 HTTPS 端点（未核实，见 §8）。

### 4.4 原生模块 `apps/mobile/modules/dsh-mobile-native`：**没有通用文件能力**

`DshMobileNativeModule.kt` 的完整 `AsyncFunction` 清单（行号即定义处）：

| 行 | 函数 | 行 | 函数 |
|---|---|---|---|
| 57 | `request` | 137 | `randomBytes` |
| 65 | `openSocket` | 153 | `getAppBuildInfo` |
| 74 | `sendSocket` | 175 | **`downloadUpdateApk`** |
| 83 | `closeSocket` | 192 | `getUpdateDownloadState` |
| 96 | `ensureIdentity` | 201 | `installUpdateApk` |
| 104 | `getIdentity` | 214 | `clearUpdateFiles` |
| 112 | `deleteIdentity` | | |
| 121 | `signText` | | |
| 129 | `verifyText` | | |

事件（`:39`）：`onSocketEvent`、`onUpdateDownloadEvent`。

**唯一落盘的字节通道是 APK 专用的**：`downloadUpdateApk`（`:175-190`）经 `UpdateDownloadRequest.create(...)` + `updater.download`，由 `ApkUpdater.kt` / `UpdateApkTransfer.kt` / `UpdateDownloadService.kt` 实现，带 sha256/size 校验与 `onUpdateDownloadEvent` 进度事件。它是**可借鉴的范式**（原生流式下载 + 摘要校验 + 进度事件 + 前台服务），但**不是可复用的通用文件 API**；也没有任何通用读/写/列目录函数（JS 面同样只有 15 个 `AsyncFunction`，见 `modules/dsh-mobile-native/index.ts:96-139`）。

→ **结论：预览的字节落盘走 `expo-file-system`（JS/native 模块自带），不要扩 `DshMobileNative`。** 仅当需要"下载中保持前台不被杀"时才考虑复用 APK 那套前台服务范式（非第一切片）。

### 4.5 主题 / 无障碍（G4）与风格

`docs/archive/design/mobile-ui-style.md:114-120` 硬性要求：

- 正文最小 14sp；聊天气泡 15–16sp；行高 1.45–1.6；**点击目标 ≥ 44dp**（`:116`）
- 新拟物低对比，**正文/关键按钮必须满足 WCAG AA**（`:117`）
- 深色跟随系统（`:118`）
- 低端机可全局开关「简化阴影」（`:119`）
- 动效尊重「减少动态效果」（`:120`）

仓库已实现的基础设施：

- `theme/ThemeProvider.tsx`：`fontScale: "small"|"standard"|"large"`（`:29,35,59-66`）+ `reduceMotion`（`:43,111-114`，接 `AccessibilityInfo.isReduceMotionEnabled`）
- `theme/neumorphism.ts:63,102-130`：`FONT_SCALE_FACTORS` 与 `scale()` 字号缩放
- `ui/neu/NeuSheet.tsx:33,55`：`animationType={reduceMotion ? "none" : "slide"}`
- `ui/codex/Sheet.tsx:59`：`accessibilityRole="header"`

→ 预览页只要用既有 `textStyle(tokens, …)` / `metrics.space` / `CodexSheet`，G4 自动满足；**不要**写死 fontSize 或忽略 `tokens.fontScaleName`。

### 4.6 导航与渲染挂点

```
store.ts:169-177   export type ScreenRoute = ... | { name:"chat"; sessionId; title? } | { name:"host_settings" } | ...
AppNavigator.tsx:74-99   switch (route.name) { case "chat": return <ChatScreen/>; ... default: 未知页面 }
AppNavigator.tsx:30-46   BackHandler：top==="chat" → leaveChat()；否则 routes.length<=1 ? false : state.back()
ChatScreen.tsx:573-598   ChatItemView: switch (item.kind) { user|assistant|tool|notice|unknown/default }
```

`ScreenRoute` 是**闭合联合 + `default: never` 穷尽检查**（`AppNavigator.tsx:90-92`），所以新增路由必须在两处同步改，否则 tsc 报错 —— 这正好是机械验证点。

---

## 5. 设计

### 5.1 数据流总览

```
host ──deliverables/presented{turn,callId,files[{path,description?}]}──▶ bridge（原样转发）
                                                                         │
                                                    parse.ts 新增 extractPresentedFiles()
                                                                         ▼
                                    reducer.ts 新增 case → ChatItem kind:"deliverable"
                                                                         ▼
                            ChatMessageViews.tsx 新增 <DeliverableCard>（图标+basename+描述+类型徽章）
                                                                         │ 点击
                                                                         ▼
              store.ts 新增 route {name:"file_preview", sessionId, seq, index, ...}
                                                                         ▼
                            screens/FilePreviewScreen.tsx（自研导航 case 挂载）
                                                                         │
                         ┌───────────────────────────────────────────────┤
                         ▼                                               ▼
        preview/reader.ts（分片取字节）                      preview/cache.ts（落盘/LRU）
                         │                                               │
                         └──────────► expo-file-system: File/Paths.cache/FileHandle
                                                                         ▼
                         按服务端 mimeType 分派：text/code/json → 渲染
                                              image → <Image>
                                              pdf/office → File.preview()（ACTION_VIEW）
                                              其它 → 仅下载 + 显示路径
```

### 5.2 (A) 交付物卡片进聊天流

**契约改动**（`apps/mobile/src/contracts/chat.ts`）：

```ts
/** One file declared by a durable `deliverables/presented` (DSH present tool). */
export interface ChatDeliverableView {
  /** Reference coordinates — the ONLY thing the phone may send back (see §5.7). */
  seq: number;
  index: number;
  /** Host-resolved path, shown for context only; never used to build a request. */
  path: string;
  /** Display basename (trailing segment of `path`). */
  name: string;
  /** Lowercased extension without dot, "" when none. UI hint only. */
  ext: string;
  /** Model-supplied description, when present. */
  description?: string;
}
```

把 `ChatItemKind`（`chat.ts:21`）与 `ChatItem`（`chat.ts:50-55`）各扩一档：

```ts
export type ChatItemKind = "user" | "assistant" | "tool" | "notice" | "unknown" | "deliverable";
...
| { kind: "deliverable"; id: string; seq: number; time: number; files: ChatDeliverableView[] }
```

**parser**（`chat/parse.ts`，与既有 `extractUserAttachments` 同风格，新增 `extractPresentedFiles`）：

- 校验严格照抄 Web：`turn` 为安全整数且 ≥1、`callId` 非空字符串、`files` 是数组（`client.js:323-327`）；每个 file 要求 `path` 非空字符串、`description` 为 `undefined|string`（`client.js:299-303`）。**不合法则不产生行**（与 Web 一致，`client.js:1171-1174` 用 `isPresentedData` 做 match 门）。
- `basename` 规则照抄 `client.js:333-336`：`Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))`（Windows 路径必须支持反斜杠 —— 本仓库宿主就是 Windows）。
- 解析失败一律返回空数组，绝不抛（`parse.ts:30-31` 既定原则）。

**reducer**（`chat/reducer.ts`）：

- 在 `switch`（`:665`）里 `deliverables/presented` 之前加具名 `case`，调用 `handlePresented(event, seq, time)`，`upsertItem({kind:"deliverable", id:"deliverable_"+seq, ...})`。
- **必须同时从 `SILENT_EVENT_TYPES` 移除 `deliverables/presented`（`parse.ts:67`）**，否则语义自相矛盾（虽然具名 `case` 会先命中，但留着会让下一个读代码的人以为它是被忽略的）。
- `SURFACE_EVENT_TYPES`（`reducer.ts:1213-1219`）**保持不变** —— DSH 不给这个事件发 `surfaceOp`。
- 多文件/超长：沿用 `upsertItem` 的 seq 有序插入（`:1046-1064`），无需新逻辑。

**视图挂点**（`ChatScreen.tsx:573-598`）新增一档：

```tsx
case "deliverable":
  return <DeliverableCard item={item} onOpen={onOpenDeliverable} />;
```

`ChatItemView` 需要多收一个 `onOpenDeliverable: (file: ChatDeliverableView) => void` 回调（签名对齐现有 `onOpenTool`，`ChatScreen.tsx:562-571`）。

**卡片视觉**（新增于 `ui/codex/ChatMessageViews.tsx`，对齐 Web `client.js:1547-1600`）：

- 左：`FileIcon`（`icons.tsx:486`）或按 `ext` 上色的方形 tile
- 中：`name`（`numberOfLines={1}` + `ellipsizeMode="middle"`，沿用 `ChatMessageViews.tsx:136` 的做法）；副行 = `description` ?? `ext.toUpperCase()` ?? "文件"（**与 Web 的 `cardDescription` 回退一致**）
- 右：`ChevronRightIcon`（`icons.tsx:543`）
- 单卡高度对齐 Web 的 60px 量级；整卡 ≥44dp 点击区（style.md:116）
- 多文件折叠：`> 4` 折叠（对齐 `client.js:1607`），展开按钮带 `accessibilityLabel`（对齐 `client.js:1722`）
- `accessibilityRole="button"`、`accessibilityLabel` 用「交付文件 <name>，<描述或类型>，点击预览」

### 5.3 (B) 点击进预览页（顺着自研导航加，不引路由库）

**路由**（`store.ts:169-177` 的 `ScreenRoute` 联合）：

```ts
| { name: "file_preview"; sessionId: string; seq: number; index: number; title?: string }
```

用**坐标**而不是路径三件套，理由见 §5.7。`sessionId` 必带，因为 `seq/index` 只在会话内唯一。

**挂载**（`AppNavigator.tsx:74-99`）新增：

```tsx
case "file_preview":
  return <FilePreviewScreen sessionId={route.sessionId} seq={route.seq} index={route.index} title={route.title} />;
```

硬件返回：`AppNavigator.tsx:30-46` 对非 `chat` 路由走 `state.back()`（`routes.length > 1` 时），预览页栈深 ≥2，因此返回键自动回到 chat，**无需改 BackHandler**。

**导航动作**：新增 `openDeliverable(sessionId, seq, index, title?)`，内部走既有 `navigate(route)` 动作（`store.ts:1440-1450`，语义是 push；只对"两个 chat 相叠"做替换特判，`file_preview` 正常入栈），展示字段从卡片带入。弹出走既有 `back()`（`store.ts:1451-1467`）。

### 5.4 (C) 按类型分派渲染

分派**两级判据**（修正：host 不提供 MIME，只提供 `kind`）：

1. **`file/stat.kind`（`"text" | "binary" | "unknown"`）决定"能不能按文本渲染 + 用哪个 `purpose`"** —— 这是唯一决定 `purpose:"preview"` / `"download"` 的字段（§5.5 规则 1）。
2. **扩展名（`ext`，来自事件 `path`）只决定"在同类里用哪个渲染器 / 给什么提示"** —— 纯 UI 提示，**不得**用它绕过 `kind` 做安全或能力判断。host 侧明确要求"不要用扩展名猜"（host 文档 §4.3 对 `kind` 判定的注释）。

冲突时以 `kind` 为准。`kind === "unknown"` 或 `stat` 失败 → 按"未知二进制"处理（只下载不预览）。

| 类型 | `kind`+`purpose` | 扩展名提示（仅选择渲染器） | 渲染 | 依赖 |
|---|---|---|---|---|
| Markdown | `text` + `preview` | `md`/`markdown` | **第一切片降级**：按 `parseMarkdownBlocks` 切块 → 文本块扁平 `<Text>` + 代码块用 `AssistantBubble` 同款 220dp 限高卡（`ChatMessageViews.tsx:372-443`）。**注意：标题/粗体/列表/链接不渲染**（§4.1）。真渲染器 = 独立后续项 | 已装 |
| 纯文本 | `text` + `preview` | `txt`/`log`/`csv` | 等宽 `<Text>`，`selectable`，>4000 字符沿用 `clampText` + 「已截断」提示（`ChatMessageViews.tsx:27,232-233` 的既有范式） | 已装 |
| 代码 | `text` + `preview` | 已知源码后缀白名单 | 等宽 + 行号 gutter + 横向滚动（同 `ChatMessageViews.tsx:408-425` 双 ScrollView 结构）；**不做语法高亮**（无高亮库） | 已装 |
| JSON | `text` + `preview` | `json` | `JSON.parse` 成功 → 缩进美化后走代码渲染；失败 → 当纯文本 + 显式「JSON 解析失败」 | 已装 |
| 图片 | **`binary` + `download`** | `png/jpg/jpeg/webp/gif` | RN 内置 `<Image source={{uri: fileUri}}>`（本地 `file://` 直接可用）；**不需要 `expo-image`** | RN 内置 |
| **PDF / Office** | **`binary` + `download`** | `pdf`/`doc(x)`/`xls(x)`/`ppt(x)`/`odt`… | **降级方案：下载完整字节 → `File.canPreview()` → `File.preview({title})`（Android `ACTION_VIEW`）**；`canPreview` 为 `false` 或 `preview` reject → 显示"本机没有可打开该类型的应用"，并保留**仅下载不预览**路径（显示缓存路径 + 大小 + 删除按钮） | **已装**（`File.d.ts:167-191`） |
| 其它二进制 | `binary` + `download` | 无 | 仅下载不预览：元数据 + 「用系统打开」按钮（若 `canPreview` 为真）+ 删除 | 已装 |

**两个必须遵守的实现细节**（由 host 不给 MIME 直接推出）：

1. **缓存文件必须保留原扩展名**（例如 `report.pdf`，而不是 `<hash>.bin`）。因为 `File.preview()` / `canPreview()` 的 `mimeType` 是可选的，省略时 expo 从文件自身的 `type` 推断（`File.types.d.ts:54-56`："If omitted, the MIME type defaults to the file's `type` property"），而 `type` 依扩展名。**丢了扩展名 = `ACTION_VIEW` 找不到应用。**
2. **不要为了拿 MIME 去扩展名查表**：host 已明确"不要用扩展名猜"（host 文档 §4.3）是指**不要用扩展名替代 `kind` 的内容判定**；这里用扩展名只为给系统 intent 一个提示，属于不同用途，但**仍不得**用它绕过 `kind` 决定 `purpose`。

`File.preview()` 的前置条件（`File.d.ts:34-53` 注释）：文件必须**已存在**；Android 只接受单文件（不要传数组）；`title`/`mimeType` 仅单文件可用。

### 5.5 (D) 字节获取客户端 API（分片 / 进度 / 取消 / 断点）

**关键设计决定：App 只发坐标，主机负责定位。** 请求里**不出现路径**。

**接口已与 `docs/archive/research/file-preview-host.md` §4.3–§4.5 的实际帧对齐**（该文档定义了 `file/stat` / `file/read` / `file/read/abort`，能力位单一位 `"file"`）：

```ts
// src/contracts/preview.ts（新增）
export interface DeliverableRef {
  sessionId: string;
  /** deliverables/presented 的 durable seq */
  seq: number;
  /** 该事件 files 数组内的原始下标 */
  index: number;
}

/** file/stat 的 value（host 文档 §4.3）。注意：**没有 MIME**，只有 kind。 */
export interface DeliverableMeta {
  path: string;                 // 仅供展示，见 §5.7.1
  name: string;                 // 展示用文件名（权威）
  bytes?: number;               // 总大小；不可知时缺席 → 不猜
  version?: string;             // FsInfo.version，**不透明**：只能原样回传，不得解释
  modified?: boolean;           // 相对 expectedVersion
  previewable?: boolean;
  kind?: "text" | "binary" | "unknown";
  inWorkspace?: boolean;        // 评审后补：非工作区交付物须先确认（§5.7.8）
  eof?: boolean;
}

export interface DeliverableReader {
  /** 对应 file/stat：取元数据。不下载。 */
  stat(ref: DeliverableRef, options?: { signal?: AbortSignal }): Promise<DeliverableMeta>;
  /**
   * 对应 file/read 的一个窗口。返回已解码字节 + 该窗口的 version/eof。
   * `length` 必须 <= limits.fileReadChunkBytes；超限主机返回 file/too-large（拒绝，不缩短）。
   */
  readChunk(
    ref: DeliverableRef,
    offset: number,
    length: number,
    options?: { signal?: AbortSignal; purpose?: "preview" | "download"; expectedVersion?: string },
  ): Promise<{ bytes: Uint8Array; offset: number; length: number; version?: string; totalBytes?: number; eof: boolean; kind?: DeliverableMeta["kind"] }>;
  /** 对应 file/read/abort：协作式取消，主机侧是幂等 no-op。 */
  abort(ref: DeliverableRef): void;
}
```

**必须遵守 host 文档已定稿的三条语义**（不要自行发明）：

1. **`purpose` 决定能不能读**：`kind === "binary"` 时 `purpose:"preview"` 会被拒（`file/binary-unsupported`），`purpose:"download"` 才可读（`file-preview-host.md` §4.4 规则 5）。→ **图片 / PDF / Office 一律用 `purpose:"download"`**；只有 `kind === "text"` 才用 `purpose:"preview"`。
2. **`version` 不透明**：它来自 `FsInfo.version`，上游文档明确要求"消费者不得解释它"（host 文档 §4.3 引 `dsh-fs/lib/types/types.d.ts:23-28`）。手机**只做两件事**：当缓存键的一部分、原样回传为 `expectedVersion`。
3. **`expectedVersion` 不符 ⇒ `file/conflict`（不是 not-found）**：手机必须**丢弃已拼分片并重取 `file/stat`**，不得把两个版本的分片拼成一个文件（host 文档 §4.4 规则 6）。

- **分片尺寸**：**已由 host 侧定稿，App 不要再另算**。`limits.fileReadChunkBytes = 256 KiB`（原始字节，host 文档 §4.1），推导依据是 `4·⌈R/3⌉ + 信封 ≤ frameBudgetBytes`，而 `frameBudgetBytes = ⌊0.95 · maxFrameBytes⌋ = 996 KiB`（host 文档 §4.1 引 `sessions.ts:560-563`）。App 侧取 `min(主机下发的 fileReadChunkBytes, 256 KiB)`；**超限必须自己先拦**，因为主机是"拒绝而不缩短"（返回 `file/too-large`，host 文档 §4.4 规则 2），盲发会被直接拒。
  - 手机→bridge 方向的 96 KiB 上限（`attachments/limits.ts:20`、`constants.ts:113` 的 `MAX_INBOUND_FRAME_BYTES = 256 KiB`）**与本方向无关**，不要照搬。
  - **并发上限 = `limits.fileReadMaxInFlight = 4`**（host 文档 §4.1）。App 侧的在途 `file/read` 计数必须自己守住 4：注意 `maxInFlight = 16`（`constants.ts:12`）在 host 文档里被指出**未被任何代码强制**，所以别指望传输层帮你兜底。
- **进度**：先 `stat()` 拿 `bytes` 作分母（`bytes` 缺席时显示**不确定进度**，不要编造分母）；`readChunk` 逐片以 `offset` 累加作分子。渲染复用 `AppUpdateCard.tsx:77-92` 的 `accessibilityRole="progressbar"` + `received / total` + B/s 范式（B/s 由本地时间差算，host 不给速率）。
- **取消**：对外暴露 `AbortSignal`；`abort` → 停止排新分片 + 调 `abort(ref)`（对应 `file/read/abort`，host 文档 §4.5：**主机侧是幂等 no-op**，只对同连接在途请求起协作式取消作用，因此**不要依赖它清理任何服务端状态**；也不用等它的响应才清理本地 `.part`）。本地策略：清 `.part` 或保留以便续传（见下）。RPC 层超时用既有 `reqTimeoutMs`（默认 15s，`constants.ts:11`）；**大文件必须逐片计时，不能整体算一次超时**。
- **断点续传（两层）**：
  1. **会话内**：客户端维护 `nextOffset`；`readChunk` 失败/超时后从 `nextOffset` 重发，不重头开始。
  2. **跨重连/重启**：进度持久化到既有 `KeyValueStore`（`contracts/storage.ts`；设置存储实现见 `storage/secure-store.ts`）。落盘用 **`.part` 文件 + `FileHandle`**：
     - `const h = file.createHandle?.()` — 具体取得 `FileHandle` 的方法名**未核实**（`NativeFileSystem.types.d.ts:212` 只说 *"Returns A `FileHandle` object"*，未读到签名）；
     - 存在句柄后：`h.offset = nextOffset; await h.writeBytes(chunk);`（`File.types.d.ts:206,189`：`offset` 可写以 seek，`writeBytes` 从当前 offset 写并前进）；
     - 或更简单：`file.write(bytes, { append: true })`（`File.types.d.ts:44` 确证 `append` 存在）；
     - 写满 `bytes` 后按上面「校验」的三重检查 → 通过才改名/移动到正式缓存名；未通过则留在 `.part` 并标记"未校验"；
     - **必须 `h.close()`**，否则文件无法删除/移动（`File.types.d.ts:129`）。
- **校验（重要缺口，如实记录）**：host 现定稿的 `file/stat` / `file/read` **都没有内容摘要字段**（host 文档 §4.3/§4.4 的返回只有 `path/name/bytes/version/modified/previewable/kind/eof`）。因此第一切片只能做到三重一致性检查，**不足以证明字节完整**：
  1. 累计字节数 == `file/stat` 的 `bytes`（`bytes` 缺席时退化为"读到 `eof === true`"）；
  2. 全程未出现 `file/conflict`（即所有分片同属一个 `version`）；
  3. 最后一片 `eof === true`。
  → **建议 `preview-host` 在 `file/stat` 增补一个内容摘要**（`sha256` 或复用 `FsInfo` 已有的杂凑字段）；一旦有，手机必须**本地复算**再信任（`File.digest('SHA-256')`，`File.types.d.ts:246`），纪律同 APK 下载（`modules/dsh-mobile-native/.../DshMobileNativeModule.kt:171-174`）。在缺席期间**不要**把 `.part` 直接当正式缓存项改名，应先标记"未校验"。

**接线方式**：`DeliverableReader` 作为可选依赖注入 `AppDependencies`（对齐 `store/deps.ts:68-74` 的 `readAttachmentBytes?` 范式：**缺失时功能显式降级为"不可用"**，而非静默失败）。

### 5.6 (E) 缓存键 / 容量 / LRU / 离线

- **落盘位置**：`Paths.cache`（`Paths.d.ts:8`，"system can delete when low on storage"）下的专用子目录 `deliverables/`。**不要**用 `Paths.document`（`Paths.d.ts:16`）—— 交付物是可再取的缓存，不该占据"不会被系统删除"的空间。
- **缓存键**：
  ```
  key = sha256(`${hostId}\u0000${sessionId}\u0000${seq}\u0000${index}\u0000${version ?? ""}`)
  ```
  - 含 `hostId`：同一会话坐标可能存在于多台电脑（本仓库支持多主机，见 `ui/codex/view-model.ts:49-67` 的多设备 chip），**不带 hostId 会串号**。
  - 含 `version`（来自 `file/stat`，**不透明、不得解释**，见 §5.5）：**这是唯一被 host 认可的新旧判据**。事件本身不带任何版本信息（§2.4），所以时效性完全依赖 `file/stat` 的 `version`。
  - **`version` 的语义边界**：因为"消费者不得解释它"（host 文档 §4.3），App **不得**把它当时间戳/哈希来比较大小或排序，只能做**相等性**判断（变了 = 失效）。
  - `version` 缺席时（`file/stat` 未返回）：键退化为 `host+session+seq+index`，并且**必须**在预览页标注"内容可能已更新"并提供「重新下载」。**不得**静默当作最新。
  - `bytes` 可同时存入 index 作辅助判据，但**不作为键**（大小相同不代表内容相同）。
- **容量与 LRU**：上限 **256 MiB**（硬上限；落地为常量，便于调整）。淘汰：
  - 维护 `deliverables/index.json`（`{key, name, bytes, lastAccessMs, ref}` 数组），写入走 `File.write`（`NativeFileSystem.types.d.ts:155`），每次读取成功更新 `lastAccessMs`；
  - 超限时按 `lastAccessMs` 升序删除（`File.delete()`，`:166`），**先删 `.part` 残留**（半截文件只占空间不产出价值）；
  - 启动时对 `Directory.list()`（`Directory.d.ts:34`）做一次孤儿回收：磁盘有、index 无 → 删；index 有、磁盘无 → 记录失效；
  - 可用空间低于 **64 MiB** 时（`Paths.availableDiskSpace`，`Paths.d.ts:25`）暂停预取、只保留当前打开项。
- **离线**：已完整缓存（index 命中且校验通过）的条目**在断网时仍可看**——这条是"离线可看已缓存项"的落点。卡片/预览页需要显式区分三态：`已缓存（离线可看）` / `部分下载 n%` / `仅在线`。断网时未缓存条目禁用「打开」，显示原因，**不要**转圈等超时。

### 5.7 (F) 安全与限额

1. **路径只信服务端引用（不可协商）**
   - App 发给主机的**只有** `{sessionId, seq, index}`；**永不**发送 `path`。
   - 依据：事件里的 `path` 语义是"模型的声明"（`dsh-tool-present/.../types.d.ts:7` *"Optional description supplied by the model"* 同类来源），且可能是相对路径；Web 的做法就是坐标入参 + Host 侧 `workspaceFiles.stat` 解析（`client.js:311-317` → `index.js:156-162`）。
   - 卡片上显示 `path` 仅供人读；**任何**代码路径不得把 `path` 拼进 URL/RPC/文件系统调用。
   - 主机侧应继续做 Web 已有的双向映射校验（`index.js:131`：`processPathFromHostPath` 必须往返一致，否则 422）。这是队友 `preview-host` 的职责，但 App 必须假设它存在。
2. **最大可预览体积：用 host 的 `filePreviewMaxBytes`（默认 8 MiB）**，超出只下载不预览
   - **不再使用本文早前草拟的 25 MiB**：`preview-host` 已定稿更紧的两个上限（host 文档 §4.1），App 直接复用、不要另立数字：
     - `filePreviewMaxBytes = 8 MiB` —— "可预览"判定阈值（文本/文档）；超过仍可下载，但 App 应提示；
     - `fileMaxBytes = 64 MiB` —— 单个可下载文件的**总大小**上限，超出主机返回 `file/too-large`，不做全量下载。
   - 判据：`stat.bytes > filePreviewMaxBytes` ⇒ 不进入 JS 渲染器，显示"文件较大，仅下载 / 用系统打开"：
     - 文本/代码/JSON：**不进入渲染器**（避免 OOM），给"仅下载"；
     - 图片 / PDF / Office：仍可下载后交系统（系统渲染器比 JS 省内存），但需先提示体积；
     - `stat.bytes > fileMaxBytes` ⇒ 连下载也禁用，显示"超过可下载上限"。
   - 两个值都从 `hello_ok.limits` 读，按 `normalizeAttachmentLimits` 的合并范式处理缺失/非法（`attachments/limits.ts:59-67`），**不在 App 侧硬编码**（硬编码值只作离线兜底默认）。
3. **文本渲染硬上限**：单次喂给 `<Text>` 的字符数上限沿用 `MAX_TOOL_RESULT_CHARS = 4000` 范式（`ChatMessageViews.tsx:27`），超出用 `clampText` + 可见截断提示（`:232-233`）。**不得**把 10 MiB 文本塞进一个 `<Text>`（必然 OOM）。
4. **不信任服务端 mimeType 用于"执行类"决策**：`mimeType` 只用于选渲染器和 `File.preview` 提示；不做任何解压/解包/执行。
5. **`File.preview()` 的固有边界**：它把控制权交给外部 App（`File.d.ts:180-191`）。这等于"把主机上的文件暴露给手机上的任意应用"。因此：
   - 只在用户**显式点击**时调用，绝不自动触发；
   - 预览页需提示"即将用系统应用打开"；
   - 缓存文件应写在应用私有 `Paths.cache`（`Paths.d.ts:8`），依赖 Android 应用私有目录隔离；**不要**写入外部共享存储。
6. **不新增网络面**：字节一律走既有 pinned WS（`src/native/index.ts:174-265` + `PinnedTransport.kt`）。**禁止**用 `File.downloadFileAsync` / `createDownloadTask`（`File.d.ts:75,252`），因为它们的 `DownloadOptions` 无 SPKI 固定钩子（`NetworkTasks.types.d.ts:14-34,148-181`），会绕开 pin。
7. **不做主机侧打开**：`openWorkspacePath` 那套（`index.js:128-143`）在手机上无意义；不要照搬。
8. **非工作区交付物先确认（评审后补）**：`stat().inWorkspace === false` 时，首次 `purpose:"download"` 前必须弹显式确认，**展示完整 `stat().path`**（不是 basename、不是模型给的 description），确认后才进入下载。工作区内交付物维持单点击直达。威胁模型见 `mobile-file-preview-plan.md` §4。

### 5.8 与 feature-matrix 的 S16 / S21 关系

```
feature-matrix.md:111  | S16 | 图片/文件预览与下载 | 看 agent 产物 | M | `session.attachment`、`workspaceFiles` | — | P4（当前聊天流只展示附件元数据卡片，不下载字节） |
feature-matrix.md:116  | S21 | 文件浏览（只读）     | 看产物/仓库   | M | `workspaceFiles/*`        | 安全面（路径/大文件） | P4 |
```

- **本方案是 S16 的一个新入口，不是新 feature 行。** S16 的既有描述只覆盖"**消息里的**图片/文件"（用户上行附件，`contracts/chat.ts:24-27`）；`deliverables/presented` 是**agent 产出**的独立入口，两者共用同一套字节通道与缓存，但**卡片来源不同**。建议在 feature-matrix 里把 S16 的说明扩一句，而不是新开 S17 编号（编号已被占）。
- **与 S21 的分工**：S21 是"浏览任意仓库文件"（目录遍历 + 路径浏览），本方案是"浏览 agent 明确声明的交付物"（坐标寻址，无目录概念）。**S21 的安全面更大**（任意路径枚举），所以本方案**刻意不实现任何目录列举 UI**，只做坐标取字节 —— 这让它不必等 S21 的安全面结论。
- **共同依赖**：两者都依赖主机侧的文件读取缝。`session/attachment` 与 `workspaceFiles/*` **今天都不存在**：
  - `packages/mobile-protocol/src/constants.ts:47-86` 的 `BRIDGE_CAPABILITIES` 里**没有** `session/attachment`，也没有任何 `workspaceFiles/*`；
  - `packages/mobile-protocol/src/methods.ts:192-261` 的 `MethodArgsMap` 里同样没有。
  - → 需要新增能力位 + 方法（建议 `file/read`，由 `preview-host` 定稿）。App 侧按既有能力门范式读 `client.capabilities`（`contracts/client.ts:183`）并**在能力缺失时隐藏预览入口**（对齐 §S11 的 `CAP_ATTACHMENT` 做法，`constants.ts:89`）。
- **复用既有而非新建**：字节落盘/缓存/预览能力全部来自已装 `expo-file-system`（§4.3），**不需要为 S16/S21 引入任何新依赖**。

### 5.9 无障碍 / 深色 / 大字号 / 新拟物一致性

- **字号**：一律走 `textStyle(tokens, "sm"|...)` / `metrics.font.*`（`theme/neumorphism.ts:102-130` 已含 `fontScale` 缩放）；预览页大文件用等宽字号也要参与缩放。
- **点击目标 ≥44dp**（style.md:116）：卡片行高 + 「打开/下载/删除」按钮都要满足；小尺寸按钮用 `hitSlop` 而非加大视觉尺寸。
- **深色**：只用 `useCodexColors()` / `useTheme()` 的语义色；**代码/JSON 视图不要写死背景色**（Web 的 diff 卡就为深色单独出了一套变量，可作反面参照）。
- **减少动效**：进度条与展开动画读 `reduceMotion`（`ThemeProvider.tsx:43`），对齐 `NeuSheet.tsx:55` 的 `animationType={reduceMotion ? "none" : "slide"}`。
- **简化阴影**：预览页若用 `ui/neu/*` 承载错误/空态卡，需尊重 `simplifiedShadows` 开关（style.md:119）。
- **新拟物语义**：style.md:109 规定工具调用卡用**内凹**（"机器在内部执行"）、审批卡**凸起**。交付物卡是"agent 给你的产物"，语义上更接近**凸起卡片**（信息呈现，非机器内部过程）；预览页内容容器建议**内凹**（"内容在里面"），并保证正文对比达 WCAG AA（style.md:117）。
- **屏幕阅读器**：卡片 `accessibilityRole="button"` + 全信息 label；预览页加载态用 `accessibilityRole="progressbar"`（对齐 `AppUpdateCard.tsx:77`）；错误态用 `role="status"`/`accessibilityLiveRegion`。

---

## 6. 最小可验收切片（第一个 PR）

### 6.1 范围（做什么）

**目标：让交付物卡片真的出现在聊天流里，且文本类交付物能点开看内容。**

1. `apps/mobile/src/contracts/chat.ts`：新增 `ChatDeliverableView`、`ChatItemKind` 加 `"deliverable"`、`ChatItem` 加一档。
2. `apps/mobile/src/chat/parse.ts`：新增 `extractPresentedFiles()`（严格按 `client.js:299-303/323-327` 校验 + `basename` 支持 `\`）；**从 `SILENT_EVENT_TYPES` 删除 `deliverables/presented`**（`:67`）。
3. `apps/mobile/src/chat/reducer.ts`：`switch` 加 `case "deliverables/presented"` → `handlePresented()` → `upsertItem(kind:"deliverable")`。
4. `apps/mobile/src/ui/codex/ChatMessageViews.tsx`：新增 `DeliverableCard`（图标 + basename + 描述/大写扩展名回退 + `ChevronRightIcon`；>4 折叠）。
5. `apps/mobile/src/screens/ChatScreen.tsx`：`ChatItemView` 加 `case "deliverable"` + 回调透传。
6. `apps/mobile/src/store/store.ts`：`ScreenRoute` 加 `{name:"file_preview"; sessionId; seq; index; title?}` + `openDeliverable()` 动作。
7. `apps/mobile/src/screens/FilePreviewScreen.tsx`（新）：**仅**文本类分派（Markdown 降级 / 纯文本 / 代码 / JSON + 图片走 RN `<Image>`）。
8. `apps/mobile/src/preview/`（新）：`reader.ts`（`DeliverableReader` 接口 + 分片取字节 + `AbortSignal`）与 `cache.ts`（`Paths.cache/deliverables`、键、256 MiB 上限、LRU）。
9. 单测：`extractPresentedFiles` 的畸形输入用例（缺 `path`、`path` 空串、`path` 非串、`description` 非串、`files` 非数组、`turn` 非安全整数）；`basename` 的 `\` 用例；缓存键含/不含 `version` 的两种形态；`file/conflict` 时丢弃已拼分片的用例；LRU 淘汰顺序。

**明确不做（留后续 PR）**：语法高亮、真 Markdown 渲染、PDF/Office 的 `File.preview()` 接线（**但接口先留**）、预取、后台前台服务、turnTail 式聚合卡、S21 目录浏览。

### 6.2 怎么机械验证

前置：需要一个真机和一台跑着 bridge 的电脑。

| # | 验证 | 命令 / 操作 | 通过判据 |
|---|---|---|---|
| V1 | 类型与穷尽性 | `pnpm -C apps/mobile typecheck`（`package.json:10` `tsc --noEmit`） | 0 error。**特别地**：`AppNavigator.tsx:90-92` 的 `const exhaustive: never = route` 会在漏加 `case` 时报错 —— 这是新增路由的自动守卫 |
| V2 | 纯函数单测 | 仓库既有 `node --test` 范式（`attachments/limits.ts:1-9`、`store/logic.ts` 说明这些文件刻意不 import RN 以便 `node --test`） | 新 parser/缓存键/LRU 用例全绿 |
| V3 | **核心回归：卡片出现在聊天流** | 在主机上让 agent 调用 `present` 工具声明一个 `.md` 文件 | 手机上该回合出现交付物卡；修复前**必然看不到**（因 `reducer.ts:703` 吞掉），修复后可见 → 这条直接证明 §1.3 的结论 |
| V4 | 未污染未知事件计数 | V3 前后观察 `state.unknownEvents`（`reducer.ts:1090-1092`） | 不因 `deliverables/presented` 增加（它命中具名 `case`，不该走 `:704`） |
| V5 | 点击进预览页 | 点 V3 的卡片 | 进入预览页；Android 返回键回到 chat（`AppNavigator.tsx:41-43` 的 `state.back()`） |
| V6 | 文本内容正确 | 预览同一个 `.md` | 内容与主机文件一致；代码块限高 220dp 且可横向滚动（同 `ChatMessageViews.tsx:410-413`） |
| V7 | 路径不泄漏进请求 | 抓 WS 日志（bridge 侧已有 `logger`，`contracts/client.ts:324`） | 请求里**只有** `{sessionId, seq, index}`，**没有任何**包含 `path`/`\`/`/` 的字段（§5.7.1 的机械证据） |
| V8 | 上限生效 | 声明一个 > `filePreviewMaxBytes`（8 MiB）的 `.txt` | 不进入渲染器，显示「仅下载 / 用系统打开」，**不 OOM**（§5.7.2）；再加一个 > `fileMaxBytes`（64 MiB）的文件，连下载按钮也禁用 |
| V8b | 分片与并发守规 | 抓 WS 日志看 `file/read` | 每片 `length ≤ 256 KiB`；从不在途 >4 个；超限**本地先拦**（不产生 `file/too-large`） |
| V9 | 取消 | 大文件预览中点取消 | 在途分片停止；`.part` 被清理或保留且状态显示为"部分下载 n%"（§5.5） |
| V10 | 断点恢复 | 下载中途杀 App → 重开 → 再次打开同一交付物 | 从 `nextOffset` 续传，**不重头开始**（§5.5 第 2 层） |
| V11 | 离线可看 | 断网后打开已缓存项 | 正常显示 + 标注"已缓存（离线可看）"（§5.6） |
| V12 | 缓存不串主机 | 两台电脑各有同 `sessionId/seq/index` 的交付物 | 内容各自正确（证明键含 `hostId`，§5.6） |
| V13 | 能力门 | 对未广告 `file/read` 能力的旧 bridge 连接 | 卡片可见但「打开」禁用并说明原因，**不发起死方法调用**（§5.8） |
| V14 | a11y | Android TalkBack + 设置页字号切 `large`（`SettingsScreen.tsx:144`）+ 深色 | 卡片可读为完整句子；预览页不溢出、不裁切；点击目标 ≥44dp（style.md:116） |

### 6.3 依赖与风险

- **硬依赖队友产出**：`file/read` 的帧定义与主机侧能力位（`docs/archive/research/file-preview-host.md`）。V6–V12 都需要它。**V1–V5 不需要**（卡片 + 导航 + 路由是全 App 侧自足的）→ 若主机侧未就绪，可先合 V1–V5 并让「打开」保持禁用（正好验证 V13）。
- **主要风险（已降级）**：`version` 已被 host 定稿提供（§7.1），缓存失效判据成立；但若某个主机实现不返回 `version`，判据就缺失（§5.6）→ 此时必须带"内容可能已更新"的显式提示。另一残留风险是**无内容摘要**（§7.2 第 1 项）：下载完整性不可证，只能做三重一致性检查。
- **次要风险**：第一切片 Markdown 是降级渲染（§4.1），用户看到 `#`/`**` 原样显示。必须在 PR 描述里写明，避免被当 bug。

---

## 7. 与 `preview-host` 的接口对齐状态

**已核对 `docs/archive/research/file-preview-host.md`（该文件在我写作期间已落盘）**，App 侧设计已按其 §4.1–§4.5 对齐。对齐结论：

### 7.1 已确认一致（无需再谈）

| 项 | host 定稿 | App 侧对应 |
|---|---|---|
| 寻址 | `{sessionId, target:{seq,index}}`，坐标授权 | §5.2 卡片只存 `{seq,index}`；§5.3 路由只带坐标 |
| 元数据方法 | `file/stat` | §5.5 `stat()` → `DeliverableMeta` |
| 字节方法 | `file/read`（`offset`/`length`/`purpose`/`expectedVersion`） | §5.5 `readChunk()` |
| 取消 | `file/read/abort`（幂等 no-op） | §5.5 `abort()` |
| 分片上限 | `fileReadChunkBytes = 256 KiB` | §5.5 App 侧 `min(下发值, 256 KiB)` 并自行先拦 |
| 并发 | `fileReadMaxInFlight = 4` | §5.5 在途计数守 4 |
| 可下载总量 | `fileMaxBytes = 64 MiB` | §5.7.2 超过则连下载也禁用 |
| 可预览阈值 | `filePreviewMaxBytes = 8 MiB` | §5.7.2 直接采用（取代草拟的 25 MiB） |
| 能力位 | 单个 `"file"` | §5.8 按 `client.capabilities`（`contracts/client.ts:183`）隐藏入口 |
| 路径校验 | 留在主机（Web 的 `index.js:131` 双向映射语义） | §5.7.1 App 永不传路径 |
| 不加 HTTP 路由 | 沿用 §2.4，base64 分片走 WS | §5.7.6 禁用 `downloadFileAsync` |

### 7.2 仍需 host 侧补的两项（App 侧已按"缺失"设计降级）

1. **内容摘要**：`file/stat` 目前**没有** `sha256`/digest。→ App 只能做 §5.5 的三重一致性检查，**无法证明字节完整**。建议在 `file/stat` 增补摘要字段（可复用 `FsInfo` 已有的杂凑字段）；有了之后 App 用 `File.digest('SHA-256')` 复算。
2. **MIME**：`file/stat` 只给 `kind`，不给 MIME。→ App 按 §5.4 的两个实现细节处理（缓存文件保留原扩展名 + 省略 `mimeType` 让 expo 推断）。若 host 愿意补一个 `mediaType` 会更稳（特别是无扩展名文件）；**不补也能做**。

### 7.3 一条 App 侧对 host 的提醒

`file/list`（host 文档 §4.2）在 App 侧的定位是**授权权威**，不是 UI 数据源：App 从事件流折叠出的卡片列表（§5.2）**只是 UI**，与 host 文档 §4.2 的自我说明一致（"手机端虽然已能从事件流自行折叠出列表…但那只是 UI；授权判定必须在主机侧做"）。→ **第一切片不调用 `file/list`**；只有当"事件流窗口外的历史交付物也要能打开"时才需要它（留后续）。

---

## 8. 未核实清单

| # | 未核实项 | 影响 | 怎么核实 |
|---|---|---|---|
| ~~U1~~ | ~~bridge 是否真的转发 `deliverables/presented`~~ **已核实（评审 2026-10-24）**：`packages/dsh-mobile-bridge/src/sessions.ts` 全文无 `event.type`/allowlist/whitelist 过滤，仅 `truncateEventLeaves:330`（128 KiB 字符串叶截断，对该小 payload 无影响） | — | ✅ 代码层定论；真机抓帧仍可在 D5 验收顺带做 |
| U2 | 本仓库 `docs/shared/protocol.md` 对 `deliverables/presented` **零记载**（全 `docs/*.md` grep 无命中） | 该事件在手机侧**没有协议级文档依据**，只有上游包源码依据 | 由 `preview-host` 在 host 文档里补一条，或加进 `docs/shared/protocol.md` §6.2 事件表 |
| U3 | 取得 `FileHandle` 的确切方法名（`file.createHandle()`? `file.open()`? `file.handle()`） | §5.5 断点续传写法 | `NativeFileSystem.types.d.ts:212` 附近读完整签名 |
| U4 | `expo-file-system@58.0.10` 的 `File.preview()` 在 Android 目标最低版本上的实际行为（是否需要 `FileProvider`、是否要求 `ACTION_VIEW` 目标已安装） | §5.4 PDF/Office 降级可用性 | 真机实测；或读 `apps/mobile/node_modules/expo-file-system/android/**` 的 intent 构造 |
| ~~U5~~ | ~~主机是否提供版本字段~~ **已由 `preview-host` 解决**：`file/stat` 返回不透明 `version` | — | ✅ 见 host 文档 §4.3；App 按其做缓存键相等性判断（§5.6） |
| ~~U6~~ | ~~`hello_ok.limits` 能否扩字段~~ **已解决**：`Limits`（`constants.ts:26-38`）与 `DEFAULT_LIMITS`（`:6-24`）同步新增即可；`transport.ts:269`、`bridge.ts:798` 都是 `{...DEFAULT_LIMITS}` 展开，自动随 `hello_ok` 下发 | — | ✅ 见 host 文档 §4.1 注 |
| U9 | **`file/stat` 无内容摘要**，App 无法证明下载字节完整（只能做大小/version/eof 三重检查） | §5.5 校验、缓存可信度 | 建议 host 增补摘要字段（§7.2 第 1 项）；在补上之前 App 不把 `.part` 直接转正 |
| U10 | 无扩展名文件的 `File.preview()` 是否还能找到应用（依赖 expo 从 `type` 推断 MIME，而 `type` 依扩展名） | §5.4 PDF/Office 降级 | 真机测 `File.preview()` 于无扩展名缓存文件；必要时 host 补 `mediaType` |
| ~~U11~~ | ~~`File.preview()` 是否需要 `<queries>`/FileProvider 声明~~ **声明层面已就绪（评审）**：`expo-file-system` 自带 manifest 已声明 `FileSystemFileProvider` + `ACTION_VIEW mimeType */*` queries，并进入构建产物（merged manifest `:36-41,:148-156`）；实际预览率仍需真机 | — | ✅ 声明问题关闭；预览率真机验证 |
| U7 | 预览页在 `filePreviewMaxBytes`（8 MiB）文本下的真实内存表现（Hermes + New Arch），尤其**单帧 256 KiB 分片连续 32 次**的解码峰值 | §5.7.2/§5.7.3 上限取值 | 真机 profile；若超标则下调上限或改分页渲染（只渲染可见窗口） |
| U8 | 应用是否有既有的"多主机同 sessionId"真实场景（V12 的前提） | 缓存键是否**必须**含 hostId | 读 `store.ts` 的会话缓存键构造；即便无此场景，含 hostId 也无害 |

---

## 9. 一页速查（给评审用）

- 现在的行为：`deliverables/presented` → `parse.ts:67` 忽略表 → `reducer.ts:703` **静默 return** → 手机零 UI。
- 事件形状：`{turn, callId, files:[{path, description?}]}`，**无 size/mime/mtime/sha**；Web 卡片的 "MD" 是**扩展名大写**，不是大小。
- 零新增依赖即可拿到：`File.preview()`（PDF/Office 的 `ACTION_VIEW` 降级）、`FileHandle`+`append`（断点续传）、`File.digest('SHA-256')`（校验）、`Paths.cache`（缓存）、`Directory.list()`（LRU）。
- 真正的缺口：**Markdown 渲染器**（`markdown.ts` 只是代码围栏切分器）、**主机侧 `file/read` 帧**（队友）、**语法高亮**（无库）。
- 安全红线：只传 `{sessionId, seq, index}`；禁用绕开 SPKI pin 的 `downloadFileAsync`；`filePreviewMaxBytes`(8 MiB) 预览闸门；文本 4000 字符闸门。
- 已与 `preview-host` 对齐：`file/stat` + `file/read` + `file/read/abort`、`kind`、不透明 `version`、256 KiB 分片、在途 4、8 MiB 预览 / 64 MiB 下载（§7）。**唯一残留缺口：无内容摘要（§7.2）。**
- 第一个 PR：卡片进流 + 文本类预览 + 缓存骨架；V1–V5 不依赖主机侧，可先行。
