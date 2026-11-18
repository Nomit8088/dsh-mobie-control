# 阶段 A 宿主能力隔离证据

状态：待完整宿主/设备验收；初始平台模式启用与存量转换均 **blocked**。

日期：2026-11-17（Asia/Shanghai）。仓库基线 `3a16f2bb9864f167e3c2c1290d1e0b460d39f616`，工作区包含其他协作者/用户未提交改动。仅新增 `tools/bridge-probe/phase-a-host*` 范围内文件。主设计见 [统一平台用户权限方案](../../docs/gateway/plans/unified-platform-user-permissions.md)。

## 实测层级与安全边界

[安全探针](phase-a-host.mjs) 直接动态导入本机安装目录的真实 `SessionController`、`SessionQueryEngine`、Cordis `Service`；执行真实 constructor/init、create/fork/list、ID 生成与 fork seed 逻辑。Agent 生命周期、持久化、workspace registry、projection、Typert、插件装载均为隔离夹具。`agents.create` 仅向本探针目录写合成 JSON 并返回合成 Agent，不调用 `setup`，不启动 Agent 循环。真实 controller 的 mkdir 也被约束到独立夹具工作区。

这证明“真实安装 controller/query + mock 外围”的隔离行为，**不等于完整宿主 Agent/JSONL/插件链路实测**。挂接/发布后失败为定点注入；它们证明 controller 的错误传播和 ID 保留边界，不证明真实 Agent 一定在相同位置抛错。进程退出测试是独立子进程中的主动 `process.exit(86)`，不等同 OS 掉电/真实宿主崩溃。

未读取真实会话列表、内容或 JSONL；未调用当前宿主 HTTP/WS；未向模型发消息、执行模型工具或审批；未安装、重启、改配置或修改运行宿主。只读进程核对使用 `Win32_Process` 命令行元数据。未发生 sandbox denial；无绕过或提权。

## 安装与运行进程证据

运行 Node `v24.14.1` / Windows。安装的 DSH、controller、query、session、workspace 均为 `0.2.2-rc.1`，Cordis `4.1.0`。安装 DSH 的 engines 要求 `>=24.9.0`；不能用仓库 Node 最低要求代替此安装包要求。完整包路径、版本、SHA-256 见 [可移植结果摘要](phase-a-host-results.json)。

```text
安装根：C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\
当前进程 PID 1848，ParentProcessId 22028
ExecutablePath: D:\dev\nodejs\node.exe
CommandLine: "D:\dev\nodejs\node.exe" C:\Users\nomit\AppData\Roaming\npm/node_modules/@deepseek-ai/dsh/lib/bin.js web
```

这仅证明运行进程的 CLI 入口路径与 `web` 参数。未读取 profile 配置，未 attach/debug 进程；无法证明其已经加载的 controller 模块路径、内存字节或哈希与磁盘安装产物一致。下表哈希均为探针读到的磁盘产物，直接导入路径证明本探针使用该产物，不可扩展成当前服务的内存模块证明。

| 产物路径 | SHA-256 |
| --- | --- |
| [CLI 入口](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/lib/bin.js>) | `b6640801a5a65aae9f53ca21bcce3b2ea28bd9e9554c939c1ff7c4448d91fa18` |
| [CTRL](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js>) | `4cf6c66e65cce865d270fa89405b96d048ffa62e493e4ffbd1a826be2207a4cd` |
| [TYPES](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/types/types.d.ts>) | `e9f0491ddbaa4e945f987dae2da3ff3bc42d126916fb4df2a965e0f05d678c78` |
| [CLIENT](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/client.js>) | `13a1b441f7fe7fa7698a3352b1904e5645fd844e6f63a7c1c5fcef415cfcae4c` |
| [QUERY](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-session-query/lib/index.js>) | `76ce2944e561c12f48b5e240d68cafe54ce6d667b1d20722e6939ed834489939` |
| [WORKSPACE](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-workspace/lib/index.js>) | `931ca0cb10c5102066c7723690a887f0e6e8e7ab0ffdee1a782686745b0b934f` |
| [RemoteError](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-typert-protocol/lib/index.js>) | `8d48ddbb4bbc62585ce5a4d3a7f53b39f55581b5320c1cae681766edd15ff8af` |
| [FORK](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-session/lib/types/fork.js>) | `72ca7ae2cce506eb607e565f2e6b15fc6e3c2663de8403f79e37fc3a469e34cf` |

本地安装绝对路径仅用于该环境溯源，其他电脑按安装根重跑；仓库可移植摘要将临时夹具绝对路径替换为 `<isolated-run>`，无真实会话数据。原始日志/夹具由 [专用忽略规则](phase-a-host-runs/.gitignore) 排除，不作为提交证据。

## 运行结果

