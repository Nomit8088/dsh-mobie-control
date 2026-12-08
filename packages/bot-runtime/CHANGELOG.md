# Bot Runtime 变更记录

## Unreleased

- Phase 3 Bot 调度 DSH 开发主机：可选 `dshDispatch`（`direct` / `relay`）与 `dshRelay` 配置，能力位 `bot/v1/dsh-dispatch`，单 Bot 开关 `bot/dsh/connection`，模型工具 `bot_dsh_read`、`bot_dsh_dispatch`、`bot_dsh_stop`。派发与停止必须经确认卡片，卡片绑定主机、授权代次、开关修订与目标，执行前再次核实，批准只能使用一次。派发回执通过 `dshDispatches` 下发。无人值守定时任务不挂载 DSH 工具。直连模式在 TLS 握手阶段校验 SPKI pin，反向中继由宿主机脚本 `deploy/bot-runtime/dsh-tailnet-relay.mjs` 承担。[节点部署](../../deploy/bot-runtime/README.md#dsh-开发主机调度可选)

- GitLab、CTeam 与 Obsidian 支持账号级连接、加密凭据和逐 Bot 开关。企业权限单独门控 CTeam。专用客户端按节点白名单和内网权限校验出站请求。
- Obsidian 支持 Git 快进同步、相对路径笔记工具、冲突副本与私有 Skill 差量同步。GitLab 和 Obsidian 写入接入确认卡片，Obsidian 可按账号配置安全目录自动写入。
- 无人值守简报可在现行授权内读取 Google Workspace、QQ 邮箱、GitLab、CTeam 与 Obsidian 数据。节点在定时触发和工具执行时复核授权。[节点部署](../../deploy/bot-runtime/README.md)
