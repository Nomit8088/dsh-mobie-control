# 让 App 能操作手机：实现思路与路线图（Lead 综合稿）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> **状态**：设计稿（未实施）。本文是决策与路线文档，不是实现。
> **目标**：在本仓库现有「方案 C（手机远程遥控电脑上的 DSH）」之外，新增**手机自身可被操作**的能力，覆盖三个诉求：
> ① 授权后访问/操作手机文件（**读/写权限分离**）；② 让（电脑上的）DSH 能操作手机；③ App 不依赖远端 DSH 也能执行同类操作。
>
> **证据基座（三份调研 + 本稿复核）**：
> - Android 平台能力与权限事实 → [research/device-capabilities-android.md](../research/device-capabilities-android.md)（**Android 权限以此为准**）
> - 端侧 agent 运行时（期望 3） → [research/ondevice-agent-runtime.md](../research/ondevice-agent-runtime.md)（**端侧运行时以此为准**）
> - DSH 工具缝与本仓库协议接入点 → [research/device-tools-integration.md](../research/device-tools-integration.md)（**协议草案以此为准**）
>
> DSH 事实基准：本机 `@deepseek-ai/dsh@0.2.1-rc.2`（复核时间 2026-10-24）；升级后按 device-tools-integration §7 的 11 条命令复核。
> 本文中所有 `文件:行号` 均由 Lead 亲自抽查过；队友结论的修正见 §7。

---

## 0. 结论先行（TL;DR）

| 诉求 | 推荐做法（一句话） |
|---|---|
| ① 文件访问 + 读写分离 | **SAF（`ACTION_OPEN_DOCUMENT_TREE`）为主路线**：它是 Android 上唯一能在 OS 层表达「只读 vs 可写」的机制（`takePersistableUriPermission` 只持久化 READ 位）；`MANAGE_EXTERNAL_STORAGE` 仅作**用户主动开启的可选增强**，专供「内置 Linux 引擎用真实路径读写 `/sdcard`」 |
| ② 让 DSH 操作手机 | **路径 A**：bridge 插件用官方工具缝注册 `device_*` 工具（`ctx.tools.register(defineTool({...}))`），经**既有 WSS** 转发到手机；权限用 `ctx.tools.guard()` + `ctx.approval.request()` 复用手机既有审批 UI；吊销自动继承既有 `authEpoch` 闸门 |
| ③ 不依赖远端 DSH | **不要把官方 DSH 搬进手机**（693.6 MB + 2 个平台 addon + `targetSdk=36` 下的 W^X 阻塞是结构性的）。改为 App 内自建「**设备工具层 + agent 循环**」，四档阶梯：**T0 确定性技能（离线底座，零 LLM）→ T1 端侧小模型 → T2 云端模型直连（覆盖「订票」）→ Tier4 proot 跑 DSH（仅极客可选）** |

**核心架构判断：一个能力层，三个宿主。**

```
                  ┌──────────────────────── 同一个「设备能力层」 ────────────────────────┐
                  │  工具定义（DSH DSL + 端侧 JSON）· 权限 scope · 策略引擎 · 审计          │
                  └───────┬───────────────────────┬───────────────────────┬──────────────┘
                          │                       │                       │
             宿主1: 远端 DSH            宿主2: 端侧 agent 循环        宿主3: 确定性技能
        bridge 插件注册 device_* 工具     T1 端侧模型 / T2 云端直连       Intent/Provider 模板
        经既有 WSS → 手机原生模块         同一份工具表                  快捷方式/小组件/深链
```

**为什么必须这样切**：如果三个宿主各自实现一套工具与权限，就会出现三份 truth（读/写规则不一致、审计缺口、体验割裂）。正确做法是**手机侧的 Kotlin 能力内核是唯一执行端**，上面三个宿主都只是「调用方」：远端 DSH 经 WSS 调它，端侧 agent 经进程内调用它，确定性技能直接调它。

---

## 1. 期望 ②：让 DSH 操作手机（本稿最硬的部分）

### 1.1 DSH 侧已核实的「工具缝」（Lead 抽查通过）

