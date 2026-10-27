# 2026-10-20 · P3 实现：工作区分类/筛选/默认工作区 + 审批中心分组 + 外部作答结果回填

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 状态标记：✅源码确认 / ✅已运行验证 / ⏳待验证。
> 本轮把 2026-10-19 冻结的需求**全部实现**，并在真实 DSH 上验收。

## 1. 元信息

- 日期：2026-10-20（Asia/Shanghai）
- 触发：用户在需求冻结后说「直接解决了吧，开始执行」
- 代码改动：
  - `packages/mobile-protocol/src/{methods,constants,errors,frames}.ts`
  - `packages/dsh-mobile-bridge/src/workspaces.ts`（**新增**）
  - `packages/dsh-mobile-bridge/src/{bridge,sessions,pending,types}.ts`
  - `apps/mobile/src/store/workspaces.ts`（**新增**）
  - `apps/mobile/src/{store/store,store/logic,store/fake-client,contracts/client,protocol/connection,protocol/app-client}.ts`
  - `apps/mobile/src/screens/{CodexControlScreen,PendingCenterScreen}.tsx`
  - `tools/bridge-probe/bridge-probe.mjs`（新增 r9 场景 + DSH_HOME 隔离）
- 测试新增：`packages/dsh-mobile-bridge/test/workspaces.test.mjs`、
  `apps/mobile/test/{store.workspaces,store.workspace-integration}.test.mjs`
- 文档：`protocol.md`（§5.8/§5.9/§7.5）、`feature-matrix.md`（S6/S6b/S30 + 新增 S31/S32）、
  `implementation-facts.md`（§L11/§L12）、`changelog.md`、本文件

## 2. 完成度

| 项 | 状态 |
|---|---|
| `workspace/list`（协议 + bridge + client + store） | ✅ |
| `session/create` 的 `workspaceId` / `allowUngrouped` | ✅ |
| 默认工作区（配置 + 启动物化 + 失败语义） | ✅ |
| 会话列表按工作区分组 + 多选筛选 + 折叠 | ✅ |
| 审批中心按工作区分组 | ✅ |
| 外部（桌面）作答结果回填 | ✅ |
| 会话/搜索可见性口径（隐藏归档 + subagent） | ✅ |
| bridge 单测 | ✅ 47/47 |
| mobile 单测 | ✅ 195/195 |
| typecheck（base + mobile） | ✅ 0 error |
| **真实 DSH e2e（r9）** | ✅ **10/10 PASS** |
| Android 模拟器/真机实测 | ⏳ 未做（本轮无 UI 渲染验证，见 §9） |

## 3. 关键设计决策（实现时敲定的）

1. **不订阅 `workspace/follow`**：registry 是同步内存投影（§L6），`workspace/list` 现读即最新。
   代价：电脑端增删工作区后手机需重新拉取（刷新/重连时自然发生）。
2. **`workspaceId` 由 bridge 派生注入 `SessionSummary`**：一次往返完成分组，手机不做 join。
3. **默认工作区启动即物化**：`workspace/list` 是纯读，若不启动时解析，新主机首个列表报不出
   `defaultWorkspaceId`（真实 DSH 首次运行就暴露了这个）。
4. **`allowUngrouped` 是显式逃生舱**，不是默认路径；配置错时**显式失败**不静默降级。
5. **不隐藏 blank 会话**（与桌面不同，有意为之）：手机隐藏刚建的空会话会造成「刚建就消失」。
6. **外部作答靠回读 `session/history`**：`session/history` 是冷读、不激活 Agent（§A5），
   可安全用于关闭路径；无证据仍报 `closed-unconfirmed`，绝不猜结果。
7. **`watchInternal` 有界**：上限 16 个会话、TTL 10 分钟，由维护定时器回收，
   避免「每个 pending 都永久订阅一个会话」。
8. **不提供跨工作区迁移**：官方无该 Remote 方法（§L1），UI 文案也写明「已有会话归属无法更改」。

## 4. 源码核实补充（新增）

### `DSH_HOME` 隔离（§L11）

`@deepseek-ai/dsh-home-paths` 的 `resolveDshHome`：优先级 `配置 > $DSH_HOME > ~/.dsh`，
空串视为未设置。workspace 注册表在 `$DSH_HOME/storages/workspace.json`。

⇒ 所有会创建会话/工作区的测试必须设 `DSH_HOME`。bridge-probe 此前**没有**设，
会污染用户真实注册表；本轮已修（`env.DSH_HOME = OUT_DIR/dsh-home`）并验证生效。

