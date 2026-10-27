# 主机侧调研：交付物事件形状、工作区文件字节读取缝、`file/*` 帧草案

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 状态：**调研 + 设计草案**。本文只负责 **主机 / 协议侧**：核实 DSH 侧「交付物」到底写了什么、
> 主机侧读文件字节的稳定缝在哪、本仓库 bridge 现有帧与限额机制是什么，然后给出 `file/*` 帧草案与安全设计。
>
> **手机侧 UI / 预览渲染不在本文范围**（本文不设计卡片、不设计渲染器）。
>
> 证据基准：
> - DSH 安装包：`@deepseek-ai/dsh@0.2.1-rc.2`。实际源码在嵌套依赖目录
>   `C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\` 下。
>   下文 DSH 侧路径均相对该目录。
> - 本仓库：`packages/dsh-mobile-bridge/src/*`、`packages/mobile-protocol/src/*`、`apps/mobile/src/chat/parse.ts`。
> - `docs/shared/protocol.md` **正被并行工作流改动**，因此本文对它**只作语义引用（§ 小节号），不引用行号**。
>
> 约定：
> - **【已核实】** = 直接读到该文件该行（附 `文件:行号`）。
> - **【推断】** = 由已核实事实推导，未直接读到。
> - **【未找到】** = 明确没有找到证据，不当结论用。
>
> 本文**只新建本文件**，不修改任何 `src/lib` 代码或其它文档。
>
> 行号复核时间：**2026-10-24 ~00:40（Asia/Shanghai）**。

---

## 0. 结论摘要（先给答案）

1. **`present` 的结果里，文件引用是「绝对路径」**：`ctx.fs.processPath(target)`，即主机执行世界里的规范化绝对路径，
   不是相对会话 cwd 的路径。事件 payload 极简：`{turn, callId, files:[{path, description?}]}`，**没有
   `mediaType`、没有 `size`、没有 `attachmentId`**。✅已核实（§1）
2. **`deliverables/presented` 已经到达手机**：它是 DSH 的已知持久会话事件，bridge 不做类型白名单过滤，
   手机 reducer 把它归入「消费但不渲染」。✅已核实（§1.4）
3. **主机侧读文件字节，最合适的缝是 `ctx.fs`（`@deepseek-ai/dsh-fs` 的 `FileSystem`）**，
   尤其 **`readByteRange(target,{offset,length})`** 这一原语：一次只传一个字节窗口、后端**永不缓冲整个文件**。
   这是三个候选里唯一同时具备「窗口读 + 显式工作区包含判定 + symlink 判定 + 类型化错误码」的缝。✅已核实（§2）
4. **`ctx.workspaceFiles` 不适合直接当桥的下载缝**：它是给浏览器客户端用的 Typert Remote 服务，
   且**它对文件读刻意不做工作区约束**（文档明写 "including paths outside the workspace"）。
   只有目录列举是工作区受限的。✅已核实（§2.3）
5. **`ctx.fileUploads` 是纯上传服务，没有读/下接口**，不适用。✅已核实（§2.4）
6. **反向下载不应复用 `attachment/*` 那套分片**：那是「客户端先声明 byteLength、主机把它全部缓冲进内存、
   一次 commit 产生可被 prompt 引用的 attachmentId」的上传状态机，与「主机持有文件、客户端按窗口拉取」
   的方向相反，且会让预览占用 64 MiB 暂存预算与 30 分钟 TTL。**建议新增更简单的无状态 `file/*` 分帧**，
   但沿用它的**限额命名风格**与「只记 id / 字节数、永不记内容」的日志纪律。✅已核实（§3、§4.9）
7. **最重要的设计结论（安全）**：`present` **自身不要求文件在工作区内**（只要求是普通文件），
   所以「严格限制在会话工作区内」会**直接废掉本需求**。建议的授权模型是
   **「声明即能力」+ 坐标寻址**：手机用 `{sessionId, seq, index}`（DSH 官方 Web 客户端用的正是同一套坐标）
   指向一条 `deliverables/presented` 声明，路径由**主机自己**从持久事件里解析；
   只有在手机显式给路径时才做「会话工作区包含 ∨ 该会话已声明路径」判定。✅已核实（§5.1）
8. **逐请求吊销自动继承**：`checkConnectionAuthorization` 在 `switch (frame.method)` **之前**执行，
   新增 `file/*` 方法天然继承吊销 / epoch / lease 检查，无需额外代码。✅已核实（§5.2）
9. **审计永不记文件内容**：bridge 现有日志纪律就是「只记 id 和字节数」，直接沿用。✅已核实（§5.3）

---

## 1. `present` 工具与会话事件 `deliverables/presented`

### 1.1 工具契约（DSH 侧）

文件：`dsh-tool-present/lib/index.js`。

| 事实 | 证据 |
|---|---|
| 稳定 Loader 身份 `name = "tool-present"` | `dsh-tool-present/lib/index.js:6` |
| 配置只有 `maxFiles`，默认 **8** | `dsh-tool-present/lib/index.js:8` |
| `inject = ["tools", "fs", "sessionProjections", "workingDirectory"]` | `dsh-tool-present/lib/index.js:10-15` |
| 入参：`files`（数组，必填），元素 `{path: string 必填, description?: string}`，**`additionalProperties:false`** | `dsh-tool-present/lib/index.js:27-46` |
| 工具描述明确「用户打开的是当时的文件，内容不会被复制」 | `dsh-tool-present/lib/index.js:26` |
| 出参 schema：`{turn: integer 必填, files: [{path: string 必填, description?: string}]}` | `dsh-tool-present/lib/index.js:47-72` |
| `render`：**每个文件一行纯文本 `Presented <path>`**，单个 `text` part | `dsh-tool-present/lib/index.js:73-76` |
| 默认 `maxFiles=8`，但入参 description 写「at most 4 per call」 | `dsh-tool-present/lib/index.js:8` vs `:30`（**同一文件内自相矛盾**，以 Config 的 8 为准，见 README） |
| README 亦确认 `maxFiles` 默认 `8` | `dsh-tool-present/README.md:42` |

**执行语义**【已核实】：

- 必须有 **agent Session + 一个打开的 turn**：`sessionProjections.stateOf(session,"turnBoundary")` 且
  `boundary.openTurnStartSeq !== null`，否则抛错。`dsh-tool-present/lib/index.js:80-81`
- 文件数必须是 `1..maxFiles`。`dsh-tool-present/lib/index.js:82`
- cwd 来自 **`ctx.workingDirectory.ensure(exec.agent, exec.signal)`**。
  `dsh-tool-present/lib/index.js:83`；`workingDirectory` 服务定义见
  `dsh-working-directory/lib/types/index.d.ts:10-11,73`。
- 逐文件流程：`ctx.fs.lstat(file.path,{cwd})` → `ctx.fs.resolve(file.path,{cwd,signal})` →
  `ctx.fs.stat(target)`。`dsh-tool-present/lib/index.js:91-96`
- **写入结果的 `path` 是 `ctx.fs.processPath(target)`**，即规范化后的绝对进程路径：
  `files.push({...file, path: ctx.fs.processPath(target)})`。`dsh-tool-present/lib/index.js:97-100`
- 返回 `{turn: boundary.lastTurn, files}`。`dsh-tool-present/lib/index.js:108-111`

> **关键点**：`present` 只校验「存在且是普通文件」（`dsh-tool-present/lib/index.js:91-96`），
> **完全没有工作区包含校验**。所以交付物完全可能位于会话 cwd 之外。这是 §5.1 授权模型的根据。

### 1.2 `deliverables/presented` 事件 payload 完整形状

事件在 `tools/result` 通知里追加（仅在**成功**且非嵌套异常时）：

```js
ctx.on("tools/result", (exec, result) => {
  const delivery = pending.get(exec);
  pending.delete(exec);
  if (delivery === void 0 || result.isError) return;   // 失败结果不发布
  const { session, turn, files } = delivery;
  session.append("deliverables/presented", { turn, callId: exec.callId, files });
});
```

证据：`dsh-tool-present/lib/index.js:114-124`（`session.append` 在 `:119-123`；`isError` 早退在 `:117`）。

类型声明：

```ts
export interface PresentedFile {
    /** Original absolute path or path relative to the Session working directory. */
    path: string;
    /** Optional description supplied by the model. */
    description?: string;
}
declare module '@deepseek-ai/dsh-session/types' {
    interface SessionEventMap {
        'deliverables/presented': {
            turn: number;
            callId: ToolCallId;
            files: PresentedFile[];
        };
    }
}
```

证据：`dsh-tool-present/lib/types/types.d.ts:4-9`（`PresentedFile`）、`:13-17`（事件映射）。

**因此 payload 形状（最终确定）**：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `turn` | `number` | ✅ | `boundary.lastTurn`，写事件的轮次 |
| `callId` | `ToolCallId`（branded string） | ✅ | `exec.callId`，可与 `tool/call` 结果按 `callId` 配对（protocol §6.2.1 规则 4） |
| `files` | `PresentedFile[]` | ✅ | 1..`maxFiles`（默认 8） |
| `files[i].path` | `string` | ✅ | **新声明为绝对路径**；历史遗留可能是相对路径（见下） |
| `files[i].description` | `string` | ❌ | 模型给的说明 |

**没有的字段（明确核实为「无」）**：
`mediaType`、`size`/`byteLength`、`mime`、`hash`、`attachmentId`、`receiptId`、`mtime`。
【已核实】依据：`PresentedFile` 接口只有两个字段（`dsh-tool-present/lib/types/types.d.ts:4-9`），
且 append 的 `files` 就是 execute 里 push 的同一批对象（`dsh-tool-present/lib/index.js:97-107,122`），
其形状由 output schema 限定为 `additionalProperties:false`（`dsh-tool-present/lib/index.js:49,61`）。

> **推论【推断】**：手机要显示大小 / 类型，**必须额外调用 `file/stat`**，事件本身给不了。
> 这也是 `file/stat` 存在的主要理由。

### 1.3 路径形态：绝对还是相对？（决定性细节）

**【已核实】** `dsh-tool-present/README.md:56`：

> "The pure `./types` entry declares `PresentedFile` and the Session event without importing Host runtime code.
> The Web consumer validates persisted declarations before displaying or opening them.
> **New declarations store absolute paths.** Legacy relative declarations retain the viewed Session's original
> workspace as their base."

即：

- **新事件：`files[i].path` 是绝对路径**（= `ctx.fs.processPath(target)`，`dsh-tool-present/lib/index.js:99`）。
- **历史遗留事件：可能是相对路径**，其基准是**该会话原本的工作区**，不是「当前查看者的工作区」。
- 类型注释也保留了两种可能：`dsh-tool-present/lib/types/types.d.ts:5`。

> **设计后果【推断】**：`file/stat` / `file/read` 若只接受 `path`，就必须同时处理
> 「绝对路径」与「相对路径 + 会话工作区基准」两种输入，并且不能把相对路径按**请求方**的 cwd 解析。
> 这正是推荐「坐标寻址」的第二个理由（§5.1）：坐标形式下基准由主机从会话头部取，与手机无关。

### 1.4 手机侧现状：事件已到达，但不渲染

**【已核实】** `apps/mobile/src/chat/parse.ts:43` 定义

```
/** Event types this reducer intentionally consumes but never renders. */
const SILENT_EVENT_TYPES: ReadonlySet<string> = new Set([ ... ]);
```

其中包含 `"deliverables/presented"`：`apps/mobile/src/chat/parse.ts:67`。

**【已核实】** 主机侧把它登记为已知持久事件：
`dsh-session/lib/types/known-event-types.js:35`（`KNOWN_SESSION_EVENT_TYPES` 含 `'deliverables/presented'`），
另一处同表：`dsh-session/lib/index.js:93`。

**【已核实】** bridge **不做事件类型白名单过滤**：`packages/dsh-mobile-bridge/src/sessions.ts` 里
唯一的字符串叶子裁剪是 `truncateEventLeaves`（`sessions.ts:330-349`，默认 `maxString = 128 * 1024`，
超出追加 `…[truncated]`），没有任何按 `event.type` 分流的代码（在 `sessions.ts` 中检索
`event.type` / `allowlist` / `whitelist` **零命中**）。
事件帧形状：`packages/mobile-protocol/src/frames.ts:94-102`（`EventFrame.event: RawSessionEvent`），
`RawSessionEvent` 定义在 `frames.ts:84-92`（`{type,seq,time,data,...}`，`data: unknown` 原样透传）。

> **结论【已核实】**：`deliverables/presented` 的完整 payload 今天就已经到了手机 reducer，
> 被有意丢进 `SILENT_EVENT_TYPES`。**缺的只是「拿到路径之后去哪里取字节」这一条通道**，
> 与任务背景描述一致。

### 1.5 官方 Web 客户端的读取契约（可借鉴的坐标设计）

**【已核实】** DSH 官方 Web 端不把「路径」当授权，而是用**事件坐标**：

- `presentedFileUrl(sessionId, seq, index)` →
  `` `${PRESENT_OPEN_ROUTE}?${new URLSearchParams({sessionId, seq: String(seq), index: String(index)})}` ``
  `dsh-client-ui-deliverables/lib/client.js:311-317`；声明：`.../lib/types/presented.d.ts:43`
- 路由常量：`PRESENT_OPEN_PATH = "/api/present.open"`、`PRESENT_HOST_PATH = "/api/present.host"`
  `dsh-client-ui-deliverables/lib/types/presented.d.ts:6,8`
- 读取下标处文件：`target.data.files[index]`（`target.type === "deliverables/presented"` 时）
  `dsh-client-ui-deliverables/lib/index.js:156`
- 客户端侧校验（可作为主机侧校验的镜像）：
  - `isPresentedFile`：`path` 必须是非空字符串，`description` 可缺省但必须是字符串
    `dsh-client-ui-deliverables/lib/client.js:299-303`
  - `isPresentedData`：`turn` 是 `>=1` 的安全整数、`callId` 非空字符串、`files` 是数组
    `dsh-client-ui-deliverables/lib/client.js:323-327`

> **可借鉴【推断】**：官方客户端也只是「打开本机文件」，**并没有跨设备传字节**。
> 本仓库要做的是**把内容发过网络**，这是一级更高的暴露面 —— 与
> `dsh-api-workspace-files/lib/types/index.d.ts:16-19` 的自我说明完全同构：
> "This is NOT modelled on `session.openWorkspacePath`. That endpoint hands a path to the local opener and
> leaves the effect on the machine; this one sends file content across the wire, which is a different
> level of exposure."（该文件正是**只读文件预览**服务，见 §2.3。）

### 1.6 §1 小结：已核实清单

- ✅ `present` 参数 / output schema / render：`dsh-tool-present/lib/index.js:27-46,47-77`
- ✅ 事件 payload `{turn, callId, files:[{path,description?}]}`：`dsh-tool-present/lib/index.js:119-123`，
  `dsh-tool-present/lib/types/types.d.ts:4-9,13-17`
- ✅ 路径为绝对路径（新声明）：`dsh-tool-present/lib/index.js:99` + `dsh-tool-present/README.md:56`
- ✅ 无 `mediaType` / `size`：`dsh-tool-present/lib/types/types.d.ts:4-9`
- ✅ 事件已达手机但不渲染：`apps/mobile/src/chat/parse.ts:43,67`
- ✅ 主机侧登记为已知事件：`dsh-session/lib/types/known-event-types.js:35`

---

## 2. 主机侧读文件字节的稳定缝：三选一比较

### 2.1 候选 A：`ctx.fs`（`@deepseek-ai/dsh-fs` 的 `FileSystem`）

服务名 **`fs`**：`dsh-fs/lib/types/index.d.ts:15-18`（`Context { fs: FileSystem }`），
抽象类 `FileSystem extends Service`（`dsh-fs/lib/types/index.d.ts:61`）。

**方法签名（全部【已核实】）**：

| 方法 | 签名 | 行号 |
|---|---|---|
| `resolve` | `(path: string, opts?: {cwd?: string; signal?: AbortSignal}) => Promise<FsTarget>` | `dsh-fs/lib/types/index.d.ts:94-97` |
| `processPath` | `(target: FsTarget) => string`（绝对路径） | `dsh-fs/lib/types/index.d.ts:106` |
| `processPathFromHostPath` | `(hostPath: string) => string \| undefined` | `dsh-fs/lib/types/index.d.ts:115` |
| `fileUrl` | `(target: FsTarget) => string` | `dsh-fs/lib/types/index.d.ts:123` |
| **`contains`** | **`(parent: FsTarget, child: FsTarget) => boolean`** | `dsh-fs/lib/types/index.d.ts:131` |
| `stat` | `(target, signal?) => Promise<FsInfo \| undefined>` | `dsh-fs/lib/types/index.d.ts:138` |
| `lstat` | `(path, opts?: {cwd?}, signal?) => Promise<FsPathInfo \| undefined>` | `dsh-fs/lib/types/index.d.ts:153-155` |
| `readText` | `(target, signal?) => Promise<string>` | `dsh-fs/lib/types/index.d.ts:162` |
| `streamText` | `(target, signal?) => Promise<AsyncIterable<string>>` | `dsh-fs/lib/types/index.d.ts:172` |
| `readBytes` | `(target, signal, maxBytes) => Promise<Uint8Array>` | `dsh-fs/lib/types/index.d.ts:183` |
| **`readByteRange`** | **`(target, range: {offset: number; length: number}, signal?) => Promise<Uint8Array>`** | `dsh-fs/lib/types/index.d.ts:197-200` |
| `listDir` | `(target, signal?) => Promise<FsDirEntry[]>` | `dsh-fs/lib/types/index.d.ts:208` |
| `writeText` / `editText` | 额外带 `sandboxPolicy?: SandboxExecutionPolicy` | `dsh-fs/lib/types/index.d.ts:221,235-237` |

**`readByteRange` 的契约（这是本方案的核心）**【已核实】`dsh-fs/lib/types/index.d.ts:184-200`：

> "Read one byte window of the regular file as raw bytes with no decoding and no binary rejection:
> the bytes at `[offset, offset + length)`, shorter when the file ends inside the window and empty when
> `offset` lies at or past its end. **The window is the bound here, not the file: a backend transfers at
> most `length` bytes of content beyond the prefix it skips to reach `offset` and never buffers the whole
> file, so the caller's cap on `length` is the guard against unbounded buffering.**"

→ 「**窗口就是界，不是文件**」。这正好是「按片下发给手机」所需要的原语。

**`readBytes`（整文件）的契约**【已核实】`dsh-fs/lib/types/index.d.ts:174-183`：
「a target known or discovered to exceed `maxBytes` fails with `FS_TOO_LARGE` instead of returning a
truncated result」→ 绝不静默截断。本地实现见 `dsh-fs-local/lib/index.js:387-401`（先按 stat size 短路，
再在流式累加中兜底）。

**本地后端实现要点**【已核实】`dsh-fs-local/lib/index.js`：

- `contains(parent, child)` 用 `path.relative(processPath(parent), processPath(child))` 判定
  （`=== "" || !== ".." && !startsWith(".."+sep) && !isAbsolute`）：`:798-801`
- `readByteRange` → `readByteWindow(...)`：`:843-848`
- `readBytes` → `readWholeBytes(...)`，`size > maxBytes` ⇒ `FS_TOO_LARGE`：`:837-842`、`:389`
- 路径身份：`targetKey: FsTargetKey(await realpath.native(displayPath))`：`:175`（`realpath.native` 自 `node:fs`，`:9`）
- 二进制判定：采样的首段含 NUL ⇒ `FS_NOT_TEXT`：`:373`（读取路径）、`:459`、`:625`（编辑路径）
- `lstat` 不跟随最后一段符号链接，可报出 `symlink`：`dsh-fs/lib/types/types.d.ts:75-88`

**是否天然做工作区内路径约束？→ 否。**
`FileSystem` 基类与 `LocalFileSystem` 都**不**约束读路径；`dsh-fs-sandbox` 的
`SandboxedFileSystem extends LocalFileSystem`（`dsh-fs-sandbox/lib/types/index.d.ts:48`）
**只覆盖 `writeText` / `editText`**（`:65`、`:79`），其模块注释明说沙箱边界是给 mutation 的
（`:36-42`）。→ **读路径必须由调用方自己用 `contains()` 判定**。

**大小上限**：`readBytes` 必须由调用方传 `maxBytes`（`:183`）；`readByteRange` 由调用方传 `length`
（`:197-200`）。基类**没有默认上限、没有配置项**。

**类型化错误码**【已核实】`dsh-fs/lib/types/types.d.ts:162`：

```
FsErrorCode = 'FS_NOT_FOUND' | 'FS_NOT_DIRECTORY' | 'FS_NOT_TEXT' | 'FS_NOT_REGULAR_FILE' |
  'FS_TOO_LARGE' | 'FS_PERMISSION_DENIED' | 'FS_SANDBOX_DENIED' | 'FS_IO_ERROR' |
  'FS_STALE_VERSION' | 'FS_NOT_OBSERVED' | 'FS_AMBIGUOUS_EDIT' | 'FS_EDIT_NOT_FOUND' | 'FS_ABORTED'