| 能力 | 证据（`$DSH` = 本机 DSH 安装目录 `node_modules/@deepseek-ai`） | 对本设计的用途 |
|---|---|---|
| 工具注册 service | `dsh-tools/lib/types/index.d.ts:34`（`tools: ToolRuntime`，augment 到 `@deepseek-ai/cordis`） | 插件可注册工具 |
| 注册入口 | `dsh-tools/lib/index.js:2974`（`register(definition) {`）；类型 `…/types/index.d.ts:637` | 返回 **disposer** ⇒ 手机上线/下线可**动态注册/注销** |
| 注册时强校验 | `dsh-tools/lib/index.js:2977`（缺 `output` 抛 `must declare output { schema, render, presentationMeta? }`） | 设备工具**必须声明结构化输出**，不能返回裸字符串 |
| 工具 DSL | `dsh-tools/lib/types/schema.d.ts:178-248`（`DefineToolOptions` / `defineTool`） | 参数用 **DSH 自有 schema DSL**（非 zod/schemastery） |
| 规范范例 | `dsh-tool-working-directory/lib/index.js:1,16,45`（`defineTool` import、`ctx.tools.register(...)`、`export {apply, inject, name}`） | **照此模板写即可**；`apply` 内直接注册 |
| 作用域与限制 | `…/types/index.d.ts:637`（注册到全局**或调用方 agent scope**，scope 遮蔽全局）、`:645`（`restrict({allow,deny})`）、`:656`（`guard()` 单调拒绝） | 三个**权限强制点**（见 §1.3） |
| 工具变化事件 | `…/types/index.d.ts:94`（`'tools/change'`） | 注册/注销后模型可见 schema 自动刷新 |
| 审批服务 | `dsh-user-approval/lib/types/index.d.ts:21,135`（`approval: ApprovalService`、`request(req): Promise<ApprovalOutcome>`） | 高风险设备操作走**官方审批流** |
| 审批只能 open turn | `dsh-user-approval/lib/index.js:130`（`approval.request() outside an open turn` 直接抛错） | **硬约束**：设备/定时触发的调用不能用它（见 §1.4） |
| 审批审计 | `dsh-user-approval/lib/types/types.d.ts:37,48`（`approval/asked` + `approval/decided`） | 审计天然落库，无需自造 |
| MCP | `dsh-mcp-client/lib/types/index.d.ts:25-89`（stdio + Streamable HTTP + headers）；`@deepseek-ai` 下**无 mcp-server 包** | DSH 只会**消费** MCP；路径 B 需自建 server（§1.5） |
| 技能 | `dsh-skill/lib/types/index.d.ts:166,201`（`SkillProvider`、`skills: SkillRegistry`） | 可把「怎么用手机」写成**技能文档**，与工具互补 |

> 主流程度佐证：本机 DSH 内 `ctx.tools.register` 的第一方调用**分布在数十个 `dsh-tool-*` / `dsh-*` 包的上百处**（评审按文件粒度实测 ≥30 个文件命中；精确次数 108/121 两个历史计数均未复现，不作为事实引用）。说明这条缝是官方主路径，不是内部技巧。

### 1.2 落点：改哪里

`packages/dsh-mobile-bridge/src/index.ts` 的形状与官方工具插件**完全同构**（已核实）：

```
:22  export const name = "dsh-mobile-bridge";
:29  export const inject = ["sessionController", "userQuestions", "webServer", "connection"] as const;
:31  export function apply(ctx: BridgeContext, config: BridgeConfig = {}): void { ... }
```

因此接入只需三步：
1. `inject` 追加 `"tools"`（**注意**：`inject` 里声明服务会让插件在没有该服务的 profile 上不加载 → 参照本仓库既有做法，把 `tools` 作为**可选服务惰性读取**，见 `…/src/index.ts` 顶部注释对 `workspace` 服务的同一处理）；
2. 在 `apply` 内为每个设备工具调用 `ctx.tools.register(defineTool({...}))`，把返回的 disposer 收到 `Bridge` 上；
3. 工具的 `execute()` 委托给既有传输层，把 WSS 帧发给手机并 `await` 结果。

