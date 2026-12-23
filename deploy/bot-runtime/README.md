# Standalone Bot Runtime Deployment Guide (`deploy/bot-runtime/`)

本目录包含 Cetus 独立 Bot 运行时（`@dsh-mobile/bot-runtime`）的容器构建、单写者编排、独立子域名反代示例及 SQLite 双库在线备份脚本。

## 安全与架构边界

1. **与 Gateway 公网 origin 严格分离**：Gateway 主反代（`deploy/Caddyfile`）拒绝一切 WebSocket 升级；Bot 节点的 `/bot/v1` WSS 必须通过独立子域名暴露（见 [Caddyfile.bot.example](./Caddyfile.bot.example)），公网放行 `/bot/v1`、可选 Google OAuth 回调（`/oauth/google/callback`）以及自定义远程 MCP OAuth 路由（`/oauth/mcp/callback`、`/oauth/mcp/client-metadata.json`）。`/healthz` 和其他内部路径仍只供节点侧使用。
2. **非 root 最小权限**：容器固定以 `10001:10001` 运行，应用层只读挂载（`read_only: true`、`cap_drop: [ALL]`、`no-new-privileges:true`），严禁挂载宿主机家目录、SSH 密钥或 `/var/run/docker.sock`。
3. **单写者约束**：`ledger.sqlite` 与 `mastra.sqlite` 均使用本地 SQLite WAL，同一数据卷严禁多副本并发写入（`replicas: 1`）。
4. **零敏感信息外泄**：Bot 系统提示词（`systemPrompt`）与模型供应商 API Key 仅存放于 Bot 节点本地 `/etc/cetus-bot/` 与本地环境变量中，绝不上传至 Gateway。

## 私聊快捷操作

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

   节点启动后会拉取 `/api/v1/trust/keys`（root 签名的统一信任文档）、校准签名时间并向 Gateway 发起 `pending` 节点注册。旧版节点保存的 Bot keyset 信任会被丢弃并重新引导。管理台的运行时版本默认取自 [Bot Runtime 包版本](../../packages/bot-runtime/package.json)，已有部署如设置了 `BOT_RUNTIME_VERSION`，仍优先上报该值。

4. **在 Gateway 管理台审核并配置账号策略**：
   - 登录 Gateway 管理台 → 「Bot 与节点」（`/console/bots`）或「运行概览」待办中心批准新注册的 Bot 节点。
   - 审核通过后，Bot 节点自动向 `POST /api/v1/bot-nodes/report` 上报节点物理能力与可用模型池，并开始长轮询签名策略快照及按 UTC 00:00 周期上报脱敏账号日用量（`POST /api/v1/bot-nodes/usage`）。
   - 进入目标账号详情 → 「Bot 权限」标签页，选择托管节点、开启账号 Bot 权限与自建开关（设置 Bot 数量上限 `1–32`），勾选功能权限（`search`、`browser`、`schedules`、`connectors`）、从节点模型池勾选可用模型与默认模型，并调整每日 Token、回合、搜索、浏览器与定时任务配额。保存后立即经签名策略推送至节点，用户在 App 中即可自主创建、定制和删除 Bot。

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

Bot 节点负责连接器和远程 MCP 的凭据与执行。Gateway 通过账号策略下发 `connectors` 总开关及可选的 `enterpriseConnectors`、`intranetConnectors`。用户授权后，连接默认对该账号在本节点的全部 Bot 生效，支持单 Bot 开关的连接可单独关闭。以下各节说明交互回合的读写权限。无人值守任务遵循[只读工具白名单](../../docs/bot/architecture.md#133-无人值守定时任务)。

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
- 所有远程 MCP 均强制 HTTPS 并经过 DNS 与反 SSRF 校验（禁止 loopback / 私网 / 元数据地址）。连接就绪后自动发现并挂载该 MCP 的全部读写工具（`mcp_<slug>_<tool>`）。[App 使用](../../docs/app/usage.md#连接应用)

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

`spaces.enabled: true` 打开空间路由，账号签名策略带 `spaces` 段后才协商。`spaces.knowledge` 由 [knowledge-service](../../packages/bot-runtime/src/knowledge-service.ts) 严格校验，配置中不允许出现令牌或密钥，非 HTTPS 地址与未知键均拒绝：

```json
{ "spaces": { "enabled": true, "knowledge": { "enabled": true,
  "notion": { "clientId": "cetus-node-notion", "redirectUri": "https://node.example.com/oauth/notion/callback",
              "authorizeUrl": "https://api.notion.com/v1/oauth/authorize", "pkce": true },
  "obsidian": { "libraries": [
    { "libraryId": "lib_dev_kb", "accountIds": ["acc_owner"], "botIds": ["bot_dev"],
      "remoteUrl": "https://git.example.com/team/kb.git", "branch": "main", "notesSubdir": "notes",
      "credentialEnv": "CETUS_KB_DEV_TOKEN", "intranet": false } ] } } } }
```

- Obsidian 库必须列出 `accountIds`，名单外的账号即使在签名策略中写了同一库 ID 也不会克隆、保护或读取。只读凭据从 `credentialEnv` 读取，远端经连接器目的地解析固定地址，`intranet: true` 才走内网白名单。
- 知识状态保存在 `dataDir/knowledge.sqlite`，令牌以 `connectorEncryptionKey` 派生的子密钥加密。备份时与 `ledger.sqlite` 一同处理。
- Notion 上游尚无生产实现，未注入时 Notion 库不可用。真实授权、页面类型与撤权须另行验证。
- 回退时关闭 `spaces.enabled`，节点拒绝已绑定话题，保留空间表与 `knowledge.sqlite`。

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

1. 停止全部写者，冻结任务领取并核对未结命令。使用 [restore-point.mjs](restore-point.mjs) 的 `create` 建立独立恢复点，`verify` 检查清单与文件摘要。核对 `ledger.sqlite`、`mastra.sqlite`、`knowledge.sqlite`、`task-files`、`managed-skills` 和 `knowledge-git` 的存在状态。保护配置与备份，另行保全连接器主密钥，工具仅核对该密钥摘要。
2. `restore` 要求相同节点与 Runtime 版本，默认要求配置一致。核对实际构建和数据库兼容性，版本号相同也可能有不同代码。创建和运行入口持有共享恢复锁，恢复独占 `.restore-lock.sqlite`。创建另锁定各库，不能代替停写。遇忙、目录替换、旧锁或锁丢失时暂停排查，禁止删锁抢占。
3. 中断时保留 `.restore-journal.json`、暂存目录和原恢复点，核实没有其他恢复进程后用同一恢复点继续。新容器入口阻止未完成恢复时启动，旧入口或直接启动不能假定有此保护。文件系统需支持可靠的 SQLite 锁、重命名和同步落盘。
4. 保持写入关闭，核对 Gateway 当前授权、原主机回执及资源占用。不得联退 Bot 和宿主命令日志，不能从快照缺项推断从未发送。冲突或无法证明时保留未知，禁止重发。参见[兼容规则](../../docs/shared/compatibility.md)。
