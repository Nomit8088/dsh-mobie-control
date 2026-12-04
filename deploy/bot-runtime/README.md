# Standalone Bot Runtime Deployment Guide (`deploy/bot-runtime/`)

本目录包含 Cetus 独立 Bot 运行时（`@dsh-mobile/bot-runtime`）的容器构建、单写者编排、独立子域名反代示例及 SQLite 双库在线备份脚本。

## 安全与架构边界

1. **与 Gateway 公网 origin 严格分离**：Gateway 主反代（`deploy/Caddyfile`）拒绝一切 WebSocket 升级；Bot 节点的 `/bot/v1` WSS 必须通过独立子域名暴露（见 [Caddyfile.bot.example](./Caddyfile.bot.example)），公网放行 `/bot/v1`，启用 Google 时另放行专用 OAuth 回调。`/healthz` 和其他内部路径仍只供节点侧使用。
2. **非 root 最小权限**：容器固定以 `10001:10001` 运行，应用层只读挂载（`read_only: true`、`cap_drop: [ALL]`、`no-new-privileges:true`），严禁挂载宿主机家目录、SSH 密钥或 `/var/run/docker.sock`。
3. **单写者约束**：`ledger.sqlite` 与 `mastra.sqlite` 均使用本地 SQLite WAL，同一数据卷严禁多副本并发写入（`replicas: 1`）。
4. **零敏感信息外泄**：Bot 系统提示词（`systemPrompt`）与模型供应商 API Key 仅存放于 Bot 节点本地 `/etc/cetus-bot/` 与本地环境变量中，绝不上传至 Gateway。

## 首次部署步骤

1. **准备配置目录（宿主机）**：
   ```bash
   sudo mkdir -p /etc/cetus-bot
   sudo openssl genpkey -algorithm ED25519 -out /etc/cetus-bot/node-ed25519.pem
   sudo chown -R 10001:10001 /etc/cetus-bot
   sudo chmod 600 /etc/cetus-bot/node-ed25519.pem
   ```
   将 `bots.json`（含 `nodeId`、`platformId`、`platformOrigin`、`publicEndpoint`、`bots[]`）放入 `/etc/cetus-bot/bots.json`。如启用「用户自建个人 Bot」，再增加 `personalBotTemplateId: "<模板 botId>"`；模板必须是已配置且仅含 `core`/`search` 的 Bot。，并复制 `.env.example` 为 `/etc/cetus-bot/bot.env`（`chmod 600`）填入模型 API Key。

   **可选：模型推理强度。** 在 Bot 定义里用 `modelReasoningEfforts` 声明各模型可选的强度，键必须出现在该 Bot 的 `allowedModels` 中：
   ```json
   {
     "allowedModels": ["deepseek/deepseek-chat", "openai/gpt-5"],
     "modelReasoningEfforts": { "openai/gpt-5": ["low", "medium", "high"] }
   }
   ```
   取值为 `none`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`，每个模型的列表非空且不重复；配置有误时节点拒绝启动。不写该字段的现有 `bots.json` 无需改动。个人 Bot 继承模板的配置。强度由 App 通过可选能力 `bot/v1/reasoning` 选择：旧版 App 不协商该能力，握手上下文与 `bot/model/set` 行为保持不变。强度以 `reasoning_effort` 发给 OpenAI 兼容端点，不支持该参数的上游可能忽略或拒绝，只为确认支持的模型配置。升级后首次启动会自动给 `ledger.sqlite` 的 `user_model_prefs` 增加可空列 `reasoning_effort`，无需手工迁移。

2. **确认 Gateway 信任状态**：Gateway（schema 15 起）在同一份 root 签名 keyset 中自动维护 `bot` 域 leaf 钥，无需任何 Bot keyset 初始化或发布命令。部署前确认 `GET <origin>/healthz/trust` 返回 `"status":"green"`。

3. **启动容器与反代**：
   ```bash
   BOT_CONFIG_DIR=/etc/cetus-bot BOT_ENV_FILE=/etc/cetus-bot/bot.env \
     docker compose -f deploy/bot-runtime/docker-compose.yml up -d --build
   ```
   [Caddyfile.bot.example](./Caddyfile.bot.example) 假定 Caddy 与节点同机，回源到 `127.0.0.1:8788`。节点在另一台机器时，让反代主机和节点加入同一 tailnet：节点用 `tailscale serve --bg --tcp 8788 tcp://127.0.0.1:8788` 把回环端口暴露到 tailnet，Caddy 改为 `reverse_proxy <节点 tailnet IP>:8788`，反代主机以 `--shields-up` 入网，不接受入站连接。不要再维护 SSH 反向隧道。当前生产拓扑见[本机工具链](../../docs/shared/local-toolchain.md#本机外置盘-bot-运行时容器联调验收用)。

   节点启动后会拉取 `/api/v1/trust/keys`（root 签名的统一信任文档）、校准签名时间并向 Gateway 发起 `pending` 节点注册。旧版节点保存的 Bot keyset 信任会被丢弃并重新引导。管理台的运行时版本默认取自 [Bot Runtime 包版本](../../packages/bot-runtime/package.json)，已有部署如设置了 `BOT_RUNTIME_VERSION`，仍优先上报该值。