### 真实环境验证（§L12）

`bridge-probe --only r9,basic` 在真实 `dsh --profile web`（0.2.1-rc.2）上的十项断言见
`implementation-facts.md` §L12。

## 5. 过程中发现并修复的 4 个缺陷

| # | 缺陷 | 表现 | 修复 |
|---|---|---|---|
| 1 | 默认工作区启动未物化 | 真实 DSH 首个 `workspace/list` 无 `defaultWorkspaceId`，r9 直接 FAIL | bridge 启动时 `resolveDefault()`（幂等，失败只 warn） |
| 2 | `settle()` 硬编码 `external:false` | 桌面先答时即使查到结果，手机仍显示「结果未知」 | `settle()` 接受 `external`，回读路径传 `true` |
| 3 | workspace 错误归一化不一致 | `workspace/invalid-path` 原样冒泡，手机无法区分「选错」与「主机配置错」 | 统一归 `workspace/default-unavailable` 并附原因 |
| 4 | probe 未隔离 `DSH_HOME` | 会写入用户真实 `~/.dsh` 注册表 | 设 `DSH_HOME` 到 `.tmp/bridge-probe/dsh-home` |

> 缺陷 1、2 都是「文档写对了、实现没做到」，且**只有真实进程能暴露**（单测全绿时仍存在）。
> 这印证了本项目「mock 通过 ≠ 真实通过」的既有结论。

## 6. 证据

| 证据 | 位置 |
|---|---|
| r9 场景定义 | `tools/bridge-probe/bridge-probe.mjs`（`scenario('r9', ...)`） |
| r9 运行结果 | `.tmp/bridge-probe/result.json`（10/10 pass） |
| r9 详细日志 | `.tmp/bridge-probe/{progress,evidence}.log` |
| probe 隔离验证 | `.tmp/bridge-probe/dsh-home/storages/workspace.json` 有记录，真实 `~/.dsh` 仍 8 个工作区 |
| 单测 | `node --test --test-isolation=none packages/dsh-mobile-bridge/test/*.test.mjs`（47/47）<br>`node --test --test-isolation=none apps/mobile/test/*.test.mjs`（195/195） |

## 7. 运行手册

```powershell
# 全量单测（必须加 --test-isolation=none：沙箱内 node 子进程 spawn 会被拒）
node --test --test-isolation=none packages/dsh-mobile-bridge/test/*.test.mjs
node --test --test-isolation=none apps/mobile/test/*.test.mjs

# typecheck
npx tsc -p tsconfig.base.json --noEmit
pnpm --filter @dsh-mobile/mobile exec tsc --noEmit

# 真实 DSH 工作区验收（自动起停临时 dsh + bridge，端口自动清理）
node tools/bridge-probe/bridge-probe.mjs --only r9,basic --port 3991 --bridge-port 3784 --admin-port 3785

# 配置默认工作区（生产）：在 bridge 插件 config 里加
#   defaultWorkspacePath: "D:/dev/agentPrograms/dsh_mobie"
#   ensureDefaultWorkspace: true   # 目录不存在时自动创建
```

## 8. 风险与已知限制

| 项 | 说明 |
|---|---|
| 未做 UI 渲染验证 | 本轮只做 typecheck + 逻辑单测；分组/筛选/选择器的**视觉**未在模拟器上跑 |
| 工作区列表不实时 | 电脑端增删工作区后，手机需刷新/重连才看到（有意取舍） |
| 外部作答仍可能无结果 | 若桌面作答发生在 bridge 未 follow 且已超出 `session/history` 尾页窗口时，仍报 `closed-unconfirmed` |
| `watchInternal` 上限 | 超过 16 个并发 pending 会话时，最旧 watch 被回收，只能靠回读路径 |
| 跨组迁移不存在 | 上游语义限制，不是遗漏 |

## 9. 未完成 / 下一步

1. **Android 模拟器实测 UI**（最高优先）：分组折叠、筛选 sheet、新建下拉、审批中心分组渲染。
2. 真机验证（Doze/Wi-Fi/相机）——P2 遗留项，与本轮无关但同样未做。
3. 可选增强：把「电脑默认」工作区做成设置页可改（当前在 bridge 配置里）。
4. 可选增强：未分组噪音治理（本机有 182 个 `.tmp/*-workspace` 探针会话）。

## 10. 进程状态

- 本轮所有 `dsh` / probe 进程均已自动清理：`bridge-probe` 输出确认
  `port3999Closed:true, bridgePortClosed:true, adminPortClosed:true`。
- 未提交 git（用户未要求）。
