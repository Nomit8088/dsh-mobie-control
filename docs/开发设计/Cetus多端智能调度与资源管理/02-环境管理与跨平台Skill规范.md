# 02 环境管理与跨平台 Skill 规范

[总体设计](00-总体架构与产品设计.md) · P2 配置和检测，P8 授权初始化 · P2 已有隔离实现，P8 已有隔离实现、真实执行关闭

## 需求功能简述

用户指定「在 Mac mini 上分析 4.5 的缺陷」，系统应定位到该电脑实际的 4.x 仓库。两个系统可以使用不同目录名、解释器路径和 Shell。Gateway 维护模板与主机映射，Bridge 按真实主机状态校验，DSH 在选定项目内按规范执行。Bot 只需了解项目标识、版本范围、可用能力和缺失原因。

## 详细设计

#### 关键模块的细节设计(表结构说明/数据字典等)

##### 双机环境基线

2026-12-12 依据独立环境建设会话的交付报告第 3、5、8 节和最终配置核对。Mac mini 为 Apple M4、macOS 26.6.2、DSH `0.2.2-rc.4`。原来的 `kingeye` 已改名为 `kingeye_v_4`，新拉取的 `kingeye` 是 5.x。旧映射或会话即使路径仍存在，也必须重验仓库、版本族与工作区。表内分支和提交仅作交接时的对照，完整路径留在主机。

| 主机与逻辑项目 | 交接时目录与运行环境 | 验证范围 |
| --- | --- | --- |
| Windows | DSH `0.2.2-rc.1`。`kingeye` 用 uv、Python 3.11.9，`kingeye_v_4` 用 Poetry 1.1.15、Python 3.6.8 | 保留现有 Junction 和独立环境，尚未切换跨平台 Skill 副本 |
| Mac `kingeye-v5` | `kingeye`，`develop/5.3.0` @ `7fca6ded7e`，uv、Python 3.11.9 arm64 | 公共依赖导入、服务健康、Taskfile 列表与试运行通过。独立 Worktree 已验证创建、依赖同步、识别和清理 |
| Mac `kingeye-v4` | `kingeye_v_4`，`release/4.5.x` @ `97e15d77f5`，Poetry 1.1.15、Python 3.6.15 x86_64，经 Rosetta 运行 | 249 个依赖已安装，编译型依赖导入、三项服务连接和 Taskfile 试运行通过。macOS 依赖标记排除 Pillow，图片相关动作受限。Worktree 与容器回退未实测 |
| Mac 配套项目与知识库 | `bk-monitor`、`bk-monitor-gf` 仅有源码。Obsidian 独立 Git 副本 | DSH 已检索到 KLC 结构文档。仓库存在不证明已注册工作区或 Bot 有权读取 |

两个版本的 `dsh headless` 均使用本机模型配置运行成功，能识别项目、解释器和测试入口。Colima 内两套 MySQL、Redis、Kafka 使用不同宿主端口，4.x 另有仓库外的端口覆盖配置。仅 5.x 启动了 Elasticsearch。资源互斥见 [06](06-离线恢复与并发调度.md)。

**按动作判定。** 两个版本可做本地源码分析，项目整体为 `partial`。私有 PyPI 尚未配置，5.x 缺 6 个私有包、4.x 缺 7 个。由本人在本机配置后再用 `cw-install-private-deps` 补齐，分别运行 `task prepare-test` 和 `task test-klc`（4.x 加 `COVERAGE=0`）。目前只有试运行证据，完整测试未通过验收。GitLab CLI 已安装但尚未登录，SSH 会话无法从钥匙串取得凭据，远端写入和 MR 交付仍受阻。镜像仓库登录仅影响备用容器。上述缺项不阻塞 Cetus 的 P1 独立夹具开发。

管理台提供模板、主机、项目三个视图。主机页展示最近检测时间、来源、按动作就绪情况及修复建议。允许用户在 Gateway 编辑非敏感路径映射，默认使用端侧路径引用；完整路径限本人管理视图，禁止进入 Bot 模型、普通日志或共享模板。凭据仅存执行端，检测只报告「可用、待登录、无法核实」。

#### 模型设计