4. **在 Gateway 管理台审核并授权**：
   - 登录 Gateway 管理台 → 「账号关系」→ 切换至「Bot 访问」或打开「设备审核」批准新注册的 Bot 节点。
   - 审核通过后，Bot 节点自动上报脱敏 Bot 目录并开始长轮询策略快照。
   - 在「Bot 访问」视图中为目标账号勾选授权（首次授予某账号 Bot 权限时界面会提示最低所需 App 版本）。
   - 如需开放个人 Bot 自建，进入目标账号详情 →「个人 Bot」→「自建资格设置」，选择已声明个人模板的在线节点与模板、设置名额并保存。节点启动时会在 `personal/sync` 中声明 `personalBotTemplateId`；未声明或模板失效的节点不会出现在可选列表。

## 公网搜索与网页读取

具有生效的 `search` 能力包的 Bot 可以读取已知的公开网页链接，并在节点有 DeepSeek API Key 时调用 DeepSeek Search API 搜索公网。个人 Bot 须继承包含 `search` 的模板。网页读取单独可用，无需搜索密钥或 Chromium。

搜索默认使用节点已有的 `DEEPSEEK_API_KEY`，向 `https://api.deepseek.com/v1/tools/search` 发送 `POST`。请求只包含搜索词、结果数量和 `need_content: false`，不转发对话正文。密钥留在 Bot 节点，不进入 Gateway。若搜索要使用另一把 Key，把纯密钥写入只允许容器 UID `10001` 读取的文件，并设置 `BOT_DEEPSEEK_SEARCH_API_KEY_FILE`。自建兼容端点用 `BOT_DEEPSEEK_SEARCH_BASE_URL`，值为包含 `/v1/tools` 的 HTTPS 基址。两项都省略且没有 `DEEPSEEK_API_KEY` 时，只提供公开 URL 读取。接口与 DSH 的 DeepSeek Search API 一致。[DSH Search API](https://github.com/deepseek-ai/deepseek-harness/blob/main/packages/web/web-deepseek-api/README.md)

读取仅使用标准端口的公网 HTTP/HTTPS GET，支持静态 HTML、纯文本和 Markdown。每次重定向都会重新验证域名和 DNS 地址。运行时拒绝私有地址、凭据参数、HTTPS 降级、节点和平台自身域名，并应用 `bots.json` 的 `browser.allowedDomains` 与 `browser.blockedDomains`，即使未启用浏览器。每次调用最多 10 秒，读取响应限定为 256 KiB，模型收到的读取结果限定为 16 KiB，含标题、最终链接、正文及截断标记。搜索和网页读取共享既有每日搜索额度。能力审计记录工具和结果状态，不写入搜索词、URL 或正文。

## 图片和文档输入

个人 Bot 继承模板的 `modelInputModalities`。对每条实际验证过的图片模型路由，使用完整模型 ID 声明 `["text", "image"]`，并将适合日常使用的已验证模型设为模板的 `defaultModel`。部署时以节点实际 API 路由的图片回合验证为准。未声明的路由按纯文字处理。示例使用 OpenAI 的模型 ID，部署时替换成节点已验证且列入 `allowedModels` 的 ID。

```json
{
  "defaultModel": "openai/gpt-4.1-mini",
  "allowedModels": ["openai/gpt-4.1-mini"],
  "modelInputModalities": { "openai/gpt-4.1-mini": ["text", "image"] }
}
```

默认读取 PNG、JPEG、静态 WebP、UTF-8 文本、Markdown、CSV、JSON，以及带文字层的 PDF。聊天回合最多接收 20 MiB 附件原始数据。单图最多 10 MiB、任一边最多 8,192 像素、总像素最多 16,777,216。单份文本或提取后的 PDF 正文最多 32 KiB，回合累计最多 64 KiB。PDF 还受 5 MiB、20 页和 4 秒提取限制。扫描 PDF、加密文件、动图与 Office 文件返回明确错误。附件内容在相关回合发给所选模型，聊天历史保留文字与附件标签。[App 使用说明](../../docs/app/usage.md#联网和附件)

托管 Bot 若配置了 `publicMcpServers`，会随回合发现只读工具。发现失败或回合结束时释放对应客户端，节点停机时等待在途发现和断开操作。

## Google 连接器

每个 Bot 节点使用自备的 Google Cloud OAuth 客户端。用户在 Cetus 内为当前 Bot 开启所需服务。凭据和 Google API 调用由这个节点负责。[Orca 的自托管方案](https://orca.dev/docs/bots/connectors#google)

1. 在 Google Cloud 项目启用所需的 Gmail API、Google Calendar API 和 Google Drive API，配置 OAuth 同意屏幕，并创建类型为 **Web application** 的 OAuth 客户端。把 `https://<Bot 公网域名>/oauth/google/callback` 加入获授权的重定向 URI。外部应用处于测试模式时须列入测试用户，该模式下包含 Workspace 范围的授权通常七天后需要重连。面向更广泛用户发布时，按 Google 当前规定完成所需的验证。[Google OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) · [令牌有效期](https://developers.google.com/identity/protocols/oauth2#expiration)
2. 按[环境模板](.env.example)填写 `BOT_GOOGLE_PUBLIC_ORIGIN`、`BOT_GOOGLE_CLIENT_ID`、`BOT_GOOGLE_CLIENT_SECRET_FILE` 和 `BOT_GOOGLE_ENCRYPTION_KEY_FILE`。Origin 使用节点的公网 HTTPS 域名。Secret 文件只含 Google 客户端密钥，加密密钥文件只含 32 字节随机数的 base64url 编码（无填充）。两个文件都应由容器 UID `10001` 读取，并限制访问。恢复节点备份时须有原加密密钥。
3. 在 Bot 域名的反代配置中加入 [Google 回调路由](./Caddyfile.bot.example)，关闭该路由的访问日志以免写入 OAuth 授权码和 `state`。重建并启动 Bot 节点。Google 可在协商了 `search` 的 Bot 上使用。四项全部省略时节点关闭 Google。
4. 在 Cetus 打开「Bot 设置与详情 → Google」，选择要连接的服务，完成 Google 同意页并返回 Cetus，然后为该 Bot 保存访问权限。可在聊天里试问「查找标题包含预算的 Drive 文件」或「我接下来有哪些日程」。[App 使用](../../docs/app/usage.md#连接应用)

## 一致性在线备份与恢复

使用 Node 24 内置 `node:sqlite` 对运行中的 `ledger.sqlite` 与 `mastra.sqlite` 生成一致性快照并执行 `PRAGMA integrity_check`：

```bash
node deploy/bot-runtime/backup-sqlite.mjs \
  --data-dir /var/lib/cetus-bot \
  --output-dir /var/backups/cetus-bot/$(date +%Y%m%d-%H%M%S)
```

恢复时**必须先停止 `bot-runtime` 容器**，再将备份目录中的 `ledger.sqlite`、`mastra.sqlite`（清理旧 `-wal`/`-shm` 残留文件）还原到数据卷后重新启动。恢复旧快照后，`bot-runtime` 会基于持久化单调时钟高水位和 Gateway 控制面重新对齐策略修订与撤销状态。
