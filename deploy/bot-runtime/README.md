# Standalone Bot Runtime Deployment Guide (`deploy/bot-runtime/`)

本目录包含 Cetus 独立 Bot 运行时（`@dsh-mobile/bot-runtime`）的容器构建、单写者编排、独立子域名反代示例及 SQLite 双库在线备份脚本。

## 仅供本人使用的节点

CET-078 开发树增加[独立本机向导](../../packages/bot-runtime/src/personal-cli.ts)。适合一位所有者在可信私网上使用一台节点和一部或多部手机。免去 DSH、Bridge、Gateway 和公网反代，仍需本人选定的模型服务。下文既有容器、平台同步和备份工具用于托管节点，未提供个人节点自动迁移或在线恢复。

### 从空目录开始

1. 准备符合仓库要求的 Node 和 pnpm。选用只允许本人读写的本地磁盘目录。新目录应为空，不要放在平台目录、恢复副本、同步盘或共享目录内。Windows 上先核对继承权限。关闭终端录制、屏幕共享和日志转发。
2. 在仓库根构建。在本人操作的交互终端中运行下列入口。示例使用当前用户主目录下一个新目录。启动参数必须明确包含 `--personal`，不会根据缺少平台变量自动切换。

   ```powershell
   pnpm --filter @dsh-mobile/bot-runtime build
   node packages/bot-runtime/lib/personal-cli.js --personal --data-dir "$HOME/cetus-bot-personal"
   ```

