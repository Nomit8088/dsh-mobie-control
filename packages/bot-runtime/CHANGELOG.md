# Bot Runtime 变更记录

## Unreleased

- GitLab、CTeam 与 Obsidian 支持账号级连接、加密凭据和逐 Bot 开关。企业权限单独门控 CTeam。专用客户端按节点白名单和内网权限校验出站请求。
- Obsidian 支持 Git 快进同步、相对路径笔记工具、冲突副本与私有 Skill 差量同步。GitLab 和 Obsidian 写入接入确认卡片，Obsidian 可按账号配置安全目录自动写入。
- 无人值守简报可在现行授权内读取 Google Workspace、QQ 邮箱、GitLab、CTeam 与 Obsidian 数据。节点在定时触发和工具执行时复核授权。[节点部署](../../deploy/bot-runtime/README.md)