**关键优势**：现有 bridge 已有**逐请求授权闸门**——`packages/dsh-mobile-bridge/src/bridge.ts:769` 在**方法分发之前**调用 `checkConnectionAuthorization`（同文件 `:20` 导入；实现 `src/auth.ts`），校验 binding/设备吊销 + `authEpoch` 严格相等 + lease。设备工具帧只要走同一分发路径，就**自动继承**「吊销后立即不可用」，不需要新造安全机制。

### 1.3 权限四道闸（这是本设计的核心）

| 闸 | 机制 | 说明 |
|---|---|---|
| ① 粗粒度授权（可信来源） | 手机上报 `device/capabilities` 的 `granted` scope；**但自报不算数**，服务端另存 `StoredDeviceGrant` | 防「手机说自己有权限」被伪造；服务端记录的是用户真实授权快照 |
| ② scope 语法与读/写分离 | `fs.read:/DCIM` **不蕴含** `fs.write:/DCIM`；写必须显式授予 | 直接落实诉求 ① 的「读写分离」 |
| ③ 单调拒绝（强制点） | `ctx.tools.guard(guard)`（`…/types/index.d.ts:656`）：返回字符串即拒绝，**任何 guard 都不能被另一个 guard 强制放行** | 在 DSH 侧拦「没授权的写」，即使模型执意调用 |
| ④ 人在回路 | `ctx.approval.request()`（高风险/写操作）+ 复用手机**既有**审批 UI（A1/A6，`$events` first-result-wins） | 用户已在用的审批体验直接复用 |

补充：`ctx.tools.restrict({deny:[...]})`（`:645`）可按会话收窄——例如「这个会话只许读手机文件」。

### 1.4 三条硬约束（会直接改设计，必须提前认）

1. **审批必须在 open turn 内**（`dsh-user-approval/lib/index.js:130`，官方理由是跨 turn 的审计对会成为「reload 时的 crash-tail garbage」）。
   ⇒ **设备主动发起 / 定时触发的操作不能走 DSH 审批**，必须走**手机本地确认**，并在审计里标注 `initiator:"device"`。这是 device-tools-integration §4.5 给出「复用 + 新开双层」的原因。
2. **工具结果是 canonical JSON value + `render`→`ContentBlock[]`，不是文本、也不是流式**（`dsh-tools/lib/index.js:2977` 强校验）。
   ⇒ 设备工具要声明 `output.schema`；大文件/长列表要么分页、要么走附件通道，不能靠「流式吐文本」。
3. **写操作绝不自动重试**。读可重试；`callId` 作唯一幂等键，重发返回既有结果、参数哈希不同则报冲突。

### 1.5 为什么选路径 A 而不是「手机暴露 MCP server」

| | 路径 A：bridge 注册工具 → WSS 转发 | 路径 B：手机侧 MCP server |
|---|---|---|
| DSH 侧可行性 | ✅ 官方主路径（100+ 调用点） | ✅ `dsh-mcp-client` 支持 Streamable HTTP |
| 手机可达性 | ✅ 复用既有「手机主动连电脑」拓扑（`src/transport.ts`，WS 只收 `/mobile/v1`） | ❌ **手机没有稳定可达地址**，架构上永远是手机连电脑；等于要为最薄弱处重建入口 |
| 审批 | ✅ 工具调用经过 `tools/pre-execute`，可挂审批 | ❌ **MCP 调用绕过 `tools/pre-execute`**，拿不到审批挂点 |
| 吊销 | ✅ 复用 `authEpoch` 闸门（`bridge.ts:769`） | ❌ 需重建一套鉴权/吊销 |
| 断线语义 | ✅ 可控 | ❌ `mcp-client` 断线退避耗尽会**注销工具**，而手机必然频繁离线 |

**结论：走 A。** 将来若要让第三方 MCP 客户端也能用手机能力，可由 bridge 自己起一个 **loopback-only** 的 MCP server 供 `dsh-mcp-client` 连接——既保留 A 的全部优点，又不新增公网入口与第二套鉴权（这是吸收 B 的唯一可取之处）。

