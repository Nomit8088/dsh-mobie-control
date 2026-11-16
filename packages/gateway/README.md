# DSH Mobile Gateway

独立 Node.js + SQLite APK 分发服务，保留签名清单校验、下载、流式上传和原子激活。业务网络与认证完全由 App 内嵌 tailnet 和 bridge 本地负责；当前改造尚未部署。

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

## 当前能力

- 公开仅 GET /health 与 GET/HEAD /v1/updates/apk/*；其他 HTTP 和全部 WS upgrade 返回 404。
- loopback 管理面全部 Bearer，仅保留 status/audit/updates；CLI 仅 start/status/audit/help。
- 旧库事务删除 hosts/devices/bindings/device_sessions/join_codes 与旧中继审计，保留分发身份、精确更新清单、账本与更新审计。
- 启动只清理固定 worker credential 普通文件，保留 TLS/admin token/updates；不导入旧业务授权。
- APK 管理的流式上传、摘要、验签、递增版本、原子激活、撤回和删除保持；服务不持有发布私钥，App 独立验签。

迁移前备份一致 SQLite 与发布目录。详细接口和保留项见[运维指南](../../docs/gateway/operations.md)，本任务未执行线上迁移或重启。
## 文档与验收

- [模块文档与源码地图](../../docs/gateway/README.md)
- [开发、部署与运维](../../docs/gateway/operations.md)
- [变更记录](CHANGELOG.md)
- [共享协议](../../docs/shared/protocol.md)、[安全模型](../../docs/shared/security.md)
- [历史实现交接](../../docs/archive/handoff/2026-10-20-p3-gateway-impl.md)、[APK 管理交接](../../docs/archive/handoff/2026-10-24-gateway-apk-upload.md)

当前说明基于源码。历史自动化和部署记录应按各自日期、构建与环境理解；本模块文档更新不代表已运行生产发布或手机蜂窝网络验收。
