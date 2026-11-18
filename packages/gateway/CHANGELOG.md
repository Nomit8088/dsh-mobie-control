# Gateway 变更记录

模块 tag 使用 `gateway/v<version>`。当前 [package.json](package.json) 源码版本为 **0.0.0**；以下整理为未发布基线，不追认历史发布或 tag。

## Unreleased

### 阶段 C 独立复核整改（C-02/C-10）

- 模式投递携带中心已签名的完整 `host-policy` 提案快照；宿主 ACK 确认的就是该冻结提案，中心持久化后才以确认结果应答。由于同一 `${hostId}:${policyRevision}` 不能以不同字节重签，取消了原 B-01 在 ACK 时重建合并快照的做法：与在途模式操作交叉的限制性控制改以各自更高的 `policyRevision` 投递，残留窗口内中心继续按实时登录撤销/成员/手机授权表拒绝新租约。逐项证据见[阶段 C 实施证据](../../docs/gateway/plans/unified-platform-user-permissions/phase-c-evidence.md#独立复核整改c-01c-10)。
- `POST /api/v1/business-leases` 的成员与手机授权拒绝附带结构化 `reason`（`missing-member` / `missing-phone-grant`），未知宿主与缺成员返回相同原因以防枚举，其他路径与错误响应不扩张字段。

### 阶段 B Gateway 平台控制面（已通过 2026-11-18 整改复核，保留首次不通过历史）

- 修复在途模式 ACK 因后续注销或停用推进期望修订而阻塞逐主机 outbox 的问题。已确认策略仍受当前停用与撤销约束。管理控制 API 统一拒绝多余和只读的顶层字段。

- 新增独立平台 SQLite schema、读写前版本检查、事务审计与回退见证。显式 `platform-*` CLI 提供初始化、启动、首管引导、恢复、只读检查与签名 keyset 发布。见证数据库必须保留在授权数据库的恢复域之外。
- 新增本机首管和恢复、一次性激活/重置、Argon2id 口令、持久限流、受最后管理员约束的最小 Web 管理入口，以及绑定设备持钥证明的 App 登录与刷新服务端。
- 新增实例和手机登记审核、中心成员/手机授权状态、签名时间与 keyset、租约和逐登录撤销事务，以及控制账本、outbox、轮询与 ACK 对账。初始模式、模式转换及依赖授权在正式能力启用前保持阻断。签发与持久 ACK 的正向中心测试使用隔离主机夹具。
- Gateway 测试覆盖 SQLite 未来 schema 拒绝、并发首管、回退见证和提交故障、Web 权限、App 持钥及刷新轮换、中心撤销和 ACK。真实 Android/Serve 及完整宿主 authority 仍分别受 A-04/A-05 约束，C–E 未实施。[阶段 B 契约](../../docs/gateway/plans/unified-platform-user-permissions/phase-b-contracts.md)。

### Gateway 缩减为 APK 分发服务

- 公开服务仅保留 `/health`、签名 APK 清单和 GET/HEAD/单段 Range 下载；移除手机认证、主机登记、绑定/吊销、uplink/connect 中继及所有 WebSocket upgrade，旧路径返回 404。
- 本机管理面保留现有 Bearer、updates 流式上传、签名/哈希校验、激活/停用/删除、发布账本及分发审计；health/status 改为分发状态，不再报告 relay 连接数。
- 分发模式 CLI 保留 `start`、`status`、`audit`；删除旧凭据与登记/吊销命令、relay 配置/类型/导出及 WebSocket 依赖。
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