仓库根目录执行，无网络/依赖安装前提；Windows 命令：

```powershell
node tools/bridge-probe/phase-a-host.mjs --runtime-root C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh
```

最终运行记录时间 `2026-11-17T06:40:52.202Z`，**18 passed / 0 failed，exit 0**。控制台给出本轮独立目录中的结果位置；每轮新 UUID 目录，不覆盖既有原始记录。`--crash-worker` 为内部子进程入口，不需人工调用。它只允许写专用前缀下路径。原始报告不自动更新仓库内的固定证据摘要。

| 用例 | 实际观察（均通过断言） |
| --- | --- |
| live 空会话复用 | 返回请求 ID；Agent create 次数 0 |
| cold 空会话复用 | 返回请求 ID；走夹具 resume，Agent create 次数 0 |
| 已开始会话指定 ID | 返回新随机 ID；只创建一次 |
| 已归档空会话 | 不复用；返回新随机 ID |
| 无 ID 重复 create | 两次调用产生两个不同 ID，不具幂等保证 |
| create 挂接失败 | `session/workspace-attach-failed`，`details.sessionId` 为已发布 ID |
| create 发布后普通错误 | `gateway/internal`，`details={}`；只有夹具旁路知道已发布 ID |
| fork 正常 | 返回新 child ID；真实 seed 生成，继承事件数 1 |
| fork 挂接失败 | `session/workspace-attach-failed`，`details.sessionId` 为 child ID |
| fork 发布后普通错误 | `gateway/internal`，`details={}`；child ID 未随错误返回 |
| create 调用方超时 | 10ms 超时后，宿主方法在外围延迟 60ms 后仍完成；调用一次，未重放 |
| fork 调用方超时 | 同上；晚返回 child ID；未重放 |
| create cwd 冲突 | `session/conflict`，携带请求 ID；无 Agent create |
| 同 ID 并发空复用 | 同 controller 两请求仅创建一次，均返回原 ID；只证明局部串行化 |
| 历史/归档/隐藏枚举 | 真实 QUERY 合并 3 条合成持久化记录；公开 CTRL list 只有历史/归档 2 条，遗漏 cold 无 cwd 记录；响应只有 items |
| 同一 controller 两次并发 create | 同一 `f.controller` 的两条独立随机 ID 请求均发布；没有第二个 controller，也没有真实桌面入口，不能作为全入口冻结证据 |
| create 子进程退出 | 已有合成发布文件，但 controller 未返回；intent pending、无 sessionId；exit 86，未重放 |
| fork 子进程退出 | 同上；新 child ID 仅夹具旁路可见；exit 86，未重放 |

开发夹具曾出现两轮失败：初始化缺少 `onEventChanged`（0/14）及误读错误字段为 `detail`（12/14）；已补充纯外围 stub，并按真实 `RemoteError.details` 更正。它们不构成宿主能力失败，原始开发日志未纳入交付摘要。

## 源码定位与集成约束

