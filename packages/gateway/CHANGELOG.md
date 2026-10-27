# Gateway 变更记录

模块 tag 使用 `gateway/v<version>`。当前 [package.json](package.json) 源码版本为 **0.0.0**；以下整理为未发布基线，不追认历史发布或 tag。

## Unreleased

### 仓库治理

- 建立独立发布/版本检查入口；Gateway 握手统一使用与包版本一致的 `GATEWAY_VERSION`。
- 按当前源码重建 lib，包含先前未同步的 relay 帧预算和背压产物；没有新增对应业务逻辑。
- 当前运维说明明确凭据正常重启复用，以及 CLI 落库与管理 HTTP 在线断链的差异。

### 当前源码能力基线

- 自托管 Node.js + SQLite 网关，公开 HTTPS/WSS 和独立本机管理监听器。
- 主机登记与 uplink、手机认证与连接、多主机 presence、中继转发、心跳及断线处理。
- 绑定授权同步、授权版本复查、设备/主机/绑定吊销、接入码核销和审计。
- admin Bearer 与 worker credential 持久化，认证与公开更新接口限速。
- 签名 APK 公开只读分发、单段 Range 下载，以及本机管理面的流式上传、哈希/清单检查、原子激活和发布账本。
- 手机控制 v2 帧透传、大小预算与背压。
- 建立模块 README、运维文档和独立变更记录。

### 历史依据

- [Gateway 初始实现](../../docs/archive/handoff/2026-10-20-p3-gateway-impl.md)。
- [公网中继诊断记录](../../docs/archive/handoff/2026-10-22-public-relay-diagnosis.md)。
- [APK 在线更新](../../docs/archive/handoff/2026-10-22-apk-online-update.md)。
- [APK 上传/管理面](../../docs/archive/handoff/2026-10-24-gateway-apk-upload.md)。
- [手机控制 v2 验证范围](../../docs/archive/handoff/2026-10-27-phone-control-v2.md)。
- [原网关设计](../../docs/archive/design/p3-selfhost-gateway.md)、[归档总变更记录](../../docs/archive/changelog.md)。

历史方案与报告保留当时的上下文，当前行为以[源码地图](../../docs/gateway/README.md)及[运维指南](../../docs/gateway/operations.md)为准。将来正式发布时再记录实际 tag、兼容范围、产物和验收结果。