帧名/错误码/scope 语法的完整草案见 [device-tools-integration.md](../research/device-tools-integration.md) §4（含 `device/capabilities`、`device/tool/call|progress|result|cancel`、`device/grant|revoke|audit/log` 与 13 个 `device/*` 错误码）。
**留给实施者决策的一项**：`device/tool/call` 是**首个 bridge→手机方向的 `req`**（现有 `InboundFrame` 只含 `hello|req|ping|bye`），需在「对称化 req/res」与「push 帧」两案中定稿——草案推荐前者（取消需要可寻址的在途身份）。

---

## 2. 期望 ①：文件访问与「读写分离」

### 2.1 路线选择（细节与官方链接见 device-capabilities-android §1）

| | SAF | MANAGE_EXTERNAL_STORAGE | MediaStore | app-specific |
|---|---|---|---|---|
| 表达「只读 vs 可写」 | ✅ **唯一原生支持** | ❌ 全有全无且天然含写 | ⚠️ 部分（读用 `READ_MEDIA_*`，写他人媒体逐批弹窗） | 不适用 |
| 给 Linux 进程用 | ❌ 只有 `content://` URI | ✅ 真实路径 | ❌ 需 `ContentResolver` | ✅ |
| Play 风险 | 低 | **高**（需声明并通过审核） | 中 | 无 |

### 2.2 两级模型（关键认知）

> **"读写分离"不能只靠 OS。** SAF 的「只读」是**你自己在 `takePersistableUriPermission()` 时裁掉 WRITE 位**得来的（DocumentsUI 通常同时给 READ|WRITE）；而一旦拿了 All files access，OS 层就是可读可写。
> ⇒ **最终强制点在 App 级策略引擎**：root 白名单、只读根、写操作二次确认、TTL、审计、吊销。

建议数据结构（详见 device-capabilities-android §6.3）：

```
FileGrant { grantId, rootId, mode: 'ro' | 'rw', source: 'saf' | 'allfiles',
            uriOrPath, expiresAt, createdAt }
WriteTicket { ticketId, grantId, target, decision: 'pending'|'approved'|'denied',
              approvedBy: 'user-local' | 'dsh-approval', expiresAt }
```

### 2.3 必须接受的三条硬事实

1. **`content://` URI 不能被 `open()`**（`new File(uri)`/`stat()` 全无效）。非 root 设备把 SAF 桥接给 Linux 进程**只有「复制进出」一条可靠路径**（FUSE 挂载需 root）。
2. **proot 的 `-b` 只是用户态路径翻译，不提权**：宿主路径仍须以 App 的 UID 可访问 ⇒ 想让内置 Linux 引擎真读到 `/sdcard` 内容，**仍需 All files access**。
3. **「授权后引擎会重启一次」是设计必然**（正是参考截图的文案）：proot bind 列表启动时固定、无法热更新，授权变更必须重建挂载计划再重启引擎，才能保证授权快照一致。

### 2.4 对参考截图的正读

截图里「手机内部存储会出现在 Linux 环境的 `/sdcard` 下，AI 可以读取和修改」——按上述第 2 条，**它只可能由 `MANAGE_EXTERNAL_STORAGE` 实现**。这等于把产品与该权限的 Play 政策强绑定（一个「手机 AI 助手」是否属于合格用途**未核实**，需审核前评估）。
**不申请该权限时的降级架构**：AI 只看到「工作区」目录，需要手机文件时**复制进来处理、结果再写回**——体验差一档，但零政策风险。这是一个明确的产品取舍点。

---

## 3. 期望 ③：不依赖远端 DSH

### 3.1 为什么不能把官方 DSH 搬进手机（硬数据）

