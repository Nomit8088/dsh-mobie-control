# Gateway 变更记录

模块 tag 使用 `gateway/v<version>`。当前 [package.json](package.json) 源码版本为 **0.0.0**；以下整理为未发布基线，不追认历史发布或 tag。

## Unreleased

### Gateway 缩减为 APK 分发服务

- 公开服务仅保留 `/health`、签名 APK 清单和 GET/HEAD/单段 Range 下载；移除手机认证、主机登记、绑定/吊销、uplink/connect 中继及所有 WebSocket upgrade，旧路径返回 404。
- 本机管理面保留现有 Bearer、updates 流式上传、签名/哈希校验、激活/停用/删除、发布账本及分发审计；health/status 改为分发状态，不再报告 relay 连接数。
- CLI 仅保留 `start`、`status`、`audit`；删除旧凭据与登记/吊销命令、relay 配置/类型/导出及 WebSocket 依赖。
- SQLite 启动迁移在事务内删除旧 hosts/devices/bindings/device_sessions/join_codes 表及身份审计/元数据，保留 Gateway ID、更新审计与 `update_releases` 的清单原始字节；失败回滚且重开幂等。
- 启动仅清理数据根目录的 `worker.credential` 和同名 `.tmp`，不递归、不跟随符号链接；复用现有 `admin.token`、TLS 证书/私钥和 updates 文件。
- 保留更新上传/激活/Range/签名回归，新增临时旧库迁移、事务回滚、凭据清理边界、TLS/admin 身份复用及旧 HTTP/WSS/CLI 拒绝测试；未执行生产迁移或部署。

### 仓库治理

- 建立独立发布/版本检查入口，保留与包版本一致的 `GATEWAY_VERSION`。
- 按当前源码重建 lib，包含先前未同步的 relay 帧预算和背压产物；没有新增对应业务逻辑。
- 当前运维说明明确凭据正常重启复用，以及 CLI 落库与管理 HTTP 在线断链的差异。

### 当前源码能力基线

- 自托管 Node.js + SQLite APK 分发服务，公开 HTTPS 和独立本机管理监听器。
- admin Bearer 与 TLS 身份持久化，公开更新接口独立限速。
- 签名 APK 公开只读分发、单段 Range 下载，以及本机管理面的流式上传、哈希/清单检查、原子激活和发布账本。
- 分发状态、发布审计及旧中继数据库的事务迁移。
- 建立模块 README、运维文档和独立变更记录。

### 历史依据

- [Gateway 初始实现](../../docs/archive/handoff/2026-10-20-p3-gateway-impl.md)。
- [公网中继诊断记录](../../docs/archive/handoff/2026-10-22-public-relay-diagnosis.md)。
- [APK 在线更新](../../docs/archive/handoff/2026-10-22-apk-online-update.md)。
- [APK 上传/管理面](../../docs/archive/handoff/2026-10-24-gateway-apk-upload.md)。
- [手机控制 v2 验证范围](../../docs/archive/handoff/2026-10-27-phone-control-v2.md)。
- [原网关设计](../../docs/archive/design/p3-selfhost-gateway.md)、[归档总变更记录](../../docs/archive/changelog.md)。

历史方案与报告保留当时的上下文，当前行为以[源码地图](../../docs/gateway/README.md)及[运维指南](../../docs/gateway/operations.md)为准。将来正式发布时再记录实际 tag、兼容范围、产物和验收结果。