```

→ 可 1:1 映射到 §4.6 的 `file/*` 错误码。

**元数据形状**：`FsInfo { version, type: 'file'|'directory'|'other', size? }`
（`dsh-fs/lib/types/types.d.ts:67-74`）；`FsPathInfo { version, type: 'file'|'directory'|'symlink'|'other', size? }`
（`:81-88`）。→ `size` 可直接作为 `file/stat` 的 `bytes` 返回。

### 2.2 / 2.3 候选 B：`ctx.workspaceFiles`（`@deepseek-ai/dsh-api-workspace-files`）

服务名 **`workspaceFiles`**：`dsh-api-workspace-files/lib/types/index.d.ts:28-31`；
类 `WorkspaceFiles extends TypertRemoteService`（`:64`），构造里 `super(ctx, "workspaceFiles")`
（`lib/index.js:395`）。`static inject = ["fs","sandboxPolicy","sessions","typert"]`（`lib/index.js:377-382`）。

**它是干什么的**【已核实】`lib/types/index.d.ts:1-20`（模块文档原文要点）：

> "Workspace file service: **read-only file previews**, workspace directory listings, and the
> filesystem-observation change feed, exposed as `workspaceFiles`.
> **File reads follow the composed filesystem's read access, including paths outside the workspace.**
> The selected Session header supplies the base for relative paths, with the sandbox policy root as its
> no-cwd fallback, **not a read-containment restriction**. **Directory listings and change observations
> remain workspace-scoped.** File-kind checks and configured read caps apply to every preview; this service
> exposes no mutations. ... This is NOT modelled on `session.openWorkspacePath`. ... **this one sends file
> content across the wire, which is a different level of exposure.**"

**方法签名**【已核实】`lib/types/index.d.ts:82-117`：

| 方法 | 签名 | 行为 |
|---|---|---|
| `read` | `(scope, path, range: {offset?;limit?}, signal) => Promise<WorkspaceFileText>` | **按行**分页（1-based 行号） |
| `readBytes` | `(scope, path, options: {range?:{offset?,length?}; baseFile?}, signal) => Promise<WorkspaceFileBytes>` | 整文件或**字节窗口** |
| `stat` | `(scope, path, signal) => Promise<WorkspaceFileStat>` | `{absolutePath, version, bytes?}` |
| `list` | `(scope, path, signal) => Promise<WorkspaceDirectoryListing>` | 目录列举，**工作区受限** |
| `changes` | `(scope, path, signal) => AsyncIterable<WorkspaceFileWatchFrame>` | 变更观察 |

`scope` 形状：`WorkspaceFileScope { sessionId: SessionId; workspaceRoot: string }`
（`lib/types/index.d.ts:34-39`），由 typert lookup 解析：
`sessions.get(sessionId)?.header`，**冷会话**回退到 `sessionPersistence.stat(sessionId)?.header`；
`workspaceRoot = header.cwd ?? sandboxPolicy.workspaceRoot`。`lib/index.js:398-416`（关键在 `:412`）。

**限额（有默认值）**【已核实】`WorkspaceFiles.Config`（`lib/index.js:383-388`，
声明 `lib/types/index.d.ts:47-62`）：

| 配置 | 默认 | 含义 | 行号 |
|---|---|---|---|
| `maxBytes` | **2 MiB** | 单页文本 / **单个字节窗口**的上限；超出**报错不截断** | `lib/index.js:384`；说明 `lib/types/index.d.ts:48-55` |
| `maxFileBytes` | **32 MiB** | **整文件**读上限；超出报错不截断 | `lib/index.js:385`；`lib/types/index.d.ts:56-57` |
| `maxLines` | 5000 | 单页行数上限 | `lib/index.js:386` |
| `maxEntries` | 2000 | 目录条目上限 | `lib/index.js:387` |

**是否天然做工作区内路径约束？→ 分情况，但结论对文件读是「否」。**

- **目录 `list`：是。** `list()` → `inspect()` → `confine()` → `listDir()`
  （`lib/index.js:495-514`）；`confine()` 明确 `if (!this.ctx.fs.contains(root, target)) throw
  new RemoteError("workspace-file/outside-workspace", ...)`（`lib/index.js:576-583`）。
  `changes()` 的目录观察同样受限（`lib/index.js:69`）。
- **文件 `read` / `readBytes` / `stat`：否。** 三者都走 `locateFile()`
  （`lib/index.js:426-438`、`:447-476`、`:484-487`），而 `locateFile()`（`lib/index.js:589-609`）
  **只做 `lstat` 普通文件判定 + `stat` 复查，完全不含 `contains()` 调用**。
  方法级文档也明写 "files outside it are allowed"（`lib/types/index.d.ts:77`、`:95`）与
  "Files use the backend's read authority"（`lib/types/index.d.ts:110`）。

**错误码 namespace（可直接借鉴的命名风格）**【已核实】
`lib/types/types.d.ts:139-173`（`RemoteErrorDetailsMap`）：

```
workspace-file/watch-unsupported | workspace-file/not-found | workspace-file/outside-workspace |
workspace-file/too-large | workspace-file/not-text | workspace-file/not-regular-file |
workspace-file/not-directory
```

其中 `workspace-file/too-large` 的 details 是 `{path, limit}`（`lib/types/types.d.ts:153-157`），
`workspace-file/not-regular-file` 带 `kind: 'directory'|'symlink'|'other'`（`:162-166`）。
另有通用 `gateway/bad-request`（`lib/index.js:529,539,549,564`）。

**内部实现对我们最有参考价值的两点**【已核实】：

1. `readBytes` 有窗口时走 **`this.ctx.fs.readByteRange(target, window, signal)`**
   （`lib/index.js:451-460`），`eof` 由 `info.size` 判定（`:454`）；无窗口时走
   `this.ctx.fs.readBytes(target, signal, maxFileBytes)` 并把 `FS_TOO_LARGE` 翻译成
   `workspace-file/too-large`（`lib/index.js:462-469`）。
   → **它自己也是架在 `ctx.fs` 之上的**。这一点直接支持「桥直接用 `ctx.fs`」。
2. `resolveWindow`：`offset` 默认 0，`length` 默认 `maxBytes`，**`length > maxBytes` 直接拒绝**
   （不缩短），`offset + length > Number.MAX_SAFE_INTEGER` 拒绝。`lib/index.js:546-558`
3. `inspect`：`path.length === 0` ⇒ `gateway/bad-request`；`lstat` 为 `undefined` ⇒
   `workspace-file/not-found`。`lib/index.js:563-574`
4. 文本读的二进制拒绝是通过 `streamText` 拿到 `FS_NOT_TEXT` 再翻译成 `workspace-file/not-text`
   （`lib/index.js:617-625`，识别函数 `:633-635`），另有页内 NUL 检查（`:430`）。

**为什么不建议桥直接调它**【推断，基于上面已核实事实】：

- 它是 **Typert Remote 服务**（`lib/types/index.d.ts:64`），面向浏览器/Remote 客户端；
  bridge 是另一个 Host 插件，直接调它需要走 Remote 绑定或 `ctx.get("workspaceFiles")`，
  多一层魔法字符串耦合，而它内部用的仍是 `ctx.fs`。
- 它的**文件读不做工作区约束是刻意设计**（`:6-9`），我们要的恰恰相反 → 用它并不能省掉
  §5.1 的授权逻辑。
- 它的行分页（`read`）对「预览 markdown」很合适，但**行号 1-based、按行切**
  （`lib/types/types.d.ts:35-40`），而手机需要的是**可断点续传的字节窗口**；
  `readBytes` 虽然给了字节窗口，但语义是「浏览器资源系统」的，`absolutePath` 也是
  `processPath` 直出（`lib/index.js:610-616`），会把主机绝对路径回给手机（§5.1 的信息暴露考量）。

> **结论**：`workspaceFiles` 是**同类需求的官方先例**（可引用其命名与限额），
> 但不是一个好的**直接调用**目标。**建议桥直接架在 `ctx.fs` 上**，
> 错误码命名沿用 `file/...`（风格对齐 `workspace-file/...`）。

### 2.4 候选 C：`ctx.fileUploads`（`@deepseek-ai/dsh-client-file-upload`）

服务名 **`fileUploads`**：`dsh-client-file-upload/lib/types/index.d.ts:10-13`；
类 `FileUploads extends TypertRemoteService`（`:23`），`super(ctx, "fileUploads")`（`lib/index.js:167`）。
模块自述：**"Host file-upload service: streamed intake and Session-owned staged receipts"**（`:1`）。

**公开方法**【已核实】`dsh-client-file-upload/lib/types/index.d.ts`：

| 方法 | 行号 | 方向 |
|---|---|---|
| `upload(agent, request: EncodedFileUploadRequest, signal) => Promise<FileUploadValue>` | `:42` | 上传 |
| `uploadStream({sessionId, data: AsyncIterable<Uint8Array>, signal?, name?}) => Promise<FileUploadValue>` | `:48-53` | 上传 |
| `resolve(agent, receiptId) => FileAttachmentRef \| undefined` | `:60` | 把 receipt 解析成**引用**，不返回字节 |
| `bindPrompt` / `retirePrompt` / `registerAgentResolver` | `:69` / `:75` / `:34` | 生命周期 |

→ **没有任何读 / 下 / 取字节的方法**。它只把字节写进 `ctx.attachments` 并产出 receipt。

**旁证**：真正能读回字节的是 `ctx.attachments`（`dsh-attachment/lib/types/index.d.ts:1`），
它对**已上传的附件**提供 `readFileStream(ref, signal): AsyncIterable<Uint8Array>`（`:114`）与
`readImage`（`:81`）、`imageHostPath`（`:88`）；但入参是 **`FileAttachmentRef`（内容寻址引用）**，
**与「会话工作区里的一个文件路径」没有关系** —— 交付物不是附件。

> **结论**：`ctx.fileUploads` **不适用**于「按会话工作区读一个交付物文件」。
> 本仓库 bridge 已经把它用在正确的方向上（上传，`packages/dsh-mobile-bridge/src/attachments.ts:49-55`）。

### 2.5 三缝对比表与推荐

| 维度 | **A. `ctx.fs`**（dsh-fs） | B. `ctx.workspaceFiles` | C. `ctx.fileUploads` |
|---|---|---|---|
| 服务名 | `fs`（`dsh-fs/.../index.d.ts:15-18`） | `workspaceFiles`（`dsh-api-workspace-files/.../index.d.ts:28-31`） | `fileUploads`（`dsh-client-file-upload/.../index.d.ts:10-13`） |
| 读单窗口字节 | ✅ **`readByteRange`**（`dsh-fs/.../index.d.ts:197-200`） | ✅ `readBytes`+`range`（`lib/types/index.d.ts:91`） | ❌ 无 |
| 读整文件（带上限） | ✅ `readBytes(target,signal,maxBytes)`（`:183`） | ✅ `readBytes` 无 range（`lib/index.js:462-469`） | ❌ 无 |
| 按行读文本 | ⚠️ 只有 `streamText`（`:172`），行分页要自己做 | ✅ `read` 1-based 行页（`lib/types/index.d.ts:82`） | ❌ 无 |
| symlink 判定 | ✅ `lstat`（`:153-155`） | ✅ 内部用（`lib/index.js:567`） | ❌ 无 |
| **显式工作区包含判定** | ✅ **`contains(parent,child)`**（`:131`） | ⚠️ **仅目录**（`lib/index.js:576-583`）；文件读**刻意不查** | ❌ 无 |
| 天然工作区约束 | ❌ 无（沙箱只管 mutation，`dsh-fs-sandbox/.../index.d.ts:48,65,79`） | ❌ 文件读无（`lib/types/index.d.ts:6-9`）；✅ 目录有 | ❌ 无 |
| 大小上限 | 调用方传参（无默认） | ✅ 配置默认 `maxBytes=2 MiB` / `maxFileBytes=32 MiB`（`lib/index.js:384-385`） | n/a |
| 类型化错误码 | ✅ `FsErrorCode` 13 个（`dsh-fs/.../types.d.ts:162`） | ✅ `workspace-file/*` 7 个（`lib/types/types.d.ts:139-173`） | ✅ `attachment/*` |
| 会话 → 工作区根解析 | ❌ 要自己解析 | ✅ 内置（`lib/index.js:398-416`） | ❌ |
| 与 bridge 的耦合成本 | 低（加 `fs` 到 inject 或用 `ctx.get("fs")`） | 中（Typert Remote 服务） | n/a（无读接口） |

**推荐（明确）**：

> **用 `ctx.fs`（候选 A）作为 `file/*` 的字节读取缝。**
>
> 理由（全部基于上表已核实事实）：
> 1. 它是**唯一**同时提供「单窗口字节读 + 整文件带上限读 + symlink 判定 + 显式 `contains()` + 类型化错误码」
>    的缝；`workspaceFiles` 内部也架在它之上（`dsh-api-workspace-files/lib/index.js:453,463`）。
> 2. 「窗口读不缓冲整文件」的契约（`dsh-fs/.../index.d.ts:184-196`）**正是分片下发的硬件基础**：
>    主机侧不需要任何下载状态、不需要暂存区、不需要 TTL。
> 3. 它**不**替我们做工作区约束 —— 这是**优点**：本需求的正确边界不是「工作区」而是「本会话声明过的交付物」
>    （§5.1），一个自带错误约束的缝反而是阻碍。
> 4. `workspaceFiles` 的**限额数值**（2 MiB / 32 MiB）与**错误码命名**（`workspace-file/*`）
>    可以直接抄，但不必调它。
>
> 实现上：在 `packages/dsh-mobile-bridge/src/index.ts:29` 的 `inject` 里加 `"fs"`，
> 或用现成的 `optionalService<T>(name)` 模式（`packages/dsh-mobile-bridge/src/bridge.ts:972-984`）
> 可选获取 —— 后者更符合本仓库「profile 可能没组合某服务」的既有约定
> （对照 `attachment` 能力条件开关：`bridge.ts:1003`）。

**会话工作区根从哪来**【已核实】：

- 权威路径：`ctx.get("sessions").get(sessionId)?.header.cwd`
  — `dsh-session/lib/types/index.d.ts:27-28`（`sessions: SessionStore`）、`：491`（`get(id): Session | undefined`）、
  `:150`（`Session.header`）、`dsh-session/lib/types/types.d.ts:70`（`SessionHeader.cwd?: string`，
  注释「Absolute working directory the session was created in」）。
  `dsh-api-workspace-files` 用的正是这一条（`lib/index.js:406`）。
- 冷会话（`get()` 返回 `undefined`）：官方回退到 `sessionPersistence.stat(sessionId)?.header`
  （`dsh-api-workspace-files/lib/index.js:407-409`）。
- 本仓库已有等价物但**不是权威**：`SessionSummary.cwd` 来自 `session/list` 行
  （`packages/dsh-mobile-bridge/src/sessions.ts:201`），而 `SessionControllerLike`
  **没有**「按 sessionId 取头部」的方法（`packages/dsh-mobile-bridge/src/sessions.ts:44-56`）。
  → 次优方案是 `sessionController.list()` 后按 id 匹配，或 `page()` 拿 `request/header` 事件。
- **【推断】**：`sessions.get()` 是首选；若 Profile 未组合 `sessions`，用 `session/list` 行的 `cwd` 兜底，
  并在 `hello_ok.caps` 里条件性关闭 `file/*`（模式同 `bridge.ts:998-1003`）。

---

## 3. 本仓库 bridge 现有帧与限额机制

### 3.1 帧上限与方向

**【已核实】** `packages/mobile-protocol/src/constants.ts`：

| 常量 | 值 | 行号 |
|---|---|---|
| `DEFAULT_LIMITS.maxFrameBytes` | **1 MiB** | `constants.ts:7` |
| `pingIntervalMs` / `pongTimeoutMs` / `idleTimeoutMs` / `reqTimeoutMs` | 25s / 10s / 75s / 15s | `constants.ts:8-11` |
| `maxInFlight` | 16 | `constants.ts:12` |
| `pendingRetentionMs` | 3600000 | `constants.ts:13` |
| `attachmentMaxBytes` | **20 MiB** | `constants.ts:20` |
| `attachmentChunkBytes` | **96 KiB（原始字节）** | `constants.ts:21` |
| `attachmentMaxCount` | 6 | `constants.ts:22` |
| `attachmentTtlMs` | **30 min** | `constants.ts:23` |
| `MAX_INBOUND_FRAME_BYTES` | **256 KiB**（手机→bridge） | `constants.ts:113` |
| `DEFAULT_SNAPSHOT_MAX_BYTES` | 192 KiB | `constants.ts:128` |
| `OUTBOUND_BUFFER_MAX_BYTES` / `OUTBOUND_BUFFER_MAX_FRAMES` | 2 MiB / 2000 | `constants.ts:142-143` |
| `MAX_CONNECTIONS_PER_HOST` | 8 | `constants.ts:144` |

`attachmentChunkBytes` 的取值理由（可复用于 `fileReadChunkBytes`）【已核实】`constants.ts:14-19`：

> "`attachmentChunkBytes` is the RAW byte count of one `attachment/chunk`; its base64 form plus the JSON
> envelope must still fit the 256 KiB inbound frame ceiling (§2.4), so 96 KiB is the ceiling the bridge
> accepts"

**出站硬闸门**【已核实】`packages/dsh-mobile-bridge/src/transport.ts:302-323`：

```ts
send(frame: OutboundFrame): boolean {
  if (this.socket.readyState !== RealWebSocket.OPEN) return false;
  const text = encodeFrame(frame);
  if (frameByteLength(text) > this.transport.maxFrameBytes) {
    this.transport.log("warn", "outbound frame exceeds maxFrameBytes; closing connection for resync");
    this.closeWithError(new BridgeError("transport/frame-too-large", "outbound frame exceeds maxFrameBytes"));
    return false;
  }
  ...
}
```

- **超限 = 关闭连接**（`transport/frame-too-large` 属于 `FATAL_CODES`，
  `packages/mobile-protocol/src/errors.ts:165`）—— **不是**可重试的背压。
- 背压另有闸门：`pendingFrames > 2000 || bufferedAmount > 2 MiB` ⇒ `transport/backpressure`
  （`transport.ts:314-318`）。
- `hello_ok.limits` 会下发**实际**的 `maxFrameBytes`：`transport.ts:269`；
  getter：`transport.ts:406-408`。

### 3.2 出站帧预算（已有约定，建议沿用）

**【已核实】** `packages/dsh-mobile-bridge/src/sessions.ts:554-563`：

```ts
private get frameBudgetBytes(): number {
  const limit = this.options.maxFrameBytes ?? DEFAULT_LIMITS.maxFrameBytes;
  return Math.max(16 * 1024, Math.floor(limit * 0.95));
}
```

- 默认 **996 KiB**（1 MiB × 0.95），注释明说是「留出信封/id 开销」。
- 另有一层**交互预算**：`snapshotBudgetBytes = max(16 KiB, min(frameBudgetBytes, snapshotMaxBytes))`
  （`sessions.ts:579-583`），默认 192 KiB。

**对 `file/*` 的直接含义【推断】**：
`file/read` 响应里含 base64，**必须**按 §3.2 的预算反推原始分片上限，不能只按 `maxFrameBytes` 想。
即 `4 × ceil(R/3) + 信封 ≤ frameBudgetBytes`。R = 256 KiB ⇒ base64 ≈ 342 KiB，约占预算 34%，安全。

### 3.3 长内容截断机制（`file/*` **不应**走这条）

**【已核实】** `packages/dsh-mobile-bridge/src/sessions.ts:329-349`：

```ts
/** Recursively cap long string leaves so one event frame stays under the wire limit. */
export function truncateEventLeaves(event, maxString = 128 * 1024) {
  ... value.slice(0, maxString) + "…[truncated]" ...
}
```

- 默认单字符串上限 **128 KiB**，追加 `…[truncated]`；手机侧常量镜像在
  `apps/mobile/src/chat/parse.ts:41`（`TRUNCATION_MARKER`）。
- 另有 `fitPageToBudget`（`sessions.ts:508`）与二分收缩（`sessions.ts:956-966` 区域）。

> **设计红线【推断】**：`file/read` **绝不能**走 `truncateEventLeaves`。
> 那会把「按预算裁短」变成**静默的数据截断**（`dsh-ds`/`workspaceFiles` 都刻意选择「超限报错而不缩短」：
> `dsh-api-workspace-files/lib/types/index.d.ts:48-55`）。
> 文件字节的正确降级是**报错 + 让手机用更小窗口重试**。

### 3.4 现有 `attachment/*` 上传实现（分片 / 幂等 / TTL / 作用域）

实现：`packages/dsh-mobile-bridge/src/attachments.ts`（689 行）；帧定义：
`packages/mobile-protocol/src/methods.ts:247-257`（args）、`:302-314`（values）。

**作用域**【已核实】：

- 每个操作都要求 `AttachmentScope {deviceId, bindingId}`（`attachments.ts:36-42`），
  `assertScope` 在 deviceId/bindingId 为空时抛 `protocol/not-authenticated`（`attachments.ts:617-621`）。
- 记录键 = `deviceId \0 bindingId \0 uploadId`（`attachments.ts:189-191`）。
- 引用 `attachmentId` 时**三方同时校验** `deviceId + bindingId + sessionId`，越权与不存在**故意不可区分**
  （`attachments.ts:474-483`，注释「Foreign and unknown ids are indistinguishable on purpose.」）。

**分片与幂等**【已核实】：

| 行为 | 实现 | 行号 |
|---|---|---|
| `begin` 幂等续传：同 `uploadId` + 同参数 → 返回 `received`/`nextIndex` | `attachments.ts:289-308` | 返回体 `:301-307` |
| 参数不一致 → `attachment/conflict` | `attachments.ts:292-300` | |
| 已过期 → `attachment/expired`；已提交 → `attachment/conflict` | `attachments.ts:290-291` | |
| `begin` 拒绝 `byteLength > attachmentMaxBytes` | `attachments.ts:280` | |
| 并发上传上限 24 → `attachment/too-large` | `attachments.ts:310-312`（`DEFAULT_MAX_ACTIVE_UPLOADS = 24`，`:158`） | |
| 全局暂存 64 MiB → `attachment/too-large` | `attachments.ts:313-315`（`DEFAULT_MAX_STAGED_BYTES = 64*1024*1024`，`:159`） | |
| `chunk` 重发同 index + 同 base64 → 幂等返回当前进度 | `attachments.ts:362-364` | |
| `chunk` index 不连续 → `attachment/invalid-chunk` | `attachments.ts:365-367` | |
| 先按 base64 长度上界拦（避免恶意分配） | `attachments.ts:368-373`（`4*ceil(chunkBytes/3)`） | |
| decode 后超 `chunkBytes` → `attachment/invalid-chunk` | `attachments.ts:381-383` | |
| 累计超声明 `byteLength` → `attachment/too-large` | `attachments.ts:384-386` | |
| `commit` 幂等（同 id）、在途去重、不完整拒绝 | `attachments.ts:407`、`:408`、`:409-411` | |
| `abort` 幂等（未知/已提交均为成功 no-op）、与 commit 竞争时丢弃结果 | `attachments.ts:425-439`（`:430-432`、`:436`） | |
| TTL 到点释放内存 + 保留 tombstone `expiryGraceMs = 10 min` | `attachments.ts:627-638`（`:160`） | |
| 图片留在内存做 canonical base64；文件在 `commit` 时一次性流给 `fileUploads` | `attachments.ts:531-568`（`:545-549`） | |
| 显示名净化：只取最后一段、去控制字符、截 255 | `attachments.ts:161-179`（`:162`） | |

**限额来源**：`DEFAULT_LIMITS`（`attachments.ts:227-232`，对应 `constants.ts:20-23`），
由 bridge 注入时显式传入（`packages/dsh-mobile-bridge/src/bridge.ts:445-448`）。

**`fileUploads` 的结构化适配（值得照抄的「不按名字 import DSH 包」纪律）**【已核实】
`attachments.ts:44-55`：

```ts
/**
 * Structural view of the DSH Host `fileUploads` service. We intentionally do not
 * import `@deepseek-ai/*` packages by name: the bridge must keep loading on DSH
 * versions whose type layout differs, and only the shape used here is required.
 */
