# Gateway 升级中心管理 App、Bridge 与 Bot Runtime

状态：设计已闭环（已补齐存储治理、离线签名契约、宿主机代理回环协同、状态机与 P1～P3 分期方案），实现尚未开始。

本文把现有升级中心原型转化为可落地的升级管理设计，覆盖 **App、Bridge、Bot Runtime** 三类产品，并同步纳入 **Gateway 存储治理**，按 **P1 → P2 → P3** 分期实施。**Gateway 自身升级永久不纳入自动升级中心**（采用受控会话与标准化脚本手动升级），管理台仅保留其只读版本与信任健康展示。

现有会话可读取的升级与发布说明如下，本文负责统一设计，不重复替代操作手册：

- [Gateway 发布与回退](../gateway/operations.md#管理台发布与撤回)
- [App 版本、签名与在线更新](../app/development.md#版本签名与在线更新)
- [独立发布规范](../releases.md)
- [Gateway 部署与线上运维](../../deploy/README.md#线上-gateway-运维入口)
- [Bot Runtime 部署与版本上报](../../deploy/bot-runtime/README.md#首次部署步骤)
- [Bot 节点停写恢复点](../../deploy/bot-runtime/README.md#节点停写恢复点)
- [升级中心原型](../../prototypes/gateway-upgrade.html)

## 需求功能简述

升级中心用于集中查看 App、Bridge 和 Bot Runtime 的版本、健康与忙闲状态，并由管理员在受强鉴权与审计约束的流程中发起单目标升级。

核心边界：

- **编排与执行分离**：Gateway 只负责版本目录、兼容性预检、权限与密码复核、签名升级意图生成、升级操作账本和最终状态结算。Gateway 永远不主动连入目标主机，也不持有宿主机 Docker、SSH、systemd 或 DSH 内部控制凭据。
- **双因子信任（防 Gateway 单点失陷导致全网 RCE）**：Gateway 的签名意图仅代表“编排授权”，不单独决定可执行代码来源。目标侧执行器必须本地固定不可变来源白名单与**离线发布签名公钥**，独立校验制品签名与摘要后才允许执行。
- **语义分治**：
  - **App** 属于全站发布源（Feed）语义：Gateway 发布并验证签名 APK 清单后即完成平台侧发布，设备按现有更新策略自行检查、下载与安装。升级中心直接复用现有 `platform_release_operations`，不把全局 Feed 发布硬塞进单设备升级账本。
  - **Bridge 与 Bot Runtime** 属于实例级部署语义：只有目标节点/宿主机执行器完成停写排空、安装切换、重新上线并回报匹配的目标版本、制品摘要和健康状态，操作才可以结算为 `reconciled`。
- **Gateway 存储零膨胀**：Gateway 服务器磁盘空间有限，**严禁在 Gateway 本机托管 Bridge tarball 或 Bot Runtime 容器镜像实体**；发布目录对 `bridge` 和 `bot-runtime` 只保存元数据、不可变制品引用/摘要与离线签名清单，并同步治理 App `release-catalog` 历史暂存与数据库控制面历史表的存储膨胀。

本次规划不包含以下能力：

- Gateway 自身自动升级、管理台触发 Gateway 重启或 Gateway 数据库自动回滚（永久采用受控会话 + 标准化脚本升级）
- 管理员通过 Gateway 直接执行宿主机 Shell、Docker Compose 或 systemd
- 向 `bot-runtime` 容器挂载 `/var/run/docker.sock`、宿主机家目录或 SSH 密钥
- 未经宿主原子性验证的 Bridge 进程内自升级或假设 HMR 热替换
- 多目标并行/批量升级
- 强制安装 App 或绕过 Android 用户安装流程
- 忙碌目标的强制中止、强制重启或自动切换执行通道

## 详细设计

### 架构决策与安全红线

1. **三类目标，两套结算事实**：App 复用既有 `platform_release_operations`（全站 signed feed publish）；Bridge 与 Bot Runtime 使用新增的实例级 `platform_upgrade_operations`。升级中心管理台在 UI 层统一聚合展示，不在数据库层双写漂移。
2. **Pull 编排模型**：沿用仓库既有的拉取控制面（Gateway 不主动拨号节点）。所有节点与宿主机执行器通过 Ed25519 持钥证明主动向 Gateway 拉取带短期 TTL 的签名升级意图，并回报执行阶段与证据。
3. **Bot Runtime 拆分为“零特权容器 + 宿主机独立升级代理”**：
   - `bot-runtime` 容器继续严格遵守 [docker-compose.yml](../../deploy/bot-runtime/docker-compose.yml) 的安全不变量（`10001:10001`、`read_only: true`、`cap_drop: [ALL]`、无 Docker socket、无宿主 Shell），仅负责版本/摘要/健康/忙闲上报和优雅停写（drain/quiesce）。
   - 新增运行于宿主机的受限**升级代理（Host Upgrade Agent）**（类似 `dsh-tailnet-relay.mjs` 的宿主机进程模型），持有独立的 Ed25519 代理身份与最小范围的 Compose 项目控制权，负责停写确认、调用 [restore-point.mjs](../../deploy/bot-runtime/restore-point.mjs) 建立停写恢复点、离线镜像签名验签、单写者容器重建、健康探活和启动前失败自动回滚。
4. **Bridge 禁止盲目进程内自升级**：先执行 DSH 宿主探针验证 `pluginManager` 是否提供原子安装与失败自动回退能力；若宿主不具备该能力，则由**宿主机外部启动器/监督器**完成原子目录切换、健康探活与回退，避免插件在卸载自身后加载失败导致永久失联。
5. **双因子信任链（统一离线 Ed25519 清单 `dshmobile/release-manifest/v1`）**：
   - 沿用现有 App 更新已验证的离线 Ed25519 签名体系（不引入 Cosign 等新增外部二进制依赖），在 `packages/mobile-protocol` 与 `tools/release/` 定义统一的 **`dshmobile/release-manifest/v1`** 离线发布清单格式（覆盖 `product`、`version`、`target`、`reference`、`sha256`、`sizeBytes?`、`compatibility`、`issuedAt`、`expiresAt` 与离线 Ed25519 签名）。
   - 离线发布私钥保存在 Gateway 与所有节点运行环境之外；节点/宿主机执行器本地固定允许的 Registry / 包源前缀以及对应的**离线发布公钥**；
   - Gateway 在线 leaf 密钥仅签发带 `operationId`、目标实例、授权代次与短期 `expiresAt` 的升级意图。只有“Gateway 签名授权 + 离线发布清单签名 + 制品摘要 + 来源白名单”全部通过，执行器才允许落地。
6. **高危写操作强复核**：仅管理员 Web 会话可发起预检、确认、取消与 `unknown` 人工结案。所有写接口要求精确 `Origin`、CSRF，且确认执行与人工结案复用 [platform-web.ts](../../packages/gateway/src/platform-web.ts) 已有的**管理员密码二次校验（`confirmPassword`）**。
7. **单目标互斥 + 排空防竞态**：数据库层以部分唯一索引保证同一 `(target_product, target_id)` 同时最多存在 1 个未结案操作（包含 `unknown`）。预检和执行前均检查忙闲，且执行器落地前必须先进入 `draining`（拒接新任务并等待在途清空），消除预检到执行间的 TOCTOU。
8. **严格界定自动回滚与 `unknown` 闭环**：
   - **自动回滚**仅允许发生在**新版本尚未对外放量、未产生外部业务写入**的启动窗口内（制品校验失败、镜像拉取失败、进程启动崩溃、首启健康检查超时），且必须配对可验证停写恢复点；一旦新版本健康接流后出现业务异常，严禁自动覆写 SQLite，只能人工受控回退。
   - **结果未知**（网络中断、代理失联、超时无回报或无法确认是否生效）强制进入 `unknown`，冻结自动重试与同目标新升级；管理员上机核实并完成人工处理后，通过带证据和密码复核的**人工结案（Resolve）**接口解除锁定并写入不可变审计。

### 关键模块职责

| 模块 | 第一职责 | 执行位置 |
| --- | --- | --- |
| Gateway 升级中心 | 统一版本目录、兼容性预检、密码二次确认、实例级升级账本、Pull 意图签发、状态结算、人工结案与存储治理 | Gateway |
| App 发布视图适配 | 复用既有 `platform_release_operations`、signed APK manifest 与 `pnpm release:app`，聚合展示 Feed 与设备版本分布 | Gateway 管理台 |
| Bot Runtime 容器侧适配 | 上报运行版本、镜像 digest、能力位、健康状态与精确忙闲状态；支持优雅排空停写（drain/quiesce） | `bot-runtime` 容器（零特权） |
| Bot 宿主机升级代理 | 独立 Ed25519 身份拉取签名意图，核验离线镜像签名与 Registry 白名单，编排停写 → `restore-point.mjs` → Compose 单写者切换 → 探活/启动前自动回滚 → 回报证据 | Bot 宿主机（容器外） |
| Bridge 升级与监督适配 | 上报运行版本、DSH 版本、包摘要、能力位与精确忙闲状态；先探针核验 DSH 宿主能力，优先由外部监督器（或经证实原子的宿主入口）执行固定包切换与回退 | Bridge 所在 DSH 主机 |
| 升级中心管理台 | 展示四类产品版本状态（Gateway 仅只读展示），提供单目标预检、密码复核确认、进度追踪、取消与 `unknown` 人工结案 | Gateway 管理台 |

### 模型设计

#### 1. 统一发布目录扩展（`platform_releases` / `platform_release_artifacts`）

现有 [platform-release.ts](../../packages/gateway/src/platform-release.ts) 与 [platform-release-contract.ts](../../packages/gateway/src/platform-release-contract.ts) 的 `product` 约束为 `('app','bridge','gateway')`。P1 通过独立 SQLite 副本验证后迁移并扩展为 `('app','bridge','bot-runtime','gateway')`（不修改 `witness.sqlite` schema 版本，仅在 `platform.sqlite` 受控迁表并保留原有所有记录与 `highWater`）：

- **`app`**：保持现有 signed APK + `dshmobile/update-apk/v1` 离线签名 manifest + `versionCode` 高水位 + Android APK 证书准入，不复制校验逻辑。
- **`bridge`**：沿用并收紧现有规范——固定 `@dsh-mobile/bridge@<version>` 或受控 GitHub Release tarball URL，必填 `sha256`、`sizeBytes`、`compatibility.dsh`（精确匹配 `engines.dsh`）以及 `dshmobile/release-manifest/v1` 离线发布清单签名。Gateway 不缓存 tarball 实体。
- **`bot-runtime`**：新增 `kind='image'` 校验规则，要求 `reference` 必须是允许 Registry 前缀下的固定 OCI digest（`<registry>/<repo>@sha256:<64 hex>`，严禁浮动 tag），同时登记 `compatibility`（协议/能力/数据库最低兼容约束）与 `dshmobile/release-manifest/v1` 离线发布清单签名。Gateway 不缓存镜像实体。
- **`gateway`**：保留目录只读登记能力，管理台仅作只读版本与健康展示，不提供自动升级执行入口。

#### 2. 统一版本与节点观测扩展（`platform-version` / 节点上报）

现有 [platform-version.ts](../../packages/gateway/src/platform-version.ts) 只覆盖 `app`/`bridge`/`gateway`/`dsh`，Bot Runtime 版本散落在 `platform_bot_nodes.runtime_version`。P1 将 Bot Runtime 纳入统一观测视图，并按 capability 增量补充以下字段：

- `actualReference`：当前实际运行的不可变制品标识（Bridge 为已加载包摘要，Bot Runtime 为容器启动时校验并上报的实际镜像 digest / 构建摘要）。
- `health`：`healthy` / `degraded` / `unhealthy` / `unknown`。
- `busy` 与 `busyReasons[]`：结构化忙闲事实（详见下文忙闲判据）。
- `upgradeCapabilities`：端侧声明支持的升级能力（如 `upgrade/v1/drain`、`upgrade/v1/bot-host-agent`、`upgrade/v1/bridge-supervisor`）。未上报能力的旧节点只读展示，禁止创建升级操作。

#### 3. 实例级升级操作账本（`platform_upgrade_operations`）

仅记录 **Bridge 主机** 与 **Bot Runtime 节点** 的实例级升级操作（App 发布直接引用 `platform_release_operations`）。

| 字段 | 类型与约束 | 含义 |
| --- | --- | --- |
| `operation_id` | 文本，主键，`uop_` + 16 字节 base64url | 升级操作全局唯一重试与查证边界 |
| `target_product` | `bridge` 或 `bot-runtime` | 目标实例产品类型 |
| `target_id` | 文本（`hostId` 或 `nodeId`） | 唯一目标实例标识 |
| `executor_id` | 文本，可空 | 绑定的宿主机升级代理 / 监督器身份标识 |
| `release_id` | 文本，外键指向 `platform_releases(release_id)` | 已通过预检和离线签名校验的目标版本 |
| `actor` | 文本 | 发起/确认该操作的管理员账号 ID |
| `expected_target_revision` | 非负整数 | 目标版本上报或节点授权代次的 CAS 修订 |
| `expected_auth_epoch` | 非负整数 | 节点/主机授权代次（防跨代次执行） |
| `phase` | `awaiting-confirmation`、`queued`、`accepted`、`draining`、`running`、`verifying`、`cancel-requested`、`reconciled`、`failed`、`rolled-back`、`cancelled`、`expired`、`unknown`、`resolved` | 当前状态 |
| `current_version` | 文本，可空 | 预检时记录的运行版本 |
| `current_reference` | 文本，可空 | 预检时记录的当前制品摘要/镜像 digest |
| `target_version` | 文本 | 目标发布版本 |
| `target_reference` | 文本 | 目标不可变包引用或镜像 digest |
| `target_sha256` | 64 位小写十六进制 | 目标制品精确 SHA-256 / OCI digest |
| `confirmation_digest` | 64 位小写十六进制 | 覆盖目标、修订、代次、当前/目标版本与摘要的预检摘要 |
| `intent_delivered` | 整数 `0` 或 `1` | 标记签名意图是否曾被节点/代理拉取过（用于取消竞态判定） |
| `rollback_reference` | 文本，可空 | 节点上报的可验证恢复点标识与原版本引用 |
| `error_code` | 文本，可空 | 结构化失败、取消或未知原因码 |
| `resolution_note` / `resolved_by` | 文本，可空 | `unknown` 人工核查结案时的审计说明与管理员 ID |
| `preflight_expires_at` / `intent_expires_at` | 时间戳，可空 | 预检有效期（默认 10 分钟）与签名意图有效期（默认 15 分钟） |
| `last_report_seq` / `last_report_at` | 整数 / 时间戳 | 单调递增回报序号与最近心跳时间（用于乱序防护与超时转 `unknown`） |
| `created_at`、`confirmed_at`、`started_at`、`finished_at` | 时间戳，可空 | 生命周期时间 |

关键数据库约束：

```sql
CREATE UNIQUE INDEX IF NOT EXISTS platform_upgrade_active_target
  ON platform_upgrade_operations(target_product, target_id)
  WHERE phase NOT IN ('reconciled', 'failed', 'rolled-back', 'cancelled', 'expired', 'resolved');
```

- 同一目标在存在任意进行中操作或**未结案的 `unknown` 操作**时，数据库层面硬性拒绝并发创建第二条升级记录。
- 另设 `platform_upgrade_events` 追加表（按 `operation_id, seq` 唯一），保留完整阶段转换、节点回报摘要和人工结案审计，支持按操作保留窗口定期裁剪归档。

### 状态机与转换规则

```mermaid
stateDiagram-v2
    [*] --> awaiting_confirmation: 预检通过
    awaiting_confirmation --> expired: 超过 preflight_expires_at
    awaiting_confirmation --> cancelled: 管理员取消
    awaiting_confirmation --> queued: 密码复核 + 确认摘要与 CAS 匹配

    queued --> cancelled: 未拉取前管理员取消
    queued --> cancel_requested: 已拉取后管理员请求取消
    queued --> expired: 未执行且超过 intent_expires_at
    queued --> accepted: 执行器核验通过并回报接受

    cancel_requested --> cancelled: 执行器证实未开始并确认取消
    cancel_requested --> unknown: 执行器失联或无法证实未开始

    accepted --> draining: 执行器启动排空停写
    draining --> failed: 忙闲阻断/排空超时(未改系统)
    draining --> running: 停写完成 + 恢复点就绪 + 开始切换

    running --> verifying: 切换完成，等待新实例探活与版本回报
    running --> rolled_back: 启动前明确失败 + 恢复点自动回滚已核验
    running --> failed: 切换前明确失败(未变更状态)
    running --> unknown: 失联/心跳超时/回滚失败或结果不明

    verifying --> reconciled: 新实例版本 + 摘要 + 健康检查全部匹配
    verifying --> rolled_back: 首启探活失败 + 启动前自动回滚已核验
    verifying --> unknown: 探活超时/失联/回报不匹配

    unknown --> resolved: 管理员人工核实 + 密码复核结案
```

状态结算硬规则：

1. **取消防竞态（TOCTOU）**：`intent_delivered = 0` 时 `queued` 可直接取消为 `cancelled`；一旦 `intent_delivered = 1`，取消只能进入 `cancel-requested`（Gateway 停止继续投递意图），只有执行器明确回报“尚未进入 `running` 且已丢弃意图”才能转 `cancelled`，否则超时后转 `unknown`。
2. **心跳超时转 `unknown`**：处于 `accepted`、`draining`、`running`、`verifying`、`cancel-requested` 的操作若超过配置租期（默认 10 分钟无新 `report` 心跳，镜像大拉取阶段可按周期续报进度心跳），Gateway 后台任务或启动 `recover()` 将其转为 `unknown`（`error_code = 'upgrade/heartbeat-timeout'`），不自动重试。
3. **`unknown` 人工结案（`resolved`）**：进入 `unknown` 后目标被部分唯一索引锁定，直到管理员上机核查实际状态后，提交人工结案请求（要求管理员密码复核、核对当前节点实际版本上报、填写原因和证据摘要），状态才转为终态 `resolved` 并释放目标锁，原记录与事件永久保留供审计。

### 端到端时序图（Pull 模型 + 宿主机执行器）

```mermaid
sequenceDiagram
    participant A as 管理员
    participant G as Gateway 升级中心
    participant R as 发布目录与离线签名
    participant N as 运行时实例(Bridge/Bot)
    participant E as 宿主机执行器(Upgrade Agent/Supervisor)

    N-->>G: 周期上报版本、制品摘要、能力位、健康与忙闲
    A->>G: 发起单目标预检 (preflight)
    G->>R: 核验 release、兼容性与离线发布签名
    G->>G: 核验在线、能力、授权代次、空闲、无在途/unknown 操作
    G-->>A: 返回 confirmationDigest (state: awaiting-confirmation, TTL 10m)

    A->>G: 二次确认 (confirmationDigest + 管理员密码复核)
    G->>G: 校验密码、CAS 修订、代次与未过期；签发短期签名升级意图
    G-->>A: 返回 operationId (phase: queued)

    E->>G: Pull 拉取待执行签名意图 (Ed25519 代理持钥证明)
    G-->>E: 返回签名升级意图 (标记 intent_delivered=1)
    E->>E: 核验 Gateway leaf 签名、TTL、目标/代次、本地白名单与离线发布签名
    E-->>G: POST accept (phase: accepted)

    E->>N: 请求排空停写 (drain/quiesce) 并复核忙闲
    E-->>G: POST report (phase: draining)
    E->>E: 确认停写 → 建立并核验停写恢复点 (Bot: restore-point.mjs)
    E-->>G: POST report (phase: running, rollbackReference)
    E->>E: 拉取并校验固定摘要制品 → 切换单写者容器 / 原子切换插件目录
    E-->>G: POST report (phase: verifying)

    N-->>E: 新实例启动并通过本地健康检查
    N-->>G: 新实例重新上线并回报目标版本与制品摘要
    E-->>G: POST report (phase: reconciled, actualVersion, actualReference, health)
    G->>G: 交叉核对执行器回执与节点在线版本上报
    G-->>A: 结算 reconciled (若启动前失败且回滚已核验则 rolled-back，异常断联则 unknown)
```

### 各产品升级方案细节

#### 1. App（复用现有发布账本，不造双轨）

- App 升级卡片在升级中心展示：当前 live Feed 版本、`versionCode`、候选草稿、已登记设备版本分布（最新 / 落后 / 离线 / 未上报）。
- 发起 App 发布或撤回直接调用现有 [platform-release.ts](../../packages/gateway/src/platform-release.ts) 的 `platform_release_operations`（或本地会话继续执行 `pnpm release:app`），复用全部 APK 签名、离线清单签名与 `versionCode` 递增检查。
- `reconciled` 明确标识为“Gateway 更新源已发布并对账”，不表示设备已完成安装。设备侧继续使用原生 HTTPS、离线清单验签、APK SHA-256 校验和 Android 覆盖安装流程。

#### 2. Bot Runtime（零特权容器 + 宿主机升级代理）

- **架构隔离与本地协同契约**：
  - `bot-runtime` 容器保持现有最小权限配置不变，不挂载 Docker socket，不赋予任何容器控制权。
  - 宿主机部署轻量的 **Bot 升级代理（Host Upgrade Agent）**，由 systemd / launchd 托管，以受限运维账号运行（仅拥有指定 Compose 项目与数据卷的维护权限），使用独立 Ed25519 密钥对（存于宿主机 `0600` 文件，严禁挂载进容器）向 Gateway 注册，并由管理员在管理台显式批准 1:1 绑定到目标 `nodeId`。
  - **容器与宿主机代理的本地通信**：沿用现有 `computer-bridge` / `dsh-relay` 的回环安全范式——容器在仅映射 `127.0.0.1` 的内部端口开放 `GET /internal/upgrade/status` 与 `POST /internal/upgrade/drain`（严格校验 256-bit 共享令牌只读文件、拒绝任何携带 `X-Forwarded-For`/`Forwarded` 头的请求、严禁加入 Caddy 或 `tailscale serve`）。
- **忙闲精确判据与 Drain**：
  - 容器内 `bot-runtime` 上报忙闲时必须汇总检查：进行中的聊天回合、运行中的无人值守定时任务（schedules）、Obsidian Git 同步 worker、活跃浏览器会话、Mac 电脑控制会话以及 P5/P6 在途任务/计划。
  - 进入 `draining` 后，容器拒绝开启新的回合、定时触发与派发写入，等待在途项自然结束（或达到排空超时返回 `busy` 终止升级，绝不强杀）。
- **恢复点、验签与切换**：
  1. 宿主机升级代理确认容器完全停写/停止后，执行 `node deploy/bot-runtime/restore-point.mjs create` 和 `verify`，产出可验证的停写恢复点（覆盖 `ledger.sqlite`、`mastra.sqlite`、`knowledge.sqlite`、`task-files`、`managed-skills`、`knowledge-git` 及 `connector-master.key` 摘要）。
  2. 核对目标镜像满足本地配置的允许 Registry 前缀与 `dshmobile/release-manifest/v1` 离线发布公钥签名，再拉取固定 `@sha256:<digest>`。
  3. 仅写入专用覆盖文件 `docker-compose.upgrade.override.yml`（只覆盖 `services.bot-runtime.image: <registry>/<repo>@sha256:<digest>`，完整保留宿主机已有的 DNS、端口与只读挂载覆盖文件），重建单写者容器（`replicas: 1`），并检查容器 `/healthz` 与实际启动上报的版本/digest。
- **自动回滚红线**：
  - 仅在“镜像拉取失败 / 容器启动失败 / 首次健康检查超时（新容器未对外放量）”时，由宿主机升级代理自动停掉失败容器、调用 `restore-point.mjs restore` 恢复停写快照、切回原镜像 digest 并核验健康，成功后上报 `rolled-back`；若恢复点校验或回滚失败，立即停机并上报 `unknown`。
  - 一旦新容器进入 `healthy` 并对外处理真实请求后，不再触发自动数据卷回滚，避免覆盖升级后已产生的会话与外部副作用。
  - `bots.json` 中 `models[]` 热更新仍保持独立，绝不回报为版本升级。

#### 3. Bridge（先探针验证宿主，外部监督器优先）

- **前置 Go/No-Go 探针**：进入编码前必须针对当前目标 DSH（`0.3.0-rc.4`）执行隔离宿主探针，核实：
  1. DSH 是否提供可由外部或受控入口调用的原子插件安装/切换/回滚接口；
  2. 包含 `platform-provider`（替换 `sessionPersistence`）的 `@dsh-mobile/bridge` 在不重启 DSH profile 的情况下能否可靠卸载与重装。
- **执行策略**：
  - 若宿主不支持带崩溃自动回退的原子插件切换（大概率场景），禁止在 Bridge 插件进程内自升级；改为在 DSH 宿主机运行受控外部监督器/启动包装层，流程为：校验离线包签名与 `sha256`/`sizeBytes` → 校验 `engines.dsh` 与本机 DSH 版本精确匹配 → 通知 Bridge 进入 `draining` → 安装到版本化目录并原子切换软链/配置 → 重启目标 DSH profile → 在启动窗口内检查 `/admin/health` 与 `/mobile/v3` 准入就绪 → 失败则切回旧版本目录并重启回退。
- **忙闲精确判据**：
  - 汇总检查：活跃 `/mobile/v3`、`/mobile/bot-v1`、`/mobile/bot-v2` 业务连接、未结 pending 审批/提问、本进程 `agents.list()` 活跃状态、P8 环境初始化跨进程锁与 P5 受管资源占用（`task_resource_claims`）。任一非空闲即阻断并上报具体 `busyReasons`。

### 签名协议与接口设计

#### 1. 签名信任扩展（对齐 [platform-signing.ts](../../packages/gateway/src/platform-signing.ts)）

- 在现有 `PlatformSigning` 双域 leaf 密钥体系中新增两个受控 `purpose`：
  - `dsh` 域：`bridge-upgrade-intent`
  - `bot` 域：`bot-upgrade-intent`
- 签名信封采用规范 JSON（`platformCanonicalJson`），强制绑定：`schemaVersion`、`issuer`、`kid`、`purpose`、`operationId`、`targetProduct`、`targetId`、`executorId`、`releaseId`、`targetVersion`、`targetReference`、`targetSha256`、`expectedAuthEpoch`、`issuedAt`、`expiresAt`（最长 15 分钟）。
- 节点/宿主机代理使用既有 Ed25519 持钥证明（challenge-response），不引入绕过节点授权的共享密钥，也不混用 App 业务 `BotLease`：
  - Bridge：`host-control` / `host-control-ack`（或外部监督器独立 `upgrade-agent-control`）
  - Bot 宿主机升级代理：新增独立 `upgrade-agent-register` / `upgrade-agent-control` / `upgrade-agent-report` 证明用途，与 `bot-runtime` 容器密钥隔离。

#### 2. 管理台与执行器 HTTP 接口（第一期目标，当前尚未实现）

| 方法与路径 | 调用方与鉴权 | 说明 |
| --- | --- | --- |
| `GET /api/v1/admin/upgrades` | 管理员 Web 会话 | 聚合查询 App Feed 与设备分布、Bridge 主机、Bot 节点、Gateway 只读版本、候选 release、在线/能力/健康/忙闲与活跃操作 |
| `POST /api/v1/admin/upgrades/preflight` | 管理员 Web 会话 + Origin + CSRF | 对单个 Bridge 或 Bot 节点和候选 release 做预检，写入 `awaiting-confirmation`（TTL 10 分钟），返回 `confirmationDigest`，不下发意图 |
| `POST /api/v1/admin/upgrades` | 管理员 Web 会话 + Origin + CSRF + **管理员密码复核** | 提交 `operationId`、`confirmationDigest` 与 `password`，核对 CAS 修订与有效期后置为 `queued` 并生成签名升级意图 |
| `GET /api/v1/admin/upgrades/{operationId}` | 管理员 Web 会话 | 查询升级账本、节点在线状态对照与 `platform_upgrade_events` 时间线 |
| `POST /api/v1/admin/upgrades/{operationId}/cancel` | 管理员 Web 会话 + Origin + CSRF | `awaiting-confirmation` 或未拉取的 `queued` 直接转 `cancelled`；已拉取的 `queued` 转 `cancel-requested`；`running` 及之后返回拒绝 |
| `POST /api/v1/admin/upgrades/{operationId}/resolve` | 管理员 Web 会话 + Origin + CSRF + **管理员密码复核** | 仅允许对 `unknown` 状态操作执行人工核实结案，记录原因与实际观测版本后转为 `resolved` 并释放目标锁 |
| `GET /api/v1/upgrade-agents/intents` | 宿主机升级代理 / 监督器（Ed25519 持钥证明） | Pull 拉取当前绑定目标的待执行签名升级意图与取消信号 |
| `POST /api/v1/upgrade-agents/operations/{operationId}/accept` | 宿主机升级代理 / 监督器（Ed25519 持钥证明） | 确认已核验双因子签名、目标、代次、白名单与空闲状态 |
| `POST /api/v1/upgrade-agents/operations/{operationId}/report` | 宿主机升级代理 / 监督器（Ed25519 持钥证明） | 按单调 `seq` 上报阶段（`draining`/`running`/`verifying`/`reconciled`/`failed`/`rolled-back`/`cancelled`/`unknown`）、实际版本、摘要、健康状态、恢复点与错误码 |

> 说明：App 发布/撤回继续走既有管理台 `/console/releases` 与 `pnpm release:app` 接口，不在上述实例级接口中重复实现。

### 伪代码参考

```ts
async function confirmUpgrade(actor: AdminSession, input: ConfirmInput, now: number) {
  await auth.confirmPassword(actor, input.password, input.source);
  return store.transaction(() => {
    const op = loadOperation(input.operationId);
    require(op.phase === 'awaiting-confirmation' && op.preflightExpiresAt > now, 'upgrade/preflight-expired');
    require(op.confirmationDigest === input.confirmationDigest, 'upgrade/digest-mismatch');
    require(op.targetProduct === input.targetProduct && op.targetId === input.targetId && op.releaseId === input.releaseId);
    const live = inspectLiveTarget(op.targetProduct, op.targetId, now);
    require(live.revision === op.expectedTargetRevision && live.authEpoch === op.expectedAuthEpoch, 'revision/conflict');
    require(live.online && live.upgradeCapable && !live.busy, 'upgrade/precondition-changed');
    const signedIntent = signing.signUpgradeIntent(op, now, now + INTENT_TTL_MS);
    return transition(op, 'queued', { confirmedAt: now, intentExpiresAt: now + INTENT_TTL_MS, signedIntent });
  });
}

function handleAgentReport(agent: VerifiedAgent, operationId: string, report: AgentReport, now: number) {
  return store.transaction(() => {
    const op = loadOperation(operationId);
    require(agent.executorId === op.executorId && report.targetId === op.targetId && report.releaseId === op.releaseId);
    require(report.seq > op.lastReportSeq, 'upgrade/stale-report');
    appendUpgradeEvent(op.operationId, report, now);

    if (report.phase === 'reconciled') {
      const observed = inspectLiveTarget(op.targetProduct, op.targetId, now);
      const matched = report.actualReference === op.targetReference
        && report.actualVersion === op.targetVersion
        && report.health === 'healthy'
        && observed.online
        && observed.actualReference === op.targetReference;
      return settle(op, matched ? 'reconciled' : 'unknown', matched ? null : 'upgrade/evidence-mismatch', now);
    }
    if (report.phase === 'rolled-back' && report.rollbackEvidence === 'verified') {
      return settle(op, 'rolled-back', report.errorCode ?? 'upgrade/rolled-back', now);
    }
    if (report.phase === 'cancelled' && op.phase === 'cancel-requested' && report.executionStarted === false) {
      return settle(op, 'cancelled', null, now);
    }
    if (report.phase === 'unknown' || report.phase === 'disconnected') {
      return settle(op, 'unknown', report.errorCode ?? 'upgrade/unknown', now);
    }
    return advancePhase(op, report, now);
  });
}
```

### Gateway 存储约束与优化设计

基于生产 Gateway 服务器实测（总磁盘约 59 GB，已用 38 GB / 67%，其中 `/var/lib/cetus/authority` 占 4.1 GB，主要来自 `release-catalog` 3.8 GB 与 `platform.sqlite` 313 MB），升级中心设计与 **P1** 同步纳入以下存储硬约束与精确工程不变量：

1. **零大制品托管原则**：Gateway **绝不存储** Bridge tarball 或 Bot Runtime 容器镜像文件，仅保存元数据、不可变 digest/URI 与 KB 级 `dshmobile/release-manifest/v1` 离线签名清单。
2. **修复 `release-catalog` 双份暂存与历史 APK 无界堆积（P1 必做，预计直接回收 ~3.5 GB）**：
   - **现状根因**：[platform-release-files.ts](../../packages/gateway/src/platform-release-files.ts) 的 `materialize()` 将 APK 从 `staging/` 完整拷贝至 `objects/`，而 [platform-release.ts](../../packages/gateway/src/platform-release.ts) 的 `pruneStaging()` 保留集合查询了全表历史 `platform_release_artifacts`（含全部已发布版本），导致每个 ~110 MB APK 在 `staging/` 与 `objects/` 各存一份（16 个已发布版本 + 3 个草稿合计占 3.8 GB）；此外 `discardStagedUpload()` 删除数据库行后未即时清理孤儿暂存文件。
   - **必须遵守的安全不变量与优化规则**：
     - **`staging/` 最小保留**：仅保留仍处于 `status='draft'` 或被在途 `pending` 操作引用的暂存文件（用于未发布草稿的 `validate()` 与清单续签 `verifyStagedApk()`）；发布操作结算 `reconciled` 后、以及 `discardStagedUpload()` 完成后，立即清理不再被任何草稿/在途操作引用的 `staging/` 孤儿文件；启动 `pruneStaging()` 同步收紧为同一口径。
     - **`objects/` 有界保留**：为 App 历史 APK 增加可配置保留窗口（默认保留当前 `live` 版本 + 最近 `N=2` 个历史已发布版本，环境变量可配）。超期历史版本**只删除 APK 原始字节，必须永久保留 `platform_releases` 元数据行（维持 `versionCode` 高水位不倒退）与 `objects/` 中 KB 级签名 `manifest` 文件（维持 `verifyLegacyManifest()` 信任核验不破坏）**，并在数据库或读取路径明确区分“已归档仅留清单”的历史版本，避免 `recover()` 对非 live 历史版本误冻 feed。
     - **废弃草稿清理**：管理台与 CLI 提供受审计的废弃未发布草稿清理能力，即时释放 `staging/` 空间。
3. **控制面历史表有界裁剪与 `platform.sqlite` 瘦身（P1 必做，预计从 313 MB 降至 < 15 MB）**：
   - **现状根因**：生产 `platform.sqlite`（313 MB）中 ~302 MB（95%）由三张持续追加的历史表占据：`platform_control_outbox`（58,412 行 / 114.4 MB）、`platform_signed_delivery`（49,273 行全为 `host-policy` / 96.5 MB）、`platform_control_policies`（58,412 行 / 78.1 MB）及其索引（13.4 MB）。
   - **必须遵守的安全不变量与裁剪规则**：
     - **`platform_control_outbox`**：严禁删除以下任一记录：① `ack IS NULL`；② `cursor > host.consumed_cursor`；③ `revision >= host.applied_revision`；④ 被 `platform_control_revocations` 引用的登录撤销关联记录；⑤ 每主机最近 `N=50` 条已 ACK 记录或最近 `30` 天内（可配置）已 ACK 记录。
     - **`platform_control_policies`**：严禁删除 `revision >= host.applied_revision` 或仍被上述保留 `outbox` 引用的 `(host_id, revision)` 行。
     - **`platform_signed_delivery`**：仅裁剪 `purpose = 'host-policy'` 且对应 `(host_id, revision)` 均已从 `platform_control_policies` 与 `platform_control_outbox` 安全移除的过期信封；其他 `purpose` 原样保留。
     - **审计视图兼容**：核实 [platform-console-audit.ts](../../packages/gateway/src/platform-console-audit.ts) 在旧 `outbox` 行裁剪后仍正常展示（`LEFT JOIN` 降级与 `control.submit` 状态展示不误判为待投递），且**绝不修改 `platform_audit` 与 `witness.sqlite` 高水位**。
     - **物理空间回收**：常规运行执行受控周期裁剪 + `PRAGMA incremental_vacuum`（或在受控维护/升级脚本中于独立副本验证后停服执行一次 `VACUUM` 立即释放 300 MB 磁盘空间）。新增的 `platform_upgrade_events` 自设计起即只存摘要，不存大文本日志。

## 实施阶段拆分（P1 ～ P3）

按“低风险先落地、存储治理与目录观测先行、宿主探针作为决策门、逐步放开自动化执行”的原则，拆分为 **P1、P2、P3** 三个独立可验收、可提交阶段（每个阶段结束经主调度会话验收、运行完整验证并提交后，再开启下一阶段新开发会话）：

### P1：Gateway 存储治理 + 统一发布目录与离线清单 + 版本/忙闲观测 + 升级中心 V1（预估 4–5 天）

**目标**：零节点执行风险，一次性闭环 Gateway 存储膨胀问题与多端版本/发布观测基础设施，立即可上线服务日常运维。

- **交付物**：
  1. **Gateway `release-catalog` 存储优化**：收紧 `pruneStaging()` 仅保留 `draft`/在途 `pending` 引用；`reconciled` 与 `discardStagedUpload()` 后即时回收孤儿暂存；新增 App 历史 APK 保留窗口（默认 `live` + 最近 `N=2` 版，永久保留历史 DB 记录与 KB 级 `manifest`）与离线副本验证测试。
  2. **Gateway `platform.sqlite` 控制面历史裁剪与运维入口**：按上述不变量实现 `platform_control_outbox` / `platform_control_policies` / `platform_signed_delivery` 有界安全裁剪（含 `platform-console-audit.ts` 回归验证）与 CLI 维护命令（支持 `--dry-run` 预估回收行数与独立副本验证）。
  3. **统一发布目录与离线清单契约**：在 `packages/mobile-protocol` 与 `tools/release/` 定义并实现 `dshmobile/release-manifest/v1` 离线 Ed25519 签发与验签；`platform_releases` 与 `platform-release-contract.ts` 扩展支持 `bot-runtime`（固定 OCI digest + 兼容约束 + 离线清单验签）与 `bridge` 离线清单验签；完成 SQLite 迁表与生产形副本回归。
  4. **统一版本、摘要与忙闲观测**：`platform-version.ts` 接入 Bot Runtime；Bridge 与 Bot Runtime 按可选 capability 增量上报 `actualReference`（包摘要 / 运行镜像 digest）、`health`、`busy` + `busyReasons[]` 与升级能力位（旧节点零破坏向后兼容）。
  5. **升级中心管理台 V1 与原型同步**：管理台展示 App、Bridge、Bot Runtime 版本对比、在线/健康/忙闲与兼容性预检结果；Gateway 固定为只读版本与 `/healthz/trust` 状态展示；App 发布/撤回直接复用既有 `platform_release_operations`；同步更新 [gateway-upgrade.html](../../prototypes/gateway-upgrade.html) 去除 Gateway 可执行假动作。
- **退出验收标准（Exit Criteria）**：
  - 隔离测试完整覆盖 `release-catalog` 双份清理、历史 APK 保留窗口、`verifyLegacyManifest()` 兼容与 `recover()` 不误冻；
  - 隔离测试完整覆盖 `platform_control_*` 历史裁剪所有安全不变量（不误删未 ACK/当前生效/撤销关联记录、审计页正常、裁剪后 `VACUUM` 正常重启）；
  - 新旧 Bridge / Bot Runtime 接入新版 Gateway 全部通过兼容回归；
  - `pnpm verify`、`pnpm docs:check` 与 `git diff --check` 全绿。

### P2：Bot Runtime 自动化升级闭环（预估 6–8 天）

**前置依赖**：P1 已验收并提交；确定生产 Bot 镜像仓库白名单与离线发布公钥分发路径。

- **交付物**：
  1. **协议与签名**：在 `packages/mobile-protocol` 定义 `bot-upgrade-intent` 签名信封、宿主机代理持钥证明用途（`upgrade-agent-*`）、拉取与回报状态校验器。
  2. **Gateway 升级账本与完整状态机**：落地 `platform_upgrade_operations`、`platform_upgrade_events`、`platform_upgrade_agents`、`(target_product, target_id)` 非终态/未结案部分唯一索引、预检 TTL、管理员密码二次复核（`confirmPassword`）、`cancel-requested` 竞态保护、心跳超时转 `unknown`、启动 `recover()` 与 `unknown` 人工结案（`resolved`）接口及管理台交互。
  3. **`bot-runtime` 容器侧回环排空（Drain/Quiesce）**：实现完整忙闲汇总结算与回环受控接口 `/internal/upgrade/status`、`/internal/upgrade/drain`（256-bit 共享令牌只读文件、拒绝转发头、严禁暴露 Caddy/Tailscale，保持零 Docker 权限与 `read_only: true`）。
  4. **Bot 宿主机独立升级代理（Host Upgrade Agent）**：独立进程与 Ed25519 密钥注册及管理台 1:1 批准绑定、Pull 拉取签名意图、双因子验签（Gateway leaf + 离线发布公钥 + Registry 白名单）、编排排空 → `restore-point.mjs create/verify` → `docker-compose.upgrade.override.yml` 单写者重建 → 探活 → 启动前失败按恢复点自动回滚 → 单调序号回报。
  5. **隔离回归套件**：覆盖权限/密码/Origin/CSRF 拒绝、CAS 与预检过期、忙闲阻断、已拉取取消竞态、离线签名/白名单/浮动 tag 拒绝、启动前失败自动回滚 `rolled-back`、断联/超时 `unknown` + 重启恢复 + 人工结案 `resolved`。
- **退出验收标准（Exit Criteria）**：
  - 隔离容器/夹具全链路通过正常升级、启动前自动回滚、断联 `unknown` 与人工结案；
  - 核查 `deploy/bot-runtime/docker-compose.yml` 安全不变量零退步（仍无 `docker.sock`、仍为 `10001:10001` 只读根）；
  - `pnpm verify` 通过，并在测试 Bot 节点完成一次真实固定 digest 升级与一次受控失败回滚演练。

### P3：Bridge 自动化升级闭环（预估 5–7 天，含前置探针决策门）

**前置依赖**：P2 已验收并提交；**进入编码前必须先完成 Step 0 宿主探针决策门**。

- **交付物**：
  1. **Step 0 宿主原子性探针（Go/No-Go，1–1.5 天）**：在隔离 DSH `0.3.0-rc.4` 环境中实测插件安装、卸载、`platform-provider` 重载与故障恢复行为，将实测结论写入 [implementation-facts.md](../shared/implementation-facts.md)，明确敲定走“外部监督器原子目录切换”还是“经证实原子的宿主入口”。
  2. **Bridge 完整忙闲与排空适配**：汇总 `/mobile/v3`、`/mobile/bot-*`、pending、本进程 Agent、P8 跨进程锁与 P5 资源占用，实现忙闲上报与优雅停接新连接。
  3. **Bridge 升级执行器（外部监督器优先）**：固定包源白名单 + `dshmobile/release-manifest/v1` 离线清单验签 + SHA-256/字节数校验 + `engines.dsh` 精确匹配检查 + 原子目录切换与启动探活 + 启动前失败自动切回旧版目录。
  4. **隔离与双机回归**：覆盖 DSH 版本不匹配拒绝、忙碌阻断、离线签名篡改拒绝、启动失败自动回退与断联 `unknown` 恢复。
- **退出验收标准（Exit Criteria）**：
  - 宿主探针结论已落盘，严禁未经验证的进程内自升级上线；
  - 隔离夹具及一台测试 DSH 主机完成真实固定版本升级与失败回退验收；
  - 同步更新 `docs/bridge/development.md`、`docs/gateway/operations.md`、`docs/shared/security.md`、`docs/shared/compatibility.md` 与对应模块 CHANGELOG，`pnpm verify` 全绿。

## 验收 check_list

- [ ] 管理员可在升级中心查看 App、Bridge、Bot Runtime 的版本、制品摘要、候选 release、在线、能力、健康和忙闲状态；Gateway 仅只读展示。
- [ ] Gateway 存储治理生效：`release-catalog` 消除 `staging/` 与 `objects/` 双份冗余并支持历史 APK 有界保留，且 Gateway 不托管 Bridge tarball 或 Bot 镜像实体。
- [ ] 普通用户不能发起预检、确认、取消或结案操作；管理台确认与人工结案强制要求精确 Origin、CSRF 与管理员密码复核。
- [ ] 预检失败或超时不创建可执行操作；确认摘要、目标修订或授权代次变化时确认失效。
- [ ] 数据库部分唯一索引保证单目标同时最多一个未结案操作（含 `unknown`），不支持第一期并行批量升级。
- [ ] App 升级直接复用 `platform_release_operations`，仅对账 Gateway Feed 发布，不强制设备安装。
- [ ] 双因子信任生效：仅有 Gateway 签名但缺少本地白名单或有效离线发布签名的制品会被执行器拒绝。
- [ ] Bot Runtime 保持容器零 Docker 权限，由宿主机独立升级代理完成停写、`restore-point.mjs` 恢复点、固定 digest 切换与启动前失败自动回滚。
- [ ] Bridge 先完成 DSH 宿主探针，不采用未经证实的进程内自升级；执行前严格核对 `engines.dsh` 与完整忙闲状态。
- [ ] 忙碌目标阻断升级，执行前进入 `draining` 排空，不强杀会话或定时任务。
- [ ] 已拉取后的取消请求进入 `cancel-requested`，不伪造取消成功。
- [ ] 启动前明确失败且恢复点可验证时自动回滚并结算 `rolled-back`；对外接流后的异常不自动覆盖 SQLite；结果未知保持 `unknown` 并支持带密码复核与审计证据的人工结案 `resolved`。
- [ ] 旧节点缺少升级 capability 时保持只读，不下发新升级意图。

## 影响范围

### 模块影响

- **Gateway**：发布目录扩展 `bot-runtime`、`release-catalog` 存储治理与控制面历史裁剪、`platform-version` 扩展、实例级升级账本/状态机、`PlatformSigning` 新 `purpose`、管理员与升级代理 API、管理台升级中心页面。
- **共享协议（`packages/mobile-protocol`）**：新增升级意图签名结构、节点/代理持钥证明用途、版本/健康/忙闲上报增量字段与回报状态校验器。
- **Bot Runtime & Deploy**：容器侧新增健康/摘要/忙闲上报与 `drain` 入口（零权限扩张）；`deploy/bot-runtime/` 新增宿主机独立升级代理、Compose 固定 digest 覆盖约定与 `restore-point.mjs` 联动。
- **Bridge**：新增完整忙闲/排空上报、DSH 宿主原子性探针与外部监督器切换适配。
- **App**：无新增强制安装或设备级控制逻辑，继续复用现有 signed APK 更新与版本上报。
- **原型与文档**：更新 `prototypes/gateway-upgrade.html` 去除 Gateway 可执行入口；随各阶段落地同步更新模块指南、安全与兼容规范及 CHANGELOG。

### 权限与 license

- 升级写操作受“管理员密码复核 + Gateway 签名授权 + 端侧 `dshmobile/release-manifest/v1` 离线发布签名与白名单 + 节点/代理本地执行权限”四重约束。
- Gateway 不获得宿主机 Docker、SSH、systemd 或 DSH 文件控制权；`bot-runtime` 容器不新增任何宿主机权限。
- 本设计复用仓库现有 Node.js 内置 `node:crypto` Ed25519 验签体系，不引入新增第三方依赖、外部签名二进制或额外 license 义务。

## 主要功能场景 & 自测场景 check_list

- [ ] **存储治理场景（P1）**：多次发布 App 后，`staging/` 不保留已物化副本，`discardStagedUpload()` 即时清理孤儿文件，`objects/` 仅保留 `live` 与最近 `N` 版 APK 同时保留全部历史 KB 级 `manifest`，线上下载、`verifyLegacyManifest()` 与 `recover()` 正常；`platform_control_*` 历史裁剪不删未 ACK/当前生效/撤销关联行，审计页正常展示且 `VACUUM` 后正常重启。
- [ ] **正常 App 场景（P1）**：通过升级中心或 `pnpm release:app` 发布新 APK，复用 `platform_release_operations` 对账成功，管理台同步更新 Feed 与设备版本分布。
- [ ] **正常 Bot 场景（P2）**：宿主机升级代理拉取签名意图，校验双因子签名与白名单，完成回环排空、`restore-point.mjs` 恢复点、固定 digest 重建与探活，节点与代理交叉回报结算 `reconciled`。
- [ ] **正常 Bridge 场景（P3）**：通过宿主探针选定的安全执行器校验 `dshmobile/release-manifest/v1` 离线签名、SHA-256 与 `engines.dsh`，排空后完成原子切换与探活，回报目标版本与摘要结算 `reconciled`。
- [ ] **双因子防篡改场景**：伪造或缺少离线发布签名、浮动 tag、非白名单 Registry、错误 SHA-256 或不匹配 `engines.dsh` 均被端侧执行器拒绝。
- [ ] **强鉴权与密码复核场景**：普通用户、错误 Origin、缺失 CSRF、密码复核失败、过期或失效代理密钥均被拒绝。
- [ ] **预检过期与 CAS 冲突场景**：超过 `preflight_expires_at`、目标修订变化、授权代次推进或目标变忙时，确认失败且不生成意图。
- [ ] **忙碌与排空场景**：目标有活跃会话/定时任务/Git worker/P5 占用/P8 锁时阻断升级，不强杀任务；排空期间拒接新任务。
- [ ] **取消竞态场景**：未拉取前取消直接 `cancelled`；已拉取后取消进入 `cancel-requested`，执行器证实未开始才转 `cancelled`，失联转 `unknown`。
- [ ] **启动前失败自动回滚场景**：镜像拉取失败或首启健康检查失败时，宿主机执行器使用已验证恢复点自动回滚并结算 `rolled-back`；回滚自身失败时转 `unknown`。
- [ ] **未知状态与人工结案场景**：执行中断联或心跳超时进入 `unknown`，数据库唯一索引阻断同目标新操作；管理员人工核查并经密码复核调用 `resolve` 后转 `resolved` 才可发起下次升级。
- [ ] **向后兼容场景**：旧 Bridge / 旧 Bot Runtime 缺少升级 capability 时只读展示，Gateway 不下发新升级意图。
- [ ] **范围边界场景**：管理台对 Gateway 仅只读显示版本，无任何发起 Gateway 升级、重启或数据库变更的接口与按钮。

## 接口示例

### 1. 预检请求与响应

```http
POST /api/v1/admin/upgrades/preflight HTTP/1.1
Origin: https://platform.example.com
X-CSRF-Token: <csrf>
Content-Type: application/json

{
  "targetProduct": "bot-runtime",
  "targetId": "node_example",
  "releaseId": "release_bot_012"
}
```

```json
{
  "operationId": "uop_<22 base64url characters>",
  "phase": "awaiting-confirmation",
  "targetProduct": "bot-runtime",
  "targetId": "node_example",
  "executorId": "uag_example",
  "releaseId": "release_bot_012",
  "currentVersion": "0.1.2",
  "currentReference": "ghcr.io/example/cetus-bot@sha256:<64 hex>",
  "targetVersion": "0.1.3",
  "targetReference": "ghcr.io/example/cetus-bot@sha256:<64 hex>",
  "expectedTargetRevision": 42,
  "expectedAuthEpoch": 3,
  "preflightExpiresAt": 1797834000000,
  "confirmationDigest": "<64 lowercase hex characters>",
  "checks": {
    "online": true,
    "executorOnline": true,
    "capability": true,
    "authorized": true,
    "idle": true,
    "busyReasons": [],
    "compatibility": true,
    "artifact": true,
    "offlineSignature": true,
    "noActiveOperation": true
  }
}
```

### 2. 密码复核确认并签发意图

```http
POST /api/v1/admin/upgrades HTTP/1.1
Origin: https://platform.example.com
X-CSRF-Token: <csrf>
Content-Type: application/json

{
  "operationId": "uop_<22 base64url characters>",
  "targetProduct": "bot-runtime",
  "targetId": "node_example",
  "releaseId": "release_bot_012",
  "confirmationDigest": "<64 lowercase hex characters>",
  "password": "<current admin password>"
}
```

```json
{
  "operationId": "uop_<22 base64url characters>",
  "phase": "queued",
  "targetProduct": "bot-runtime",
  "targetId": "node_example",
  "releaseId": "release_bot_012",
  "intentExpiresAt": 1797834900000
}
```

### 3. 宿主机升级代理回报

```json
{
  "operationId": "uop_<22 base64url characters>",
  "seq": 4,
  "phase": "reconciled",
  "targetId": "node_example",
  "releaseId": "release_bot_012",
  "actualVersion": "0.1.3",
  "actualReference": "ghcr.io/example/cetus-bot@sha256:<64 hex>",
  "health": "healthy",
  "rollbackReference": "rp_20261221_01",
  "rollbackEvidence": null,
  "resultDigest": "<64 lowercase hex characters>",
  "reportedAt": 1797834200000
}
```

### 4. `unknown` 状态人工结案

```http
POST /api/v1/admin/upgrades/uop_<22 base64url characters>/resolve HTTP/1.1
Origin: https://platform.example.com
X-CSRF-Token: <csrf>
Content-Type: application/json

{
  "observedOutcome": "reconciled-manually",
  "observedVersion": "0.1.3",
  "observedReference": "ghcr.io/example/cetus-bot@sha256:<64 hex>",
  "note": "已上机确认容器已运行 0.1.3 且数据卷健康，恢复点已归档",
  "password": "<current admin password>"
}
```

执行器回报必须使用独立注册的 Ed25519 持钥证明；Gateway 严格校验 `operationId`、单调 `seq`、`executorId`、目标身份、`releaseId`、制品摘要、授权代次和当前阶段，并在结算 `reconciled` 前交叉核对节点自身的新版本在线上报。