| 事实 | 数据 | 含义 |
|---|---|---|
| 安装体积 | **693.6 MB**（`@deepseek-ai` scope 479.7 MB；单个 `libreoffice-kit-win32-x64` 182.0 MB；评审已实测复现） | ⚠️ 注意这是 **win32-x64 全量安装**；linux-arm64 上 LibreOffice 换 152 MB WASM（runtime 调研 §1.8），体积论据单独不构成否决。真正结构性阻塞是下面两行（W^X 与 addon 平台性） |
| 启动必需原生 addon | `koffi`（FFI）、`node-addon-require-builtin`，**均只有 `-gnu`/`-musl` Linux 预编译** | 纯 Termux（Bionic）不可行；只有 proot 里的 glibc 发行版可跑 |
| W^X | Termux 靠 `targetSdkVersion=28` 豁免；**本仓库真实产物是 `targetSdk=36`**（Lead 已从 merged manifest 核实） | **无法调优绕过** ⇒ 「内置 Termux/proot」结构性不可行 |
| phantom process killer | Android 12+ **全机 32 个** phantom 进程上限；`settings` 开关需 adb 且会被重置 | 多进程 Node 环境不可依赖 |

### 3.2 四档能力阶梯（推荐组合）

| 档 | 形态 | 断网可用 | 能覆盖 |
|---|---|---|---|
| **T0 确定性技能** | Intent / ContentProvider / 快捷方式 / 小组件 / 深链 | ✅ **完全可用** | 新建日程、新建联系人、短信草稿、分享、打开指定 App/网页 |
| **T1 端侧小模型** | `llama.rn`（RN 0.88 + New Arch 正好满足其 v0.10+ 要求；有 Expo config plugin；支持**原生 tool calling + GBNF/JSON Schema 约束输出**） | ✅ | 意图路由、槽位抽取、离线降级 |
| **T2 云端模型直连** | App 内直接调 DeepSeek API + 自建 tool-calling（密钥放 Keystore） | ❌ 需网络 | **「订票」这类开放任务** |
| **Tier4 proot 跑 DSH** | 极客可选，不进主路径 | — | 不建议产品化 |

**明确回答「订票」**：T0/T1 缺的不是智能，而是**外部信息与执行通路**。现实形态是「**模型抽槽位 → 深链打开目标 App/网页并预填 → 支付留给用户**」，而不是让 agent 在任意 App 里自动点完支付流程。
T2 有两个已核实的坑：DeepSeek 在 thinking 模式下 `required`/具名 `tool_choice` 会 **400**；且官方文档明确警告 tool arguments **可能是非法 JSON**，必须过 schema 校验。

### 3.3 端侧工具层形态（与 §1 复用同一份定义）

建议做成**端侧 MCP server 形态**（Streamable HTTP；stdio 因 RN 无 `child_process` 不可行），让 T1/T2 与远端 DSH 共用同一套工具定义与权限模型——这正是 §0「一个能力层，三个宿主」的落地方式。

---

## 4. 建议路线图（D 系列，可与既有 P3/P4 并行）

> 依赖关系：**D1/D2 只依赖已完成的 P1/P2 bridge**，不需要等 P3 Gateway；D3 与 P3 无关；D4 依赖 D1–D3。

| 阶段 | 交付物 | 验收（可机械验证） | 主要风险 |
|---|---|---|---|
| **D1 设备能力内核 + 只读** | ① 手机侧 Kotlin 能力内核（文件只读、相册 Photo Picker、日程只读）② `device/capabilities` 握手 + `device/tool/call` 帧 ③ bridge 注册 3–5 个只读 `device_*` 工具 | 真机上：DSH 能「列出 `/DCIM` 最近 20 张照片并读一张的元数据」；吊销 binding 后同调用**立即**返回 `device/revoked`（复用 `bridge.ts:769` 闸门）；工具在手机离线时**不消失**（schema 常驻），只返回明确失败 | `device/tool/call` 首个反向 `req` 的方向定稿 |
| **D2 写 + 审批 + 读写分离** | ① `FileGrant` 两级模型与策略引擎 ② SAF 树授权 UI（只读/可写两种）③ 写操作走 `tools.guard` + 审批 | 未授予 `fs.write:*` 时写调用被**DSH 侧 guard 拒绝**（不是靠模型自觉）；授予后写入成功且有审计；只读根写入被拒；**D4 补充验收（评审）**：All files access（内置引擎模式）开启期间，产品 UI **不得**对引擎可达路径展示「只读」承诺——该档位下 App 级策略对真实路径不可强制（device-capabilities-android §3.4），须以显式「引擎可写」徽标替代 | 审批 open-turn 约束 ⇒ 设备侧确认与 DSH 审批对账 |
| **D3 端侧 agent（不依赖远端 DSH）** | T0 确定性技能层 + T2 云端直连 tool-calling；可选 T1 `llama.rn` | 断网时 T0 技能可用；有网时「订票」能走到「打开目标页并预填槽位」；非法 tool args 被 schema 拒 | 端侧性能（首 token/RSS）**必须真机实测**，文档数字全部未核实 |
| **D4 高风险能力（可选、默认关）** | 无障碍自动化、通知使用权、全文件访问 | 每个能力独立开关 + 独立审计 + 独立吊销；Play 版本默认关闭 | 见 §5 政策风险 |