| 结论 | 对应安装产物证据 |
| --- | --- |
| create request 没有 requestId，sessionId 只是候选复用/新身份，返回 ID 可不同 | [TYPES:263](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/types/types.d.ts#L263>)，`SessionCreateRequest`；[TYPES:274](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/types/types.d.ts#L274>)，返回 ID 契约 |
| 按指定 ID 的进程内链，而非全局创建冻结 | [CTRL:235](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js#L235>)，`createSession`；[CTRL:318](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js#L318>)，`inOrder` |
| live/cold 复用谓词、无法复用就 mint | [CTRL:329](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js#L329>)，`claim`；[CTRL:380](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js#L380>)，`reuseLive`；[CTRL:406](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js#L406>)，空会话谓词 |
| 随机 ID 与真实 mkdir，操作不是“只构建请求” | [CTRL:421](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js#L421>)，`createMinted/createAgent` |
| 归档禁止复用，挂接失败带已经创建的 ID | [CTRL:666](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js#L666>)，`create`；挂接错误在 689–692 |
| fork 生成 child，普通失败不带 child ID，挂接失败带 ID | [CTRL:756](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js#L756>)，`fork`；ID 在 786、普通错误在 806、挂接错误在 811–814；[FORK:18](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-session/lib/types/fork.js#L18>)，真实 seed 算法 |
| create 普通错误统一为 gateway/internal、空 details | [CTRL:972](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js#L972>)，`rejectCreation` |
| 公开 list 冷记录只保留 cwd 存在者 | [CTRL:2752](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js#L2752>)，条件在 2763；[CTRL:3891](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js#L3891>)，再按 remoteAccess 过滤 |
| list 响应没有全局水位/快照 token | [TYPES:246](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/types/types.d.ts#L246>)，请求虽有 cursor，响应只有 items |
| QUERY 合并持久化后 live，未提供跨层原子快照 | [QUERY:95](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-session-query/lib/index.js#L95>)，先 await 持久化 list，再读 live；[QUERY:1072](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-session-query/lib/index.js#L1072>)，公开委派 |
| 归档集合单独存储，并保留 workspace sessionIds 槽 | [WORKSPACE:500](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-workspace/lib/index.js#L500>)；归档队列仅协调自身 registry 操作，不能据此证明创建入口冻结 |
| 桌面客户端也走 session.create，无平台转换锁参数 | [CLIENT:3336](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/client.js#L3336>)，调用在 3348，按返回 ID 记录在 3353 |
| 错误关联字段正确名称是 details | [RemoteError:11](<C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-typert-protocol/lib/index.js#L11>)，赋值在 25 |

## blocked 项与未覆盖环境

- **初始平台模式启用、旧数据转换：blocked。** 需要完整覆盖历史、归档、冷/隐藏记录，并与所有桌面/其他创建入口协调的原子索引水位或全入口创建锁。现有公开 list 不足；两次扫描一致不能当原子证明。registry 内部归档队列、同 ID controller 链均不能代替该能力。仅新建空 profile 也不能绕过初始启用门禁。
- **响应丢失、超时、崩溃后的自动关联：blocked。** create/fork 的公开请求没有可靠 operation/requestKey 关联契约；本套 controller 夹具旁路日志不是平台证明。追加的 [provider 协调证据](phase-a-host-coordination-evidence.md) 已验证 bridge 插件内正式组合与 native ID 的持久意图关联必要环节，但尚未实现 operation/result/ACL/mode 原子事务。pending 保持 unknown/reconcile/quarantine，不自动重放、不自动绑定/曝光候选 ID。当前仍有 bridge provider/sidecar 可行路线，不据此直接要求宿主扩展。
- **挂接失败是特例。** 仅可信的 `session/workspace-attach-failed.details.sessionId` 可供上层记录已经存在的宿主对象。它不是“会话创建失败且无副作用”；之后的 ACL/result 原子提交和失败回收由平台实现，本探针未接生产 ACL。
- **运行产物一致性：待验收。** 只证实 CLI 进程入口、磁盘安装版本/hash及探针导入路径；当前服务 controller 内存内容未证明。若要更高证明，应由宿主提供只读版本/加载模块路径信息，不能偷偷 attach 或修改运行服务。
- **完整宿主/设备：未验证。** 本套 18 项 controller 测试未跑真实 Agent/JSONL，追加 [provider 协调探针](phase-a-host-coordination-evidence.md) 已独立执行真实 idle Agent 创建/恢复、JSONL、隔离插件组合与 facade 移除。两套不等于生产 controller→Agent→workspace→ACL 全链路；真实 desktop UI 并发、生产插件启停、Android、macOS/Linux、第二台电脑、反向代理/Tailscale 仍未验证。真实业务会话仍未接触。

## 追加路线核查（2026-11-17）

独立审查 A-10 已指出原表误写为“两个 controller”；上表现收窄为同一 controller 两次并发调用，原始 18 项结果不变，未补造多实例或桌面证据。按用户确认，A-05 优先研究 bridge 包内正式 provider 组合、严格库存与持久协调，不预设必须改 DSH 核心。新增[插件钩子探针](phase-a-plugin-hooks.test.mjs)在真实 Cordis/SessionStore 的独立内存 scope 中最终 7/7；其中自定义 provider 可拦直接 prepare/enter，但仍无磁盘/Agent/全入口/崩溃验证。详细版本/hash、反例、实施分解和未执行项见[阶段 A 追加证据](../../docs/gateway/plans/unified-platform-user-permissions/phase-a-evidence.md#8-a-05-追加核查bridge-插件优先路线)。本轮已追加独立的 [host provider 协调证据](phase-a-host-coordination-evidence.md)，真实 Cordis/JSONL/Store/Registry/Loop/Projection 12/12，真实 idle Agent create/seed/dispose/resume 与三个进程退出检查均通过；必要环节可在 bridge 包内正式组合，本轮不提 DSH 扩展。全局写者互斥、严格库存、workspace domain 与 operation/ACL/mode 原子提交未实现，A-05 继续 blocked。A10 命名/注释/结果本轮同步更正，host 18/18 重跑并刷新汇总。

## 检查

以下数字为最初宿主探针交付时的检查记录，追加轮次检查见上述证据。本范围为只运行 Node 的工具与证据，无产品源码或生成 lib 改动，不需产品 build/typecheck。本轮 `pnpm docs:check` 通过：107 Markdown、1078 本地链接、0 错误；命令前置环境输出 lockfile up to date / already up to date，未观察到新增依赖或 lockfile 变化。`git diff --check` 通过；新增文件另做尾随空白检查，原始结果被忽略规则覆盖。