| 对象 | 关键字段 | 写入与约束 |
| --- | --- | --- |
| `platform_environment_templates` | `templateId,revision,projectId,versionFamily,platforms,requirements{inspect,test,deliver}` | Gateway 维护。版本族是选项，具体分支须另验 |
| `platform_environment_hosts` | `hostId,revision,platform,arch,roots[],worktreeRootRef,maxParallel,maxWriters` | 每台电脑一份。根为用户确认的目录或卷引用，正整数并发上限满足 `maxWriters ≤ maxParallel` |
| `platform_environment_instances` | `instanceId,hostId,projectId,workspaceId,repoKey,rootRef,templateId,runtime,revision,preferred` | `runtime=native/native-rosetta/container/none`，按需记录 `pythonArch`。`none` 仅提供源码。每个项目可登记多份，仅一个默认，歧义时列候选 |
| `platform_environment_probes` | `instanceId,environmentRevision,probeSeq,observedAt,head?,branch?,dirty?,checks[]` | Bridge 上报事实，Gateway 计算动作状态。`checks` 含检查名、结论、脱敏原因、可选版本，环境变更立即过期 |
| `setup_run` | `runId,instanceId,recipeDigest,approvalId,step,state,receipt?` | P8。按主机、配方摘要和步骤记录，用于中断核对 |

**P2 实现边界。** 固定所有者在个人中心维护本人已获批独占主机，每个账号、主机、项目和工作区组合唯一，默认项按账号、主机和项目限制为至多一个。Gateway 随机生成稳定实例 ID。模板、主机或实例变化使相关环境修订递增。共享模板修改须覆盖所有关联主机的当前授权。五分钟、离线、Gateway 重启和修订失配均使旧观测失效，恢复联络后须逐实例重新探测。撤权即时收回访问。分支和版本文件等证据须一致，结束复核发生漂移时丢弃旧样本。分析要求卷、路径、工作区、Git、仓库、版本、分支和工作树全部核实。测试再核对解释器、Task 和模板前置项。交付再要求 glab、登录、完整测试证据及模板附加项。任何动作均不授权 [03](03-DSH能力发现与任务调度.md) 的 `writeCode` 或 `publishMR`。并发限制只校验配置。