**建议的第一步不做**：无障碍「操作任意 App」。它同时是 Play 三类高风险之一（无障碍、通知使用权、`SEND_SMS`/`MANAGE_EXTERNAL_STORAGE`）、用户体验最不可预期、且与「深链 + 人在回路」相比收益有限。

---

## 5. 风险与取舍

1. **政策风险（决定能不能上架）**：无障碍自动化、通知使用权、`SEND_SMS`、`MANAGE_EXTERNAL_STORAGE` 都可能被 Play 拒审。建议**内测 APK 全量、Play 版本收敛**，并把这三类做成显式开关。
2. **提示注入（本设计最被低估的风险）**：AI 读手机文件/通知/网页时，**读到的是不可信内容**。必须在设计上保证：不可信内容不得直接升格为指令；**写操作与对外动作一律要求人在回路**；给设备内容打 untrusted 标记（与 DSH 自身对工具返回的处置方式一致）。**落地条款（评审后补，引用 ondevice-agent-runtime §5.5）**：权限确认卡必须展示**结构化参数**（工具名 + 实参），不得展示模型自然语言描述；设备内容进入 agent 上下文时以**数据块**（非消息身份）包装；`external` 级工具的确认卡拒绝按钮与确认按钮同等显著。
3. **安全边界**：手机侧执行端必须与主机侧审批**双重覆盖**（写/无障碍/深链两层都过），只读默认只需一层。审计永不记录文件内容，只记 decision 与结果。
4. **离线/Doze 语义**：绝不把「手机不在线」伪装成「工具不存在」（本仓库既有「不出现假按钮」的原则）；失败信息要可解释（`device/offline` / `device/not-foreground`）。
5. **工程成本**：D1–D4 的真实成本主要在 Android 侧（权限 UI、策略引擎、各 ROM 差异），不在 DSH 侧——DSH 侧的缝已经存在且稳定。

---

## 6. 未核实清单（须落地前验证，按影响排序）

1. **Play 是否批准「手机 AI 助手」申请 `MANAGE_EXTERNAL_STORAGE`** ⇒ 直接决定 §2.4 两条路线选哪条。
2. 持有 All files access 时能否访问 `/sdcard/Android/data`（含他人 App）与 `/Android/obb`（社区说法不一致，保守假设不可访问，须真机实测）。
3. SAF 可持久化 URI 数量上限准确值（128 / 512？）。
4. 仅新增 SAF 授权时是否**必须**重启引擎（影响 UX 重量）。
5. 无障碍服务是否豁免 Android 10+ 的后台启动 Activity 限制（决定「AI 自动打开 App」能否不依赖 `SYSTEM_ALERT_WINDOW`）。
6. 端侧模型性能数字（首 token、tokens/s、峰值 RSS）——**全部未核实**，D3 必须真机实测。
7. `linker64` 绕过 W^X 在 Android 14/15/16 的现行有效性（调研中唯一相关中文长文被判定为 AIGC 垃圾内容，已丢弃，不采信）。
8. `@deepseek-ai/dsh` 在 **linux-arm64** 上的实际安装体积（693.6 MB 是 win32-x64 数据）。
9. 大结果（>256 KiB）分片方案：复用反向 `attachment/*` 还是新增分片帧。