export interface FileUploadsLike { uploadStream(input: {...}): Promise<{receiptId: string; file?: unknown}>; }
```

→ `file/*` 也应定义一个 `FileSystemLike`（只含 `resolve/lstat/stat/contains/readByteRange/readBytes/processPath`），
**不 import `@deepseek-ai/dsh-fs`**。

**事件/方法注册点**【已核实】：
`bridge.ts:964-965` 未知方法 → `protocol/unknown-method`；
新增 case 加在 `switch (frame.method)`（`bridge.ts:793` 起）之内即可。
能力开关：`BRIDGE_CAPABILITIES`（`constants.ts:47-86`）与 `capabilities()` 的条件过滤
（`bridge.ts:991-1007`，`attachment` 的条件在 `:1003`）。
错误码必须登记在 `ERROR_DEFINITIONS`（`errors.ts:17-114`），否则 `BridgeError`
会退化为「message = code」（`errors.ts:124-129`）。

### 3.5 §3 结论：反向下载应复用 `attachment/*` 分片，还是新增更简单的分帧？

> **建议：新增独立的 `file/*` 帧，不复用 `attachment/*`。**

**理由（每条都基于 §3.4 的已核实事实）**：

1. **方向相反，语义无法共享。** `attachment/*` 是「客户端先声明 `byteLength` → 主机把它**全部缓冲**
   （`attachments.ts:136` 的 `chunks: Uint8Array[]`、`:388` 的 push）→ 一次 `commit`」的上传状态机。
   下载是「主机持有文件 → 客户端按窗口拉取」。让手机「声明」一个它从没见过的文件的长度是无意义的。
2. **复用会立刻撞上 64 MiB 暂存墙与 30 分钟 TTL。** 预览会占用 `reservedBytes`
   （`attachments.ts:313-315`、`:648-652`），且记录会随 TTL 过期（`attachments.ts:630-633`）——
   一个纯只读预览**不该**有 TTL，也不该和用户上传抢内存预算。
3. **`attachmentId` 没有下游消费者。** 上传的终态是「一个可被 prompt 引用的 `attachmentId`」
   （`attachments.ts:570-585`），预览不需要产生任何东西。复用会把一条只读路径拖进 prompt 引用模型。
4. **offset/length 窗口天然无状态、天然幂等、天然支持断点续传**，比 `index`/`nextIndex`
   的追加式分片更简单（见 §4.7 对比）：重发同一个 `(offset, length)` 直接得到同样的字节，
   主机**没有任何下载会话状态**要维护，因此不需要 `attachment/begin` 那样的显式状态机。
5. `attachment/*` 的存在理由是**手机→主机的字节流**；本仓库 bridge 已经把它做对了
   （`attachments.ts:1-21` 的模块头说明）。反向通道应该是一个**独立、更薄**的机制。

**但要复用的东西**：
- **限额命名风格**与「`hello_ok.limits` 下发、客户端不得越界」的约定（`constants.ts:14-23`）；
- **作用域绑定**：`{deviceId, bindingId, sessionId}` 三方校验（`attachments.ts:474-483`）；
- **错误码 namespace 风格** `xxx/yyy`（`errors.ts:43-48`）；
- **日志纪律**：只记 id 与字节数，「**never payload bytes**」（`attachments.ts:83-84`、`:586-589`）；
- **结构化接口而非 import DSH 包**的纪律（`attachments.ts:44-55`）；
- **base64 长度先拦再 decode** 的防分配攻击手法（`attachments.ts:368-373`）。

---

## 4. `file/*` 帧草案

> 风格对齐 `docs/shared/protocol.md`（**只引用小节号，不引用行号**）：
> §2.4 帧格式与上限、§4.2 RPC 帧、§4.3 错误码表、§4.4 幂等与重试矩阵、§4.5 顺序保证、
> §5.10 附件（能力/限额/状态机三段式）、§5.7.1 字节预算、§6.2.1 展示契约、§8.3 逐请求吊销。
>
> 本节所有数值型建议均标注【推断】（设计选择），所有约束型事实均标注来源行号。

### 4.1 能力与限额

- `hello_ok.caps` 含 **`"file"`** 才可用。手机在没有该能力时不得展示「预览交付物」入口。
  【推断】（模式对齐 `CAP_ATTACHMENT`：`constants.ts:82,89`）
- 能力条件性下发：当 Profile 未组合 `fs`（或无法解析会话工作区根）时必须**不**广告，
  手机回退到「只显示文件名，不可点开」。【推断】（模式对齐 `bridge.ts:998-1003`）
- 无线程内 HTTP 路由：沿用 protocol §2.4 的既有纪律
  （「附件以 JSON + 标准 base64 分片传输（§5.10），**不另开 HTTP 路由**」）。
  【已核实，语义引用 §2.4】

建议新增 `limits` 字段（默认值，服务端可收窄）：

| limit | 建议默认 | 含义 | 取值依据 |
|---|---|---|---|
| `fileReadChunkBytes` | **256 KiB**（原始字节） | 一个 `file/read` 窗口的原始字节上限；base64 后约 342 KiB | 【推断】须满足 `4·⌈R/3⌉ + 信封 ≤ frameBudgetBytes`；`frameBudgetBytes = ⌊0.95·maxFrameBytes⌋ = 996 KiB`（`sessions.ts:560-563`）；也远低于上游 `workspaceFiles.maxBytes` 的 2 MiB（`dsh-api-workspace-files/lib/index.js:384`） |
| `fileMaxBytes` | **64 MiB** | 单个可下文件的**总大小**上限；超出 ⇒ `file/too-large`，不做全量下载 | 【推断】数值参考 `attachmentMaxBytes = 20 MiB`（`constants.ts:20`）与 `workspaceFiles.maxFileBytes = 32 MiB`（`dsh-api-workspace-files/lib/index.js:385`）；取 64 MiB 允许 Office/PDF 但拒绝 GB 级 |
| `fileListMaxItems` | **64** | `file/list` 单次返回的声明条目上限 | 【推断】对齐 `present` 的 `maxFiles=8` × 多个 turn；`workspaceFiles.maxEntries=2000`（`:387`）过宽 |
| `filePreviewMaxBytes` | **8 MiB** | 「可预览」判定的文本/文档大小阈值；超过仍可下载但手机应提示 | 【推断】 |
| `fileReadMaxInFlight` | **4** | 每连接同时在途的 `file/read` 数 | 【推断】见 §4.8 的缺口提示：`maxInFlight=16`（`constants.ts:12`）目前**未被任何代码强制**（全仓检索仅命中常量与生成物） |

> 注意：`hello_ok.limits` 的类型 `Limits`（`packages/mobile-protocol/src/constants.ts:26-38`）
> 与 `DEFAULT_LIMITS`（`:6-24`）需同步新增字段；`transport.ts:269` 与 `bridge.ts:798`
> 都是 `{...DEFAULT_LIMITS}` 展开，因此新增字段自动随 `hello_ok` 下发。
> 【已核实】`transport.ts:269`、`bridge.ts:798`

### 4.2 `file/list`（按会话列出可预览交付物）

> **定位说明**：`file/list` 的**真正职责不是 UI 便利，而是授权来源**（§5.1）：
> 它就是「本会话声明过哪些交付物」的权威投影。手机端虽然已能从事件流自行折叠出列表
> （`apps/mobile/src/chat/parse.ts:67`），但那只是 UI；**授权判定必须在主机侧做**，
> 所以主机需要一个等价的能力。

**请求**

```jsonc
{"t":"req","id":"c_40","method":"file/list","args":{
  "sessionId":"s_01",
  "turnWindow": 50,        // 可选：只看最近 N 个 turn 的声明
  "maxItems": 64           // 可选：不得超过 limits.fileListMaxItems
}}
```

**返回**

```jsonc
{"t":"res","id":"c_40","ok":true,"value":{
  "sessionId":"s_01",
  "workspaceRoot":"D:\\dev\\agentPrograms\\dsh_mobie",  // 可选：会话 cwd；解析失败则省略
  "items":[
    {"seq":2091,"turn":12,"callId":"call_...","index":0,
     "path":"D:\\dev\\agentPrograms\\dsh_mobie\\docs\\report.md",
     "name":"report.md","description":"调研报告",
     "previewable":true,"bytes":20480,
     "inWorkspace":true,"declared":true}
  ],
  "truncated": false
}}
```

字段语义：

| 字段 | 说明 |
|---|---|
| `seq` / `turn` / `callId` / `index` | **授权坐标**：`deliverables/presented` 事件的 `seq`、其 `data.turn`、`data.callId`、以及该文件在 `data.files` 中的下标。等价于官方 Web 客户端的 `(sessionId, seq, index)`（`dsh-client-ui-deliverables/lib/client.js:311-317`） |
| `path` | 主机解析后的**绝对**路径（`ctx.fs.processPath`，`dsh-fs/lib/types/index.d.ts:106`）。**【推断】** 是否回传绝对路径是个取舍：方便直显，但暴露主机目录结构；也可只回 `name`，让手机永远用坐标取字节（更保守，推荐） |
| `description` | 原样透传（`dsh-tool-present/lib/types/types.d.ts:8`） |
| `previewable` | 主机判定的「是否适合预览」（非二进制、在大小阈值内）。**这是手机显示「预览」按钮的唯一依据** |
| `bytes` | 来自 `ctx.fs.stat()` 的 `FsInfo.size`（`dsh-fs/lib/types/types.d.ts:73`）；**可能缺省**（后端报不出时） |
| `inWorkspace` | `ctx.fs.contains(rootTarget, target)`（`dsh-fs/lib/types/index.d.ts:131`） |
| `declared` | 恒为 `true`（本列表来源就是声明）；保留字段便于未来合并「工作区内可浏览文件」两个来源 |
| `truncated` | 是否因 `maxItems`/`turnWindow` 截断 |

**主机实现路径**【推断，基于已核实原语】：

1. `sessionController.page({sessionId, ...})`（`packages/dsh-mobile-bridge/src/sessions.ts:52`）
   取一个有界事件窗口（复用 `fitPageToBudget`，`sessions.ts:508`）。
2. 过滤 `record.event.type === "deliverables/presented"`（`SessionRecord.event` 的用法可对照
   `packages/dsh-mobile-bridge/src/sessions.ts:389`），用 §1.5 的
   `isPresentedData` / `isPresentedFile` 同构校验（`dsh-client-ui-deliverables/lib/client.js:299-303,323-327`）。
3. 按 `path` 去重，**保留最新 turn** 的声明。
4. 逐个 `lstat` + `resolve` + `stat`（`dsh-fs/lib/types/index.d.ts:153-155,94-97,138`），
   组装 `bytes` / `previewable` / `inWorkspace`。
5. 已消失的文件：【推断】建议**保留条目但标记 `absent:true`**（而不是静默丢弃），
   因为手机端已经显示了卡片；静默丢弃会造成「点击后莫名其妙消失」。

**为什么不建议把「工作区内所有文件」也列进来**【推断】：
那会把一个「交付物预览」需求膨胀成「远程文件浏览器」，暴露面完全不同量级，
且 `workspaceFiles.list` 已经是那条路的官方形态（`dsh-api-workspace-files/lib/index.js:495-514`）。

### 4.3 `file/stat`

**请求**

```jsonc
{"t":"req","id":"c_41","method":"file/stat","args":{
  "sessionId":"s_01",
  "target":{"seq":2091,"index":0},          // 主形式：授权坐标
  // "target":{"path":"docs/report.md"},    // 次形式：显式路径（受 §5.1 判定约束）
  "expectedVersion":"v_..."                 // 可选：已知 version 时用于「未变化」判定
}}
```

**返回**

```jsonc
{"t":"res","id":"c_41","ok":true,"value":{
  "path":"D:\\...\\report.md",
  "name":"report.md",
  "bytes":20480,
  "version":"v_...",                          // FsInfo.version，不透明
  "modified":false,                           // 相对 expectedVersion
  "previewable":true,
  "kind":"text",                              // "text" | "binary" | "unknown"
  "inWorkspace":true,                         // 声明即能力的差异化提示依据（评审后补，§5.1）
  "eof":true                                  // bytes 可知时为 true；不可知则省略
}}
```

- `version` 来自 `FsInfo.version`（`dsh-fs/lib/types/types.d.ts:69`）。
  **文档明确要求消费者不得解释它**（`dsh-fs/lib/types/types.d.ts:23-28`）——手机只能原样回传。
- `kind` 判定【推断】：读首个窗口（建议 4 KiB）用 `readByteRange`
  （`dsh-fs/lib/types/index.d.ts:197-200`）并检查 NUL，镜像 DSH 自己的启发式
  （`dsh-fs-local/lib/index.js:373` 的 `BINARY_SAMPLE_BYTES` / NUL 检查；另见
  `dsh-api-workspace-files/lib/index.js:430` 的「页内 NUL ⇒ not-text」）。
  **不要用扩展名猜**（本仓库无扩展名表，且 DSH 自己也用内容判定）。

### 4.4 `file/read`（分片）

**请求**

```jsonc
{"t":"req","id":"c_42","method":"file/read","args":{
  "sessionId":"s_01",
  "target":{"seq":2091,"index":0},
  "offset":0,                 // 0-based 字节偏移；默认 0
  "length":262144,            // 请求的最大字节数；默认且上限 limits.fileReadChunkBytes
  "purpose":"preview",        // "preview"（默认）| "download"
  "expectedVersion":"v_..."   // 可选：与主机当前 version 不符 ⇒ file/conflict（TOCTOU 防护）
}}
```

**返回**

```jsonc
{"t":"res","id":"c_42","ok":true,"value":{
  "path":"D:\\...\\report.md",
  "offset":0,
  "data":"<标准 base64（带 = padding）>",
  "length":262144,             // data decode 后的实际字节数
  "version":"v_...",           // 本次读取所依据的版本（stat 时点）
  "bytes":20480,               // 文件总大小（后端能报时）
  "eof":false,
  "kind":"text"
}}
```

规则：

1. **只传字节，绝不传「主机解码后的文本」。** 理由【已核实 + 推断】：
   - 文本窗口会**切断多字节 UTF-8 码点**。DSH 自己把跨块解码的所有权放在后端
     （`dsh-fs/lib/types/index.d.ts:164-172`：「The backend owns cross-chunk UTF-8 decoding」），
     但 `streamText` **不支持从任意 offset 起读**，所以主机侧无法既 seek 又保证码点完整。
   - 传字节让手机自己解（JS/原生都能做），且同一帧同时服务「预览」与「保存到手机」。
   - 【推断】若确实需要文本模式，正确做法是主机端用 `TextDecoder({stream:true})` 语义
     **回退到完整码点边界**并额外返回 `nextOffset`，而不是假装 `length` 就是文本长度。本文**不**纳入 v1。
2. `length` 超过 `fileReadChunkBytes` ⇒ **拒绝**（`file/too-large`），**不缩短**。
   依据：这一「拒绝而非静默缩短」的纪律来自 `dsh-api-workspace-files` 的
   `resolveWindow`（`lib/index.js:546-558`）与 `Config` 文档（`lib/types/index.d.ts:48-55`）。
3. `offset` 为 0-based 且允许 == 文件末尾（返回空 `data`、`eof:true`）：
   契约同 `readByteRange`（`dsh-fs/lib/types/index.d.ts:184-196`）。
4. `offset + length` 必须是安全整数，否则 `protocol/args-invalid`。
   依据：`dsh-api-workspace-files/lib/index.js:549`。
5. `purpose:"preview"` 且 `kind === "binary"` ⇒ `file/binary-unsupported`（§4.6）。
   `purpose:"download"` 永远允许（在 `fileMaxBytes` 内）。
6. `expectedVersion` 与当前 `version` 不符 ⇒ `file/conflict`（**不是** `file/not-found`）。
   【推断】理由：文件被改写了，手机重取 `file/stat` 即可；区分二者能让手机给出正确提示。
7. **分片上限与总大小是两件事**：`fileMaxBytes` 限制的是**文件总大小**（由 `stat().size` 判定，
   或对 size 不可知的后端退化为「累计读取超过上限 ⇒ 拒绝」）。
   注意 `readByteRange` 本身**不知道文件总大小**，所以这道判定必须由 `file/stat` 先行。
   【已核实】`readByteRange` 契约见 `dsh-fs/lib/types/index.d.ts:197-200`。

### 4.5 `file/read/abort`

**请求**

```jsonc
{"t":"req","id":"c_43","method":"file/read/abort","args":{
  "sessionId":"s_01",
  "target":{"seq":2091,"index":0}     // 或 {"path":"..."}
}}
```

**返回**

```jsonc
{"t":"res","id":"c_43","ok":true,"value":{}}
```

**语义（必须写清楚，否则会误导实现者）**：

- 本设计的 `file/read` 是**无状态**的（§3.5 理由 4）：主机不缓存任何下载会话，
  `readByteRange` 只做一次有界窗口读（`dsh-fs/lib/types/index.d.ts:184-196`）。
  因此 **`file/read/abort` 对服务端状态没有任何可观察影响**。
- 它唯一可能的用途：取消**同一连接上仍在途**的 `file/read`（协作式取消）。
  【推断】实现上即对该 session 的在途读发起 `AbortSignal.abort()`。
- 因此建议：**定义为幂等 no-op，永远返回 `{}`**，
  并在 protocol 里明写「不要求实现者维护下载状态；未知坐标也是成功 no-op」。
  依据（风格对齐）：`attachment/abort` 就是「未知/已提交均为成功 no-op」
  （`packages/dsh-mobile-bridge/src/attachments.ts:425-439`，注释 `:430-432`）。
- **【推断】替代方案**：也可以**不引入** `file/read/abort`，因为窗口有界、单次 15s 超时
  （`reqTimeoutMs`，`constants.ts:11`）内必然结束。若交付方认为「协议对称性」更重要则保留；
  若引入任何形式的窗口缓存（例如为了省 I/O 而缓存上一窗口），**abort 就从可选变成必需**。

### 4.6 错误码 namespace

必须新增到 `ERROR_DEFINITIONS`（`packages/mobile-protocol/src/errors.ts:17-114`）。
**未登记会静默退化为「message = code」（`errors.ts:125-126`：
`const definition = ERROR_DEFINITIONS[code]; super(message ?? definition?.message ?? code);`）**。

| code | retryable | 触发 | 上游映射 | details 建议 |
|---|---|---|---|---|
| `file/not-found` | 否 | 坐标/路径无对应声明，或文件已消失 | `FS_NOT_FOUND`（`dsh-fs/lib/types/types.d.ts:162`） | `{path?}` |
| `file/outside-workspace` | 否 | 显式路径形式未通过 §5.1 判定 | 对齐 `workspace-file/outside-workspace`（`dsh-api-workspace-files/lib/types/types.d.ts:150-152`） | `{path}` |
| `file/too-large` | 否 | `length > fileReadChunkBytes`，或 `stat().size > fileMaxBytes` | `FS_TOO_LARGE`（`dsh-fs-local/lib/index.js:389`） | `{path?, limit}` |
| `file/not-regular-file` | 否 | 目标是目录 / 符号链接 / 其它 | `FS_NOT_REGULAR_FILE`（`dsh-fs/lib/types/types.d.ts:162`） | `{path?, kind:'directory'\|'symlink'\|'other'}` |
| `file/binary-unsupported` | 否 | `purpose:"preview"` 且目标非文本 | `FS_NOT_TEXT`（`dsh-fs/lib/types/types.d.ts:162`） | `{path?}` |
| `file/conflict` | 是 | `expectedVersion` 与当前版本不符 | `FS_STALE_VERSION` | `{path?, version}` |
| `file/revoked` | 否 | 授权在读取过程中失效（§5.2） | — | `{}` |
| `file/unavailable` | 否 | Profile 未组合 `fs`，或无法解析会话工作区根 | — | `{}` |
| `file/args-invalid` | 否 | 坐标/offset/length 形状非法 | 可复用 `protocol/args-invalid`（`errors.ts:31`） | `{field}` |

要点：

- **`file/revoked` 与 §5.2 的关系**：逐请求闸门（`bridge.ts:769-790`）已经覆盖「新请求」；
  但**在途**的读在吊销发生后应返回 `file/revoked`。参照既有做法：
  交互答复在吊销时被换成更具体的 `interaction/revoked`（`bridge.ts:777-780`）。
  【已核实】`interaction/revoked` 的定义在 `errors.ts:98`。
- `file/outside-workspace` 与 `file/not-found` **必须区分**：前者说明「存在但无权限」，
  后者说明「不存在」。**但【推断】更保守的做法是让越权与不存在不可区分**（都回 `file/not-found`），
  理由是本仓库已有先例：附件引用时「Foreign and unknown ids are indistinguishable on purpose」
  （`packages/dsh-mobile-bridge/src/attachments.ts:481-483`）。
  建议：**路径形式**回 `file/outside-workspace`（便于调试），**坐标形式**一律 `file/not-found`
  （坐标本身就不该越权，泄露「别的会话有这条声明」毫无必要）。
- 【推断】`FATAL_CODES`（`errors.ts:153-169`）**不要**加入任何 `file/*`：
  文件读失败是方法级错误，不该关闭连接。

### 4.7 幂等与断线语义

**设计原则：`file/stat` / `file/read` 是无副作用的只读方法，天然幂等；不需要客户端生成任何 id。**
对齐 protocol §4.4 中「只读，安全」那一行的既有约定。

| 操作 | 自动重试 | 身份键 | 规则 |
|---|---|---|---|
| `file/list` | ✅ | 无 | 只读；重连后可重发 |
| `file/stat` | ✅ | `(sessionId, target)` | 只读；结果可能随时间变化，不作为授权缓存 |
| `file/read` | ✅ | `(sessionId, target, offset, length, expectedVersion?)` | **同一参数重发必须返回同一字节窗口**（同 `version` 前提下）。返回 `version` 让手机能判断「我拼的这几片是不是同一版」。**若中途 `version` 变了 ⇒ `file/conflict`，手机必须丢弃已拼分片重来。** |
| `file/read/abort` | ✅ | `(sessionId, target)` | 幂等 no-op（§4.5） |

**断线语义**【推断】：

- 下载**不跨连接续传状态**。断线重连后手机凭自己手里的 `(target, nextOffset)` 重新发
  `file/read`。这是无状态设计的直接红利：**主机不需要 `attachment/begin` 那样的 resume 接口**。
- 这一点与 `attachment/begin` 的幂等续传（`attachments.ts:289-308`）形成对比：
  上传必须续传是因为主机的**内存暂存**是会话状态；下载没有暂存，所以不需要。
- **TOCTOU**：`file/stat` 与随后的 `file/read` 之间文件可能被改写。
  靠 `expectedVersion` 在**每个窗口**上都校验来闭环（§4.4 规则 6）。
  【已核实】版本令牌的用途就是这个：`dsh-fs/lib/types/types.d.ts:23-28`。
- 【推断】订阅与下载的顺序无关：protocol §4.5 已声明「`res` 与推送帧之间无因果顺序保证」，
  所以手机不能假设「先收到 `deliverables/presented` 事件才能 `file/read`」——
  若用坐标形式，主机自查事件日志，与手机是否收到该事件无关（这反而更稳）。

### 4.8 顺序与并发

- 每个 `file/read` 是独立 `req/res`，**无跨帧排序要求**（protocol §4.5）。
- 手机应当**串行化同一 target 的窗口请求**（否则同一版本的多个窗口可乱序到达，浪费流量但不致命）。
- **【已核实 + 缺口提示】**：全仓检索 `maxInFlight` 只命中 `constants.ts:12,32` 与生成物
  （`packages/mobile-protocol/lib/constants.js:10`、`constants.d.ts:10,29`），
  **没有任何代码强制它**。同时 `transport/rate-limited`（`errors.ts:35`）只在
  「连接数超限」时使用（`transport.ts:114-115`、`:467`），**没有按方法的请求限速**。
  → 【推断】`file/read` 循环是一个**新的资源消耗面**（每次窗口读都是一次真实磁盘 I/O），
  建议在实现时补一个每连接 `file/read` 在途上限（`fileReadMaxInFlight`，§4.1）。

### 4.9 大文件 / 二进制策略

**结论【推断，基于 §1、§2 的已核实事实】：限制「可预览类型」，但**不**限制「可下载」——
两者用同一个 `file/read`，靠 `purpose` 区分。**

| 场景 | 判定 | 行为 |
|---|---|---|
| 文本/文档（`.md`、`.txt`、`.json`、源码…） | `kind:"text"` 且 `bytes ≤ filePreviewMaxBytes` | `previewable:true`；`purpose:"preview"` 可用 |
| 文本但很大（> `filePreviewMaxBytes`） | `kind:"text"`，`previewable:false` | 手机显示「文件过大，仅可下载」 |
| 二进制（NUL 采样命中） | `kind:"binary"`（依据 `dsh-fs-local/lib/index.js:373`） | `purpose:"preview"` ⇒ `file/binary-unsupported`；`purpose:"download"` 可用 |
| 超过 `fileMaxBytes` | `stat().size > fileMaxBytes` | `file/too-large`，**不做全量下载**（但允许 `previewable` 的文本按窗口预览？——**建议不允许**，避免两套语义） |
| Office / PDF | `kind:"binary"`（内容里通常有 NUL / 非 UTF-8） | 走 `download` 分支；手机端本地渲染（与主机无关） |

- **不做服务端转码/转 PDF**：【推断】超出本任务范围。
  【已核实，旁证】DSH 侧确实有 Office 转换能力（包 `dsh-office-to-pdf` 存在于安装包目录列表），
  但那是 Host 侧工具，不是本协议的缝；要不要用它属于产品决策，本文不推荐。
- **不做按行/按页的语义分片**：单一字节窗口 + `offset` 就能覆盖全部场景。
  理由：语义分片（行、页）会引入「不同 kind 有不同分页语义」的复杂度，
  而 `dsh-api-workspace-files` 之所以两者都有，是因为它的消费者是浏览器资源系统（`lib/types/types.d.ts:5-13`）。
- **`eof` 语义**：`offset + data.length >= bytes` 时为 `true`；
  `bytes` 不可知时**省略 `eof`**（不要猜）。依据：`dsh-api-workspace-files/lib/index.js:454`
  正是 `info.size === void 0 ? data.length < length : offset + data.length >= info.size`。

---

## 5. 安全

### 5.1 路径归一化 + 前缀树校验（以及一个必须澄清的授权模型）

**先澄清最重要的一件事（【已核实】，它决定了整个设计）**：

- `present` 只校验「存在 + 是普通文件」，**没有工作区包含校验**：
  `dsh-tool-present/lib/index.js:91-96`（`lstat` → `resolve` → `stat`，只判 `type !== "file"`）。
- 所以**严格「必须落在会话工作区内」会拒绝掉合法交付物**，
  直接废掉本需求（用户提示里的典型例子是 `docs/**`，但模型完全可以 present 工作区外的绝对路径）。
- 官方 Web 客户端的做法也印证这一点：它拿**事件坐标**去打开文件，**不**先做工作区包含判定
  （`dsh-client-ui-deliverables/lib/client.js:311-317`、`lib/index.js:156`）。

**推荐授权模型（三层，逐层收紧）**：

```
第 1 层：连接身份   —— checkConnectionAuthorization（bridge.ts:769）自动继承，见 §5.2
第 2 层：会话声明   —— 目标必须能对应到「本 sessionId 的某条 deliverables/presented 声明」
第 3 层：路径规范化 —— realpath + contains/前缀判定（仅用于显式路径形式与工作区来源）
```

**形式 A（主形式，推荐）：坐标寻址 `{seq, index}`**

- 手机只说「第 seq 条事件的第 index 个文件」，**路径由主机从持久事件日志解析**：
  主机读 `event.data.files[index].path`（`dsh-tool-present/lib/index.js:122` + `dsh-tool-present/lib/types/types.d.ts:6`）。
- **手机无法注入任何路径** ⇒ 路径穿越在这个形式上**不存在**。
- 与官方客户端完全同构（`dsh-client-ui-deliverables/lib/types/presented.d.ts:43`）。
- 必须校验：事件 `type === "deliverables/presented"`、`data` 通过 `isPresentedData` 同构校验
  （`dsh-client-ui-deliverables/lib/client.js:323-327`）、`files[index]` 通过 `isPresentedFile`
  （`lib/client.js:299-303`）、且该事件属于**本次请求的 sessionId**。
- 相对路径（历史遗留声明）在此形式下的解析：**以该会话头部的 `cwd` 为基准**
  （`dsh-session/lib/types/types.d.ts:70`），**不是**以请求方或桥进程的 cwd 为基准。
  依据：`dsh-tool-present/README.md:56`（"retain the viewed Session's original workspace as their base"）。

**形式 B（次形式，可选）：显式 `{path}`**

若确实需要（例如手机要引用工作区里的文件而非交付物），则**必须**：

1. `ctx.fs.lstat(path, {cwd})` 先行，**拒绝 `symlink`**：
   `dsh-fs/lib/types/index.d.ts:139-155`；`FsPathInfo.type` 含 `'symlink'`
   （`dsh-fs/lib/types/types.d.ts:81-88`）。
   理由（原文）："`lstat` lets a consumer reject the path itself before that follow happens"
   （`dsh-fs/lib/types/index.d.ts:141-144`）。
2. `rootTarget = await ctx.fs.resolve(workspaceRoot, {signal})`，
   `target = await ctx.fs.resolve(path, {cwd: workspaceRoot, signal})`，然后

   ```
   if (!ctx.fs.contains(rootTarget, target)) throw file/outside-workspace
   ```

   ——**用 `contains()`，不要自己比字符串前缀。**
   依据：`dsh-fs/lib/types/index.d.ts:124-131`（"Test canonical containment **without exposing or
   parsing backend target keys**"），本地实现 `dsh-fs-local/lib/index.js:798-801`（基于 `path.relative`）。
   官方同类实现可对照：`dsh-api-workspace-files/lib/index.js:576-583`。
3. **绝不解析 `FsTarget.targetKey`**：类型文档明说它「MUST NOT be parsed or assumed to be a local
   absolute path」（`dsh-fs/lib/types/types.d.ts:9-14`）。
4. **绝不用 `displayPath` 做前缀比较**：它可能被后端给出相对路径或 URI
   （`dsh-fs/lib/types/types.d.ts:55-59`）。

**「声明即能力」的精确表述**（建议写进 protocol）：

> 一个文件对某会话可读，**当且仅当**该会话的持久事件日志中存在一条
> `deliverables/presented` 声明指向它（按 realpath 归一化后比对），
> **或**该文件位于该会话的工作区内。
> 前者是本需求的正常路径，后者是防御性补充。

**⚠️ 威胁模型（评审 2026-10-24 补）**：`present` 接受主机任意可读文件（`dsh-tool-present/README.md:30` 明示含 `/tmp`、Downloads），官方 Web 打开路径同样无包含判定、无确认（`dsh-client-ui-deliverables/lib/index.js:144-168`）——「模型可单方面扩大可取文件集合」是**既有 DSH 语义**。但本方案把字节**跨设备传出**（`dsh-api-workspace-files/lib/types/index.d.ts:17-19` 自述更高暴露面），必须加三条防线：
> 1. `file/stat` 返回 `inWorkspace`（上文已补进返回形状）；
> 2. 非工作区交付物的下载由手机侧先弹显式确认（展示完整路径）；
> 3. 审计条目记录 out-of-workspace 标志。

**为什么要在归一化后比对**（而不是原始字符串）：因为 `present` 存的是
`ctx.fs.processPath(target)`（`dsh-tool-present/lib/index.js:99`），
而手机/事件里的 `path` 可能来自历史相对形式；只有两边都过 `ctx.fs.resolve()`
（`dsh-fs/lib/types/index.d.ts:94-97`，本地实现做 realpath：`dsh-fs-local/lib/index.js:175`）
才能保证同一文件同一身份。

**【已核实，重要风险提示】** 本仓库存在一个**对 `realpath` 的全局 monkeypatch**：
`packages/dsh-mobile-bridge/src/patch-realpath.ts:1-12`（改写 `fs.realpathSync` 并
`syncBuiltinESMExports()`）。**路径安全判定不得依赖被打补丁的这一面**：
- 用 `ctx.fs.contains()` / `ctx.fs.resolve()`（DSH 自己的 realpath 路径，`dsh-fs-local/lib/index.js:9,175`），
- 不要在 bridge 里自己写 `fs.realpath` + 字符串比较。
【推断】这既是安全理由，也避免了「补丁行为变化导致授权判定变化」的隐患。

**信息暴露最小化**【推断】：建议 `file/list` / `file/read` 的返回**不回传主机绝对路径**，
或至少在 `hello_ok` 层提供一个「不回传路径」的开关（默认不回传），只回 `name`。
理由：手机只需要展示与取字节；绝对路径会暴露主机目录结构，而
`dsh-api-workspace-files` 之所以回 `absolutePath` 是因为它的消费者是浏览器资源系统，
地址格式就需要该路径（`dsh-api-workspace-files/lib/types/types.d.ts:16-30`）。

### 5.2 与既有逐请求授权的继承

**【已核实】** `packages/dsh-mobile-bridge/src/bridge.ts:765-790`：

```ts
private async handleRequest(connection: MobileConnection, frame: ReqFrame): Promise<ResFrame> {
  const id = frame.id;
  const store = this.store;
  if (store === undefined) return makeResError(id, new BridgeError("internal/bridge-error", "store not ready").toWire());
  const authorization = checkConnectionAuthorization(store.current, connection.bindingId, connection.authEpoch, {
    now: Date.now(),
    authLeaseExpiresAt: connection.authLeaseExpiresAt,
  });
  if (!authorization.ok) {
    // docs/shared/protocol.md §8.3/§8.5 #4: every request re-checks revocation/epoch.
    ...
    return makeResError(id, failure.toWire());
  }
  try {
    const args = frame.args;
    switch (frame.method) {   // ← :793 方法分发
```

- 闸门在 **`switch (frame.method)` 之前**（`bridge.ts:769` vs `:793`），
  注释明写「every request re-checks revocation/epoch」。
- 闸门实现：`packages/dsh-mobile-bridge/src/auth.ts:110-128`
  （`checkConnectionAuthorization`：binding 存在 → 未吊销 → device 未吊销 → epoch 一致 → lease 未过期）。
  失败码：`auth/unknown-binding | auth/binding-revoked | auth/epoch-mismatch | auth/lease-expired`
  （`auth.ts:105`）。
- 吊销后的连接关闭码：`4001`（绑定吊销）/ `4010`（lease 过期）/ `4003`（其他），见
  `bridge.ts:781-788`；交互答复被特化为 `interaction/revoked`（`bridge.ts:777-780`）。

> **结论【已核实 + 推断】**：新增 `file/list` / `file/stat` / `file/read` / `file/read/abort`
> **自动继承**吊销 / epoch / lease 检查，**不需要任何额外代码**。
> 唯一需要补的是**在途读**的吊销反馈（`file/revoked`，§4.6），
> 因为闸门只覆盖「请求进入时」的时点。
> 另外，若未来出现 relay/未认证路径，`assertScope` 式的防御性空值检查仍值得保留
> （对照 `packages/dsh-mobile-bridge/src/attachments.ts:617-621` 的
> `assertScope` 与 `bridge.ts:1009-1014` 的注释理由）。

### 5.3 审计：永不记文件内容

**【已核实，现有纪律】**：

- `attachments.ts:83-84`：日志回调注释 **"Diagnostics only: ids and byte counts, never payload bytes."**
- 实际日志调用只拼 id 与字节数，例如
  `"attachment committed uploadId=... attachmentId=... kind=... bytes=..."`（`attachments.ts:586-589`）。

**要求（建议写进 protocol）**：

- 审计 / 遥测 / 错误 details **一律只记**：`sessionId`、坐标（`seq`/`index`）、
  `offset`、`length`、字节数、`version`、错误码。
- **永不记**：`data`（base64）、文件内容片段、文件绝对路径（或至少默认不记，见 §5.1 的信息最小化）。
- **错误消息不得回显内容**：注意不要像 `dsh-api-workspace-files` 那样把路径拼进消息
  （`lib/index.js:568,581,591`）—— 那是本机 Web UI 场景，跨设备场景应只回结构化 `details`。
- `traceId` 可用于关联（`errors.ts:122,131,140`），但不得携带内容或其哈希以外的可逆信息。

---

## 6. 未找到 / 未核实清单（明确不当作结论）

1. **【未找到】** DSH 侧是否有「跨设备文件下传」的现成实现。
   在 `@deepseek-ai/dsh@0.2.1-rc.2` 的包目录内检索到的最接近物是
   `dsh-api-workspace-files`（本机浏览器只读预览，§2.3），
   没有任何包把文件字节下发到第二个设备。
2. **【未找到】** `deliverables/presented` 事件里除 `path` / `description` 外的任何文件元数据。
   已核实类型定义与 append 点（§1.2）；**没有** `size` / `mediaType` / 内容哈希。
3. **【未找到】** 系统的「可预览类型白名单」。
   DSH 侧只有**内容判定**（NUL / UTF-8，`dsh-fs-local/lib/index.js:373`、
   `dsh-api-workspace-files/lib/index.js:430`），没有扩展名表。
   → 本文 §4.9 的 `previewable` 是**内容判定**，不是扩展名白名单。
4. **【未核实】** `present` 的 `maxFiles` 到底是 4 还是 8。
   `Config` 默认 8（`dsh-tool-present/lib/index.js:8`）与 README（`README.md:42`）一致，
   但入参 description 写 "at most 4 per call"（`dsh-tool-present/lib/index.js:30`）。
   本文**以 8 为运行时事实**（代码路径），但把这条不一致记为 DSH 上游文档缺陷。
5. **【未核实】** `sessions.get(sessionId)` 对**冷会话**的返回值语义（是否返回 `undefined`）。
   官方回退到 `sessionPersistence.stat()` 的事实**已核实**
   （`dsh-api-workspace-files/lib/index.js:407-409`），但本文**没有**直接读到
   `SessionStore.get` 对冷会话的实现，因此「冷会话必须回退 persistence」标记为**推断**。
6. **【未核实】** bridge 侧是否存在其它我未检索到的 host→手机字节通道。
   已核实范围：`packages/mobile-protocol/src/frames.ts` 全部帧类型（`:29-216`，**无 blob/binary 帧**）、
   `MethodValueMap` 全部返回值（`method` 映射表，无字节载体）、
   `session/job/output` 返回的是**文本块** `SessionJobChunk {at, text, channel?, gapBefore?}`
   （`packages/mobile-protocol/src/activity.ts:50-55`、`:57-66`）。
   → 结论「无字节下传通道」在**已检索范围内**成立；未做全仓穷尽检索。
7. ~~relay / Gateway 路径是否有独立帧上限~~ **已核实（评审 2026-10-24）**：`packages/gateway/src/server.ts:17` `MAX_WS_PAYLOAD = 1024*1024`（uplink/connect 双 WSS 均用，`:122-123`）——恰 1 MiB，与直连 `maxFrameBytes` 一致；996 KiB 帧预算安全。原「实现前必须核实」项关闭。
8. **【未找到】** `limits.maxInFlight`（`constants.ts:12`）的任何强制执行点；
   也**未找到**按方法的请求限速器（§4.8）。
9. **【未找到】** 手机端现有任何 `file/*` 客户端代码或「预览」UI 契约。
   `apps/mobile` 内检索 `present` / `deliverable` 只命中
   `parse.ts:67`（静默消费）与若干无关的英文单词用法。
10. **【未核实】** `docs/shared/protocol.md` 在我核实期间的确切改动内容与最终小节编号偏移
    （已知该文件被并行工作流 +15 行）。本文对该文件**只作 § 语义引用**，
    引用的小节：§2.4、§4.2、§4.3、§4.4、§4.5、§5.7.1、§5.10、§6.2.1、§8.3。

---

## 7. 给实现者的最小落地清单

**主机 / 协议侧（本任务范围）**

1. `packages/mobile-protocol/src/constants.ts`：
   新增 `DEFAULT_LIMITS.fileReadChunkBytes / fileMaxBytes / fileListMaxItems / filePreviewMaxBytes`
   与 `Limits` 对应字段（对照现有 `attachment*` 四项，`constants.ts:20-23,34-37`）；
   新增 `CAP_FILE = "file"` 并加入 `BRIDGE_CAPABILITIES`（`constants.ts:47-86,88-89`）。
2. `packages/mobile-protocol/src/methods.ts`：
   在 `MethodArgsMap`（`:247` 附近的 attachment 段之后）与 `MethodValueMap`（`:302` 附近）新增
   `file/list` / `file/stat` / `file/read` / `file/read/abort` 四项。
3. `packages/mobile-protocol/src/errors.ts`：
   在 `ERROR_DEFINITIONS`（`:17-114`）登记 §4.6 的 `file/*` 码。
   **注意：不加入 `FATAL_CODES`（`:153-169`），也不触发 `errors.ts:125-126` 的兜底。**
4. 新建 `packages/dsh-mobile-bridge/src/files.ts`（或等价模块）：
   - 定义 `FileSystemLike` 结构化接口（**不 import `@deepseek-ai/dsh-fs`**，
     纪律照抄 `attachments.ts:44-55`）；
   - 解析会话工作区根（§2.5 末段）；
   - 实现 §5.1 的三层授权（坐标解析 → 声明比对 → `contains` 兜底）；
   - 用 `readByteRange` 出窗口（`dsh-fs/lib/types/index.d.ts:197-200`）；
   - 用 `stat().size` 做 `fileMaxBytes` 前置判定（`:138`）；
   - 用首个窗口的 NUL 采样做 `kind` 判定（对照 `dsh-fs-local/lib/index.js:373`）；
   - 错误码映射：`FS_NOT_FOUND → file/not-found`、`FS_TOO_LARGE → file/too-large`、
     `FS_NOT_TEXT → file/binary-unsupported`、`FS_NOT_REGULAR_FILE → file/not-regular-file`、
     `FS_STALE_VERSION → file/conflict`（`dsh-fs/lib/types/types.d.ts:162`）。
5. `packages/dsh-mobile-bridge/src/bridge.ts`：
   在 `switch (frame.method)`（`:793` 起）内加四个 case；
   在 `capabilities()`（`:991-1007`）加 `cap === "file" && this.files?.available !== true` 的条件过滤（模式照 `:1003`）；
   可选服务获取照 `optionalService<T>()`（`:972-984`）。
6. `packages/dsh-mobile-bridge/src/index.ts:29`：`inject` 增加 `"fs"`（或走 `optionalService` 不强 inject）。
7. `docs/shared/protocol.md`：新增一节（建议编号接在 §5.10 之后），
   内容 = §4.1（能力与限额表）+ §4.2~4.5（帧）+ §4.6（错误码）+ §4.7（幂等矩阵新行）+ §5（安全）。
   **由 protocol 的 owner 落地，本文不改它。**

**留给手机侧（不在本文范围）**

8. 把 `deliverables/presented` 从 `SILENT_EVENT_TYPES`（`apps/mobile/src/chat/parse.ts:67`）移出，
   折叠成交付物卡片；点击时按 §4.2 的坐标调 `file/stat` + `file/read`。

---

## 8. 推荐一句话版

> **主机侧用 `ctx.fs`（`readByteRange` 出窗口、`contains()` 做边界、`lstat()` 拒符号链接），
> 新开无状态的 `file/list|stat|read|read/abort` 分帧（**不要**复用 `attachment/*` 的上传状态机），
> 授权用「本会话 `deliverables/presented` 声明即能力 + 坐标寻址 `{seq,index}`」，
> 逐请求吊销自动继承，`file/read` 只回 base64 字节窗口、永不回主机解码文本、审计永不记内容。**
