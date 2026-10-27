# 设备工具通道调研与设计草案（DSH ↔ 手机侧设备能力）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 状态：**调研 + 设计草案**。本文只做两件事：**(1) 在真实 DSH 源码里定位「插件注册工具」的稳定缝**；
> **(2) 给出把「手机侧设备工具」接进 DSH 的协议扩展草案与两条实现路径取舍。**
>
> 证据基准：
> - DSH 安装包：`@deepseek-ai/dsh@0.2.1-rc.2`
>   （`C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\package.json`，version 字段）。
>   实际源码在嵌套依赖目录
>   `C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\` 下。
> - 本仓库：`docs/shared/protocol.md`、`docs/shared/implementation-facts.md`、`packages/mobile-protocol/src/*`、
>   `packages/dsh-mobile-bridge/src/*`、`apps/mobile/src/protocol/*`、`apps/mobile/modules/dsh-mobile-native/*`。
>
> 约定：**✅已核实** = 直接读到该文件该行；**🔶推断** = 由已核实事实推导，未直接读到；**❓未核实/未找到** = 明确没找到证据。
> 本文**不修改任何 src/lib 代码**，也**不改动其它文档**。
>
> **核实时间戳（重要）**：本文所有行号于 **2026-10-24 ~00:13（Asia/Shanghai）** 逐一复核过一遍。
> 其中 **DSH 侧行号**对应 `@deepseek-ai/dsh@0.2.1-rc.2` 安装包当时内容；
> **本仓库行号**对应工作区当时内容（`bridge.ts` 1366 行、`transport.ts` 535 行、
> `mobile-protocol/src/constants.ts` 144 行、`dsh-mobile-native/index.ts` 184 行、
> `DshMobileNativeModule.kt` 265 行、`AndroidManifest.xml` 17 行）。
> ⚠️ **`docs/shared/protocol.md` 在我核实期间被改动过**（2516 → 2531 行，插入点在 §7 之前）：
> 本文引用的该文件行号（**§7 之前**：`:22,96,115,169-171,193-203,227,284,305-529,595-614,627-628,632-750,752`）
> 仍然准确；**§7 及之后**（`:1462,1473-1474,1587,1609-1613,1649-1651`）**在当前文件中已整体 +15**。
> 引用时请重新定位小节标题，不要只按偏移量平移。
>
> **同批调研文档与分工**（避免重复与冲突）：
> - **本文**：DSH 插件工具注册缝 + MCP 能力核实 + 「设备工具通道」协议扩展草案 + A/B 路径取舍。
> - [device-capabilities-android.md](./device-capabilities-android.md)：Android 权限/文件访问路线/
>   路径语义/后台存活 —— **Android 权限问题以该文为权威**，本文只做协议设计所需的摘要。
> - [ondevice-agent-runtime.md](./ondevice-agent-runtime.md)：端侧 agent 运行时可行性
>   —— **端侧运行时问题以该文为权威**，本文不重复其结论。

---

## 0. 结论摘要（先给答案）

1. **工具注册缝是稳定且公开的**：cordis service 名 **`tools`**，即 **`ctx.tools`**，类型 `ToolRuntime`，
   注册方法是 **`ctx.tools.register(definition)`**，返回 disposer。✅已核实（§1.1）
2. **参数 schema 不是 zod、也不是 schemastery**，而是 DSH 自带的 **统一 JSON-value schema DSL**
   （`ParameterSchemaSpec` / `ValueSchemaSpec`）+ `defineTool()` 助手。✅已核实（§1.2）
   zod 只在 **session projection 的 wire schema** 上用；schemastery 用于**插件 Config**。✅已核实（§1.2.3）
3. **`output` 是强制字段**（`{schema, render, presentationMeta?}`），工具**不能**只返回一段文本；
   registry 会按 `output.schema` 校验成功值。✅已核实（§1.3）
4. **工具 handler 拿到的 `exec` 不是 cordis `ctx`**：`exec.agent`（有 session/services）、
   `exec.signal`（取消）、`exec.callId`；`ctx` 由插件闭包捕获，因此能读写文件（`ctx.fs.*`）、
   发事件（`ctx.emit`）、弹审批（`ctx.approval.request`）。✅已核实（§1.4）
5. **DSH 只有 MCP *client*，没有 MCP *server* 包**。`dsh-mcp-client` 支持 **stdio** 与
   **Streamable HTTP（SSE）** 两种上游传输，且 HTTP 传输支持自定义 headers。
   ⇒ 路径 B（手机暴露 MCP HTTP 端点给 DSH）**在 DSH 侧可行**。✅已核实（§2.1）
6. **审批复用的正确接法**：工具在 `tools/pre-execute` 里返回 `{kind:'ask'}`，registry 会调
   `ctx.approval.request({agent, toolName, callId, reason, displayReason, signal})`；
   唯一授权值是 `allowed-once`。**但 `approval.request()` 必须有 open turn**，idle 调用直接抛错。✅已核实（§1.5）
7. **本仓库 bridge 目前完全没有工具注册**：`packages/dsh-mobile-bridge/src/index.ts:29` 的 `inject`
   不含 `tools`，全仓库 grep `ctx.tools|dsh-tools|defineTool|registerTool` **零命中**。✅已核实（§3.1）
8. **手机原模块当前只有「传输 + 设备身份 + APK 更新」三类能力**，没有任何设备工具 API
   （文件/日历/媒体/通知/无障碍都没有），AndroidManifest 也**没有**相应权限。✅已核实（§3.6）
9. **推荐路径：A（Host 插件注册工具 + bridge 转发）**。理由：DSH 侧工具注册缝已核实稳定且是官方一等公民；
   而路径 B 需要手机在**不可信公网**上暴露 MCP HTTP 端点、并把 bridge 已有的设备鉴权/吊销闭环在
   第二个入口上重新实现一遍，风险与改动面都更大（§6）。

---

## 1. 第一步：DSH 插件注册工具的稳定缝（逐条证据）

包路径前缀 `DSH = C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai`。

### 1.1 service 名与注册函数签名

| 事实 | 证据 |
|---|---|
| `ToolRuntime` 是 cordis `Service` 子类 | `DSH/dsh-tools/lib/index.js:2760`（`var ToolRuntime = class extends Service`） |
| service 注册名 = `"tools"`，即 `ctx.tools` | `DSH/dsh-tools/lib/index.js:2798`（`super(ctx, "tools")`） |
| 静态依赖声明 | `DSH/dsh-tools/lib/index.js:2761`（`static inject = ["systemPrompt"]`） |
| Context augmentation 类型签名 | `DSH/dsh-tools/lib/types/index.d.ts:32-35`（`interface Context { tools: ToolRuntime }`） |
| 注册方法签名 | `DSH/dsh-tools/lib/types/index.d.ts:637`（`register(definition: ToolDefinition): () => void`） |
| 注册实现：校验 `output`、校验 schema、保留名 `run_code`、返回 disposer | `DSH/dsh-tools/lib/index.js:2974-2983`（尤其 2977 抛 `must declare output { schema, render, presentationMeta? }`；2981 抛 `run_code` 保留） |
| 作用域：scoped 工具遮蔽 global | `DSH/dsh-tools/lib/types/index.d.ts:524-526`、`lib/index.js:2969-2970` |

**✅已核实：插件注册一个模型可调用工具的最小缝 = `ctx.tools.register(defineTool({...}))`。**

真实调用点共 **108 处**（grep `ctx\.tools\b`，含 `dsh-tool-*`、`dsh-mcp-client`、`dsh-plan-mode`、
`dsh-plugin-manager`、`dsh-plugin-market` 等）。典型样本：

- `DSH/dsh-tool-todo/lib/index.js:95`（`ctx.tools.register(defineTool({ name: "todo_write", ... }))`）
- `DSH/dsh-tool-fs/lib/index.js:250`（`read` 工具）
- `DSH/dsh-tool-fs-search/lib/index.js:847`、`:1158`（`glob` / `grep`）
- `DSH/dsh-tool-web/lib/index.js:261`、`:736`（`web_search` / `web_fetch`）
- `DSH/dsh-mcp-client/lib/index.js:153`（把外部 MCP 工具批量注册进 `ctx.tools`）

### 1.2 参数 schema 用什么库

#### 1.2.1 工具参数：DSH 自有 DSL，**不是 zod / schemastery**

`defineTool` 的签名与选项（`DSH/dsh-tools/lib/types/schema.d.ts`）：

| 字段 | 位置 | 说明 |
|---|---|---|
| `name` / `description` | `:180` / `:182` | 模型可见 |
| `parameters: S` | `:184` | `ParameterSchemaSpec` |
| `output: {schema, render, presentationMeta?}` | `:186-193` | **必填** |
| `timeoutMs?: number` | `:197` | 协作式超时预算，**不下发给模型** |
| `isConcurrencySafe?(args)` | `:203` | 只有精确 `true` 才并行 |
| `execute(args, exec): Promise<InferValue<O>>` | `:210` | 只返回 canonical value |
| `presentCall?` / `presentResult?` | `:232` / `:239` | UI 呈现（纯函数，可 replay） |

Schema 根类型与构形：

- `ParameterSchemaSpec`（隐式开放对象根，必填用属性上的 `required: true`）：`DSH/dsh-tools/lib/types/schema.d.ts:81-84`
- `ValueSchemaSpec` 联合（`string`/`number`/`integer`/`boolean`/`null`/`array`/`object`/`json`/`oneOf`）：`:72`
- `ObjectValueSchemaSpec` 的 `additionalProperties` **强制显式**（`:58-62`，注释：避免意外拿到 JSON Schema 默认值）
- 编译/校验函数：`:157`（`valueSchemaSpecToJsonSchema`）、`:163`（`parameterSchemaSpecToJsonSchema`）、`:176`（`validateArgs`）
- `defineTool` 本体：`:248`
- JSON Schema 子集断言：`DSH/dsh-tools/lib/types/index.d.ts:25`（`assertSupportedJsonSchema` 等）

**✅已核实：参数 schema 是 DSH 自有 DSL；zod/schemastery 都不是工具参数的 schema 机制。**

写法实例（`todo_write`，`DSH/dsh-tool-todo/lib/index.js:95-193`）：
`parameters: { todos: { type: "array", required: true, items: { type: "object", additionalProperties: false, properties: {...} } } }`。

#### 1.2.2 嵌套结构里的 zod 是另一回事

`DSH/dsh-tool-todo/lib/index.js:2` `import { z as z$1 } from "zod";` —— 这份 zod **只用于
session projection 的 wire schema**（`:64-71` `todosProjectionSchema = z$1.union([...])`，
配 `:80-94` `ctx.sessionProjections.register`），**与工具参数无关**。✅已核实

#### 1.2.3 schemastery 用于插件 `Config`

- `DSH/dsh-tools/lib/types/index.d.ts:7` `import z from '@deepseek-ai/schemastery';`
- `DSH/dsh-tools/lib/index.js:2762` `static Config = z.object({ mode: z.union([...]), maxParallelSubCalls: ... })`
- `DSH/dsh-tool-todo/lib/index.js:1,20` `import z from "@deepseek-ai/schemastery"` → `const Config = z.object({ allowParallelInProgress: z.boolean().required() })`

**✅已核实：插件 Config 用 schemastery `z.object({...})`，与工具参数 schema 是两套东西。**

### 1.3 工具结果 / 错误返回形态

| 事实 | 证据 |
|---|---|
| 成功/失败判别联合 `ToolExecutionResult` | `DSH/dsh-tools/lib/types/index.d.ts:412-435` |
| 成功：`{isError:false, value, content, meta?, additionalContexts?, concludesTurn?}` | `:413-423`（注释：`value` 故意不进 durable 事件） |
| 失败：`{isError:true, error:{message, info?}, content, ...}` | `:424-433` |
| registry 强制按 `output.schema` 校验成功值，违约抛 `ToolOutputError` | `:406-411`（`ToolOutputError`，含 `violations`） |
| 工具体只返回 canonical JSON value，**不是文本** | `:115-128`（`ToolDefinition.execute` 的 `@returns the canonical value declared by output.schema`） |
| 模型可见内容由 `output.render(args, value): ContentBlock[]` 生成 | `:105-113` |
| cancellation 专用错误码 | `DSH/dsh-tools/lib/types/index.d.ts:374`（`TOOL_ABORTED = "ABORTED"`）、`:376`（`ABORTED_BEFORE_DISPATCH`） |
| 未知工具错误码 | `:397-405`（`ToolNotFoundError`，`code: 'UNKNOWN_TOOL'`） |

**结论：返回形态是「结构化 canonical JSON value + registry 校验 + render 成 ContentBlock[]」，
不是纯文本、也不是流式。** 流式通过**事件**（`ctx.emit` / session 事件）而不是工具返回值表达。✅已核实

管道级 waterfall 钩子（可作为「审批 / 审计 / 超时」挂点）：

- `tools/pre-execute`（allow/deny/cancel/ask）：`DSH/dsh-tools/lib/types/index.d.ts:36-47`
- `tools/execute`（around：超时/重试/埋点）：`:48-58`
- `tools/post-execute`（接受/替换/阻断）：`:59-70`
- `tools/result`（观察最终结果，listener 失败被隔离）：`:85-92`
- `tools/change`（工具集变化）：`:93-102`

### 1.4 工具 handler 的 `ctx` 能力：能否读写文件 / 弹审批 / 发事件

关键区分：**`execute(args, exec)` 的第二个参数是 `ToolRunContext`（`exec`），不是 cordis `Context`（`ctx`）**。
`ctx` 来自插件闭包（`function apply(ctx, config)`），因此插件能用的服务它都能用。

`ToolRunContext` 暴露的字段（`DSH/dsh-tools/lib/types/index.d.ts:305-322` + 继承链）：

| 字段 | 用途 |
|---|---|
| `callId` / `rootCallId` / `token` | 调用身份（`:216-242`、`:282-287`） |
| `name` / `arguments` | 工具名与实参 |
| `agent?: Agent` | **调用方 agent**；`todo_write` 用 `exec.agent.session.append(...)` 落事件（`DSH/dsh-tool-todo/lib/index.js:172-173`），`read` 用 `exec.agent` 取工作目录（`DSH/dsh-tool-fs/lib/index.js:172`） |
| `signal: AbortSignal` | 必需的取消信号（`:240-241`） |
| `deferContext(context: UserMessage)` | 延后注入上下文（`:306-312`） |
| `concludeTurn()` | 标记本回合终止（`:313-321`） |

**能力核实（逐条给证据）**：

1. **读 / 写文件** ✅ 可以。插件注册时声明 `inject` 含 `fs`，工具体调用 `ctx.fs.*`：
   - `DSH/dsh-tool-fs/lib/index.js:338`（`ctx.fs.readText(target, exec.signal)` / `ctx.fs.streamText`）
   - `:610`（`ctx.fs.writeText(target, content, intent, exec.signal, sandboxPolicy)`）
   - `:754`（`ctx.fs.editText(...)`）、`:1021`（`ctx.fs.readBytes`）
   - `:1186`（`const name = "tool-fs"`）、`:1188`（`const inject = [...]`）、`:1194`（`const Config = z.object({...})`）
2. **弹审批** ✅ 可以，两条途径：
   - **声明式（推荐）**：在 `tools/pre-execute` 返回 `{kind:'ask', reason?, displayReason?}`；
     registry 的 `serviceAsk` 会调 `ctx.approval.request({agent, toolName, callId, reason, displayReason, signal})`。
     证据：`DSH/dsh-tools/lib/index.js:3535-3558`（`serviceAsk`），决策词表见 `lib/types/index.d.ts:436-460`。
   - 直接调 `ctx.get("approval")`；service 声明在 `DSH/dsh-user-approval/lib/types/index.d.ts:19-23`
     （`interface Context { approval: ApprovalService }`），`request(req)` 签名在 `:135`。
   - ⚠️ **硬约束**：`approval.request()` **必须在 open turn 内**，否则抛错 ——
     `DSH/dsh-user-approval/lib/index.js:130`（`approval.request() outside an open turn: ...`）。
3. **发事件** ✅ 可以。`ctx.emit("fs/observed", ...)`（`DSH/dsh-tool-fs/lib/index.js:350`）；
   落 durable session 事件用 `exec.agent.session.append(type, data)`（`DSH/dsh-tool-todo/lib/index.js:173`）。
4. **系统提示词贡献** ✅ 可以。`ctx.systemPrompt.section({name, order, text})`
   （`DSH/dsh-tool-fs/lib/index.js:245-249`；`DSH/dsh-tool-todo` 无此调用）。

审批 outcome 词表（**唯一授权值**）：`'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'`，
证据 `DSH/dsh-user-approval/lib/types/types.d.ts:26`；`serviceAsk` 的映射在
`DSH/dsh-tools/lib/index.js:3559+`。审计事件 `approval/asked` / `approval/decided`：
`DSH/dsh-user-approval/lib/types/types.d.ts:37-51`（注释明确 `id` 由 service 每次 request 新发）。

### 1.5 插件（cordis plugin）的外形约定

从 `dsh-tool-todo` 与 `dsh-tool-fs` 两个一等公民样本归纳：

| 导出 | 类型 | 证据 |
|---|---|---|
| `name` | string，插件名 | `DSH/dsh-tool-todo/lib/index.js:11`（`"tool-todo"`）、`dsh-tool-fs/lib/index.js:1186`（`"tool-fs"`） |
| `inject` | `string[]`，**要用的 service 名** | `dsh-tool-todo/lib/index.js:12`（`["tools","sessionProjections"]`）、`dsh-tool-fs/lib/index.js:1188` |
| `Config` | schemastery schema | `dsh-tool-todo/lib/index.js:20` |
| `apply(ctx, config)` | 注册入口 | `dsh-tool-todo/lib/index.js:78` |

同构证据（本仓库已用同一外形）：`packages/dsh-mobile-bridge/src/index.ts:20,22,29,31`
（`export {Config}` / `name` / `inject` / `apply`）。

### 1.6 插件沙箱对 `ctx` 的限制（对"工具里能不能乱来"很关键）

DSH 有一个 **cordis host runner sandbox**，明确只放行一小撮 ctx 属性：

- 允许：`ctx.tools.register` / `ctx.on` / `ctx.provide` / timer helpers / 显式 inject 的服务 ——
  `DSH/dsh-cordis-host-runner/lib/index.js:634`（错误文案列出可用面）
- 拒绝：`root`、`fiber`、`registry`、`extend`、`plugin` 等框架内部 —— 同上
- 拒绝把 `Context` 当服务返回值（防止越权拿别的 ctx）—— `:593`
- 该 runner 里也有「标记过的 definition 才准注册」的守卫：`lib/types/guard.js:483,562`

**🔶推断**：若设备工具插件以「普通 profile 插件」方式加载（非沙箱工具内联），这条限制不直接约束它；
但若将来要做「由模型在 `run_code`/沙箱内动态注册工具」，这条就是硬边界。**本文不依赖该推断。**

---

## 2. 第二步：MCP 能力、HTTP/WS 路由缝、技能目录

### 2.1 DSH 内置 MCP：只有 client，没有 server

| 问题 | 结论 | 证据 |
|---|---|---|
| 有 MCP server 包吗？ | **❓未找到**。`@deepseek-ai` 下含 `mcp` 的包只有两个：`dsh-mcp-client`、`dsh-mcp-resources` | 目录枚举 + 各包 `package.json` 的 `name` 全量匹配 |
| 有 MCP client 包吗？ | ✅ 有，`@deepseek-ai/dsh-mcp-client` | `DSH/dsh-mcp-client/lib/types/index.d.ts:22`（`export declare const name = "mcp-client"`） |
| 它做什么？ | 连一个外部 MCP server，把其工具注册进 `ctx.tools`，公开名 `mcp__<serverName>__<rawName>` | `DSH/dsh-mcp-client/lib/types/index.d.ts:1-5`；`lib/types/tools.d.ts:6-10,46,71` |
| 一个实例连几个 server？ | **一个**；多 server 在 `cordis.yml` 里挂多个实例 | `lib/types/index.d.ts:4-5` |
| 支持哪些传输？ | **stdio**（sdk 子进程） 与 **streamable-http（SSE）** | `lib/types/index.d.ts:26-51`（`StdioConfig`）、`:52-74`（`StreamableHttpConfig`） |
| HTTP 传输能带自定义 header 吗？ | ✅ 能 | `lib/types/index.d.ts:64-65`（`headers: Record<string,string>`）；实现 `lib/index.js:46`（`new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers: config.headers } })`） |
| MCP SDK 来源 | `@modelcontextprotocol/client`（外部依赖，随包安装） | `DSH/dsh-mcp-client/lib/index.js:4` |
| 断线重连语义 | 有界指数退避；耗尽后**注销该 server 的全部工具**并停止 | `lib/types/connection.d.ts:5-13,20-30` |
| 结构化结果 | 保留 MCP 协议块，不丢弃 | `lib/types/tools.d.ts:27-31`（`McpResult {content, structuredContent?}`） |

**✅已核实：DSH 可以**作为 MCP client**消费一个远端 MCP server（含 HTTP/SSE + 自定义 header）。
⇒ **路径 B 的 DSH 侧是可行的**（详见 §6）。**

### 2.2 `dsh-mcp-resources` 是什么

它注册的是 **3 个内置工具**（不是 server）：`DSH/dsh-mcp-resources/lib/index.js:55,65,75`（三处 `ctx.tools.register`）。
🔶推断：用于让模型读取 MCP resources，属于 client 侧配套。**❓未找到**它对外暴露 MCP server 端点的证据。

### 2.3 插件 HTTP 路由 / WebSocket upgrade 缝

`@deepseek-ai/dsh-host-webserver` 的 `WebServer`（service 名 `webServer`，`Context` augmentation 在
`DSH/dsh-host-webserver/lib/types/index.d.ts:16-19`）：

| 方法 | 用途 | 证据 |
|---|---|---|
| `register(route: WebRoute): () => void` | 具名 HTTP 路由（`exact` / `prefix`），handler 独占响应生命周期 | `:174`；`WebRoute` 定义 `:33-40` |
| `registerUpgrade(route: WebUpgradeRoute): () => void` | **HTTP upgrade（WS）路由**，handler 独占协议协商与 socket | `:181`；定义 `:41-47`（注释：`Owns protocol negotiation and the upgraded socket after dispatch`） |
| `registerFallback(handler)` | 唯一兜底席位 | `:190` |
| `tapIndex(transform)` | 裸 HTML index 变换 | `:198` |
| `getOrigin(): string` | 监听根 URL（如 `http://127.0.0.1:3080`） | `:167` |
| `protocol: 'http:' \| 'https:'` | 预先可知，不被代理改写 | `:160` |
| TLS 配置 | `tls: {certFile, keyFile}`，PEM，只读一次 | `:53-58`、`:81` |
| 绑定地址规则 | 只接受**具体** IP；通配地址加载即拒绝 | `:60-70`、`isWildcardHost` `:94` |

本仓库已用该缝：`packages/dsh-mobile-bridge/src/web-pages.ts:215-228`
（`webServer.register({kind:"prefix", path:"/mobile-bridge", handler})`）；
ctx 侧结构类型在 `packages/dsh-mobile-bridge/src/bridge.ts:44-52`；认证用
`ctx.connection.authorizeIndex` / `isAuthenticated`（`web-pages.ts:54-58`）。

### 2.4 技能 / 命令的加载目录（App 侧可复用性）

`@deepseek-ai/dsh-skill-filesystem` 的 `roots()` 给出**确切的扫描目录**：

| 顺序 | 目录 | 证据 |
|---|---|---|
| 1 | `<projectRoot>/.dsh/skills` | `DSH/dsh-skill-filesystem/lib/index.js:153-155` |
| 2 | `<projectRoot>/.agents/skills` | `:159` |
| 3 | 自定义 `customSkillDirs`（配置项 `customSkillDirs`） | `:165`；类型 `lib/types/index.d.ts:26` |
| 4 | `<$DSH_HOME or ~/.dsh>/skills`（默认根） | `:170-171`；类型 `:22` |
| 5 | `<agentsHome>/skills` | `:176` |
| 6 | bundled skill dir（`$DSH_BUNDLED_SKILL_DIR`） | `:180-182`；类型 `:40` |

- 两种形态：**目录 bundle**（`<dir>/SKILL.md`）与**扁平 md**（`<root>/*.md`）——
  `:589-591`（directory → `join(entry.path, "SKILL.md")`）、`:553,559`（matchSkillPath 规则）。
- 加载走 `ctx.fs`：`lib/types/index.d.ts:5-6`（`loads bodies through ctx.fs`）。
- provider 注册缝：`ctx.skills.registerProvider(...)`，`name` = `"skill-filesystem"`，`inject = ["skills"]` ——
  `lib/index.js:29,47`；service 声明在 `lib/types/index.d.ts:199-201`（`interface Context { skills: SkillRegistry }`）。

**✅已核实：存在稳定且可配置的技能加载目录。** ⇒ 设备工具的**使用说明/技能文档**可以放
`.dsh/skills/<name>/SKILL.md` 被 DSH 直接发现，**无需改代码**；但**技能只提供指令文本，不提供能力**，
真正的设备调用仍需回到工具注册（§3、§4）。

### 2.5 明确「未找到」的清单

| 想找的东西 | 结论 |
|---|---|
| DSH 内置 MCP **server** 实现 / 把 DSH 工具暴露成 MCP 的包 | **❓未找到** |
| DSH 内置「HTTP 工具端点」（让外部直接调 DSH 工具） | **❓未找到**（`ctx.tools` 是**进程内** API；对外只有 webServer 自注册路由） |
| 插件 API 里可注册为「MCP tool provider」的扩展点 | **❓未找到**（只有 client 方向：消费远端的） |
| 「commands」目录（`dsh-commands` 包存在，但是 slash-command 不是工具） | 仅确认包存在；**未核实**其目录约定，本文不依赖 |

---

## 3. 第三步：本仓库现状与协议接入点

### 3.1 bridge 插件外形（与 §1.5 同构）

- `packages/dsh-mobile-bridge/src/index.ts:20` `export { Config } from "./config.ts";`
- `:22` `export const name = "dsh-mobile-bridge";`
- `:29` `export const inject = ["sessionController","userQuestions","webServer","connection"] as const;`
- `:31` `export function apply(ctx: BridgeContext, config: BridgeConfig = {}): void`

**⚠️ `inject` 里没有 `tools`**，且全仓库 grep `ctx\.tools|dsh-tools|defineTool|registerTool` = **零命中**
（`packages/`、`apps/`、`tools/` 全部无匹配）。✅已核实

⇒ **要做设备工具，`inject` 必须加 `tools`**（可选服务则用 `ctx.get("tools")`，与
`bridge.ts:62-68` 对 workspace 服务的惰性解析同一套路）。**🔶推断**

### 3.2 请求分发与「逐请求授权」——设备工具的天然闸门

`packages/dsh-mobile-bridge/src/bridge.ts:765-790`：

- `:769-772` 每个 `req` 先跑 `checkConnectionAuthorization(store.current, bindingId, authEpoch, {now, authLeaseExpiresAt})`
- `:773-790` 失败即构造错误 + `setImmediate` 关连接；关码映射 `:782-786`
  （`binding-revoked → 4001`、`lease-expired → 4010`、其它 → `4003`）
- `:777-779` 交互答复特例：吊销时给 `interaction/revoked`

`packages/dsh-mobile-bridge/src/auth.ts:110-128`（`checkConnectionAuthorization`）逐项检查：
`binding 存在`(:118) → `binding.revokedAt`(:119) → `device 存在`(:121) → `device.revokedAt`(:122) →
`authEpoch 严格相等`(:123) → `authLeaseExpiresAt`(:124-126)。

**✅已核实：吊销/版本检查在**方法分发之前**，是唯一的强制入口。设备工具方法只要走同一 `switch`
（`:793` 起），就自动继承「吊销后立即不可用」。**

方法白名单枚举：`bridge.ts:793-963`（`switch (frame.method)`），含
`host/info`(:794)、`workspace/*`(:804-813)、`session/*`(:820-943)、`attachment/*`(:945-951)、
`pending/list`(:953)、`approval/respond`(:955-959)、`question/respond`(:960-962)。

### 3.3 capability 协商（设备工具要在这里挂位）

- 常量表：`packages/mobile-protocol/src/constants.ts:47-86`（`BRIDGE_CAPABILITIES`）
- 条件位门控实现：`bridge.ts:991-1007`（逐 cap 判可用性，例如 `:1003` `attachment` 看 `this.attachments?.available`）
- 下发点：`bridge.ts:503`（`hello_ok`）、`:797`（`host/info`）、`:1131`
- 客户端要求位：`packages/mobile-protocol/src/frames.ts:51`（`HelloFrame.caps`）、
  校验 `packages/dsh-mobile-bridge/src/auth.ts:83-87`（客户端要求的位必须在本机 caps 内，否则
  `protocol/unsupported-capability`）

**✅已核实：能力握手是「客户端 `hello.caps` 要求 ∩ 服务端 `hello_ok.caps` 广告」，条件位在
`capabilities()` 里逐条判定。**

### 3.4 帧与错误码骨架

- 帧类型全集：`packages/mobile-protocol/src/frames.ts:224-238`（`InboundFrame` / `OutboundFrame`）
- 解析入口：`:266-314`（`parseInboundFrame`，未知 `t` 抛 `protocol/bad-frame`）
- 错误对象：`:78`（`res.ok:false, error: WireError`）；`docs/shared/protocol.md:627-628`（`code/message/retryable/details/traceId`）
- 错误码 namespace：`docs/shared/protocol.md:632-750`（`auth/`、`protocol/`、`transport/`、`session/`、`workspace/`、
  `stream/`、`interaction/`、`gateway/`、`internal/`）
- 关闭码：`packages/mobile-protocol/src/constants.ts:95-110`；文档 `docs/shared/protocol.md:284-301`
- 帧上限：`constants.ts:113`（入站 256 KiB）、`:6-24`（`DEFAULT_LIMITS`，出站 1 MiB）
- 幂等/重试矩阵：`docs/shared/protocol.md:752-773`

### 3.5 待审流（pending / approval / question）现状

- `pendingId` 分配规则：`docs/shared/protocol.md:1462-1482`（按「每次发生」，**不用 callId 推导**）
- 广播帧：`docs/shared/protocol.md:1486-1546`（`approval/request` / `question/request`），
  类型 `packages/mobile-protocol/src/frames.ts:143-192`
- 结算帧 `interaction/closed`：`docs/shared/protocol.md:1548-1568`，类型 `frames.ts:194-213`
- 答复方法：`docs/shared/protocol.md:1570-1613`（`allowed-once` / `rejected` 白名单，`settleState` 词表）
- `open` vs `continued` 两条路径：`docs/shared/protocol.md:1615-1643`；`bridge.ts:960-962` 走 `userQuestions.answer`，
  `open` 走 owner 客户端 `$events/result`
- owner 客户端实现：`packages/dsh-mobile-bridge/src/owner-client.ts:1-40`（`/api/remote.mux` + `$events` +
  `POST /api/$events/result`），依据 `docs/shared/implementation-facts.md:301-320`（§D3）
- 关键红线：`$events/result` 返回 ok **≠** settled（`docs/shared/protocol.md:1609-1613`）

**✅已核实：审批/提问是「手机当 owner 事件客户端参与广播抢答」，不是「bridge 自己当 answerer」。**

### 3.6 手机侧原生模块现状（设备工具的执行端点）

`apps/mobile/modules/dsh-mobile-native/index.ts:96-139`（`DshMobileNativeApi`）**全部现有方法**：

| 组 | 方法 |
|---|---|
| 固定 TLS 传输 | `request` / `openSocket` / `sendSocket` / `closeSocket`（`:99-109`） |
| 设备身份 | `ensureIdentity` / `getIdentity` / `deleteIdentity` / `signText` / `verifyText` / `randomBytes`（`:112-123`） |
| 构建信息 + APK 更新 | `getAppBuildInfo` / `downloadUpdateApk` / `getUpdateDownloadState` / `installUpdateApk` / `clearUpdateFiles`（`:126-138`） |

Kotlin 侧一一对应：`apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DshMobileNativeModule.kt:57-221`。

**✅已核实：当前没有任何设备工具 API（文件/日历/媒体/通知/无障碍都没有）。**

`AndroidManifest.xml` 现有权限（`.../android/src/main/AndroidManifest.xml:2-7`）：
`INTERNET`、`FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_DATA_SYNC`、`WAKE_LOCK`、`POST_NOTIFICATIONS`、`REQUEST_INSTALL_PACKAGES`。

**该文件当前只有 6 条 `<uses-permission>` + 1 个前台服务 + 1 个 FileProvider，
不含任何存储/日历/媒体/联系人/定位权限，也不含无障碍服务声明**（✅已核实，`:1-17` 全文 17 行）。
⇒ **无障碍能力目前是零基础**。

> **逐条权限清单、API 级别差异（`READ_MEDIA_*` vs `READ_EXTERNAL_STORAGE`）、
> 五条文件访问路线的对比与把握度** 见 [device-capabilities-android.md](./device-capabilities-android.md) §1/§4。
> 本文不重复展开，§4.4 只保留协议设计必需的摘要（🔶推断级）。

### 3.7 P1/P3 传输事实（决定设备工具帧走哪条路）

`packages/dsh-mobile-bridge/src/transport.ts:444-498`：bridge **自己**用 `node:https` 起 TLS 监听器
（`:446`），WS upgrade 只接受 `/mobile/v1`（`:450-454`），超连接数用 `CLOSE_CODES.rateLimited`（`:467`）；
HTTP 侧只处理 `/mobile/v1/pair/claim`（`:500-502`）。

**✅已核实：bridge 的监听器与 DSH 官方 `webServer` 是两套；手机永远只连 bridge。**
⇒ 设备工具帧天然复用既有 WSS 通道与鉴权，**不新增网络入口**。

---

## 4. 设备工具通道扩展草案

> 风格对齐 `docs/shared/protocol.md`：斜杠方法名、`{t:...}` 帧、`res.ok/error{code,message,retryable,details}`、
> capability 位、`authEpoch`/binding 吊销。以下全部标【协议定义】（本仓库自研，不依赖未核实的 DSH 事实）。

### 4.1 总体形状与职责边界

```text
DSH 模型
  │ tool call: device_fs_read / device_fs_write / device_notify / ...
  ▼
Host 插件（dsh-mobile-bridge，新增 device-tools 模块）        ← 工具定义 / scope 预检 / 审批 / 超时 / 审计
  │ 帧：req device/tool/call   （走既有 WSS，不需新入口）
  ▼
App 侧 protocol 层（apps/mobile/src/protocol）               ← 幂等表 / 取消 / 结果组装
  │ DshMobileNative.<fn>(...)（既有 Expo Module 通道）
  ▼
Android API（File / MediaStore / CalendarContract / NotificationManager / Intent / AccessibilityService）
```

职责划分【协议定义】：

- **主机侧（bridge）持授权真相**：scope 是否已授予、binding 是否吊销、是否要审批。手机只是**执行器**。
- **手机侧持运行时真相**：系统权限是否真的给了（用户可能在设置里撤销）、前台/后台/Doze 状态、
  传感器与硬件可用性。⇒ 两侧都检查，**任一侧说不就失败**（fail closed）。

### 4.2 能力握手：`device/capabilities`

手机在 `hello.caps` 里**要求**（沿用 `frames.ts:51`）能力位；bridge 在 `hello_ok.caps` 里**广告**
（`bridge.ts:503`）。新增能力位（`BRIDGE_CAPABILITIES` 追加，`constants.ts:47-86`）：

| 能力位 | 含义 | 门控条件 | 粒度 |
|---|---|---|---|
| `device/capabilities` | 本通道本身可用的标志位（**必须**，缺它则所有 device/* 方法一律不可用） | bridge 组合了 `tools` 且至少有一个在线 binding 的 device 端点 | — |
| `device/fs.read` | 读手机文件 | 手机上报该能力且至少一个 scope 被授予 | scope 细分 |
| `device/fs.write` | 写手机文件 | 同上 | scope 细分 |
| `device/calendar` | 日历读写 | 同上 | `read`/`write` |
| `device/media.search` | 找照片/媒体 | 同上 | scope 前缀 |
| `device/notify` | 发本地通知 | 同上 | — |
| `device/app.open` | 深链打开 App | 同上 | scheme 白名单 |
| `device/ui.automation` | 无障碍操作 | 同上 | 需用户显式开启无障碍服务 |

**细则【协议定义】**：

1. 能力位与实际 scope **分离**：能力位只说明「这类操作存在」，真正能不能做还要看 scope（§4.4）。
2. 手机上线时**必须额外上报**一次 `device/capabilities`（见下），因为 bridge 在 `hello` 时只知道
   「客户端要求了哪些位」，不知道「手机系统权限到底给了没有」。
3. **版本字段**：每个能力带 `v`（整数），便于 App 与 bridge 独立演进；bridge 遇到未知高版本
   **降级不报错**（对齐 `docs/shared/protocol.md:227`「未知可选字段必须忽略」）。

`device/capabilities` 作为 **req 方法**（不是新帧，减少帧表面积）：

```jsonc
// 手机 → bridge（必须在 hello 之后、任何 device/tool/* 之前）
{"t":"req","id":"c_70","method":"device/capabilities","args":{
  "deviceName":"Xiaomi 14",
  "androidSdk":34,
  "appVersionCode":42,
  "tools":[
    {"id":"fs.read","v":1,"granted":["fs.read:/DCIM","fs.read:/Download"],"state":"granted"},
    {"id":"fs.write","v":1,"granted":["fs.write:/Download/notes"],"state":"partial"},
    {"id":"calendar","v":1,"granted":[],"state":"denied"},
    {"id":"notify","v":1,"granted":["notify"],"state":"granted"},
    {"id":"app.open","v":1,"granted":["app.open:https","app.open:weixin"],"state":"granted"},
    {"id":"ui.automation","v":1,"granted":[],"state":"unavailable"}
  ],
  "foreground":true,
  "doze":"none"
}}
```

- `state` 词表：`granted`（全部 scope 已授权）| `partial`（部分）| `denied`（用户拒绝）|
  `unavailable`（硬件/系统不支持，例如未启用无障碍服务）| `unsupported`（本 App 版本没有该工具）。
- **不透明 id 才是权威**；`granted` 数组是**手机自报**。bridge 必须用自己的授权记录（§4.5）交叉验证，
  **手机自报不构成授权**（对齐 `docs/shared/protocol.md:319`「不得用 deviceId/hostId 当秘密」的同类原则：
  自报字段不可信）。
- `res.value` = `{accepted:true, effectiveTools:[...]}`，其中 `effectiveTools` 是**两侧交集**
  （bridge 侧已授权 ∩ 手机侧已授权 ∩ 能力位已广告），手机必须按它渲染。

**断开/重连**：每次新连接（`docs/shared/protocol.md:193-203` 的 connection generation）都作废上一代
`device/capabilities` 快照；bridge 在收到新快照前**不得**派发任何 `device/tool/call`（
返回 `device/not-ready`）。

### 4.3 工具调用链：帧名 / 参数 / 返回 / 错误码

复用一个 req + 一组推送帧，**不新增 req 之外的上行帧**（对齐 `docs/shared/protocol.md:595-614` 的帧总表哲学）。

| 帧 / 方法 | 方向 | 说明 |
|---|---|---|
| `device/capabilities`（req） | 手机→bridge | §4.2 能力上报 |
| `device/tools/list`（req） | 手机→bridge | 列出 bridge 侧已授权的 scope 与工具清单（与 caps 不同：这是**授权事实**） |
| `device/tool/call`（req） | **bridge→手机**（新方向！） | 派发一次设备调用 |
| `device/tool/progress`（新帧，push） | 手机→bridge | 长任务进度（可选） |
| `device/tool/result`（新帧，push） | 手机→bridge | 最终结果（与 progress 互斥，必发一次） |
| `device/tool/cancel`（req） | bridge→手机 | 取消在途调用 |
| `device/grant`（req） | 手机→bridge | 申请/更新 scope 授权（**唯一**授权入口） |
| `device/revoke`（req） | 手机→bridge | 手机侧撤销某 scope（用户改主意） |
| `device/audit/log`（req） | 手机→bridge | 拉取本设备的设备工具审计记录 |

> ⚠️ **注意方向**：v1 至今**所有 `req` 都是手机→bridge**（`frames.ts:224` 的 `InboundFrame` 只含
> `hello|req|ping|bye`，`bridge.ts:765` 只处理入站 `req`）。`device/tool/call` 是**第一个 bridge→手机
> 的 req**。两种做法【协议定义，二选一】：
> **(a)** 新增对称方向：扩展 `InboundFrame` 语义，手机也要能收 `req` 并回 `res`（改动面小但打破
> 「服务端只答不问」的现状）；
> **(b)** 用 push 帧 `device/tool/invoke`（手机→bridge 方向仍是 ack），bridge 不用等 `res`。
> **推荐 (a)**：因为「调用必须能被取消、必须有明确失败」这条要求，需要手机侧有一个可寻址的
> in-flight 请求身份；push 帧做不到对称取消。**本文按 (a) 展开。**

#### 4.3.1 `device/tool/call`（bridge → 手机）

```jsonc
{"t":"req","id":"h_01H...","method":"device/tool/call","args":{
  "callId":"dc_01H...",          // bridge 生成，全局唯一，幂等键
  "tool":"fs.read",              // 能力位同名工具
  "scope":"fs.read:/DCIM",       // 命中的授权 scope（见 §4.4）
  "args":{"path":"/DCIM/Camera/IMG_0001.jpg","maxBytes":262144},
  "deadlineMs":30000,            // 相对超时（bridge 侧同时起兜底计时器）
  "stream":true,                 // 是否允许 device/tool/progress
  "approval":{"required":true,"pendingId":"p_..."}   // 见 §4.5；不需要则为 null
}}
```

手机回：

```jsonc
{"t":"res","id":"h_01H...","ok":true,"value":{"accepted":true,"callId":"dc_01H..."}}
```

`accepted:true` **只表示已受理**（对齐 `docs/shared/protocol.md:1592` 的审批提交语义），结果以
`device/tool/result` 为准。

#### 4.3.2 `device/tool/progress`（手机 → bridge，push）

```jsonc
{"t":"device/tool/progress","callId":"dc_01H...","seq":0,"phase":"reading","done":131072,"total":524288}
```

- `seq` 单调递增、从 0 起；丢号 ⇒ bridge 忽略进度但**不失败**调用（进度不是正确性证据）。
- 只有 `stream:true` 时允许发。总字节受出站预算限制（禁止把文件内容塞进 progress）。

#### 4.3.3 `device/tool/result`（手机 → bridge，push，**必发一次**）

```jsonc
{"t":"device/tool/result","callId":"dc_01H...","ok":true,
 "value":{"kind":"bytes","byteLength":524288,"sha256":"…","encoding":"base64","data":"…","mimeType":"image/jpeg"},
 "truncated":false,"nextOffset":null,"durationMs":412}
```

失败：

```jsonc
{"t":"device/tool/result","callId":"dc_01H...","ok":false,
 "error":{"code":"device/permission-denied","message":"READ_MEDIA_IMAGES not granted at runtime",
          "retryable":false,"details":{"tool":"fs.read","scope":"fs.read:/DCIM"}}}
```

- **大载荷策略**：单帧仍受 §2.4 限制（出站 1 MiB / 入站 256 KiB）。设备工具结果**必须**分片：
  `value.data` 单帧 ≤ 64 KiB 原始字节，多条 `device/tool/result` 用 `chunkIndex`/`chunkCount`
  或断言 `nextOffset` 续取。**禁止**产生超帧（`docs/shared/protocol.md:962-964` 的教训）。
  🔶推断的简化方案：v1 让 bridge 通过既有 `attachment/*` 通道反向取字节（把 bridge 当"上传端"），
  或干脆 v1 只支持 ≤ 256 KiB 的结果并在 `details` 里说明。**该取舍需在实现前定稿。**

#### 4.3.4 `device/tool/cancel`（bridge → 手机）

```jsonc
{"t":"req","id":"h_01J...","method":"device/tool/cancel","args":{"callId":"dc_01H...","reason":"caller-aborted"}}
```

- 语义：**尽力取消**。手机必须**仍然**发一次 `device/tool/result`，`ok:false`、
  `error.code = "device/cancelled"`（幂等：重复 cancel 成功返回 `{accepted:true,cancelled:false,already:true}`）。
- bridge 的 `exec.signal` abort ⇒ 必须调 `device/tool/cancel`（对齐
  `DSH/dsh-tools/lib/types/index.d.ts:118-128`：工具必须观察或转发 `exec.signal`）。

#### 4.3.5 超时 / 幂等 / 断线语义【协议定义】

| 场景 | 规则 |
|---|---|
| **超时** | bridge 以 `deadlineMs` 起计时；超时 ⇒ 记 `device/timeout`，并**发 cancel**；此后到达的 `result` 被丢弃但**必须记审计**（防止"幽灵执行"）。工具侧超时可用 `timeoutMs`（`DSH/dsh-tools/lib/types/schema.d.ts:197`）声明协作预算 |
| **幂等** | `callId` 是唯一幂等键（对齐 `docs/shared/protocol.md:115`「幂等身份显式化」）。手机维护 in-flight + 已完成表（TTL ≥ `pendingRetentionMs`）。**同 `callId` 重复 `device/tool/call` ⇒ 返回既有状态/结果，不重复执行**；参数哈希不同 ⇒ `device/conflict` |
| **读操作** | 自动重试安全（幂等） |
| **写操作** | **绝不自动重试**（对齐 `docs/shared/protocol.md:764-768` 对非幂等方法的处置）；超时后由上层决定 |
| **断线（手机侧掉线）** | bridge 立即把所有在途 `device/tool/call` 置 `failed`，错误码 `device/offline`；**不承诺**跨重连的调用恢复（对齐 `docs/shared/protocol.md:783-785` 的"不承诺跨崩溃 exactly-once"）。手机重连后必须重新 `device/capabilities` |
| **App 被 Doze / 被杀** | 见 §4.7 |
| **bridge/DSH 重启** | 手机收到新 `challenge`（`hostBootId` 变化，`docs/shared/protocol.md:194-196`）⇒ 丢弃所有在途 call 与缓存结果 |

#### 4.3.6 新增错误码（`device/` namespace）

| code | 含义 | retryable |
|---|---|---|
| `device/not-ready` | 手机未上报 `device/capabilities`（或快照已作废） | 是（稍后） |
| `device/unknown-tool` | 工具 id 不在手机上报集合内 | 否 |
| `device/scope-not-granted` | 命中 scope 未授权（`details.scope`） | 否（需用户 `device/grant`） |
| `device/permission-denied` | **系统权限**缺失/被运行时撤销（`details.androidPermission`） | 否（需去设置页） |
| `device/special-access-required` | 需要特殊授权页（无障碍、悬浮窗、`MANAGE_EXTERNAL_STORAGE`） | 否 |
| `device/timeout` | 超过 `deadlineMs` | 是（同 `callId`） |
| `device/cancelled` | 被 cancel 或 `exec.signal` abort | 否 |
| `device/conflict` | 同 `callId` 不同参数 | 否 |
| `device/offline` | 手机断线导致在途调用失败 | 是（重连后新 `callId`） |
| `device/too-large` | 结果超预算且无法分片 | 否（v1 降级语义） |
| `device/not-foreground` | 该工具要求前台但 App 在后台/被冻结 | 是 |
| `device/user-rejected` | 用户在手机上拒绝了本次操作 | 否 |
| `device/revoked` | 该 scope/设备授权已吊销（对齐 `interaction/revoked`） | 否 |

🔶推断：`device/*` 与既有 `interaction/*` 的关系见 §4.5；**吊销路径必须复用 `auth/binding-revoked` 的强制检查**，
把 `device/revoked` 当作它的"方法级投影"，与 `docs/shared/protocol.md:727`（`interaction/revoked`）同构。

### 4.4 权限 scope 表达与「读/写分离」

**scope 语法**【协议定义】（对齐 `docs/shared/protocol.md:96` 「方法名分隔符是 `/`」的风格）：

```text
<tool-class>.<verb>:<target>[#<constraint>]
```

| 例子 | 含义 |
|---|---|
| `fs.read:/DCIM` | 递归读该目录子树 |
| `fs.read:/DCIM/Camera/*.jpg` | 单层通配（**v1 不支持递归 glob**，避免路径穿越与爆炸） |
| `fs.write:/Download/notes` | 该子树可写（新建/覆盖/追加需再分） |
| `fs.write:/Download/notes#append-only` | 追加型可写（不可截断/删除） |
| `media.search:/DCIM#mime=image/*` | 媒体检索约束 |
| `calendar.read:*` | 读全部日历（危险，应避免） |
| `calendar.write:<calendarId>` | 只写指定日历 |
| `notify:app` | 允许发本 App 通知 |
| `app.open:https` / `app.open:weixin://` | 深链 scheme 白名单 |
| `ui.automation:read-screen` / `ui.automation:click` | 无障碍读屏 / 点击（**分开授权**） |

**强制规则【协议定义】**：

1. **读 / 写必须分离**：`fs.read:*` **不蕴含** `fs.write:*`，反之亦然。审批、吊销、审计都按 scope 独立。
2. **路径必须规范化后再比对**：`realpath` 解析符号链接、拒绝 `..` 穿越、大小写按平台规则、
   拒绝非绝对路径；**规范化后必须仍在 scope 前缀树内**。违反 ⇒ `device/scope-not-granted`
   （不是 `args-invalid`，避免泄露路径存在性）。
3. **Android 存储现实约束**（🔶推断，需真机验证）：API 29+ 分区存储下，App 私有目录无需权限，
   共享存储需 `READ_MEDIA_*`（API 33+）或 `READ_EXTERNAL_STORAGE`，而**任意路径读写**需要
   `MANAGE_EXTERNAL_STORAGE`（特殊权限页，Play 政策敏感）。⇒ v1 建议**只支持**：
   (a) App 私有目录、(b) MediaStore 媒体读取、(c) `SAF`（`ACTION_OPEN_DOCUMENT_TREE`）用户显式选中的树。
   这三者都天然给出 scope 边界，**不要**承诺任意路径。
4. **scope 不可自我扩展**：手机只能在 bridge 已授权集合内**收缩**（`device/revoke`），
   扩展必须走 `device/grant` 且由**主机侧**记录（§4.5）。手机自报 `granted` 只作提示。
5. **通配符最小化**：`#` 后的约束是**收窄**不是放宽；解析器必须先按前缀匹配再校验约束。

### 4.5 与既有审批流（A1/A6，`$events` waterfall first-result-wins）复用还是新开

**结论：复用「审批语义与入口」，但新开「设备操作审批值域与责任方」。** 理由如下。

#### 4.5.1 为什么不能直接照搬

| 维度 | 主机侧工具审批（现状） | 设备操作审批（新增） |
|---|---|---|
| 执行地点 | **电脑上**（bash/fs/pwsh） | **手机上** |
| 谁能批 | 桌面 owner（浏览器/CLI）**或**手机 operator（广播抢答） | **只有手机**能批（手机用户就是设备主人） |
| 审批语义 | 「允许电脑执行这个命令」 | 「允许电脑/模型让我手机干这件事」 |
| 物理安全性 | 电脑上的沙箱/ACL 兜底（`dsh-sandbox`） | 手机系统权限页是唯一兜底，**bridge 看不到** |
| 时间尺度 | 秒级、紧跟 tool call | 可能是「一次性」也可能是「本次会话内有效」 |

证据：现有审批广播是给**所有在线 operator 设备**抢答（`docs/shared/protocol.md:1649-1651`），
而 `allowed-once` 是唯一授权值（`docs/shared/protocol.md:1587`）。

#### 4.5.2 建议方案：**双层复用**

```text
DSH 模型 tool call（device_fs_read）
  │
  ├─ ① Host 侧（bridge 插件内，复用既有 approval 机制）
  │     tools/pre-execute 返回 {kind:'ask', reason, displayReason}
  │       → registry 调 ctx.approval.request(...)     [DSH/dsh-tools/lib/index.js:3535-3558]
  │       → 复用 bridge 的 owner 客户端 → 手机 approval/request 抢答
  │     目的：让"模型要动我手机"这件事在【会话/审计】里有正式记录
  │
  └─ ② 设备侧（新增，手机本地）
        手机在执行前**再**问一次本机用户（UI 弹窗）
        目的：手机用户在物理设备上有最终否决权
```

**【协议定义】规则**：

1. **主机侧审批（①）复用既有 `approval/request` / `approval/respond` 帧与 `pendingId` 机制**，
   工具名即 device 工具名（`device_fs_read`），无需新帧。这样审计天然落在
   `approval/asked` / `approval/decided` 会话事件上（`DSH/dsh-user-approval/lib/types/types.d.ts:37-51`）。
2. **设备侧确认（②）是新开的**，用 §4.3.1 的 `approval:{required:true, pendingId}` 字段承载：
   `pendingId` **就是**①产生的那个 pendingId ⇒ 两侧可对账、可审计。
3. **二审制（both）**：默认 `fs.write` / `ui.automation` / `app.open` **要求①+②都通过**；
   只读操作（`fs.read`、`media.search`、`calendar.read`）默认**只需①**（可在设置里改为 also-②）。
   `notify` 默认无需审批（低风险），但每次记审计。
4. **超时不同步的处理**：①先超时（手机没答 approval）⇒ 工具直接 `deny`，**不派发** `device/tool/call`；
   ②先拒绝（手机本地弹窗拒绝）⇒ 手机回 `device/tool/result{ok:false, code:"device/user-rejected"}`，
   bridge **必须**把已答的①标记为"策略性已授权但执行被否"，并**不**写 `settled` 成功语义
   （对齐 `docs/shared/protocol.md:1565-1568` 的 `settled` 红线）。
5. **绝不把②的拒绝伪装成①的拒绝**：审计上要能区分「桌面/手机在 DSH 层面拒批」与
   「手机在 OS 层面拒绝执行」。前者是 `approval/decided = rejected`，后者是
   `device/tool/result = device/user-rejected`。
6. **不新开 `$events` 通道**：①已经复用 owner 客户端（`owner-client.ts`），②是 bridge↔手机的内部往返，
   不经过 DSH `$events`。⇒ **改动面：不碰 `$events` 语义、不碰抢答仲裁**。

#### 4.5.3 风险（必须写清）

- 🔶**审批疲劳**：设备操作频率可能远高于 bash 审批。若每个 `fs.read` 都①轮询，体验崩坏。
  ⇒ 建议 scope 级「本次会话内免审」（`grant` 时给 TTL，见 §4.6），且**只对写操作**强制二审。
- 🔶**`approval.request()` 需要 open turn**（`DSH/dsh-user-approval/lib/index.js:130`）：
  若设备工具由**非模型来源**触发（例如手机自己调 bridge、或定时任务），此时没有 open turn，
  ①**会抛错**。⇒ 该路径必须**跳过**①、只走②，并在审计里标注 `initiator: "device"`。
  **这是把设备工具用于"App 端侧 agent"时的关键差异**（§5）。
- 🔶**pendingId 复用是为了对账，不是为了语义等价**：`docs/shared/protocol.md:1473-1474` 明确警告
  不要用 callId 推导 pendingId。设备工具的 `callId` 与 `dc_*` 是两套身份，必须显式映射。

### 4.6 审计、吊销、离线/Doze

#### 4.6.1 授权与审计记录（bridge 侧，持久）

【协议定义】在 `store.ts` 的 `StoreData` 增加（与既有 `bindings`/`devices` 同层）：

```ts
interface StoredDeviceGrant {
  bindingId: string;
  deviceId: string;
  toolId: string;         // "fs.read"
  scope: string;          // "fs.read:/DCIM"
  grantedAt: number;
  expiresAt?: number;     // 会话级/限时授权；缺省 = 永久（直到吊销）
  grantedBy: "phone" | "desktop";
  authEpoch: number;      // 授权时的 epoch；epoch 变化即失效
}
interface DeviceToolAuditEntry {
  auditId: string;
  at: number;
  bindingId: string;
  deviceId: string;
  tool: string;
  scope?: string;
  callId: string;         // dc_*
  toolCallId?: string;    // DSH 侧 callId（关联 approval 审计）
  decision: "allowed" | "denied" | "user-rejected" | "timeout" | "cancelled" | "failed";
  outcome?: "ok" | "error";
  errorCode?: string;
  bytes?: number;
  sha256?: string;        // 便于事后核验传了什么
}
```

- 审计必须**可导出**（对齐 `docs/shared/protocol.md` 的 `device/audit/log`），并**永不**记录文件内容。
- 审计写入必须在**派发前**记 `decision`，在结果后**追加**结局（两阶段，避免"执行了但没记录"）。

#### 4.6.2 吊销（要求：吊销后设备工具**立即**不可用）

**✅已核实既有机制足够，无需新造**：

1. **逐请求闸门**：`bridge.ts:769-790` 在**任何方法分发前**跑 `checkConnectionAuthorization`；
   新增的 `device/*` 与 `device/tool/*` 方法只要走同一 `switch`，**自动**继承。
2. **吊销动作**：`bridge.ts:1198-1213`（单 binding：`revokedAt = now; authEpoch += 1`；
   整机：遍历该 device 的 binding 同样处理），`:1219-1224` 广播 `binding/revoked`
   （类型 `frames.ts:215-222`，含新的 `authEpoch`）。
3. **连接关闭**：`:782-787` 吊销 ⇒ `bye{4001}`；手机侧 `docs/shared/protocol.md:289` 明确「不重连、清凭据」。
4. **授权记录随 epoch 失效**：`StoredDeviceGrant.authEpoch` 与当前 binding `authEpoch` 不等
   ⇒ 授权记录作废（复用 `auth.ts:123` 的严格相等语义）。

**必须补的两条【协议定义】**：

- **在途调用的吊销处理**：吊销发生在 `device/tool/call` 在途时，bridge 必须
  (a) 立即发 `device/tool/cancel`，(b) 把工具结果置 `device/revoked`，(c) 丢弃随后到达的 result 但记审计。
  ⇒ **不允许**"吊销后结果继续回传给模型"。
- **手机侧必须自校验**：即使 bridge 已经吊销，手机在执行每个设备调用前仍要检查自己缓存的
  `authEpoch` 与当前连接一致；发现 `binding/revoked` 帧 ⇒ **清除所有设备授权缓存**并停止执行。

#### 4.6.3 App 不在线 / 被 Doze 的失败语义【协议定义】

| 状态 | bridge 侧行为 | 错误码 |
|---|---|---|
| 手机**无连接** | 不派发；立即失败 | `device/offline`（retryable: true） |
| 手机在线但**未上报 caps** / 快照作废 | 不派发 | `device/not-ready`（retryable: true） |
| 手机在线，**该工具未授权** | 不派发 | `device/scope-not-granted`（retryable: false） |
| 手机在线，**系统权限被运行时撤销** | 手机侧失败 | `device/permission-denied`（retryable: false） |
| **后台/Doze 导致无法执行** | 手机侧失败（**不要**让调用挂到超时） | `device/not-foreground`（retryable: true） |
| 手机执行中**进程被杀** | 手机重启后清理在途表；bridge 兜底超时 | `device/timeout` 或 `device/offline` |

**关键设计决定【协议定义】**：
- **绝不**把"手机离线"伪装成"工具不存在"：工具 schema 始终注册在 `ctx.tools`（模型能看到），
  失败信息明确说"手机不在线"。理由：让模型能做正确的事（提示用户开 App），而不是幻觉工具不存在。
- **绝不**无限挂起：`deadlineMs` 必须有上限（建议 ≤ 120 s；`ui.automation` 类可更长但需显式声明）。
- Doze 检测：手机侧用 `PowerManager.isDeviceIdleMode()` / `isIgnoringBatteryOptimizations()`
  🔶**推断**（未核实具体 API 可用性，属实现细节）。**v1 建议**：要求 App 持有前台服务
  （已有 `FOREGROUND_SERVICE` + `FOREGROUND_SERVICE_DATA_SYNC`，
  `AndroidManifest.xml:3-4`）以降低被冻结概率；并在 `device/capabilities` 里上报 `foreground`/`doze`，
  让 bridge 能做知情调度。

### 4.7 DSH 版本演进风险与升级复核方式

**稳定缝（可放心依赖）**：

| 缝 | 稳定性判断 | 依据 |
|---|---|---|
| `ctx.tools.register(definition)` + `defineTool` | **高**：108 处内部调用，跨 20+ 包；且被公开文档化为「Tool registry」 | `DSH/dsh-tools/lib/types/index.d.ts:1-5,527-637` |
| `tools/pre-execute` + `{kind:'ask'}` | **高**：审批的标准挂点，`serviceAsk` 有专门实现 | `lib/types/index.d.ts:36-47`、`lib/index.js:3535` |
| `ctx.approval.request/1` 词表 | **中高**：`ApprovalOutcome` 是封闭联合且被文档明确 | `dsh-user-approval/lib/types/types.d.ts:26` |
| `ctx.fs.*` | **中**：`ctx.fs` 的具体方法集未在本文逐条核实；不同 fs provider（本地/沙箱）能力可能不同 | 见 §1.4；`dsh-fs-local` / `dsh-fs-sandbox` / `dsh-fs-observation-policy` 多 provider 并存 |
| `ctx.webServer.register/registerUpgrade` | **中高**：本仓库已在用；注释明示 handler 独占响应 | `dsh-host-webserver/lib/types/index.d.ts:174,181` |
| `ctx.skills` + 目录约定 | **中**：`roots()` 逻辑清晰但属实现细节，非文档化 API | `dsh-skill-filesystem/lib/index.js:149-186` |
| `output` 必填 / `timeoutMs` 语义 | **高**：注册时强校验，改则 breaking | `lib/index.js:2977,2980` |

**不稳定/高风险（必须复核）**：

| 风险点 | 为什么会变 | 复核方式 |
|---|---|---|
| **DSH 版本号** | 本仓库以 `0.2.1-rc.2` 为基准（`docs/shared/protocol.md:22,372`）；rc 期间 API 可变 | 每次升级重跑 §7 复核命令；`Config.dshVersion`（`config.ts:99`）已存在，可加版本断言 |
| `ctx.fs` 方法名与签名 | 多 provider，能力矩阵可能变 | grep `ctx.fs.` 全量统计（见 §7 命令），与本文 §1.4 清单对拍 |
| `ParameterSchemaSpec` 的合法节点类型 | 新增类型（如新 `oneOf` 语义）会改 DSL | 复核 `dsh-tools/lib/types/schema.d.ts:72` 的联合成员 |
| `ToolDefinition` 新增必填字段 | 加必填字段 = 现有 `defineTool` 调用全崩（类型层面立刻暴露） | `tsc` 编译 bridge 即可发现 |
| `mcp-client` 的 HTTP 传输行为 | 依赖外部 `@modelcontextprotocol/client` 版本 | 记录并锁定 `@modelcontextprotocol/client` 版本（`dsh-mcp-client/lib/index.js:4`） |
| `dsh-host-webserver` 的 `host` 校验规则 | 曾从「必须 loopback」放宽（`docs/shared/implementation-facts.md:294-299`） | 复核 `isWildcardHost`/`isLoopbackHost` |
| **cordis host runner 的沙箱白名单** | 若将来设备工具要走沙箱内注册，白名单（`dsh-cordis-host-runner/lib/index.js:634`）是硬边界 | 复核该行错误文案列出的可用面 |
| `approval.request()` 的 turn 约束 | 若放宽/收紧，①的可用性变化 | 复核 `dsh-user-approval/lib/index.js:130` |

**对齐 `docs/shared/implementation-facts.md` 的复核做法**（该文用「✅源码确认 / ✅已运行验证 / ⏳待验证」三分，
并在 §L11 记录 `DSH_HOME` 隔离、§L12 记录实现验证）：

1. **每次 DSH 升级**：重跑 §7 的 grep 清单，diff 出变化的行号，更新本文对应表格的 `:行号`。
2. **把「行号」当证据而不是「结论」**：本文每条都给了 `文件:行号`；行号漂移时**结论要重新判定**，
   不能只平移行号。
3. **加一个自检**：在 bridge 启动时用 `ctx.get("tools")` 探测并记录
   「`tools` service 存在 + `register` 是函数 + 注册一个探针工具成功/失败」，
   失败就**不**暴露 `device/*` 能力位（fail closed，对齐 `capabilities()` 的条件位风格 `bridge.ts:991-1007`）。
4. **真机验收清单**（⏳未验证）：至少覆盖「读写各自 scope 边界」「吊销后 1 秒内不可用」
   「Doze/后台失败语义」「无障碍未启用时的 `unavailable`」。

---

## 5. 「同一套能力也要能被 App 端侧 agent 调用」

需求里明确：设备能力不能只给电脑上的 DSH 用，App 自己的 agent 也要能用。这带来**一个必须正视的差异**：

| 维度 | 电脑 DSH 调用 | App 端侧 agent 调用 |
|---|---|---|
| 工具注册在哪 | Host 插件 → `ctx.tools`（DSH 进程） | **App 进程内**（不经过 DSH 的 `ctx.tools`） |
| 执行路径 | bridge → WSS → 原生 | **直接调原生**（无网络往返） |
| 审批（①）能否用 | 能（有 open turn） | **不能直接用 DSH `approval.request`**（不在 DSH 进程内；且 App 端侧 agent 未必有 open turn） |
| 授权权威 | bridge 的 `StoredDeviceGrant` | 需要**同一份**授权记录，否则两侧语义漂移 |

**建议【协议定义】**：

1. **能力与 scope 用同一套词表**（§4.2/§4.4 的 tool id 与 scope 语法）⇒ 两侧实现可共享校验逻辑。
2. **授权记录在 bridge 侧单一权威**，App 端侧 agent 调设备前**先向 bridge 取一次有效 scope**
   （`device/tools/list`），**不允许**App 侧自己另建一份"我允许我自己"的授权。
   ⇒ 这样"吊销"一处生效、两侧同时失效。
3. **App 端侧 agent 的审批只走 ②（手机本地确认）**，并在审计里 `initiator:"device"`
   （对齐 §4.5.3 的 turn 约束风险）。
4. **共享校验实现**：把 scope 解析/规范化/前缀匹配做成 **`packages/mobile-protocol` 里的纯函数**
   🔶**推断**（需确认该包是否接受非 wire 逻辑；当前它看起来是纯类型 + 帧工具）。
   若不行，则新建一个极小共享包，供 bridge 与 App 共用，**避免两份实现漂移**。
5. **App 端侧 agent 拿到的工具描述应与 Host 侧同源**：建议把工具 schema 定义也放在共享包里
   （Host 侧转成 `defineTool` 的 DSL，App 侧转成端侧 agent 的 schema），
   **单一真源**，避免"电脑能调但手机 agents 不知道有这个能力"。

**关于「端侧 agent 运行时」的事实边界**：

- 本文只核实了**本仓库既有代码**：`apps/mobile/src/protocol/*`、`apps/mobile/src/store/*` 是
  **遥控电脑 DSH** 的客户端；**在既有代码中未找到** App 内部独立 agent loop 的实现（
  全仓库 grep 无端侧模型/tool-calling 循环代码）。
- **该问题有专门调研**：端侧 agent 运行时（端侧 Node/DSH 本体、端侧小模型、云端直连 tool-calling、
  纯确定性技能）的可行性、体积与取舍见同目录
  [ondevice-agent-runtime.md](./ondevice-agent-runtime.md)。**本文不重复其结论，也不对其下判断。**
- ⇒ **§5 的 1–5 条属设计建议（对"同一套能力在两侧共用"的接口约束），不是对既有实现的分析，
  也不是对端侧运行时可行性的判定。**

**分工边界**（避免与同伴文档重复/冲突）：

| 主题 | 归属文档 |
|---|---|
| DSH 插件工具注册缝、MCP 能力、协议扩展草案、A/B 路径取舍 | **本文** |
| Android 权限逐条清单、文件访问五条路线、SAF/MediaStore/沙箱路径语义、后台存活 | [device-capabilities-android.md](./device-capabilities-android.md) |
| 端侧 agent 运行时可行性（端侧 Node/小模型/云端直连/确定性技能） | [ondevice-agent-runtime.md](./ondevice-agent-runtime.md) |

本文 §4.4 的 Android 存储约束与权限名**只是协议设计所需的摘要**（🔶推断级），
**以 [device-capabilities-android.md](./device-capabilities-android.md) 为权威**。

---

## 6. 两条实现路径的取舍（A vs B）

### 路径 A：Host 插件注册工具 → bridge 转发到手机

```text
ctx.tools.register(defineTool({name:"device_fs_read", ...}))
   → tools/pre-execute {kind:'ask'} → 复用既有审批
   → execute() → bridge 内部 DeviceToolChannel
   → 既有 WSS /mobile/v1 → App → DshMobileNative → Android API
```

**可行性证据（全部已核实）**：

- 工具注册缝稳定且公开：`DSH/dsh-tools/lib/types/index.d.ts:527-637`、`lib/index.js:2798,2974`
- 审批复用有官方挂点：`lib/index.js:3535-3558`、`dsh-user-approval/lib/types/types.d.ts:26`
- bridge 已有全部基础设施：WSS（`transport.ts:444-498`）、鉴权（`auth.ts:110-128`）、
  逐请求吊销闸门（`bridge.ts:769-790`）、capability 协商（`bridge.ts:991-1007`）、
  owner 客户端（`owner-client.ts:1-40`）
- 本仓库已有同构插件外形：`index.ts:20-31`

**改动面**：

| 位置 | 改动 |
|---|---|
| `packages/dsh-mobile-bridge/src/index.ts:29` | `inject` 加 `"tools"` |
| 新增 `packages/dsh-mobile-bridge/src/device-tools.ts` | 工具定义 + scope 校验 + 审批 + 超时 + 审计 |
| 新增 `packages/dsh-mobile-bridge/src/device-channel.ts` | bridge↔手机的 call/result 关联与幂等表 |
| `bridge.ts` | 新增 `device/*` 方法分支；`store.ts` 加 `StoredDeviceGrant`/审计 |
| `packages/mobile-protocol/src/{constants,frames,methods}.ts` | 新能力位、新帧、类型 |
| `apps/mobile/src/protocol/*` | 处理 bridge→手机的 `req`；`device/capabilities` 上报；结果回传 |
| `apps/mobile/modules/dsh-mobile-native/*` | **全新**：文件/媒体/日历/通知/深链/无障碍 API + 权限声明 |

**风险**：

- 中：`device/tool/call` 是**首个 bridge→手机 req**，需要扩展 `InboundFrame` 语义（§4.3 方向问题）。
- 中：手机原生侧是**从零开始**（§3.6），工作量最大的一块在这里，不在 bridge。
- 低：DSH 侧几乎零风险（只用公开缝）。
- **风险可控点**：能力位门控（`capabilities()` 风格）让"手机不支持"不影响既有聊天功能。

### 路径 B：手机直接暴露 MCP server / HTTP 端点给 DSH

```text
DSH profile 挂 dsh-mcp-client 实例（transport: streamable-http, url: https://<手机>:port/mcp）
   → 手机上的 MCP server 实现（在 App 内 → 但手机没有稳定可达地址）
```

**可行性证据**：

- ✅ DSH 侧确实支持：`dsh-mcp-client/lib/types/index.d.ts:52-74`（streamable-http + headers）、
  `lib/index.js:46`（`StreamableHTTPClientTransport`）。
- ❌ **致命问题（已核实）**：DSH 运行在**电脑**上，手机在 **4G/LAN** 上。手机**没有**稳定可被电脑
  主动连接的地址（NAT、IP 变动、Doze）。现有架构里**永远是手机连电脑**
  （`transport.ts:444-498`、`docs/shared/protocol.md:169-171`）。
  ⇒ 路径 B 要么 (a) 让手机跑一个公网可达的 server（需要公网 IP/端口映射/证书/DDNS），
  要么 (b) 反转：手机做 MCP **server over the existing WSS tunnel** —— 但那样 DSH 的
  `StreamableHTTPClientTransport` 用不了，**还是要自己写工具桥**，等于退回路径 A 再额外造一层 MCP 协议。
- ❌ **鉴权重复实现**：MCP client 的 `headers`（`lib/types/index.d.ts:64-65`）是静态配置，
  而 bridge 的设备鉴权是**挑战-响应 + Ed25519 + authEpoch + 每次配对**（`docs/shared/protocol.md:305-529`）。
  要在 MCP 上复用，需要把设备证书/epoch 塞进 header 并另写一套校验 ——
  **与 bridge 的吊销闭环（`bridge.ts:1198-1224`）割裂**，吊销后 MCP 端点不会自动失效。
- ❌ **审批无法复用**：走 MCP 的工具调用**不经过** `ctx.tools` 的 `tools/pre-execute`，
  拿不到 `{kind:'ask'}` 挂点。要给"模型要动我手机"加审批，得在 MCP server 里再实现一套——
  而此时 DSH 侧的审批 UI（`approval/request` 广播）与手机是同一个用户，反而更绕。
- ⚠️ DSH 侧还有约束：`mcp-client` 一个实例连一个 server（`:4-5`），
  且断线退避耗尽后会**注销工具**（`connection.d.ts:5-13`）——手机必然频繁离线，
  这对"工具始终可见"不友好。

**改动面**：手机侧要有 HTTP server + TLS 证书 + 公网可达性 + 设备鉴权 + 审批 + 审计；
bridge 侧要配置 MCP client 实例；**且 bridge 既有的鉴权/审批/审计设施基本用不上**（重复建设）。

### 6.1 推荐：**路径 A**

**一句话理由**：设备工具的瓶颈在**手机原生能力与授权模型**，不在"DSH 怎么发现工具"——
路径 A 让手机复用已经跑通并已验收的 WSS + 配对 + 逐请求吊销闸门（`auth.ts:110-128`、`bridge.ts:769-790`），
把不可信公网入口、第二套鉴权和第二套审批全部省掉；路径 B 反过来要在最薄弱的地方（手机的网络可达性
与鉴权）重建一遍基础设施，且拿不到 DSH 的审批挂点。

**可以吸收 B 的一点**：若将来需要**第三方**（非本 App）也能给 DSH 提供设备能力，
可以在路径 A 稳定后，把 `device-tools.ts` 的 schema 导出为 MCP tool 定义，
由 bridge **自己**起一个 loopback-only 的 MCP server 供 `dsh-mcp-client` 连接
（此时不需要公网、不需要新鉴权）。这是 A 的扩展，不是 B 的替代。

---

## 7. 升级复核命令（可直接跑）

```powershell
# DSH 版本
Get-Content "$env:APPDATA\npm\node_modules\@deepseek-ai\dsh\package.json" | Select-String '"version"'

$DSH = "$env:APPDATA\npm\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai"

# 1) 工具注册缝仍在（应命中 super(ctx,"tools") 与 register 实现）
Select-String -Path "$DSH\dsh-tools\lib\index.js" -Pattern 'super\(ctx, "tools"\)|^\s*register\(definition\)'
# 2) output 必填校验仍在
Select-String -Path "$DSH\dsh-tools\lib\index.js" -Pattern 'must declare output'
# 3) 审批挂点仍在
Select-String -Path "$DSH\dsh-tools\lib\index.js" -Pattern 'serviceAsk|approval\.request\(\{'
Select-String -Path "$DSH\dsh-user-approval\lib\index.js" -Pattern 'outside an open turn'
# 4) 审批词表未变
Select-String -Path "$DSH\dsh-user-approval\lib\types\types.d.ts" -Pattern "ApprovalOutcome ="
# 5) ParameterSchemaSpec 联合成员未变
Select-String -Path "$DSH\dsh-tools\lib\types\schema.d.ts" -Pattern 'export type ValueSchemaSpec ='
# 6) ctx.fs 方法集（与本文 §1.4 对拍）
(Select-String -Path "$DSH\dsh-tool-fs\lib\index.js" -Pattern 'ctx\.fs\.(\w+)' -AllMatches).Matches.Value | Sort-Object -Unique
# 7) MCP client 传输与 headers 仍在
Select-String -Path "$DSH\dsh-mcp-client\lib\index.js" -Pattern 'StreamableHTTPClientTransport|requestInit'
# 8) 仍无 MCP server 包
Get-ChildItem $DSH -Directory | Where-Object { $_.Name -match 'mcp' } | Select-Object Name
# 9) webServer 路由缝未变
Select-String -Path "$DSH\dsh-host-webserver\lib\types\index.d.ts" -Pattern 'register\(route|registerUpgrade'
# 10) 技能根目录未变
Select-String -Path "$DSH\dsh-skill-filesystem\lib\index.js" -Pattern '\.dsh/skills|\.agents/skills|"skills"\)'
# 11) 本仓库是否仍未注册任何工具（预期：零命中）
Select-String -Path (Get-ChildItem "D:\dev\agentPrograms\dsh_mobie" -Recurse -Include *.ts -File | Where-Object { $_.FullName -notmatch 'node_modules' }) -Pattern 'ctx\.tools|defineTool|registerTool' -List
```

---

## 8. 事实台账（一页速查）

| # | 事实 | 证据 | 状态 |
|---|---|---|---|
| 1 | 工具 service = `ctx.tools`（`ToolRuntime`） | `DSH/dsh-tools/lib/index.js:2798` | ✅已核实 |
| 2 | 注册 = `ctx.tools.register(definition): () => void` | `DSH/dsh-tools/lib/types/index.d.ts:637`；实现 `lib/index.js:2974` | ✅已核实 |
| 3 | `defineTool` 助手 + `output` 必填 | `lib/types/schema.d.ts:178-248`；`lib/index.js:2977` | ✅已核实 |
| 4 | 参数 schema = DSH 自有 DSL（非 zod/schemastery） | `lib/types/schema.d.ts:72,81` | ✅已核实 |
| 5 | Config 用 schemastery | `lib/index.js:2762`；`dsh-tool-todo/lib/index.js:20` | ✅已核实 |
| 6 | 工具返回 = canonical JSON value + `render` → `ContentBlock[]`；非流式 | `lib/types/index.d.ts:105-128,412-435` | ✅已核实 |
| 7 | `exec` 有 `agent`/`signal`/`callId`；`ctx` 由插件闭包捕获 | `lib/types/index.d.ts:216-322` | ✅已核实 |
| 8 | 插件能读写文件 | `dsh-tool-fs/lib/index.js:338,610,754,1021` | ✅已核实 |
| 9 | 插件能弹审批（`{kind:'ask'}` → `ctx.approval.request`） | `lib/index.js:3535-3558`；`dsh-user-approval/lib/types/index.d.ts:135` | ✅已核实 |
| 10 | 审批要求 open turn | `dsh-user-approval/lib/index.js:130` | ✅已核实 |
| 11 | 审批唯一授权值 `allowed-once`，词表四值 | `dsh-user-approval/lib/types/types.d.ts:26` | ✅已核实 |
| 12 | 插件能发事件 | `dsh-tool-fs/lib/index.js:350`；`dsh-tool-todo/lib/index.js:173` | ✅已核实 |
| 13 | DSH 有 MCP **client**，支持 stdio + streamable-http + 自定义 header | `dsh-mcp-client/lib/types/index.d.ts:26-74`；`lib/index.js:46` | ✅已核实 |
| 14 | DSH **无** MCP server 包 | 目录枚举仅 `dsh-mcp-client`/`dsh-mcp-resources` | ✅已核实（未找到 = 事实） |
| 15 | `webServer.register` / `registerUpgrade` 是插件 HTTP/WS 缝 | `dsh-host-webserver/lib/types/index.d.ts:174,181` | ✅已核实 |
| 16 | 技能根目录 6 处（`.dsh/skills`、`.agents/skills`、`$DSH_HOME/skills` …） | `dsh-skill-filesystem/lib/index.js:149-186` | ✅已核实 |
| 17 | 本仓库 bridge **未**注册任何工具 | `index.ts:29` 无 `tools`；全仓库 grep 零命中 | ✅已核实 |
| 18 | 逐请求吊销闸门在方法分发之前 | `bridge.ts:769-790`；`auth.ts:110-128` | ✅已核实 |
| 19 | capability 协商 = 客户端要求 ∩ 服务端条件广告 | `frames.ts:51`、`auth.ts:83-87`、`bridge.ts:991-1007` | ✅已核实 |
| 20 | bridge 自有 WSS 监听器，手机只连 bridge | `transport.ts:444-498` | ✅已核实 |
| 21 | 手机原生模块目前无任何设备工具 API | `modules/dsh-mobile-native/index.ts:96-139` | ✅已核实 |
| 22 | 缺失的设备权限（含 `BIND_ACCESSIBILITY_SERVICE`） | `android/src/main/AndroidManifest.xml:2-7` 只有 6 项 | ✅已核实（未找到） |
| 23 | 待审流复用 owner 客户端，`$events/result` ok ≠ settled | `docs/shared/protocol.md:1609-1613`；`owner-client.ts:1-40` | ✅已核实 |
| 24 | App 端侧独立 agent 运行时 | 既有代码零命中（**未找到**）；可行性见 [ondevice-agent-runtime.md](./ondevice-agent-runtime.md) | ❓**本文未找到**（不由本文判定） |
| 25 | DSH 内置「HTTP 工具端点」 | — | ❓**未找到** |
| 26 | 手机任意路径读写（`MANAGE_EXTERNAL_STORAGE`）的可行性与政策风险 | — | ⏳**未验证**（需真机 + 政策核对） |
| 27 | 无障碍服务在本仓库的声明与配置 | — | ❓**未找到**（零基础） |
| 28 | 大结果分片的确切方案（复用 attachment 反向 / 新增分片帧） | — | ⏳**待定稿**（§4.3.3） |

---

## 9. 下一步建议（不属本文范围，仅列出）

1. **先做 P0 探针**（对齐本仓库既有 `tools/protocol-probe`、`tools/bridge-probe` 的做法）：
   在 bridge 里注册一个**哑工具**（如 `device_ping`）→ 验证 `ctx.tools` 注入、
   `tools/pre-execute {kind:'ask'}` 的审批广播、工具结果在会话事件里的落点。
   **这一步不碰 Android，就能证明路径 A 的主干成立。**
2. 再定 §4.3.3 分片方案与 §4.4 的 scope 存储实现（MediaStore / SAF / App 私有目录三选）。
3. 原生侧从**最低风险能力开始**：`device/notify`（只用到已有 `POST_NOTIFICATIONS`）→ `app.open`
   （`Intent`，无新权限）→ `fs.read`（MediaStore）→ 最后才是 `ui.automation`（无障碍，重）。
4. 每次 DSH 升级执行 §7 清单，按 `docs/shared/implementation-facts.md` 的三分法更新本文。