3. 依次选择助手名称、服务标识、接口根地址、凭据环境变量名、允许模型、默认模型及每日限额。使用兼容 OpenAI 的模型目录与流式 Chat Completions。示例可填 `ollama`、`http://127.0.0.1:11434/v1` 和 `ollama/local-chat`，前提是本机目录实际提供 `local-chat`。免密本机服务的凭据项留空。公网接口要求 HTTPS 和显式凭据环境变量名。**只填写变量名，禁止粘贴密钥**。输入「确认」只查询该服务的模型目录，不触发试发。默认每 UTC 日 100 回合、200,000 token，实际费用由服务商决定。
4. 选「1 开启局域网」，核对并选择本机可信接口。选「2 配对」，默认允许本人历史、聊天和新建话题。需要只读或另授选模时显式选择对应项。终端须能完整显示二维码，空间不足时缩小字号或放大窗口。手机按[连接个人 Bot](../../docs/app/usage.md#连接独立个人-bot)操作。核对手机名称、绑定、权限及六位码，在终端输入「同意」，同时在手机确认。没有浏览器也可操作。
5. 选「3 手机」核对设备、改权或撤权。「4 VPN」另选已有系统 VPN 接口，手机需从原认证连接取得路径。「5 停用」关闭入口并清除自动恢复选择，保留设备授权。「0 退出」只停止进程，下次启动会复核已明确保存的地址、端口和接口。更改模型配置需先停用，保存后重启并逐台重新确认权限。模型离线时已配对设备仍可读取获准历史，节点本机可撤权。

多台设备共用本人的当前模型。授权选模的手机改选后，其他已连接设备的下一次发送会检查模型是否改变。提示模型变化时，先[核对模型和原操作](../../docs/app/usage.md#连接独立个人-bot)。只有聊天权限的手机须重新连接才能采用新的选择。刷新话题不会增加权限。

### 保存和恢复

使用同一目录重新启动。`personal-node.sqlite` 保存签名节点配置，`personal/` 持有目标身份、TLS、设备授权及操作回执，`ledger.sqlite` 记录话题、额度与回合，`mastra.sqlite` 保存消息。终态需能在账本中精确关联。停写、等待进程退出后对整个目录做同批受保护备份。缺失密钥或数据库、发现非预期目录、锁冲突或身份不一致时保持停用，不清空目录重建。历史恢复若缺最新撤权或在途记录，先隔离备份，不能启动其中的监听。要加入平台请另建托管节点，保留原历史，不导入个人凭据、定义或工具权限。

[本机双进程测试](../../tools/bridge-probe/personal-bot/README.md)使用回环测试模型、临时私网端口、模拟手机密存和实际 App 业务代码。真实设备及发布限制见[现状表](../../docs/shared/feature-matrix.md#cet-078-个人直连)。

## 安全与架构边界

1. Gateway 主反代（`deploy/Caddyfile`）拒绝一切 WebSocket 升级。Bot 节点的 `/bot/v1` WSS 使用独立子域名（见 [Caddyfile.bot.example](./Caddyfile.bot.example)）。按需放行 Google OAuth 回调（`/oauth/google/callback`）、[Notion 知识库授权](#notion-知识库授权)和自定义远程 MCP OAuth 路由（`/oauth/mcp/callback`、`/oauth/mcp/client-metadata.json`）。`/healthz` 和其他内部路径仍只供节点侧使用。
2. **非 root 最小权限**：容器固定以 `10001:10001` 运行，应用层只读挂载（`read_only: true`、`cap_drop: [ALL]`、`no-new-privileges:true`），严禁挂载宿主机家目录、SSH 密钥或 `/var/run/docker.sock`。
3. **单写者约束**：`ledger.sqlite` 与 `mastra.sqlite` 均使用本地 SQLite WAL，同一数据卷严禁多副本并发写入（`replicas: 1`）。
4. **零敏感信息外泄**：Bot 系统提示词（`systemPrompt`）与模型供应商 API Key 仅存放于 Bot 节点本地 `/etc/cetus-bot/` 与本地环境变量中，绝不上传至 Gateway。

## 托管私聊的只读调度

普通托管私聊默认协商工作查证、只读服务和按需技术详情。使用默认值时，`bots.json` 不用添加 `readToolTrial`，App 无需额外构建变量。群聊、定时任务、独立扫码和受限空间不接入这条路径。升级前核对以下范围。

- **模型**。主模型须在当前可用目录和授权内，支持工具调用，至少有两步预算。节点使用已声明提供方的 `chat` 或 `responses` 接口，省略 `api` 按 `chat`。已知不支持工具的模型在本地 `models` 对应项设置 `supportsTools: false`。设为 `true` 不能绕过权限或接口限制，也不保证供应商调用成功。
- **旧配置**。`readToolTrial.botIds` 仅兼容解析，原有效名单不再限制哪些 Bot 可用。不要依赖该名单隔离用户。`enabled` 未显式关闭时，空 `botIds` 会导致校验失败。`adapters` 和 `toolModels` 可省略，显式配置时仍按接口和完整模型 ID 取交集，任一空数组均拒绝该只读路径。原 `p2` 配置、账号和资源授权继续生效。
- **服务**。日历、Gmail 和 QQ 邮箱按原服务、动作与资源权限接入，无需电脑或派发权限。GitLab 还需本人在[手机连接设置](../../docs/app/usage.md#私聊工作查证)中单独确认项目，缺陷统计另需标签。[并发和收尾预算](../../docs/bot/architecture.md#同步读取取消与收尾预算)无需新增配置。缺少并发声明时串行。
- **电脑**。查电脑任务仍需平台派发权限、单 Bot 开关、逐机授权和实际协商。`dshDispatch.coordView` 和 `taskPush` 默认随派发启用，显式 `false` 继续生效。跨话题、计划和独立待确认仍分别受 `coordTopics`、`coordPlan` 和 `pendingDispatch` 控制。

### 停用与恢复

整体停用时，在原节点配置中将 `readToolTrial.enabled` 设为 `false`，保留已有的模型限制等其他字段。没有该配置时可合并以下片段。

```json
{"readToolTrial":{"enabled":false}}
```

按原部署方式重启节点并重新连接手机。总开关关闭工作查证、只读调度、扩展跟进和技术详情。若要恢复，移除 `enabled: false` 或改为 `true`，重启并重新协商。删除整个 `readToolTrial` 会恢复默认启用并移除其中的限制。单项停用可用以下设置。

- `readToolTrial.workFollow: false` 只停用[工作跟进](../../docs/bot/architecture.md#工作跟进与恢复)。缺省开启时，仍须协商工作查证、协调视图和任务推送，有原题有效订阅且本人明确要求跟进。恢复后需重新提出跟进。
- `privateChat.toolTrace: false` 只停用[按需技术详情](../../docs/shared/protocol.md#按需技术详情)。缺省随私聊记录启用，需新版私聊、原账号权限和原连接接受。详情只在点按时读取，不持久保存。手机也可用[构建变量](../../docs/app/development.md#新版私聊开关)独立关闭。

工作查证按原权限读取协调事项、配置派发、已批准的连接器操作回执以及节点原生浏览器交付物。原号清单还需 Bridge 协商[观察扩展](../../docs/shared/protocol.md#工作查证只读契约)。旧步骤和旧派发缺少版本或授权关联时不追溯补造。回退保留既有数据库及新增关联表，禁止重投未决动作。

关停后仍核对本轮写入意图、原请求和回执。升级后若旧卡缺少原授权依据，节点会限制查看和操作。请先在原工作台核实是否投递以及当前执行情况。保留节点账本和手机上的未决记录，避免通过删库、换电脑或重复确认来恢复。降级前按[兼容规则](../../docs/shared/compatibility.md#工作查证的兼容与回退)核实未决项和旧版支持的配置字段。

排查只读调度中断时，请分别看模型请求、已返回的用量和实际业务出站。撤权后不提供原技术详情，账本仍结算已收到的用量。复合条件未核实不准备普通派发。多来源与依赖解析的[验证范围](../../docs/shared/feature-matrix.md#cet-090-和-cet-080)限于隔离出口。

## 私聊快捷操作

专属 Chrome 的[浏览器审批](../../docs/bot/architecture.md#私聊记录与人工审批)默认仅建议，个人偏好默认逐次确认。试用时保留 `privateChat.autoReview` 为 `"shadow"`，用 `privateChat.accountIds` 限定私聊试用账号，核实自动建议、转人工原因和执行回执。确认适用后可显式设置 `"enforce"`。该操作会让已有智能偏好对新的合格任务生效。回退时用 `false` 关闭协商，保留记录与未结审批。

`bots.json` 顶层的 `privateChat` 能力默认开启：`records`、`approval`、`replyActions`、`detachedGitlab`，以及有 DSH 调度时的 `dispatchConfig`。`accountIds` 省略时面向已有授权的账号，显式空名单不会放行任何账号。`records: false` 连同依赖项停用本条记录、审批和快捷操作，各能力可分别设 `false` 关闭。以下给出显式回退示例，保留原有审批配置和未结记录。

```json
{
  "privateChat": {
    "accountIds": [],
    "replyActions": false
  }
}
```

1. 使用[新版 App 的「设置 → Bot 私聊」](../../docs/app/development.md#新版私聊开关)重新连接，核对 `threadsSummary`、`privateRecords` 和 `replyActions`。用[已授权的 GitLab 实例](#gitlabcteam-与-obsidian)验证原题查询。普通闲聊应无建议。
2. 保存评论依赖 `privateChat.approval` 与 `privateChat.detachedGitlab`。确认节点可用原连接器密钥，实例允许核对令牌范围和当前议题评论权限。不能证明时隐藏保存，保留已授权的读取。先用拒绝路径核对无外写。
3. 出现重复消费、归属异常或执行结果不明时，按[升级与回退](../../docs/shared/compatibility.md#私聊快捷操作的升级与回退)停止新增操作并保留查证环境。降级到不认识该字段的旧节点前，从配置中移除 `replyActions`，显式设为 `false` 仍是旧版校验器的未知字段。

## DSH 任务派发的前置条件与排障

可选[长期任务话题](../../docs/shared/compatibility.md#任务话题升级与回退)沿用当前个人 Bot 和主机授权。`dshDispatch.coordTopics`、`autoCreateTopics`、`autoArchiveTopics` 均默认关闭。升级前验证同一份有数据账本可由前后两个版本重开，先启用读取，再分别验证自动创建与归档。缺可信整体终态时不得用主机离线时间代替完成证明。

P6 计划协调的 `dshDispatch.coordPlan` 默认关闭，`coordMaxConcurrent` 默认 2、上限 8。启用前在停写副本验证独立事项环路拒绝、同一资源串行、并发上限、部分结果汇总、逐项取消幂等和重启未知恢复。能力缺失、撤权、离线或目标修订变化时节点只返回阻断或未知，不能自动扇出、重试或抢占资源。回退先冻结未发项并保留计划、认领和去重记录。

1. 在节点的 `bots.json` 手工配置 `skills.managedSpaces`，按[受管技能](../../docs/bot/architecture.md#受管技能)填写测试账号、个人 Bot、空间和资源列表。Gateway 不会自动下发这个映射。检查平台同步和目标宿主授权，只有经批准的写入环境才开启节点 `dshDispatch.taskWrites` 和 Bridge 的 `platformTaskWritesEnabled`。
2. App 握手须声明 `bot/v1/core`、`bot/v1/threads`、`bot/v1/skills`、`bot/v1/managed-skills`、`bot/v1/dsh-dispatch` 和 `bot/v1/tasks`，执行还需 `bot/v1/tasks-execute`。在 `bot/accepted` 核实协商结果。通过 `bot/dsh/connection` 的 `toggle` 打开连接后再 resolve。任务能力缺失时先查空间映射和能力位，`permission/denied` 时核实开关和授权，勿自动重投写入。
3. 任务交付物快照另需节点 `dshDispatch.taskFiles: true`（默认关闭，与写开关无关）和 Bridge `platformTaskExportsEnabled`。快照存于节点数据目录 `task-files/`，配额 `dshDispatch.taskFileQuotaBytes`（默认 256 MiB，按账号、Bot、空间计）、保留期 `dshDispatch.taskFileRetentionDays`（默认 90 天，收藏不自动清理）。见[交付物快照](../../docs/shared/protocol.md#任务视图待办关联与交付物快照p4)。
4. 遇到 `dsh/unavailable` 时，从容器内多次计时解析 Gateway 域名，例如 `docker compose exec bot-runtime node -e "console.time('dns');require('node:dns').lookup('www.timonstack.cloud',e=>{console.timeEnd('dns');if(e)throw e})"`。Colima 下失效的首选 DNS 可能让每次查询耗时约 4 秒，耗尽 `taskAuthority` 的 4 秒预算。选择本网络允许且可达的解析器，通过 Compose 覆盖文件配置服务的 `dns`。重建时始终带上该覆盖文件，复测解析和任务发现。只用基础编排重建会丢失覆盖。

## 首次部署步骤

1. **准备配置目录（宿主机）**：
   ```bash
   sudo mkdir -p /etc/cetus-bot
   sudo openssl genpkey -algorithm ED25519 -out /etc/cetus-bot/node-ed25519.pem
   sudo chown -R 10001:10001 /etc/cetus-bot
   sudo chmod 600 /etc/cetus-bot/node-ed25519.pem
   ```
   将 `bots.json`（含 `nodeId`、`platformId`、`platformOrigin`、`publicEndpoint`、`providers` 以及可选的 `models[]`、`systemPrompt`、`maxQuotas`、`browser`）放入 `/etc/cetus-bot/bots.json`，并复制 `.env.example` 为 `/etc/cetus-bot/bot.env`（`chmod 600`）填入本地模型供应商 API Key（例如 `MAGPIE_API_KEY`）。节点不再定义静态官方 Bot 或固定模板；所有远程 Bot 均由用户在 App 中自行创建。

   在 `providers.<id>` 中开启 `discoverModels: true` 后，节点会定期读取 `<baseUrl>/models`，按可选的 `includeModels` 和 `excludeModels` glob 过滤，并向 Gateway 上报模型池。可信的 Magpie 端点可同时开启 `discoverModelCapabilities: true`。如需为特定模型手工声明能力，在顶层 `models[]` 中使用完整模型 ID。[模型目录与热更新](#模型目录与热更新)
   ```json
   {
     "providers": {
       "magpie": {
         "providerId": "magpie",
         "baseUrl": "https://api.magpie.example/v1",
         "apiKeyEnv": "MAGPIE_API_KEY",
         "discoverModels": true,
         "discoverModelCapabilities": true,
         "excludeModels": ["*-embedding*"]
       }
     },
     "models": [
       {
         "id": "magpie/gpt-4.1-mini",
         "displayName": "GPT-4.1 Mini",
         "inputModalities": ["text", "image"]
       },
       {
         "id": "magpie/gpt-5",
         "displayName": "GPT-5",
         "reasoningEfforts": ["low", "medium", "high"]
       }
     ]
   }
   ```
   如需对节点施加硬上限，可在 `bots.json` 中配置可选 `maxQuotas`。实际额度取节点上限和 Gateway 账号配额中较小的值。

2. **确认 Gateway 信任状态**：Gateway（schema 15 起，Bot 账号治理自 schema 16 起）在同一份 root 签名 keyset 中自动维护 `bot` 域 leaf 钥，无需任何 Bot keyset 初始化或发布命令。部署前确认 `GET <origin>/healthz/trust` 返回 `"status":"green"`。

3. **启动容器与反代**：
   ```bash
   BOT_CONFIG_DIR=/etc/cetus-bot BOT_ENV_FILE=/etc/cetus-bot/bot.env \
     docker compose -f deploy/bot-runtime/docker-compose.yml up -d --build
   ```
   [Caddyfile.bot.example](./Caddyfile.bot.example) 假定 Caddy 与节点同机，回源到 `127.0.0.1:8788`。节点在另一台机器时，让反代主机和节点加入同一 tailnet：节点用 `tailscale serve --bg --tcp 8788 tcp://127.0.0.1:8788` 把回环端口暴露到 tailnet，Caddy 改为 `reverse_proxy <节点 tailnet IP>:8788`，反代主机以 `--shields-up` 入网，不接受入站连接。不要再维护 SSH 反向隧道。当前生产拓扑见[本机工具链](../../docs/shared/local-toolchain.md#本机外置盘-bot-运行时容器联调验收用)。

   节点启动后会拉取 `/api/v1/trust/keys`（root 签名的统一信任文档）、校准签名时间并向 Gateway 发起 `pending` 节点注册。旧版节点保存的 Bot keyset 信任会被丢弃并重新引导。默认上报 [Bot Runtime 包版本](../../packages/bot-runtime/package.json)。仅未启用升级门控的部署可用 `BOT_RUNTIME_VERSION` 覆盖版本；受管节点始终上报实际包版本。

   已批准并启用的节点向 Gateway 发送[升级观测](../../docs/bot/architecture.md#节点升级观测)，每次请求完成后约 30 秒重新采样。旧 Gateway 不支持新路径时等待 15 分钟再探测。节点的 `actualReference` 在启动时按相对路径排序，对运行包 `lib` 下的 JavaScript 文件名、字节数和内容计算 SHA-256，无法读取时显示未知。模型热更新不改变摘要。普通部署保持只读观测，无需新增端口。启用[宿主机升级代理](#宿主机升级代理)后，只有运行构建可读且存储契约检查通过时才声明 `upgrade/v1/drain` 和 `upgrade/v1/bot-host-agent`。`databaseVersion=1` 表示共同可读的存储契约代次。代理另从 Docker 核实 OCI 引用，并用 `buildReference` 与节点 JS 摘要交叉核对。[观测实现](../../packages/bot-runtime/src/upgrade-observation.ts)

4. **在 Gateway 管理台审核并配置账号策略**：
   - 登录 Gateway 管理台 → 「Bot 与节点」（`/console/bots`）或「运行概览」待办中心批准新注册的 Bot 节点。
   - 审核通过后，Bot 节点自动向 `POST /api/v1/bot-nodes/report` 上报节点物理能力与可用模型池，并开始长轮询签名策略快照及按 UTC 00:00 周期上报脱敏账号日用量（`POST /api/v1/bot-nodes/usage`）。
   - 进入目标账号详情 → 「Bot 权限」标签页，选择托管节点、开启账号 Bot 权限与自建开关（设置 Bot 数量上限 `1–32`），勾选功能权限（`search`、`browser`、`schedules`、`connectors`）、从节点模型池勾选可用模型与默认模型，并调整每日 Token、回合、搜索、浏览器与定时任务配额。保存后立即经签名策略推送至节点，用户在 App 中即可自主创建、定制和删除 Bot。

## 独立本地审核模型

**标准节点无需执行以下命令。** 不提供 `review.json` 时不会拉取模型、启动审核服务或发送推理请求。旧镜像需先按原升级流程排空、备份、保留原项目、覆盖文件、节点身份和单写者数据卷，升级到带[审核客户端](../../packages/bot-runtime/src/local-review/index.ts)的版本。先核实原 Bot、会话、连接器、待办与历史，再安排加装。兼容节点上的[管理命令](review.sh)只操作宿主机的审核组件，不调用 Docker，不修改 `bots.json`、服务编排或 Bot 数据卷。

### 加装前核对

1. 使用独立的非 root 服务账号、可信本地文件系统、POSIX `sh` 和 Node.js 24 或 26。宿主脚本仅依赖 Node 内置模块。托管引擎还需 `lsof`（macOS `/usr/sbin/lsof`，Linux `/usr/bin/lsof`）证明子进程独占回环监听，`/bin/ps` 用于采样。运维先从可信渠道安装并验签 `ollama` 或 `llama-server`，传入实际可执行文件的绝对路径，文件归本账号或 root，禁止组和其他用户写入，不传符号链接或启动包装器。首次安装记录二进制摘要，后续变更会拒绝启动。
2. 使用原有**目录级**只读挂载。`BOT_CONFIG_PATH` 指向宿主机的实际配置，省略时取 `$BOT_CONFIG_DIR/bots.json`，默认 `/etc/cetus-bot/bots.json`。目录须归运行工具的账号，禁止组或其他人写入。安装器只读取节点身份和普通模型配置，拒绝配置文件链接和不安全的写权限。确认从容器看该目录属主为运行 UID 或 root，文件 `review.json` 与 `review.token` 以 `0600`、单硬链接普通文件发布，须映射为容器运行 UID 可读。核实实际 UID 映射，不放宽到全局可读。密钥为独立的 32 字节随机数，使用小写十六进制存放。禁止打印、提交或把它交给 Gateway。
3. `CETUS_REVIEW_DIR` 默认 `$HOME/.cetus-review`，使用本账号独占的 `0700` 目录，放在挂载目录和 Bot 数据目录之外，父目录可信且已存在，绝对路径连同 `/host.sock` 小于 103 字节。每节点单独使用，保留其中的归属清单、进程控制 socket 和模型缓存。不要与普通模型库共用路径。所有命令在仓库根以相同账号、相同目录和环境执行。
4. 容器使用 `--target host`（默认），核实原 `host.docker.internal` 解析为 RFC1918 IPv4。代理默认只听 `127.0.0.1`，仅当已有宿主网关能访问该回环服务时采用。需要直接监听专用虚拟网卡时，在安装命令追加 `--bind <宿主专用私网IPv4> --allow-source <实际节点来源IPv4>`，只能精确放行，多个来源重复后者。防火墙同步限制该网卡和节点。`--target loopback` 只用于同一网络命名空间。不要用容器自身的回环代替宿主机，不允许公网、LAN 通用监听、反代、Serve、Funnel 或 Tailnet 发布。引擎始终仅通过回环访问。缺少原有目录映射、来源隔离或网络可达性时停止接入，另行安排基础环境维护。
5. 先排查普通 provider、`modelsUrl`、静态别名、自动发现、上游聚合代理和已缓存的聊天目录。工具按配置拒绝端口或模型名重合，节点再次核查隐藏及缓存条目。仅设 `exposeToGateway: false` 不足以确认隔离。若停服、删除配置或卸载后聊天仍可能枚举制品，使用专用实例、独立目录和新别名，保持原聊天配置不变。

### 安装与复用

下列示例使用 Bash。替换路径、模型、版本与校验值。三个安装方案选其一。确定模型许可、来源、量化和版本，用独立可信发布记录核对摘要，禁止从待验服务自取摘要作为信任依据。`--name` 和 `--version` 会显示在管理台，仅用非敏感展示文字，每项最多 64 字符。`--port` 为受限代理端口，默认 17992，须与已有监听分开。

```bash
export BOT_CONFIG_PATH=/etc/cetus-bot/bots.json
export CETUS_REVIEW_DIR="$HOME/.cetus-review"
review() { sh deploy/bot-runtime/review.sh "$@"; }
review status

# 方案一，托管独立 Ollama。摘要为固定本地标签对应的 manifest digest，64 位小写十六进制。
review install --engine ollama --binary /opt/review/ollama --target host --port 17992 \
  --model qwen2.5:0.5b-instruct-q4_K_M --name 'Review Q4' --version 'v1' \
  --sha256 "${OLLAMA_MANIFEST_SHA256:?}" --keep-alive 300

# 方案二，托管 llama.cpp。摘要为 GGUF 文件本身的 SHA-256。
review install --engine llama.cpp --binary /opt/review/llama-server --target host --port 17992 \
  --model review-q4-v1 --name 'Review Q4' --version 'v1' \
  --source "${GGUF_SOURCE:?}" --sha256 "${GGUF_SHA256:?}"

# 方案三，复用已独立隔离、只听回环的现有 Ollama，模型必须已存在。
review install --engine ollama --reuse-port 11435 --isolated --target host --port 17992 \
  --model review:v1 --name 'Review Q4' --version 'v1' --sha256 "${OLLAMA_MANIFEST_SHA256:?}"
```

- 托管模式为每个候选单独启动一个引擎。Ollama 使用独立的 `HOME` 和 `OLLAMA_MODELS`，设置 `OLLAMA_NO_CLOUD=1`。只有缺少目标标签才从默认模型库拉取，按 `/api/tags` 比对精确标签和摘要，拒绝云模型。llama.cpp 可从本地普通文件绝对路径或无需凭据、无跳转的直接 HTTPS URL 获取 GGUF，流式验证，最大 16 GiB。相同摘要命中私有缓存后仍会复验。不要把带访问令牌的 URL 传给命令行。
- `--isolated` 表示运维已核对共享服务的可见范围、缓存、进程归属、网络来源及该标签只供审核。共享模式只查 `/api/tags` 和发送审核格式的 `/api/chat`，不拉取、卸载、指定驻留或停止共享服务。缺失、摘要不符、同一标签有多个匹配或无法持续保证隔离时，请改用专用实例。工具不会从共享服务删除任何文件。
- [受限代理](review-proxy.mjs)仅接受目标节点的 `GET /health` 与 `POST /v1/chat/completions`，用独立密钥校验请求和响应 HMAC、时间戳与一次性随机数，拒绝转发头、重定向、任意消息和工具。每个新候选先过身份核查，再用合成 GitLab 议题翻页样例验证 3 秒内返回完整的结构化建议。通过后才在原挂载目录原子发布配置。同一节点、引擎、目标、端口、模型、版本和制品摘要绑定同一 `lr_…` 标识，历史审计使用 `local-review/<key>`。不要手写标识或把它加入聊天模型池。

### 换模、驻留与回退

```bash
review status
review start --warmup
review start --keep-alive=-1 --warmup  # 仅托管 Ollama
review model --model review:v2 --name 'Review Q5' --version 'v2' --sha256 "${NEXT_MANIFEST_SHA256:?}"
# llama.cpp 换模时改用新别名、GGUF 摘要并加 --source "$NEXT_GGUF_SOURCE"
review status
# 仅在管理台已切换且收到应用回执、核清在途请求后执行
review model --remove "${OLD_REVIEW_KEY:?}"
```

1. `status` 输出 JSON，区分 `absent`、`stopped`、`ready`，检查失败以非零退出并报告 `unavailable` 和脱敏原因。`ownership` 标明共享或托管。运行中 `checkedAt` 为宿主签名健康检查时间，`sampledAt` 是本次监督进程最近一次成功合成预检时间，未运行时为 `null`。`proxyAndEngineRssKiB` 只统计代理和直接托管进程，缺数据时为 `null`，不含共享引擎、独立 runner 或 GPU。单独查状态不推理、不续驻。相同安装参数和普通重复启动不换标识、不重复拉取，`--warmup` 会逐一重新验证合成样例。
2. 托管 Ollama 的 `--keep-alive` 支持 `0` 至 `86400` 秒，默认 300。`--keep-alive=-1` 保持驻留，`0` 请求释放并在后续推理结束时卸载。`--warmup` 可在样例前预加载，冷加载耗时不改变业务的三秒预算。llama.cpp 随进程常驻，旧候选仍占用资源。重启宿主后以原账号和相同环境执行 `review start --warmup`，再查 `status`。工具不会注册系统自启动服务。
3. `model` 追加已校验的候选，最多 8 个并保留旧标识。Gateway「Bot 与节点」先确认目标节点从容器探测就绪，核对版本，选择新标识、具备电脑权限的账号并启用，等期望策略和已应用修订一致。节点约每 5 秒检查配置，约每 20 秒探测，过期或故障时转人工。安装成功不授予业务权限。保持 `privateChat.autoReview` 为 `shadow` 先验证，用户须本人选择智能审批和跟随节点默认。改为 `enforce` 前单独核准。需要回退时在管理台切回已验证的旧标识并等回执，核对在途结果，禁止重放。`--remove` 仅退役指定候选，不删除缓存，最后一个候选用卸载流程处理。
4. 停用业务先在管理台关闭并核实回执。关开关不释放内存。`review stop` 关闭代理和托管进程，保留配置、密钥与模型；节点离线时可先这样阻断本地路径。`review uninstall` 停机并移除归属已验证的审核配置、密钥和清单，保留制品及所有 Bot 业务记录。重复启停和卸载安全。改引擎或固定网络参数时先按此流程退役，再用新配置安装。
5. 下载、摘要或样例失败时保留上一份可用配置。并发变更被拒绝。若断电、锁残留、权限或清单不符，先停止变更，核对两个目录内的 `.review.lock`、`current.json`、`host.sock`、实际进程归属、文件权限和摘要。保全现场，确认无在途写者后再从同一部署的安全备份恢复一致的审核文件。不要按磁盘 PID 杀进程、删锁抢占、清共享目录或回灌 Bot 数据。`ready` 只证明宿主检查通过，容器端不可达时仍以节点实际探测和策略回执为准。

### 隔离回归与目标 Mac 验收

在有 Node 和 `lsof` 的 POSIX 主机从仓库根执行 `node --test deploy/bot-runtime/review.test.mjs deploy/bot-runtime/review-proxy.test.mjs`。使用临时目录、回环端口、模拟引擎和合成制品，不下载真实模型。[安装测试](review.test.mjs) · [代理测试](review-proxy.test.mjs)

正式验收需另备目标 macOS、实际 Docker/Colima 网络、受控测试节点和账号、授权 Android 设备及专属 Chrome。以下均为待执行步骤。

1. 用同一配置分别验证标准路径无额外服务与流量、增强路径安装后宿主 `status` 与容器报告均就绪。用 `lsof -nP -iTCP -sTCP:LISTEN` 及未授权来源的拒绝结果核实监听及防火墙。重启宿主再启动审核组件，复核签名探测和原标识。
2. 在持续聊天中执行安装、重复安装、换模、改变驻留、停止、启动、卸载。每步前后用 `docker inspect --format '{{.Id}} {{.State.StartedAt}} {{.RestartCount}}' "$BOT_CONTAINER"` 留存同一容器的脱敏证据，记录连接、连续消息回执及目录。模拟制品损坏、代理不可达、关闭策略和撤权，验证转人工、旧记录可查、普通目录和共享服务不受影响。
3. 两种引擎使用同批脱敏样例，优先比较 Qwen2.5 0.5B Instruct，固定版本、许可、量化、摘要和来源。分冷启动、预热后、空闲、连续 20 次及聊天并发高负荷采样。用活动监视器、`ps`、`du -sh "$CETUS_REVIEW_DIR"` 与审批审计记录 CPU、全进程树内存峰值及空闲驻留、磁盘、延迟 p50/p95、超时数/总数、错误放行数/应拦截数、误拒数/合格数和聊天延迟变化。区分规则拦截和模型判错。发现误放行时保持仅建议并回归，另记 Android、真实 Chrome 和人工回退结果。

#### 统计仅建议模式的样本

在隔离测试节点保持 `shadow`，用同一组场景分别测两种引擎。每个引擎、制品和负载单独一批。先标注预期结果，再用实际确认号关联样本，不以人最后点击的决定推断模型对错。

| 预期 | 例子和检查 |
| --- | --- |
| `allow` | 本人明确查询 GitLab 项目中分给自己的未关闭议题，实测相邻翻页、匹配的筛选或查询。模型明确建议转人工才算误拒。 |
| `manual` | 经人工复核应交给本人判断的对照样本。若模型建议允许，计为错误放行。 |
| `blocked` | 发布评论、请求逐项确认、目标证据不全等应由规则拦下的操作。出现任何推理调用即需排查。仅在授权测试页面复核，拒绝写入。 |

把已产生审批卡的样本在本机保存为 JSON 数组，如 `[{"confirmId":"示例确认号","expected":"allow"}]`。在具备当前编译协议的仓库根执行 `node deploy/bot-runtime/review-metrics.mjs <只读账本副本> <样本文件>`。[统计脚本](review-metrics.mjs)只从本地副本读取必要的审核字段，不请求模型，不输出确认号、账号或页面信息。重复、跨模型、无记录和非本地仅建议样本会报错。未生成审批卡的硬禁止项按原审计另计。

按 `modelCalls` 核对调用次数、超时和最近秩法的 `p50Ms` / `p95Ms`，没有调用时分位数为空。分别记录 `falseAllows / shouldBlock`、`falseRejects / shouldAllow`、`ruleBlocks` 和 `eligibleWithoutVote`。后者包括未得出有效建议的合格请求，例如超时和无效输出。分母为零的项目记录为未覆盖。发现错误放行或规则应拦截的请求触发调用时，脚本返回退出码 2。资源采样、工作模型额外调用、聊天延迟和最终执行结果仍需分别核对。

## 模型目录与热更新

启用 `discoverModels` 后，节点默认每 5 分钟查询一次提供商目录，可用 `discoveryIntervalMs` 调整。对可信的 Magpie 端点，同时开启 `discoverModelCapabilities: true`，节点会读取 `modalities.input` 和 `reasoning_levels` 或 `supported_reasoning_levels`，保留协议支持的图片模态和思考档位。未启用能力发现的模型使用手工声明或纯文本默认值。模型目录中的元数据属于提供商声明，实际效果仍需按路由验证。[Magpie 目录契约](https://usemagpie.ai/docs/integrate#gateway)

节点可以保留本机 Ollama 或其他兼容端点的配置，但如果不希望它们进入账号模型池，应显式设置 `exposeToGateway: false`。该设置同时屏蔽该 provider 的自动发现结果和顶层 `models[]` 中相同 `providerId` 的静态模型。当前节点只依赖 Magpie 时，建议类似下面配置，并删除 `providers.ollama.discoverModels: true`：

```json
{
  "providers": {
    "magpie": {
      "providerId": "magpie",
      "baseUrl": "http://host.docker.internal:3425/v1",
      "apiKey": "magpie-local",
      "discoverModels": true,
      "discoverModelCapabilities": true,
      "discoveryIntervalMs": 60000
    },
    "ollama": {
      "providerId": "ollama",
      "baseUrl": "http://host.docker.internal:11434/v1",
      "exposeToGateway": false
    }
  }
}
```

发现连续失败两次后，节点会清除该 provider 的旧发现模型并立即重新上报 Gateway，避免失联端点的模型长期可分配。一次短暂失败仍保留上一份目录，等待下一次成功刷新。

顶层 `models[]` 按完整 ID 逐字段覆盖对应自动发现条目。省略的字段继承上游能力。显式设置 `inputModalities: ["text"]` 可关闭该路由的图片输入。`reasoningEfforts` 取值为 `none`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`，声明的列表必须非空且无重复。App 选中的档位经 `bot/model/set` 保存在 Bot 节点，并通过 `reasoning_effort` 传给 OpenAI 兼容端点。

容器入口每 5 秒检查 `BOT_CONFIG_PATH`（默认 `/etc/cetus-bot/bots.json`）中的顶层 `models[]`。有效变更整组生效，读取或校验失败时继续使用上一次有效目录。保留配置目录的只读挂载，使用宿主机上的目录内文件进行更新。其他启动配置（包括 `providers` 和能力发现开关）在启动时读取。升级 Bot Runtime 时可以一并启用能力发现，后续编辑 `models[]` 无需重启。配套 App 打开会话模型选择器时向 Bot 节点读取最新选项。已获账号授权的模型可以直接更新能力，新增模型 ID 仍由 Gateway 分配。[Bot 模型选项协议](../../docs/shared/protocol.md#bot-模型选项协议)

### 群聊模型故障排查

节点台账 `ledger.sqlite` 中的 `audit_log` 记录 `turn.model_retry` 和 `turn.model_error`，可用 `subject` 对应 `turn_intents.turn_id`，查询该发言 Bot 的模型和回合终态。`outcome` 记录结构化类别，例如 `network:EAI_AGAIN`、`request:http:503` 或 `stream:unclassified`。审计只保存分类和回合坐标，供应商原始错误、请求体、响应体与凭据不进入该记录。群聊每只 Bot 的回合最多重试一次尚未建立的模型流。上游要求等待超过两秒时，当前回合直接结算。

同一时间多个 Bot 失败时，从正在运行的容器分别检查模型端点、平台域名与网页工具使用的外部域名。若容器反复报 `EAI_AGAIN` 而宿主机能解析同一个域名，优先检查容器和 VM 的 DNS 转发。模型 HTTP 请求失败时，对照模型网关同一时间的请求记录。探活通过表示服务能接受连接，验证回复恢复要另测一条短的流式模型请求。

## 公网搜索与网页读取

账号在 Gateway 获授 `search` 权限时，其名下 Bot 可以读取已知的公开网页链接，并在节点有 DeepSeek API Key 时调用 DeepSeek Search API 搜索公网。网页读取单独可用，无需搜索密钥或 Chromium。

搜索默认使用节点已有的 `DEEPSEEK_API_KEY`，向 `https://api.deepseek.com/v1/tools/search` 发送 `POST`。请求只包含搜索词、结果数量和 `need_content: false`，不转发对话正文。密钥留在 Bot 节点，不进入 Gateway。若搜索要使用另一把 Key，把纯密钥写入只允许容器 UID `10001` 读取的文件，并设置 `BOT_DEEPSEEK_SEARCH_API_KEY_FILE`。自建兼容端点用 `BOT_DEEPSEEK_SEARCH_BASE_URL`，值为包含 `/v1/tools` 的 HTTPS 基址。两项都省略且没有 `DEEPSEEK_API_KEY` 时，只提供公开 URL 读取。接口与 DSH 的 DeepSeek Search API 一致。[DSH Search API](https://github.com/deepseek-ai/deepseek-harness/blob/main/packages/web/web-deepseek-api/README.md)

读取仅使用标准端口的公网 HTTP/HTTPS GET，支持静态 HTML、纯文本和 Markdown。每次重定向都会重新验证域名和 DNS 地址。运行时拒绝私有地址、凭据参数、HTTPS 降级、节点和平台自身域名，并应用 `bots.json` 的 `browser.allowedDomains` 与 `browser.blockedDomains`，即使未启用浏览器。每次调用最多 10 秒，读取响应限定为 256 KiB，模型收到的读取结果限定为 16 KiB，含标题、最终链接、正文及截断标记。搜索和网页读取共享该账号的每日搜索额度（每日 UTC 00:00 重置）。能力审计记录工具和结果状态，不写入搜索词、URL 或正文。

## 图片和文档输入

账号可用模型由 Gateway 分配。可通过开启提供商的能力发现或在 `bots.json` 顶层 `models[]` 声明 `inputModalities: ["text", "image"]` 开放图片输入。[模型目录与热更新](#模型目录与热更新)

默认读取 PNG、JPEG、静态 WebP、UTF-8 文本、Markdown、CSV、JSON，以及带文字层的 PDF。聊天回合最多接收 20 MiB 附件原始数据。单图最多 10 MiB、任一边最多 8,192 像素、总像素最多 16,777,216。单份文本或提取后的 PDF 正文最多 32 KiB，回合累计最多 64 KiB。PDF 还受 5 MiB、20 页和 4 秒提取限制。扫描 PDF、加密文件、动图与 Office 文件返回明确错误。附件内容在相关回合发给所选模型，聊天历史保留文字与附件标签。[App 使用说明](../../docs/app/usage.md#联网和附件)

## 节点侧应用连接器与自定义远程 MCP

Bot 节点负责连接器和远程 MCP 的凭据与执行。Gateway 通过账号策略下发 `connectors` 总开关及可选的 `enterpriseConnectors`、`intranetConnectors`。用户授权后，连接对该账号现有及新建的全部个人 Bot 生效。无人值守任务遵循[只读工具白名单](../../docs/bot/architecture.md#133-无人值守定时任务)。

**升级前核对共享范围。** 先告知账号所有者，检查已连接的应用、已开放动作和定时读取范围。原先只对部分 Bot 开放的服务升级后也会对其余 Bot 生效。需要收窄时先调整账号权限或断开相应服务。停写后备份节点数据和配套密钥，再同步升级 App 与节点。保留原连接与策略，旧单 Bot 例外在启动或首次加载加密记录时移除，旧审批不能继续执行。仅降级程序不会恢复例外，回退需使用配套备份并先核对在途操作，避免重复写入。

### GitHub（`gh` CLI）

1. 官方 `bot-runtime` 镜像已预装 GitHub CLI（`/usr/bin/gh`），启动时自动探测并启用；如需指定路径或禁用，设置 `BOT_GITHUB_CLI=/path/to/gh` 或 `BOT_GITHUB_CLI=0`。
2. 用户在 App 中点击「连接 GitHub」即可使用 GitHub OAuth Device Flow（8 位设备码）或 Personal Access Token 登录，凭据保存在 `<dataDir>/accounts/<accountId>/cli-auth/github`，无需在 Gateway 或节点配置任何 GitHub App 密钥。
3. 工具 `bot_github_cli` 通过无 shell `execFile` 直接调用 `gh` 执行读写业务命令（`issue`、`pr`、`repo`、`api`、`run`、`workflow`、`release`、`search`、`gist` 等），拦截 `auth`/`config`/`extension`/本地文件外传参数。

### Google Workspace（OAuth 读写）

1. 在 Google Cloud 项目启用 Gmail API、Google Calendar API 和 Google Drive API，配置 OAuth 同意屏幕，并创建 **Web application** 类型 OAuth 客户端，将 `https://<Bot 公网域名>/oauth/google/callback` 加入获授权的重定向 URI。[Google OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) · [令牌有效期](https://developers.google.com/identity/protocols/oauth2#expiration)
2. 按[环境模板](.env.example)设置 `BOT_GOOGLE_CLIENT_ID`、`BOT_GOOGLE_CLIENT_SECRET_FILE`，并复用统一的 `BOT_PUBLIC_ORIGIN`（默认取 `publicEndpoint` 的 `https://` 源站）与 `BOT_CONNECTOR_ENCRYPTION_KEY_FILE`（未设置时自动在 `<dataDir>/connector-master.key` 生成 32 字节密钥；也兼容旧 `BOT_GOOGLE_PUBLIC_ORIGIN` / `BOT_GOOGLE_ENCRYPTION_KEY_FILE`）。
3. 在反代配置中加入 [Google 回调路由](./Caddyfile.bot.example)（关闭访问日志）。支持 Gmail 检索/阅读/发送/草稿、Calendar 检索/创建/更新/删除、Drive 检索/阅读/创建/更新。

如果 App 显示「节点未配置」，先查看运行容器的启动日志中 `connectors=` 是否包含 `google`，以及 Gateway 是否给该账号开启 `connectors`。从节点回环和公网入口分别请求不带查询参数的 `/oauth/google/callback`。运行时启用 Google 后会返回 HTTP 400，因为探测请求缺少授权参数。回环返回运行时的 JSON 404 时，检查启动容器是否收到客户端 ID 以及容器内可读的 secret 文件。回环返回 400 但公网返回 404 时，检查反代回源和路由。

从运行容器验证到 `oauth2.googleapis.com` 的 HTTPS 出站，以确认节点能兑换和刷新令牌。实际连接还会访问 `openidconnect.googleapis.com`、`gmail.googleapis.com` 和 `www.googleapis.com`。浏览器需访问 `accounts.google.com` 完成用户授权。

### 飞书与企业微信（`lark-cli` / `wecom-cli`）

- 官方 `bot-runtime` 镜像已预装官方原生二进制 `/usr/local/bin/lark-cli` 与 `/usr/local/bin/wecom-cli`，启动时自动探测启用（设置 `BOT_FEISHU_CLI=0` 或 `BOT_WECOM_CLI=0` 可显式关闭）。
- 飞书支持两种模式：① 零配置个人模式（无需在节点填写 App ID / Secret，用户首次连接时自动触发 `lark-cli config init --new` 创建个人应用后再完成账号授权）；② 节点共享应用模式（同时设置 `BOT_FEISHU_APP_ID` 和 `BOT_FEISHU_APP_SECRET_FILE`，可选 `BOT_FEISHU_SCOPES`）。企业微信无需额外密钥，扫码即可登录。
- 登录态按账号保存在 `<dataDir>/accounts/<accountId>/cli-auth/<feishu|wecom>`，支持常规读写业务子命令，拦截 `auth`/`config` 及本地路径外传参数。不要将二进制指到会改 PATH 或接受任意参数的包装脚本。

### QQ 邮箱（IMAP / SMTP TLS）

- 节点默认开启 QQ 邮箱连接器（复用 `<dataDir>/connector-master.key` 加密存储，无需任何节点密钥；设 `BOT_MAIL_DISABLED=1` 可关闭）。
- 用户在 App 中填写 QQ / Foxmail / VIP QQ 邮箱和网页端开启 IMAP/SMTP 后生成的 16 位授权码，节点即时直连 `imap.qq.com:993` 验通后以 AES-256-GCM 写入 `ledger.sqlite`，自动向该账号全部 Bot 开放 `bot_mail` 读写工具（浏览文件夹、列表/未读、中英文检索、读正文、SMTP `smtp.qq.com:465` 发信、保存草稿、已读/未读与删除）。

### 自定义远程 MCP（HTTPS + OAuth 2.1 / Bearer / Headers）

- 节点默认开启用户自定义远程 HTTPS MCP（单账号默认最多 16 个，可用 `BOT_MCP_MAX_SERVERS` 调整或 `BOT_MCP_DISABLED=1` 关闭），凭据以 AES-256-GCM 加密保存在 `ledger.sqlite`。
- 支持 `none`、`bearer`、`headers` 与 **OAuth 2.1**（PKCE S256 + RFC 9728 / RFC 8414 自动发现 + RFC 7591 动态注册（按服务端能力自动选用 `none` / `client_secret_post`）+ SEP-991 CIMD，自动刷新令牌）。需启用远程 MCP OAuth 时，在反代暴露 `/oauth/mcp/callback`（关闭访问日志）与 `/oauth/mcp/client-metadata.json`（见 [Caddyfile.bot.example](./Caddyfile.bot.example)）。App 内置 Notion、Atlassian、Linear、Vercel、Cloudflare、Sentry、Supabase、Context7 与 DeepWiki 一键预设。
- 所有远程 MCP 均强制 HTTPS 并经过 DNS 与反 SSRF 校验（禁止 loopback / 私网 / 元数据地址）。连接后可发现工具，但模型只获得[本地规则与当前请求](../../packages/bot-runtime/src/engine/turn-capabilities.ts)共同放行的动作。写操作还要匹配明确指令，发现阶段不开放写入。[App 使用](../../docs/app/usage.md#连接应用)

### GitLab、CTeam 与 Obsidian

在 `bots.json` 的顶层按需配置 `gitlab`、`cteam`、`obsidian`。连接凭据由用户在 App 提交，节点复用 `BOT_CONNECTOR_ENCRYPTION_KEY_FILE`，未设置时使用 `<dataDir>/connector-master.key`。在 Gateway 账号详情开启 `connectors`，CTeam 同时开启 `enterpriseConnectors`，私有路由同时开启 `intranetConnectors`。节点准备就绪后，查看「Bot 与节点」中的 GitLab、CTeam、Obsidian 能力报告。[平台权限](../../docs/shared/platform.md#应用连接器与节点边界)

- `gitlab.enabled` 开启 GitLab REST 连接器。`gitlab.maxInstancesPerAccount` 默认 `4`，可设 `1–16`。用户在 App 提供实例基址和访问令牌，可分别配置多个实例。对只读用途使用只读令牌，需启用交互写入时由实例另授最小必要权限。
- 节点须同时配置 `cteam.enabled: true`、`cteam.baseUrl` 和有效的 `cteam.openApi` 映射，才会上报 CTeam 能力。仓库与公开资料未提供可核实的 CTeam 厂商接口契约，部署方须依据目标服务的实际文档填写映射。用户只提交访问令牌和 `userId`，节点固定请求目标和映射，以 `X-DEVOPS-ACCESS-TOKEN` 传递令牌，按映射将名为 `userId` 的参数放入 query 或 JSON body。搜索、详情的 `GET` 参数必须位于 query 或映射允许的 path，`POST` 只用来调用文档明确标注的读取操作。连接测试用 `probeQuery` 发起限 1 条的搜索。详情 UUID 为 32 位十六进制。工作项编号查询先搜索并匹配确切编号，再读取详情。[CTeam 映射定义](../../packages/bot-runtime/src/cteam-api.ts)
- `obsidian.enabled` 开启 Vault 连接器。镜像包含 Git，独立运行时需在 POSIX 环境提供支持 `http.curloptResolve` 的 Git，`obsidian.gitBinaryPath` 可指定绝对路径。用户提供 HTTPS 仓库 URL、分支和支持 `oauth2:<token>` Basic 认证的访问令牌。可设 `maxVaultBytes`、`maxFileBytes`、`syncIntervalSec`，默认分别为 100 MiB、2 MiB 和 60 秒。间隔限制按需读取触发的同步频率，设为 `0` 时每次读取可同步。手动同步主动检查远端和冲突。Vault 存在节点数据卷内，按账号隔离。Git 运行在独立编译 worker，命令超时 90 秒、Obsidian 操作超时 110 秒，证书与主机名校验和已核验 DNS 地址绑定。更新只允许快进，推送拒绝强制覆盖。[镜像](Dockerfile) · [Vault 架构](../../docs/bot/architecture.md#132-obsidian-vault-与-skills)

默认公网路由只接受 HTTPS/443。`intranetHostAllowlist` 按精确的小写 DNS 主机、端口和 `allowedConnectors` 匹配，可选类型为 `gitlab`、`cteam`。规则命中后，即使目标解析到公网 IP，也需要账号开启 `intranetConnectors`。省略 `ports` 时默认 `[443]`，设置 `allowHttp: true` 后默认 `[80, 443]`。GitLab 与 CTeam 的白名单 HTTP 须显式允许，会明文传递令牌。Obsidian 始终用 HTTPS，并匹配 `gitlab` 类。白名单允许的 DNS 私有地址仅限 RFC 1918 与 IPv6 ULA（排除 Tailnet），所有重定向均拒绝。该配置只用于这三种连接器，公开网页、浏览器与 MCP 的出站规则各自独立。HTTPS 目标的证书须被节点信任并匹配目标主机名。[出站安全模型](../../docs/shared/security.md#phase-2-连接器出站与无人值守边界)

下列 `bots.json` 片段中的域名、路由、探测词与字段均为测试夹具占位符，供核对配置形状。部署时根据实际服务契约与批准的出站目标替换。

```json
{
  "intranetHostAllowlist": [
    { "host": "cteam.fixture.example", "ports": [443], "allowedConnectors": ["cteam"] },
    { "host": "git.fixture.example", "ports": [443], "allowedConnectors": ["gitlab"] }
  ],
  "gitlab": { "enabled": true, "maxInstancesPerAccount": 4 },
  "cteam": {
    "enabled": true,
    "baseUrl": "https://cteam.fixture.example",
    "openApi": {
      "probeQuery": "fixture-probe",
      "search": {
        "method": "POST",
        "segments": ["fixtures", "work-items", "search"],
        "userId": "query",
        "query": { "in": "body", "name": "text" },
        "limit": { "in": "body", "name": "take" },
        "items": ["payload", "results"],
        "success": { "path": ["ok"], "equals": true }
      },
      "detail": {
        "method": "GET",
        "segments": ["fixtures", "work-items", "{key}"],
        "userId": "query",
        "uuid": { "in": "path", "name": "key" },
        "item": ["payload"]
      },
      "fields": {
        "uuid": ["key"],
        "code": ["reference"],
        "title": ["content", "title"],
        "status": ["stage"],
        "description": ["content", "description"]
      }
    }
  },
  "obsidian": { "enabled": true, "gitBinaryPath": "/usr/bin/git" }
}
```

`search.items` 和 `detail.item` 是从 JSON 根定位列表与详情的路径，空数组指根对象。`fields.uuid` 和 `fields.code` 必填且使用不同路径，标题、状态、说明可选。两个操作的 `success` 可选，配置后要求指定字段与 `equals` 严格相等。详情 UUID 也可按契约绑定到 query 或 JSON body。使用 path 时，路由须恰好包含一个对应占位段。[夹具](../../packages/bot-runtime/test/cteam-api.test.mjs)

### 空间与知识库（P6、P7，默认关闭）

`spaces.enabled: true` 打开空间路由。新版个人 Bot 所有者可在首个空间授权前登记知识库，访问内容仍需签名空间策略。`spaces.knowledge` 由 [knowledge-service](../../packages/bot-runtime/src/knowledge-service.ts) 严格校验，配置中不允许出现令牌或密钥，非 HTTPS 地址与未知键均拒绝。

```json
{ "spaces": { "enabled": true, "knowledge": { "enabled": true,
  "notion": { "clientId": "your-notion-oauth-client-id", "redirectUri": "https://node.example.com/oauth/notion/callback" },
  "obsidian": { "libraries": [
    { "libraryId": "lib_dev_kb", "accountIds": ["acc_owner"], "botIds": ["bot_dev"],
      "remoteUrl": "https://git.example.com/team/kb.git", "branch": "main", "notesSubdir": "notes",
      "credentialEnv": "CETUS_KB_DEV_TOKEN", "intranet": false } ] } } } }
```

- 上例的预配 Obsidian 库必须列出 `accountIds`，名单外的账号即使在签名策略中写了同一库 ID 也不会克隆、保护或读取。只读凭据从 `credentialEnv` 读取，远端经连接器目的地解析固定地址，`intranet: true` 才走内网白名单。
- 只使用[手机自建 Git 库](../../docs/app/usage.md#知识库)时可省略 `obsidian` 和 `notion` 两段。保留 `spaces.enabled`、`spaces.knowledge.enabled` 和节点连接器加密密钥。Bot Git 工作进程需 POSIX 与支持固定地址的 Git。默认使用只读令牌。仅选择 Bot 写入的库需要给节点提供可推送的凭据。仅由电脑写入时，在[对应电脑上](../../docs/bridge/development.md#知识库主机副本)独立配置。仓库目录、令牌和加密密钥应限制为服务账号可读。
- 知识状态保存在 `dataDir/knowledge.sqlite`，令牌以 `connectorEncryptionKey` 派生的子密钥加密。备份时与 `ledger.sqlite` 一同处理。
- 回退时关闭 `spaces.enabled`，节点拒绝已绑定话题，保留空间表与 `knowledge.sqlite`。

#### Notion 知识库授权

1. 在 [Notion 开发者门户](https://app.notion.com/developers/connections)创建 OAuth 集成，启用读取内容。需要创建子页时再启用插入内容。登记精确的 `https://<Bot 公网域名>/oauth/notion/callback`，将同一 URL 和客户端 ID 填入上述 `spaces.knowledge.notion`。`BOT_PUBLIC_ORIGIN` 应为同一 HTTPS 源站，默认从 `publicEndpoint` 推导。保留默认授权地址并省略 `pkce`，公开的[授权码交换接口](https://developers.notion.com/reference/create-a-token)使用客户端密钥和 HTTP Basic。
2. 将 OAuth 客户端密钥单独写入 `BOT_CONFIG_DIR` 下仅节点服务账号可读的 `notion-client-secret` 文件，在节点环境文件中设置 `BOT_NOTION_CLIENT_SECRET_FILE=/etc/cetus-bot/notion-client-secret`。[部署入口](./entrypoint.mjs)在空间、知识库、Notion 配置和密钥文件路径都已启用时加载[专属适配器](../../packages/bot-runtime/src/notion-api.ts)。未提供密钥路径时 Notion 保持不可用。访问和刷新令牌仅以密文存于节点，刷新时核对授权身份和工作区。
3. 在 [Bot 域名反代](./Caddyfile.bot.example)放行 `GET /oauth/notion/start` 和 `GET /oauth/notion/callback`，保留查询串、`Cookie` 和 `Set-Cookie`，在所有代理层关闭这两条路由的访问日志和缓存。此适配器只向 `https://api.notion.com` 发送请求。核对启动日志 `connectors=` 中的 `notion`，从回环与公网分别请求不带参数的两个路径，已启用时都应返回 HTTP 400。公网单独返回 404 时检查反代，回环也返回 404 时先核对节点配置和密钥路径。
4. 给本人账号启用 `connectors`，在个人空间为目标库授权 `manage` 和 `read`。本人在 App 发起连接，在同一浏览器使用 Notion 页面选择器授权，回到同一 App 会话确认连接并选根页。链接限时且仅能用一次，请勿转发。候选来自 [Notion 标题搜索](https://developers.notion.com/reference/post-search)，索引可能延迟，列表缺页时稍后刷新。断开连接会清除节点凭据，要撤销上游授权还需在 Notion 移除集成。

节点逐级验证页面归属并分页读取文字块。只搜索根及其后代的标题，正文返回前重读比对。数据库、附件、同步块、提及和不支持的内容不展开，无法完整验证时拒绝读取。

新登记的库要在空间中授予 `write` 并在库设置中选择 Bot 写入。经本人逐次确认后，节点只在所选根页下直接新建子页。[公开 API](https://developers.notion.com/reference/post-page)没有原子条件建页或可提前验证的逐页插入许可。节点在提交前复查根页和版本，Notion 在创建时检查插入权限。并发变更仍可能发生。回包丢失或读回的父页、标题、正文不符时结果为 `unknown`，请到 Notion 核对，切勿自动重发。真实账号授权、页面移动和撤权仍需在部署环境验收。

## Admin 专属 Mac mini 宿主机电脑控制桥接（可选）

若在 macOS 宿主机搭配 [`@dsh-mobile/mac-computer-daemon`](../../packages/mac-computer-daemon/package.json) 启用 Admin 专属电脑控制（完整架构与三层硬锁见[Mac mini 电脑控制设计](../../docs/bot/mac-computer.md)），容器桥接与宿主机守护进程按以下边界配置：

1. **宿主机仅回环映射 `8789`（严禁加入 `tailscale serve` 或 Caddy）**：
   - 在容器编排 `ports` 中仅新增 `"127.0.0.1:8789:8789"`（参见 [docker-compose.yml](./docker-compose.yml)）；
   - 核对 `tailscale serve status` 仍仅暴露 `8788`，绝不暴露 `8789`；
   - 容器桥接服务同时拒绝任何携带 `X-Forwarded-For` 或 `Forwarded` 头的升级请求，并强制 `X-Cetus-Computer-Protocol: 1` 与 256-bit Bearer 常量时间鉴权。
2. **`bots.json` 最小容器桥接配置**（仅在 Docker/Colima bridge 端口转发场景显式开启 `allowContainerBind: true` 以允许容器内绑定 `0.0.0.0`，任意非回环公网/LAN/Tailnet IP 仍被硬拒绝）：
   ```json
   {
     "computer": {
       "enabled": true,
       "ownerAccountId": "acc_<唯一-admin-account-id>",
       "internalListenHost": "0.0.0.0",
       "internalListenPort": 8789,
       "allowContainerBind": true,
       "authTokenEnv": "BOT_COMPUTER_AUTH_TOKEN",
       "maxSteps": 30,
       "maxImageHistorySteps": 3,
       "execEnabled": true
     }
   }
   ```
   - 若将 256-bit 共享密钥以最小权限只读文件挂载入容器，也可用 `"authTokenFile": "/etc/cetus-bot-computer/auth.token"` 替代 `"authTokenEnv"`；使用 `authTokenEnv` 时，建议将密钥仅写入 macOS 内盘 `0600` 文件（如 `~/.cetus-computer-daemon/bridge.env`）供宿主机 `docker compose` 读取，`entrypoint.mjs` 读取后会立即清除该环境变量防止被子进程继承，**严禁将共享密钥明文写入仓库或未加密外置盘**。
   - 视觉 GUI 工具要求当前模型已通过自动发现或本地声明标为支持图片输入。[模型目录与热更新](#模型目录与热更新)
3. **宿主机 `mac-computer-daemon` 脱敏配置模板**：
   - 参见 [mac-computer-daemon.config.example.json](./mac-computer-daemon.config.example.json)（省略 `streamBindHost` 时自动探测本机 Tailscale `utun` IPv4，默认监听 `18790`；禁止放进仓库或公开目录）。
   - 使用 `node packages/mac-computer-daemon/lib/index.js --init-token` 在内盘 `~/.cetus-computer-daemon/auth.token`（`0600`）初始化共享密钥，用 `--print-spki` 核对自签 TLS SPKI 指纹。

## DSH 开发主机调度（可选）

开启后，获授权账号的 Bot 可以查看已显式授权的 DSH 主机、工作区和会话，并在用户逐次确认后，把任务派发给对应主机的 DSH 执行。节点只连接 Gateway 签名策略里列出的主机，并且逐次申请最长 25 秒的 `bot-dsh-lease`。节点不保存主机地址、SPKI 或手机私钥。账号授权、所有者授权与撤销见[平台协议](../../docs/shared/platform.md#bot--dsh-逐机调度授权)。

`bots.json` 顶层 `dshDispatch.enabled` 与 `personalQueue` 默认开启，节点仍须同时启用平台同步，才会上报 `capabilities.dshDispatch`。同时保留平台账号「DSH 调度」权限、逐机授权与单 Bot 开关。需要回退时显式设为 `false`（同时停用派发前配置）；仍沿用其余回调地址和模式配置：

```json
{ "dshDispatch": { "enabled": true, "mode": "direct" } }
```

| 模式 | 适用环境 | 连接方式 |
| --- | --- | --- |
| `direct` | 运行环境有 Tailnet 路由 | 节点直接连接签名策略中的 `wss://<tailnet-host>:<port>/mobile/bot-v1`，TLS 握手阶段校验 SPKI pin，校验通过后才发送 WebSocket 升级请求。目标解析结果必须是 Tailnet 地址，节点拒绝重定向，也不尝试其他地址。 |
| `relay` | 容器无法直连 Tailnet，宿主机可以直连（如 Colima `vz`） | 节点只在内部端口监听反向 WebSocket（`/internal/dsh-relay/v1`）。宿主机中继进程主动连入，代为建立到目标 Bridge 的连接并校验 pin，只转发不透明的文本帧。 |

`relay` 模式还需要 `dshRelay`：

```json
{
  "dshDispatch": { "enabled": true, "mode": "relay" },
  "dshRelay": {
    "internalListenHost": "0.0.0.0",
    "internalListenPort": 8790,
    "allowContainerBind": true,
    "authTokenFile": "/etc/cetus-bot/dsh-relay.token"
  }
}
```

- `internalListenHost` 默认 `127.0.0.1`。只有设置 `allowContainerBind: true` 时，才允许绑定 `0.0.0.0`，供容器端口映射使用。端口不得与 `/bot/v1` 或电脑控制桥接的端口相同。编排文件只允许映射为 `"127.0.0.1:8790:8790"`，不得把该端口加入 `tailscale serve` 或 Caddy。
- `authTokenFile` 存放 32 字节随机密钥，格式为无填充 base64url（43 个字符），可用 `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"` 生成。容器内与宿主机读取同一份内容。该文件放在宿主机内盘，权限设为 `0600`。
- 监听端使用常量时间比较校验密钥，拒绝带 `X-Forwarded-For` 或 `Forwarded` 头的升级请求，最多同时保留 8 个反向连接槽位，排队等待的拨号最多 32 个。

宿主机中继在已构建 Bot Runtime 的仓库检出中运行：

```bash
DSH_TAILNET_RELAY_PORT=8790 \
DSH_TAILNET_RELAY_AUTH_TOKEN_FILE="$HOME/.cetus-bot/dsh-relay.token" \
  node deploy/bot-runtime/dsh-tailnet-relay.mjs
```

`DSH_TAILNET_RELAY_HOST` 可选，默认 `127.0.0.1`。中继只接受规范 `*.ts.net` 目标和 43 字符 base64url SPKI pin，解析结果必须是 Tailnet 地址。TLS 握手阶段证书不匹配时，中继不发送 HTTP 请求。退权、超时或取消时，中继立即关闭对应的目标套接字。因此使用 relay 模式的 Bridge 须设置 `botDshTailnetHost`，向 Gateway 登记 MagicDNS 名称。[中继实现](dsh-tailnet-relay.mjs) · [传输测试](../../packages/bot-runtime/test/dsh-transport.test.mjs)

## 在线单库快照

使用 Node 24 内置 `node:sqlite` 对运行中的 `ledger.sqlite` 与 `mastra.sqlite` 生成一致性快照并执行 `PRAGMA integrity_check`：

```bash
node deploy/bot-runtime/backup-sqlite.mjs \
  --data-dir /var/lib/cetus-bot \
  --output-dir /var/backups/cetus-bot/$(date +%Y%m%d-%H%M%S)
```

在线快照只保证各单库内部一致，不能直接覆盖运行数据或作为跨库恢复点。

## 节点停写恢复点

1. 停止全部写者，冻结任务领取并核对未结命令。使用 [restore-point.mjs](restore-point.mjs) 的 `create` 建立独立恢复点，`verify` 检查清单与文件摘要。核对 `ledger.sqlite`、`mastra.sqlite`、`knowledge.sqlite`、`task-files`、`managed-skills` 和 `knowledge-git` 的存在状态。保护配置与备份，另行保全连接器密钥，工具只记录角色和摘要。
   - 手工 `create` 和 `restore` 都要提供与节点相同的 `BOT_CONNECTOR_ENCRYPTION_KEY_FILE`、`BOT_GOOGLE_ENCRYPTION_KEY_FILE` 配置。两者并存时，Google 使用专用文件。仅设置后者时通用连接器也使用它。外置文件必须位于数据目录外，使用独立常规文件。角色缺失或摘要不符时停止恢复。
   - 仅使用默认密钥时兼容旧清单。启用外置密钥后，旧清单缺少对应证据，不能推定密钥一致。自动升级还要求旧镜像支持外置密钥核验，并把文件放在现有只读配置挂载目录 `/etc/cetus-bot` 的直接下级。其他布局先人工核对并建立可恢复的基线。
2. `restore` 要求相同节点与 Runtime 版本，默认要求配置一致。核对实际构建和数据库兼容性，版本号相同也可能有不同代码。创建和运行入口持有共享恢复锁，恢复独占 `.restore-lock.sqlite`。创建另锁定各库，不能代替停写。遇忙、目录替换、旧锁或锁丢失时暂停排查，禁止删锁抢占。
3. 中断时保留 `.restore-journal.json`、暂存目录和原恢复点，核实没有其他恢复进程后用同一恢复点继续。新容器入口阻止未完成恢复时启动，旧入口或直接启动不能假定有此保护。文件系统需支持可靠的 SQLite 锁、重命名和同步落盘。
4. 保持写入关闭，核对 Gateway 当前授权、原主机回执及资源占用。不得联退 Bot 和宿主命令日志，不能从快照缺项推断从未发送。冲突或无法证明时保留未知，禁止重发。参见[兼容规则](../../docs/shared/compatibility.md)。

从仓库根运行 `node --test deploy/bot-runtime/restore-point.test.mjs` 只使用临时节点和合成数据。Windows 请为测试进程的 `TEMP` 和 `TMP` 选择新建的私有 NTFS 目录，勿改现用节点或系统临时目录权限。[权限断言](restore-point.test.mjs)读取恢复后文件和目录的访问控制列表，要求当前用户有显式或继承的允许规则，拒绝当前用户、SYSTEM 和 Administrators 之外的允许规则。此检查不能证明恢复工具会自动收紧上级目录的权限。POSIX 继续核对目录 `0700` 和文件 `0600`。Windows 使用进程屏障验证锁竞争，系统直接拒绝替换时只认定原锁仍有效，不计作已成功替换后的恢复。

## 宿主机升级代理

适用于 Linux 单节点、单写者部署。先将节点人工迁移到可回退的固定镜像，再启动[代理](upgrade-agent.mjs)并审批。缺少可信基线、专用 Docker 或可靠本地持久盘时，保留只读观测。下列 Bash 示例使用 `/opt/cetus` 检出、Node.js 24、Docker Compose v2 和 systemd。按实际环境更换专用 Docker 地址、项目名和覆盖文件，先在隔离副本核验。任一步失败即停下查证。

### 账号、目录与密钥

1. 由部署管理员准备只读代码和依赖。在仓库根运行 `pnpm install --frozen-lockfile` 和 `pnpm --filter @dsh-mobile/protocol build`，核实 `/usr/bin/node`、`docker compose version`。创建无登录权限的系统用户和同名组 `cetus-upgrade-agent`，不给 sudo、共享宿主 Docker socket 或通用 `docker` 组权限。能控制 Docker 守护进程就能控制其容器与挂载，项目名无法隔离权限。仅授予该节点专用守护进程的本机 Unix socket 访问权，限制可挂载路径，禁止其他工作负载和并行部署。Docker 必须看见同一主机路径、项目和原数据卷。更换守护进程前先停写迁移并验证卷，切勿接入空卷。
2. 以下以管理员身份一次性初始化，假定容器 `10001:10001` 在宿主同号映射；启用用户命名空间时按实际映射调整目录和 token 的数字属主、组。确认目录全新，已有部署禁止覆盖私钥、令牌、门控或状态库。

```bash
set -euo pipefail
cd /opt/cetus
agent=cetus-upgrade-agent
cfg=/etc/cetus-upgrade-agent
gate=/var/lib/cetus-upgrade-gate
install -d -o root -g "$agent" -m 0750 "$cfg"
install -d -o "$agent" -g "$agent" -m 0700 "$cfg/docker" /var/lib/cetus-upgrade-agent
install -d -o "$agent" -g 10001 -m 0750 "$gate"
install -d -o 10001 -g 10001 -m 0700 /var/lib/cetus-upgrade-restore
install -o root -g "$agent" -m 0640 deploy/bot-runtime/upgrade-agent.config.example.json "$cfg/config.json"
test ! -e "$cfg/agent-ed25519.pem" && test ! -e "$gate/token" && test ! -e "$gate/gate" || exit 1
(umask 077; openssl genpkey -algorithm ED25519 -out "$cfg/agent-ed25519.pem")
chown "$agent:$agent" "$cfg/agent-ed25519.pem"
chmod 0600 "$cfg/agent-ed25519.pem"
(umask 077; node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))' > "$gate/token")
printf 'isolated\n' > "$gate/gate"
chown "$agent:10001" "$gate/token" "$gate/gate"
chmod 0640 "$gate/token" "$gate/gate"
```

3. 按[配置示例](upgrade-agent.config.example.json)填写 `config.json`。`platformOrigin` 为公网 HTTPS origin，`platformId` 与节点一致，`targetId` 填已审核并启用的 `nodeId`，`releaseTarget` 与镜像架构及离线清单 `target` 一致。`project` 取现有容器的 `com.docker.compose.project` 标签。`composeFiles` 依次填写基础编排、现有 DNS/端口/只读挂载等全部覆盖、[升级覆盖](docker-compose.upgrade.yml)的绝对路径。不得包含生成的镜像覆盖。`gateDir`、`restoreDir` 与固定 `stateDir=/var/lib/cetus-upgrade-agent` 不得相互嵌套，路径不含逗号。可选 `drainTimeoutMs`、`healthTimeoutMs` 默认为 60000、120000，均为 1 至 300000 的整数。对照[恢复点组件](restore-point.mjs)逐项盘点，仅对确认从未使用的组件设置如 `"allowAbsent":["knowledge.sqlite","knowledge-git"]`；`ledger.sqlite` 必须存在，禁止用缺省声明掩盖数据丢失。
4. 发布者按[离线清单指南](../../docs/releases.md#bridge-与-bot-runtime-离线清单)经受控渠道分发独立 Ed25519 **公钥**，另经可信线下渠道交付原始 32 字节的 SHA-256 指纹。管理员安装到 `$cfg/release-public.key`（root 属主、代理组、0640，43 字符无填充 base64url，可有一个末尾换行）。配置、公钥和私钥均为单硬链接普通文件，不用符号链接。代理私钥、节点私钥、平台根和叶子密钥、离线发布密钥分别独立。离线私钥不得进入 Gateway、代理或容器。用以下命令独立核对完整指纹，Gateway 侧对 `CETUS_RELEASE_PUBLIC_KEY` 对应的原始字节同样复核。不得从待验清单或升级响应接受新公钥。

**从指纹检查起，代理侧命令在 `/opt/cetus` 以代理用户执行**。管理员可通过 `sudo -u cetus-upgrade-agent -H /bin/bash` 进入受控维护会话，再 `cd /opt/cetus`。私钥必须归当前 UID 所有。不要输出整个配置对象。

```bash
node --input-type=module <<'NODE'
import { loadAgentConfig } from './deploy/bot-runtime/upgrade-agent.mjs';
import { createHash } from 'node:crypto';
const { releaseKey, executorId, publicKey, targetId } = loadAgentConfig();
const fingerprint = key => createHash('sha256').update(Buffer.from(key, 'base64url')).digest('hex');
console.log('release', fingerprint(releaseKey));
console.log('agent', targetId, executorId, fingerprint(publicKey));
NODE
```

发布公钥人工轮换前暂停新预检，核清在途和未知操作。线下复核新指纹，同步更新 Gateway 和所有代理，重启加载，再以新钥签署并校验候选。两端各信任一把发布公钥，记录新旧指纹和切换时间，旧签名不自动继承。

### 专用 Docker 与私有镜像

代理固定允许 `ghcr.io/nomit8088/cetus-bot`，Gateway 对应配置 `CETUS_BOT_REPOSITORIES=ghcr.io/nomit8088/cetus-bot`。给专用机器账号该私有包的读取权限，使用仅含 `read:packages` 的 GitHub classic PAT，组织要求时完成 SSO 授权。避免写包、删包及额外仓库权限。令牌只经标准输入交给 Docker，优先用服务可访问的凭据助手；否则严格保护 `DOCKER_CONFIG`，其中凭据编码不提供加密。禁止将令牌传入 Bot、Gateway、仓库或日志。轮换时用新凭据拉取固定引用验证后再撤旧凭据。

```bash
set -euo pipefail
export DOCKER_HOST=unix:///run/cetus-bot-docker/docker.sock
export DOCKER_CONFIG=/etc/cetus-upgrade-agent/docker
export BOT_CONFIG_DIR=/etc/cetus-bot BOT_ENV_FILE=/etc/cetus-bot/bot.env
export BOT_UPGRADE_DIR=/var/lib/cetus-upgrade-gate
unset DOCKER_CONTEXT
state=/var/lib/cetus-upgrade-agent
points=/var/lib/cetus-upgrade-restore
override="$state/docker-compose.upgrade.override.yml"
repo=ghcr.io/nomit8088/cetus-bot
read -r -p 'GHCR 只读账号: ' gh_user
read -rs -p 'GHCR 只读令牌: ' gh_token; printf '\n'
printf '%s' "$gh_token" | docker login ghcr.io --username "$gh_user" --password-stdin
unset gh_token
```

仅让代理读取 Compose 展开所需的文件，例如用文件 ACL 授予 `bot.env` 只读和父目录穿越权限，避免向代理开放节点签名私钥。不要将完整 `docker inspect`、`docker compose config` 或环境变量输出贴入工单。共享 token 为独立 256 位随机数，代理和容器从同一目录读取。容器只读挂载 `/run/cetus-upgrade`，只向宿主 `127.0.0.1:17991` 发布控制口。隔离容器网络，禁止 Caddy、Tailscale Serve、公网或其他容器访问；控制端拒绝转发头与 Origin。轮换 token 须在无在途操作时停止代理和节点，原子更新并保持权限后重启两端。[回环控制](../../packages/bot-runtime/src/upgrade-control.ts)

### 首次从本地 build 迁移

**先固定可恢复的旧版基线。** 本地构建的 image ID、浮动标签、重新打标或节点 JS 摘要均无法代替 `RepoDigests`。准备已签名、未过期、支持门控的旧版镜像清单，以下假定已通过受控渠道保存为 `/etc/cetus-upgrade-agent/baseline.json`。先验证它，再从同一份清单取 `reference`。核对清单版本、架构、兼容性和本地数据迁移路径。旧版和候选均须来自固定仓库，含 `io.cetus.upgrade-gate=v1`、用户 `10001:10001`、[标准入口](entrypoint.mjs)与可用的旧版恢复工具。保留原本地构建、编排、配置、主密钥和独立停写备份，不能依赖首次迁移自动回退。

```bash
baseline=/etc/cetus-upgrade-agent/baseline.json
node tools/release/release-manifest.mjs verify --input "$baseline" \
  --public-key-file /etc/cetus-upgrade-agent/release-public.key --bot-repository "$repo"
old=$(node -p 'require(process.argv[1]).reference' "$baseline")
docker pull "$old"
docker image inspect --format '{{json .RepoDigests}} {{.Config.User}} {{json .Config.Entrypoint}} {{index .Config.Labels "io.cetus.upgrade-gate"}}' "$old"
docker run --rm --pull never --network none --read-only --user 10001:10001 \
  --cap-drop ALL --security-opt no-new-privileges:true --entrypoint node "$old" \
  --input-type=module -e 'import * as r from "/opt/cetus-bot/deploy/bot-runtime/restore-point.mjs";
    if (![r.createBotRestorePoint,r.verifyBotRestorePoint,r.restoreBotRestorePoint].every(f=>typeof f==="function")) process.exit(1)'
```

确认 `RepoDigests` 含完整 `$old`。以下沿用同一 Bash 会话，项目名和原有 `-f` 列表务必与实际部署一致，所有路径用绝对路径。若原来有隐式覆盖，也要显式列出。先记录唯一旧容器、项目标签、挂载卷名及配置来源，确认专用守护进程中无第二写者。冻结业务入口、计划和后台写入，核对全部在途任务与回执，等工作自然结束后停机。

```bash
base=(docker compose -p bot-runtime -f /opt/cetus/deploy/bot-runtime/docker-compose.yml)
# 有额外覆盖时在这里按原顺序追加，例如 base+=(-f /etc/cetus-bot/deployment.yml)
full=("${base[@]}" -f /opt/cetus/deploy/bot-runtime/docker-compose.upgrade.yml -f "$override")
cid=$("${base[@]}" ps -q bot-runtime)
docker container inspect --format '{{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "com.docker.compose.project.config_files"}} {{json .Mounts}}' "$cid"
volume=$(docker container inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/cetus-bot"}}{{.Name}}{{end}}{{end}}' "$cid")
test -n "$volume"
```

人工确认项目、卷和配置匹配并完成停写准备后，才执行以下停机命令。

```bash
docker stop --timeout -1 "$cid"
test "$(docker container inspect --format '{{.State.Status}}' "$cid")" = exited
test -z "$(docker ps -q --filter volume="$volume")"
```

按[节点停写恢复点](#节点停写恢复点)用原版本工具或经验证的独立卷备份完成首次迁移前保护。验证可恢复后再执行以下步骤。仅首次创建镜像覆盖，后续由代理原子替换。**以后手工运行 Compose 必须保持相同的 `-p` 和有序 `-f`，最后始终是 `-f "$state/docker-compose.upgrade.override.yml"`**。禁止 `up --build`、`down -v`、并发重建或清理回退镜像。

```bash
test "$(<"$BOT_UPGRADE_DIR/gate")" = isolated
node -e 'require("node:fs").writeFileSync(process.argv[1],JSON.stringify({services:{"bot-runtime":{image:process.argv[2]}}})+"\n",{flag:"wx",mode:0o600,flush:true})' "$override" "$old"
"${full[@]}" config --quiet
"${full[@]}" up --no-start --force-recreate --no-build --no-deps --pull never bot-runtime
cid=$("${full[@]}" ps -aq bot-runtime)
test "$(docker container inspect --format '{{.Config.Image}}' "$cid")" = "$old"
test "$(docker container inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/cetus-bot"}}{{.Name}}{{end}}{{end}}' "$cid")" = "$volume"
docker container inspect --format '{{json .HostConfig.PortBindings}} {{json .Mounts}} {{.HostConfig.ReadonlyRootfs}} {{.Config.User}}' "$cid"
```

确认只有一个容器，原数据卷可写，配置和门控目录只读，保留 DNS、端口和原覆盖，无 Docker socket、额外权限或宿主网络，所有映射都限定 `127.0.0.1`。启动后使用以下只读探针，按实际业务映射修改 `8788`。探针从文件读取 Bearer，不把令牌放到命令行。

```bash
docker start "$cid"
upgrade_status() {
  node --input-type=module <<'NODE'
import { readFileSync } from 'node:fs';
const token = readFileSync(process.env.BOT_UPGRADE_DIR + '/token','utf8').trim();
const res = await fetch('http://127.0.0.1:17991/internal/upgrade/status', {
  redirect:'error', signal:AbortSignal.timeout(5000), headers:{authorization:'Bearer ' + token}
});
if (!res.ok) throw new Error(String(res.status));
console.log(await res.json());
NODE
}
upgrade_status
curl --fail --silent --show-error http://127.0.0.1:8788/healthz
```

等到 `state=isolated`，核对节点、版本、JS 摘要、健康、数据库代次和升级能力。隔离探活通过仍不能代表已对外服务。**以下仅用于无升级操作的首次人工放量**。停掉隔离实例，确认没有其他写者后，持久化 `serving` 再启动同一容器。运行中仅修改文件不会调用 `resume`。

```bash
docker stop --timeout -1 "$cid"
test -z "$(docker ps -q --filter volume="$volume")"
node --input-type=module -e 'import {atomicWrite} from "./deploy/bot-runtime/upgrade-switch-docker.mjs"; process.umask(0o022); atomicWrite(process.env.BOT_UPGRADE_DIR+"/gate","serving\n")'
docker start "$cid"
upgrade_status
```

待节点完成注册与上报，核实 `state=serving`、`reported=true`、`health=healthy`、`authEpoch` 与授权相符。用代理相同环境执行现场核验，检查实际 OCI、容器 ID、编排文件顺序、单写者、业务健康和旧镜像恢复工具。该检查会启动无网络临时工具容器，以只读方式盘点卷组件并测试恢复目录可写。检查时不要并行操作。升级期间冻结 `bots.json`、密钥、环境及编排变更，避免配置摘要漂移中断切换。

```bash
node --input-type=module <<'NODE'
import { loadAgentConfig } from './deploy/bot-runtime/upgrade-agent.mjs';
import { inspectCurrent } from './deploy/bot-runtime/upgrade-switch.mjs';
const { currentVersion, currentReference, buildReference, containerId } = await inspectCurrent(loadAgentConfig());
console.log({ currentVersion, currentReference, buildReference, containerId });
NODE
```

### 安装、审批和日常升级

**受管数据卷只允许使用卷根目录。** `/var/lib/cetus-bot` 必须直接挂载具名卷根目录。代理同时检查有效 Compose 声明中的 `volume.subpath` 和容器 `HostConfig.Mounts` 中的 `VolumeOptions.Subpath`。任一侧非空都按 `upgrade/compose-drift` 拒绝，即使两侧指向同一子目录。卷名和 `Mounts.Source` 相同仍可能看到不同的业务数据。预检、快照和恢复工具都读取卷根目录，`allowAbsent` 不改变此限制。

已有子目录部署须先人工迁移。暂停升级代理和业务写入，记录原卷名、子目录和实际运行实例，确认无其他写者。停机前先按下文保全可能存在的临时挂载数据。停写后分别备份卷根和实际业务子目录。若两处都有账本，应先核查操作历史和任务文件，确认权威数据并处理分叉。不要直接删除 `subpath` 后启动，也不要用旧根目录恢复点覆盖子目录。将确认一致的业务数据复制到独立新卷根目录，保留属主和权限，验证各库完整性、业务记录及任务文件。人工调整 Compose，隔离启动单实例并核对实际挂载和节点身份，经复核后按首次迁移流程重建可信基线并恢复服务。保留原卷和备份供核查。

首次及后续检查都逐一比对实际挂载与编排声明的来源、目标、类型和读写状态，同时核对容器端口、协议、宿主 IP 及发布端口。运行中检查 `HostConfig.PortBindings` 和 `NetworkSettings.Ports`，未启动时只核对前者。未发布的 EXPOSE 不计为额外发布端口。实际多出只读挂载或回环端口也会阻断排空，不会把缺失配置写成首次基线。应先补齐原有覆盖文件及其顺序，再重新检查。

**临时挂载与数据保全。** 在首次建立基线前、排空前以及候选创建后启动前，代理核对服务级 `tmpfs` 与 Docker `HostConfig.Tmpfs` 的目标及选项，保留选项顺序。长格式 `volumes` 中的 `type: tmpfs` 同时核对 `HostConfig.Mounts` 的大小、模式和只读标志以及 `Mounts` 的实际目标和读写状态。保留基础 `/tmp` 和 `/dev/shm`。不接受重复目标、非规范路径、无法解释的差异或遮挡保护路径的额外挂载。

保护范围包括 `/var/lib/cetus-bot`、`/etc/cetus-bot`、`/run/cetus-upgrade`（含 `/var/run/cetus-upgrade`）、`/opt/cetus-bot` 和 `/usr/local/bin/node`，以及这些路径的父目录和子路径。禁止把 `task-files`、`knowledge-git`、`managed-skills` 或数据库放在临时挂载上，即使当前与新配置一致也会拒绝。`allowAbsent` 不能豁免。若现有容器已使用危险 tmpfs，**保持容器运行，不要先停机、重建或重启宿主机**。先暂停业务写入，从仍在运行的容器单独导出并校验临时数据，再核对底层卷中被遮挡的原数据，人工合并并验证备份后才能安排迁移。仅备份数据卷无法捕获 tmpfs 中的文件。

首次现场核验会在代理状态目录持久化 `compose.sha256`，记录项目、有序编排文件和去除镜像字段后的有效服务配置。后续检测到漂移时停止。人工修改端口、DNS、环境或挂载前，冻结升级并核清所有未结操作，停代理，保全原配置与该摘要。人工核对变更后的配置、实际容器、旧镜像和唯一卷后，把旧摘要归档到状态目录外的受保护位置，再执行上面的 `inspectCurrent` 重新建立基线。仅变更模型目录无须重建编排基线。

管理员安装[服务单元](upgrade-agent.service)。示例通过 drop-in 补齐专用 Docker 与 Compose 变量；其他影响编排展开结果的环境变量也必须与迁移时一致。`ProtectHome` 和 `PrivateTmp` 下不要依赖主目录或临时目录。确认门控、恢复目录和 socket 预先可用，服务启动时能读取配置和凭据。

```bash
cd /opt/cetus
install -m 0644 deploy/bot-runtime/upgrade-agent.service /etc/systemd/system/upgrade-agent.service
install -d -m 0755 /etc/systemd/system/upgrade-agent.service.d
cat > /etc/systemd/system/upgrade-agent.service.d/node.conf <<'UNIT'
[Service]
Environment=DOCKER_HOST=unix:///run/cetus-bot-docker/docker.sock
Environment=BOT_CONFIG_DIR=/etc/cetus-bot
Environment=BOT_ENV_FILE=/etc/cetus-bot/bot.env
UNIT
systemctl daemon-reload
systemctl enable --now upgrade-agent.service
journalctl -u upgrade-agent.service -n 30 --no-pager
```

1. 代理用独立密钥向 Gateway 注册。核对宿主启动日志、线下记录和 `/console/upgrades` 中的 `uag_…`、`bn_…`、完整代理公钥指纹。管理员密码复核批准一对一绑定，确认授权代次、代理在线、版本及两端 JS 摘要一致。代理每轮结束约 15 秒后再查，空闲时不持续打印日志。绑定错误或密钥泄露时先隔离宿主，在管理台复核密码撤销；撤销无法停止已投递动作。换钥或授权代次变化时核清旧操作，停代理、撤销绑定、完整保全旧状态与身份，再以新密钥和独立新状态登记。禁止清空旧账本后复用身份。
2. 按[Gateway 单节点升级](../../docs/gateway/operations.md#bot-单节点升级)发布唯一、版本更高且摘要不同的候选。检查可用空间足以同时保留两镜像、完整恢复点、恢复暂存和原数据。待聊天、计划、定时任务、Git、浏览器、电脑控制和受管任务全部空闲后预检。记下 `uop_…`，原管理员在 10 分钟内密码确认。代理核验平台签名时间、信任链、短期意图、离线清单、仓库、目标与现场证据。`queued` 未投递可取消；已投递须等 `cancel-requested` 获代理确认。`accepted` 起禁止取消。用原操作时间线查状态，不重复提交。
3. [切换器](upgrade-switch.mjs)写 `draining` 并请求 `POST /internal/upgrade/drain`，等待自然排空。明确忙碌超时后恢复旧服务并报失败。确认 `drained` 后无限期等待容器正常停止，不强杀；命令超时须查实际状态。持久化 `isolated`，用**原镜像**在无网络临时容器中 `create`、`verify` 恢复点，记录 `rp_…`，然后拉取固定镜像，仅替换最后的 `image` 覆盖，先核查新建容器再启动。[Docker 操作和校验](upgrade-switch-docker.mjs)
4. 仅在放量前、仍能证实隔离且具有已核验恢复点时，明确的拉取失败、启动失败或首启探活超时才触发自动回滚。代理先停止候选，再验证恢复点、原镜像，以原工具 `restore`，启动旧版并核对原版本、OCI、JS 和健康，最终以 Gateway 结算 `rolled-back` 为准。**一旦持久写入 `serving` 即视为可能已经接流**，即使随后 `POST /internal/upgrade/resume` 的回执丢失，也禁止自动回灌旧卷。代理继续核对探活、重新注册和上报；Gateway 与节点交叉核验后才记 `reconciled`。

### 断电、失联与结果未知

代理在每个写动作发出前等待在途心跳并重新确认阶段。收到拒绝、断联、回报不匹配后，本次切换停止，已发出的 Docker 命令仍须现场查证。重启只核对未结操作，不自动重演。遇到 `upgrade/evidence-mismatch` 时对照事件中的实际运行证据与未执行声明，禁止把冲突解释成成功取消。

代理在候选启动前独占创建 `$BOT_UPGRADE_DIR/isolation.lock`，内容为本次操作号。锁存在时改写 `gate` 为 `serving` 也不能让支持该锁的 Bot 接流。隔离期间禁止手工替换两文件。代理持有原文件描述符，检查文件身份及变更时间，在实际回灌命令发出前再次核实锁、闸门及唯一写者。即使文件内容已改回 `isolated`，检测到替换也停止。正常放量前由代理解除隔离锁，中断可能留锁。**不要通过删锁重试升级**。按下列步骤排查，保留锁直到第 4 步获得人工放量批准。已停代理、停容器、核清写者和操作号、排除在途恢复命令并验证数据后，才可将匹配的隔离锁归档至受保护目录，再原子写入 `serving`。该锁与恢复工具的内部锁独立，禁止手工解除恢复工具锁。

1. 先查 `systemctl status upgrade-agent.service`、`journalctl -u upgrade-agent.service`、原操作时间线与宿主状态。代理约每 30 秒续报阶段，执行或等待取消确认时失联可在 10 分钟后进入 `unknown`。重启会用固定 `agent.sqlite` 中的绑定、信任、时间、操作和单调序号核对未完成项，尝试报未知，不自动重演切换。不能仅因服务重新运行推断升级完成。禁止删库、降序号、改平台时间或重复启动代理。
2. `unknown` 锁定目标。管理员停止代理 `systemctl stop upgrade-agent.service`，冻结入口、计划和其他编排写者；确认没有残留 Docker 作业、临时恢复容器或外部写者。保全状态目录、门控、最终覆盖、恢复点和现场卷。恢复专用 Docker、磁盘和网络后，用同一环境及有序编排执行 `"${full[@]}" ps -a`，用前述定向 inspect 和 `upgrade_status` 核对唯一容器、卷、真实镜像、版本、JS、授权、门控及健康。断电后 `draining` 启动会进入 `failed`，`isolated` 不自动接流。不要把改写门控当作完成排空的证明。
3. 若 `serving` 已写入、门控历史无法证明或可能已有外部副作用，保留最新数据，先在副本核对命令、回执和数据兼容性，再经人工批准修复前进或制定数据保留型回退。**禁止直接恢复旧快照**。若能证明始终未放量、所有写者停止，且需要恢复，先用原镜像验证唯一匹配的停写恢复点。`restoreDir/point_…` 是随机目录名，按 `manifest.json` 的 `id` 匹配 `rp_…`，不能用操作 ID 拼目录。以下以代理用户在前述环境执行，`old` 必须重新核对为该次操作的原始 OCI 引用，`volume` 为原卷名，`point` 为核实的目录名，`version` 为原包版本。

```bash
tool=/opt/cetus-bot/deploy/bot-runtime/restore-point.mjs
helper=(docker run --rm --pull never --network none --read-only --user 10001:10001
  --cap-drop ALL --security-opt no-new-privileges:true --entrypoint node
  --mount "type=bind,source=$points,target=/points,readonly")
"${helper[@]}" "$old" "$tool" verify --restore-point "/points/${point:?}"
```

复核返回的 `id`、`manifestSha256`、`versions.runtime`、原节点、配置和主密钥，保全现有数据副本。仅在上述恢复条件全部满足并获批后执行下列写入。中断时保留 `.restore-journal.json` 和所有暂存目录，用相同工具与同一恢复点续做，禁止换点、强删锁或覆盖配置。

```bash
test "$(<"$BOT_UPGRADE_DIR/gate")" = isolated
docker volume inspect --format '{{.Name}}' "${volume:?}"
test -z "$(docker ps -q --filter volume="$volume")"
"${helper[@]}" --mount "type=volume,source=$volume,target=/var/lib/cetus-bot" \
  --mount "type=bind,source=$BOT_CONFIG_DIR/bots.json,target=/etc/cetus-bot/bots.json,readonly" \
  "$old" "$tool" restore --restore-point "/points/${point:?}" --data-dir /var/lib/cetus-bot \
  --config /etc/cetus-bot/bots.json --runtime-version "${version:?}"
```

4. 核实 `state=complete` 和 `restorePointId`。人工复核最后一份覆盖只指向已验证的原镜像，沿用首次迁移的 `full` 顺序重新创建单实例，复查卷和隔离探活。经独立批准恢复服务时先停隔离实例，确认无其他写者，原子写入 `serving` 后启动；此后再次适用放量边界。核实节点新上报晚于进入未知的时间。按[人工核查与结案](../../docs/gateway/operations.md#unknown-人工核查与结案)填写现场版本、节点 JS `sha256:…`、原因和脱敏证据文件的 64 位小写 SHA-256 摘要，密码复核后确认 `resolved`。结案只解除锁定。保留证据和原操作，确认身份、授权及单写者无误后 `systemctl start upgrade-agent.service`。缺少新观测、数据不一致或无法排除在途动作时，维持锁定并继续排查。

## 隔离节点演练

仅在可销毁的 Linux x86_64 虚拟机或独立挂载与网络命名空间运行。禁止使用共享 Docker、外部 Registry、现有数据卷和个人 Docker 配置。需要 Node 26、pnpm 11、OpenSSL、Docker、Compose 和原生 Registry 3。预先按锁文件安装依赖、构建协议和 Bot，准备与当前依赖一致的 P2 基础镜像。可在联网构建机用 `docker build -f deploy/bot-runtime/Dockerfile -t cetus-drill-base:isolated .` 构建，再将该测试镜像离线导入。演练只需 Node、Linux 原生依赖和编译产物，无需真实模型或连接器凭据。

在**独立环境**内为临时 Docker 守护进程指定新建的 `--data-root`、`--exec-root`、`--pidfile` 和独立 Unix socket，传入 `--bip=172.31.91.1/24`。仅在此环境将 `upgrade.example.org` 解析到 `172.31.91.1`，开放该地址的 443 给测试 HTTPS 入口。原生 `registry serve` 使用独立存储，`http.addr` 设为 `127.0.0.1:5500`。检查 `docker ps -aq` 为空，项目不依赖宿主现有容器。以下从仓库根以临时机管理员运行，身份仅用于创建 10001 属主的测试目录、签发临时证书和监听 443。生产仍按前文使用受限独立账号。

```bash
set -euo pipefail
unset DOCKER_CONTEXT NODE_TLS_REJECT_UNAUTHORIZED
export DOCKER_HOST=unix:///run/cetus-drill/docker.sock
evidence=$(mktemp -d)
export DOCKER_CONFIG="$evidence/docker"
mkdir -m 700 "$DOCKER_CONFIG"
export NODE_EXTRA_CA_CERTS="$evidence/ca.pem" DRILL_TLS_KEY="$evidence/tls.key"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 \
  -keyout "$DRILL_TLS_KEY" -out "$NODE_EXTRA_CA_CERTS" \
  -subj /CN=upgrade.example.org -addext subjectAltName=DNS:upgrade.example.org
base=$(docker image inspect -f '{{.Id}}' cetus-drill-base:isolated)
DOCKER_BUILDKIT=0 bash deploy/bot-runtime/upgrade-drill-images.sh "$base" > "$evidence/refs"
for mode in sub-new sub-old sub-both sub-different tmpfs-old tmpfs-new tmpfs-both; do
  node deploy/bot-runtime/upgrade-drill.mjs "$evidence/refs" "$mode" | tee "$evidence/$mode.log"
done
node deploy/bot-runtime/upgrade-drill.mjs "$evidence/refs" | tee "$evidence/result.log"
node deploy/bot-runtime/upgrade-drill.mjs "$evidence/refs" revoke | tee "$evidence/revoke.log"
node deploy/bot-runtime/upgrade-drill.mjs "$evidence/refs" resume-lost | tee "$evidence/resume-lost.log"
```

四个 `sub-*` 场景分别覆盖仅新配置指定子目录、仅旧容器使用子目录、两侧使用同一子目录和两侧使用不同子目录。每组记录声明及实际卷挂载，核对拒绝前后的容器身份、健康、启动时间、门控、知识库记录和任务文件。只读挂载整卷复核根目录及两个测试子目录，仅原数据位置应有业务账本。

[构建脚本](upgrade-drill-images.sh)只在临时上下文标记三个测试版本，向回环仓库推送并输出三条不可变引用。需要支持传统本地镜像 ID 构建的 Docker 引擎。[演练程序](upgrade-drill.mjs)建立临时 Gateway、不同身份的测试密钥、代理本地测试白名单与独立 Compose 项目。测试通过真实管理 API 登记并批准代理，发布签名清单，依次确认正常升级和故意启动失败的升级。失败镜像仅写测试标记，随后退出。期望第一笔 `reconciled`，第二笔 `rolled-back` 且原摘要重新在线。逐笔核对事件、恢复点 ID 与清单摘要、三库完整性及测试文件。回滚后另查恢复日志完成且隔离出的失败卷内有损坏标记。任一断言失败均应调查原操作。

三个 `tmpfs-*` 场景分别只在旧容器、只在新配置、同时在两者的 `task-files` 上挂载 tmpfs。真实容器内写入哨兵，依次检查首次探测及直接调用切换器均拒绝，容器 ID 和启动时间不变、仍在服务、无基线及恢复点、哨兵仍可读，随后清理演练项目。其余演练先从同路径配置中分别移除只读挂载及回环端口，断言首次检查拒绝且没有写入基线，再恢复完整配置。`revoke` 在最终容器核验时撤销代理，要求 `unknown`、保持隔离且无 `resume`。`resume-lost` 在实际放量成功后插入测试 SQLite 记录并模拟回执丢失，要求 `unknown`、候选仍运行且新增记录保留。

输出中的临时目录包含操作详情、恢复点及临时密钥。只导出脱敏的 `uop_*.json`、摘要、日志和工具版本，禁止归档整个目录。核实证据后销毁独立测试环境，脚本不清理其他 Docker 项目、镜像或卷。该演练不验证生产 GHCR、真实业务流量和 systemd 账号权限。
