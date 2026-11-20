# DSH Mobile Gateway

独立 Node.js + SQLite 服务，默认运行 APK 分发模式，提供签名清单校验、下载、流式上传和原子激活。部署服务使用同机 TLS 反代和 loopback 上游，提供同源管理 Web 与平台 API。现行手机业务由 App 内嵌 Tailnet 和 bridge 本地认证负责。

当前 [package.json](package.json) 源码版本为 **0.0.0**，模块 tag 命名为 `gateway/v0.0.0`；这是源码版本与命名约定，不表示该 tag 已存在或已有正式发布。

## 环境、构建与检查

推荐 Node.js 24 和仓库锁定的 pnpm。服务使用 Node 内置 `node:sqlite`，协议依赖 `@dsh-mobile/protocol` 的编译产物。以下从仓库根目录执行：

```powershell
pnpm install
pnpm --filter @dsh-mobile/protocol build
pnpm --filter @dsh-mobile/gateway build
pnpm typecheck:gateway
pnpm test:gateway
pnpm test:protocol
```

构建生成本模块 `lib/*.js` 与 `lib/*.d.ts`。源码入口为 [src/index.ts](src/index.ts)，CLI 入口为 [src/cli.ts](src/cli.ts)。编译产物运行示例：

```powershell
node packages/gateway/lib/cli.js start --host 127.0.0.1 --port 8443 --data-dir .tmp/gateway-local
```

公网部署时按[运维文档](../../docs/gateway/operations.md)配置监听、存储、证书和进程管理。CLI 的 `start` 默认使用 `0.0.0.0:8443`；管理面默认 `127.0.0.1:8444`。更改公网端口不会自动更改管理端口。

## APK 分发模式

- 公开仅 GET /health 与 GET/HEAD /v1/updates/apk/*；其他 HTTP 和全部 WS upgrade 返回 404。
- loopback 管理面全部 Bearer，仅保留 status/audit/updates。分发 CLI 使用 `start`、`status`、`audit`。
- 旧库事务删除 hosts/devices/bindings/device_sessions/join_codes 与旧中继审计，保留分发身份、精确更新清单、账本与更新审计。
- 启动只清理固定 worker credential 普通文件，保留 TLS/admin token/updates；不导入旧业务授权。
- APK 管理的流式上传、摘要、验签、递增版本、原子激活、撤回和删除保持；服务不持有发布私钥，App 独立验签。

迁移前备份一致 SQLite 与发布目录。详细接口和保留项见[运维指南](../../docs/gateway/operations.md)。

本地与 CI 可凭独立 APK 上传密钥自动创建或复用 App 草稿并暂存已签名的文件。[配置和调用](../../docs/gateway/operations.md#用密钥上传-apk)

## 阶段 B 平台控制面

隔离开发使用 `platform-*` 命令、独立 `platform.sqlite`、loopback HTTP 上游和配置的单一公网 HTTPS origin。平台 CLI 要求显式数据目录，写命令还要求授权库恢复域之外的见证文件。命令和恢复说明见[平台运维](../../docs/gateway/operations.md#公网平台控制面)和[服务部署](../../deploy/README.md)。

中心端测试覆盖账号、登记审核、授权与签名、租约与逐登录撤销、控制账本和 ACK。真实 App 平台接入、初始模式、模式转换以及依赖授权仍受 A-04/A-05 限制。公网控制面和 Cloud 入网仍需现场验收。详见[阶段 B 契约](../../docs/gateway/plans/unified-platform-user-permissions/phase-b-contracts.md)。

## 文档与验收

- [模块文档与源码地图](../../docs/gateway/README.md)
- [开发、部署与运维](../../docs/gateway/operations.md)
- [变更记录](CHANGELOG.md)
- [共享协议](../../docs/shared/protocol.md)、[安全模型](../../docs/shared/security.md)
- [历史实现交接](../../docs/archive/handoff/2026-10-20-p3-gateway-impl.md)、[APK 管理交接](../../docs/archive/handoff/2026-10-24-gateway-apk-upload.md)

当前说明基于源码。历史自动化和部署记录应按各自日期、构建与环境理解；本模块文档更新不代表已运行生产发布或手机蜂窝网络验收。