**本机映射适配。** P2 仅使用[显式配置的端侧映射](../../bridge/development.md#环境检测)，不自动发现配置、不展开变量、不加载 Skill。下列内容说明参考语义。 Mac 的 `cw-dev-env` 先取 `CW_ENV_FILE`，未指定时使用 `~/.config/cw-dev/cw-env.json`。配置和 Skill 根通过软链指向外置盘。P2 优先复用这套逻辑键，Gateway 持有映射关系、模板修订和脱敏状态，本机提供实际值。

- 按已授权的 `projectId` 将 `project.*` 绑定到 `projects.<id>.*`。例如 `kingeye-v5.root` 指向 5.x 主仓库。`branch`、`version` 仅作预期值。`depTool`、`pythonVersion`、`pythonArch` 按实际解释器复核。`envFiles` 只核对存在性，`testCommand` 与 `services` 仅匹配受信任入口，不远程执行任意配置字符串。
- `cw_env.py project` 可用 Git 公共目录识别 Worktree。实际工作树路径与主仓库根分开，解析器在独立解释器缺失时可能回落主仓库，受管测试仍须验证隔离。`workspace.worktreeRoot` 可由项目覆盖，`stateRoot`、`reportsRoot` 留在主机。`knowledge.vaultRoot` 必须与获准库一致。
- `cw_env.py check` 可检查路径和解释器，但不证明分支、测试服务或授权正确。解析器会展开环境变量，禁止把展开后的配置、完整检查输出或凭据上传。只允许已登记的键和受控占位符。旧 Mac 示例中 4.x 的 `pending` 与 3.6.8 已过时，不能覆盖实测的 `native-rosetta` 与 3.6.15。遇到未识别状态时暂停对应动作。

**资源字典。** `project.root` 是已校验仓库根，`project.python` 是项目实际解释器或容器内解释器引用，`project.version` 是从分支、版本文件及用户指定目标核实的版本，`project.runtime` 决定运行入口，`workspace.worktreeRoot` 指向允许创建工作树的独立根，`knowledge.vaultRoot` 按 `libraryId` 解析。旧 `obsidian.vaultRoot` 只做迁移映射。路径引用不允许任意环境变量展开或任意 Shell 插值。

```yaml
projectId: kingeye-v4
versionFamily: 4.5.x
requirements:
  inspect: [git, repoIdentity, versionMatch]
  test: [python, poetry, task, privateDependencies, testConfig, testDb]
  deliver: [gitlabAuth, glab, suiteEvidence]
```

示例中的 `inspect` 可用于核实版本。深入分析所需的模块额外配置仍按实际 Skill 校验。`deliver` 还需满足项目定义的测试和前置条件。5.x 使用独立 Python 3.11 和 uv，4.x 需要 Python 3.6、Poetry、项目 Taskfile 入口。Mac 4.x 默认按已验证的 Rosetta 方式检测，备用容器需独立验收。模板不能靠名称推定依赖就绪。

#### 流程图/时序图

```mermaid
flowchart TD
  A[选择模板和电脑] --> B[核对卷、根目录与仓库身份]
  B -->|不匹配| C[阻止写入并报告原因]
  B -->|匹配| D[解析已注册工作区]
  D --> E[在 DSH 实际运行身份下检测依赖]
  E --> F{满足本次动作}
  F -->|是| G[返回目标和检测修订]
  F -->|否| H[显示缺项和初始化预览]
  H -->|本人批准且具备部署能力| I[执行本机限定配方]
  I --> B
```

1. 选择逻辑项目、版本族及动作。Gateway 只提供用户所属项目映射。Bridge 复核实际卷标识、规范路径、仓库身份、工作区 ID、HEAD、未提交修改及 Worktree 关系。比较仓库身份时去除 URL 中的认证材料，禁止上传原始远端 URL。
2. 对比登录 Shell 与宿主进程可见的工具。Windows 解析项目 `Scripts` 下解释器，macOS 解析 `bin` 或容器内入口。共享脚本优先用项目已有的跨平台语言，平台专用步骤明确声明适用系统。禁止切换到碰巧位于 PATH 上的其他项目解释器。
3. 状态为 `ready/partial/blocked/unknown`。缺少交付工具仅阻止交付；卷缺失、仓库不符、分支冲突阻止相关动作；无法观测时返回未知。每次写入前重验，过期报告仅供展示。物理环境限制优先于模型和记忆偏好。

#### 升级方案

先导入无敏感值的映射，保留原项目和未纳管 Skill。将正文中的绝对路径改为逻辑资源，模板与脚本引用相对于包根。Obsidian 双链继续用 Vault 内部路径，源码引用采用逻辑项目加仓库相对路径。历史文章先生成扫描报告，不批量替换或推送。回退时停用模板绑定并恢复已备份的用户配置，不自动清除代码、磁盘目录或已安装的系统工具。

#### 伪代码参考

```text
resolve(instance, action):
  if !volumeMatches() or !registeredWorkspaceMatches(): return blocked
  if repoKeyChanged() or versionConflict(): return needsChoice
  checks = probeUsingHostIdentity(instance.runtime, required(action))
  return readiness(checks), revision, observedAt, safeReasons
```

#### 接口改动

新增 Gateway 环境配置及端侧报告。Bridge 通过已登记通道主动拉取本机配置。Bot 仅查询目标摘要，正式派发前通过 [03](03-DSH能力发现与任务调度.md) 强制复核，不允许 Bot Runtime 执行任意脚本。DSH 本机资源解析只接受已登记逻辑键，按当前任务和工作区授权返回本地值。

#### 其他

P8 目标为一键生成初始化计划。按「预检 → 工具 → 仓库 → 独立运行环境 → 依赖 → 工作区注册 → 自检」依次执行。预览列出来源、版本、磁盘位置及可能修改的资源，绑定主机、配方摘要和有效期。只运行受信、具名、参数受限的本机步骤。目标目录非空先核对，缺少凭据等本人本机登录。数据库初始化、破坏性操作和提权不继承常规配置授权。进程重启先核实上一步，失败仅清理本次可证明独占的临时资源。无宿主注册能力时显示手动注册入口。

**P8 隔离实现（2026-12-15）。** 基于 `cdc7214` 在独立副本实现[初始化协议](../../shared/protocol.md#环境初始化)：四个具名配方（Mac、Windows 各 uv 3.11 与 Poetry 3.6，Mac 4.x 为 Rosetta）、Gateway 计划与限时审批、Bridge 只读预览、按步骤回执的执行器、崩溃对账、只回收本 run 资源的回退和继续入口。`setup_run` 落为加性表 `platform_environment_setup_runs`，库版本不变，编号待整合。审批绑定主机与成员代次而不绑定例行续期的策略修订，取消在审批过期或主机重新绑定后仍可下发。P5 占用只消费 `SetupOccupancy` 接口，生产默认未知即阻断。生产 Bridge 只注入预览，执行器、工具箱与回执仅以假工具在隔离夹具运行。验证范围见[环境初始化验证边界](../../shared/implementation-facts.md#环境初始化验证边界)。R2 已在隔离宿主实现本人只读核实、原机封存与本人结清，以及一次性本机登录代理。缺少可信证明时保留占用，缺少授权时等待登录。真实试验主机初始化、真实工具与网络、Windows 实机及 M3 验收均待单独授权。

**P8 可靠性修复（2026-12-15，会话 C）。** 本机回执锁改为每 run 代次文件（`<runId>.lock`、`<runId>.lock.<n>`）的 O_EXCL/link 唯一选举，不再 rename 或删除别人的锁：真实子进程 4 路 16 轮每轮恰一所有者（修复前同负载 40 轮 28 轮双持有），SIGKILL 后立即接管、PID 复用 fail-closed、迟到释放不删新代次均有回归。`SetupOccupancy` 以 `environment-setup-occupancy.ts` 适配 P5 `TaskResourceClaims` 同一账本，覆盖项目目录、Worktree、databaseFile、database、service、dependency、port、environment，可收养中断遗留的同 run claim，`peek` 与 `acquire` 同源；生产仍 `unknownOccupancy`。执行器每步重核卷身份、克隆完整性（lockfile）与 `unbounded` 摘要。真实执行仍关闭；Windows 仅 posix 模拟。

## 验收check_list

- [ ] 相同目录名在两台电脑分别解析出正确项目，不能把 4.x 会话派给 5.x。
- [ ] 电脑在线但外置盘缺失时不创建空目录、不写文件、不触发 Skill 删除同步。
- [ ] 用户能看出「可查代码、缺少测试环境、无法创建 MR」三项不同结果。

## 影响范围

Gateway 环境配置、Bridge 主机探针、协议、DSH Skill 资源读取和 Bot 项目选择。无须把开发仓库或知识库正文放进 Gateway。P8 的工具许可、ARM64 兼容性和项目初始化规则需按实际环境验收。

## 工作项拆分

P2 **32 人时**。模板与映射 6，探针 8，配置页 6，跨平台资源适配 6，双端用例 6。P8 另估 **24 人时**。配方预览 6，受控执行 8，恢复与回退 5，验收 5。不含另一会话里的真实环境安装。

## 主要功能场景&自测场景check_list(复杂功能必须)

- [ ] 模拟原卷拔出、同路径换盘、路径含空格、链接指向越界目录及仓库换源，均不误写。
- [ ] SSH 登录能找到 uv 而 DSH 进程不能时，报告宿主缺项。4.x 的测试不能用直接运行 pytest 冒充项目测试。
- [ ] 初始化中断后重新进入，仅重做已证实未完成的步骤；模板更新后旧同意失效。

## 接口文档

P2 按 Web、Bridge、Bot 节点分通道，见[环境检测协议](../../shared/protocol.md#环境检测)。`platform_environment_operations` 按主体、操作和操作号保存请求摘要及回执，P8 的 prepare、apply、cancel、resume 和主机报告复用该表。

| 操作 | 输入 → 输出 | 失败处理 |
| --- | --- | --- |
| `save` | `kind,value,expectedRevision,operationId → id,revision` | 外部根未授权或同项目多默认时拒绝 |
| `plan`、`report` | `plan(cursor?) → items,nextCursor?`，`report(instanceId,expectedRevision,configDigest,probeSeq,operationId,probe) → revision,probeSeq` | 旧检测不得覆盖新配置 |
| `list` | `hostId?,projectId? → items` | 摘要仅包含可见的项目和动作 |
| `prepare`、`apply`、`status` | `prepare(instanceId,expectedRevision,recipeId,scope,target) → runId,recipe,recipeDigest`，`apply(runId,recipeDigest,previewDigest,acknowledgements,ttlMs) → approval`，`status(runId?,instanceId?) → state,preview,approval,journal`，另有 `cancel`、`resume` | P8，重复提交不重复初始化，配方、配置或预览变化重新预览。[协议](../../shared/protocol.md#环境初始化) |

例：`projectId=kingeye-v5` 命中本机 4.x 目录时响应 `blocked/version-mismatch` 并展示重选入口。匹配 5.x 且仅缺 glab 时可返回 `partial`，其中 `inspect=ready,deliver=blocked`。