完整清单见三份调研文档的附录 A。

---

## 7. Lead 复核记录（含对队友结论的修正）

| 项 | 结论 |
|---|---|
| DSH 工具缝 | ✅ 抽查通过：`dsh-tools/lib/index.js:2974`（register）、`:2977`（output 强校验，含报错文案）、`dsh-user-approval/lib/index.js:130`（open-turn 约束）、`packages/dsh-mobile-bridge/src/bridge.ts:769`（逐请求授权在分发前） |
| `inject` 现状 | ✅ `packages/dsh-mobile-bridge/src/index.ts:29` 确为 `["sessionController","userQuestions","webServer","connection"]`，**尚无 `"tools"`**；`:22` name、`:31` apply |
| **`targetSdkVersion`（android 文档附录 A 列为首要未核实）** | ✅ **已由 Lead 核实：`minSdkVersion=24` / `targetSdkVersion=36`**，取自 `apps/mobile/android/app/build/intermediates/merged_manifests/release/processReleaseManifest/AndroidManifest.xml:7-9`；package `dev.dshmobile.app`，versionName `0.3.0`。**该值覆盖 android 文档附录 A 第 1 项**——`targetSdk=36` 意味着 §2/§3 的现代限制全部生效，W^X 不可绕过这一结论成立。 |
| **「release 签名口令硬编码」告警（队友提出）** | ⚠️ **方向对、定性需修正，不是仓库泄漏**。事实：`apps/mobile/android/app/build.gradle:85-88` 确有明文口令；但该文件位于 `.gitignore:14` 忽略的 `apps/mobile/android/`（`expo prebuild` 每次重新生成），`git ls-files` 确认**未被跟踪**，`git ls-files` 中唯一的签名相关文件是 `apps/mobile/keystore.properties.example`（占位 `CHANGE_ME`）。明文是 `plugins/withReleaseSigning.js:96-104` 从 **`apps/mobile/keystore.properties`**（`.gitignore:47` 忽略）注入的**生成产物**，这是 Gradle 签名的正常机制。**真实风险等级**：本地磁盘明文（可接受）+ 仓库外 keystore（`D:/dev/agent_dev/dsh-mobile-secrets/`）。**无需紧急处置**；若要收紧，可只做「`keystore.properties` 与 keystore 均已忽略 + 权限收紧」的例行检查。 |
| 工作区洁净度 | ⚠️ 仓库**并非干净起点**：另有 15 个已修改 + 6 个未跟踪条目属于**并行的「App 更新」工作流**（`ApkUpdater.kt`、`UpdateDownloadService.kt`、`src/update/*`、`packages/gateway/src/updates.ts`、`docs/shared/protocol.md` 等），**非本次改动**。本次唯一新增是 `docs/research/`（未跟踪）与本文。⇒ 本文对 `docs/shared/protocol.md` **只作语义引用、不引用行号**（该文件在本次窗口内被并行改动过）。 |
| 队友结论修正 | ① `ctx.tools.register` 调用点计数 121（队友报 108），差异来自 glob 范围，已弱化为「100+」；② 签名告警定性如上修正；③ Android 文档对自身「官方文档」条目标注了方法学限制（`developer.android.com` 正文 JS 渲染，抓取工具只能取到导航框架），**该自我披露是诚实的，但意味着其中的正文级细节属未核实**，落地时必须复核——这一点在引用其结论时需保留。 |

---

## 8. 与既有文档的关系

- 本文**不改**现有方案 C 的任何决策，只新增一条并行能力线（D 系列）。
- 建议后续动作：① 按本文 §4 拆 D1 任务单；② 把 §1.2 的三步接入点写进 [protocol.md](../../shared/protocol.md) 的新章节（需等并行工作流停止改动该文件后）；③ 把「设备能力」加入 [feature-matrix.md](./feature-matrix.md) 作为新档位。
