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

   节点启动后会自动拉取 `/api/v1/trust/keys`（root 签名的统一信任文档）、校准签名时间并向 Gateway 发起 `pending` 节点注册；旧版节点保存的 Bot keyset 信任会被丢弃并重新引导。

4. **在 Gateway 管理台审核并授权**：
   - 登录 Gateway 管理台 → 「账号关系」→ 切换至「Bot 访问」或打开「设备审核」批准新注册的 Bot 节点。
   - 审核通过后，Bot 节点自动上报脱敏 Bot 目录并开始长轮询策略快照。
   - 在「Bot 访问」视图中为目标账号勾选授权（首次授予某账号 Bot 权限时界面会提示最低所需 App 版本）。
   - 如需开放个人 Bot 自建，进入目标账号详情 →「个人 Bot」→「自建资格设置」，选择已声明个人模板的在线节点与模板、设置名额并保存。节点启动时会在 `personal/sync` 中声明 `personalBotTemplateId`；未声明或模板失效的节点不会出现在可选列表。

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
