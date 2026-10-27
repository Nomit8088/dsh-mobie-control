# DSH Mobile Gateway

自托管的 Node.js + SQLite 服务，为 Android App 与电脑 bridge 建立公网中继，保存设备/主机绑定与授权状态，并分发签名 APK 更新。会话业务由电脑 DSH 与 bridge 处理。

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

- 主机 uplink 登记、在线状态和多主机中继；手机 `/v1/connect` 与电脑 `/v1/uplink` 连接。
- 设备 Ed25519 挑战认证、短期 session、绑定与授权版本同步、吊销及连接复查。
- SQLite 保存主机、设备、绑定、session token 哈希、一次性接入码、审计和 APK 激活账本。
- Bearer 鉴权的本机管理接口：状态、审计、接入码、绑定/设备/主机吊销。
- 公开只读 APK 清单与文件下载；管理端流式上传、哈希校验、清单验签、递增版本检查、原子激活、停用与删除。
- `mobile/v1` 与手机控制 v2 帧透明转发、帧预算与背压。

Gateway 不持有 APK 发布私钥；App 仍用内置公钥独立验证更新。小米推送尚未集成，E2EE 尚未实现，不能将公网 TLS 中继视为端到端加密。

## 文档与验收

- [模块文档与源码地图](../../docs/gateway/README.md)
- [开发、部署与运维](../../docs/gateway/operations.md)
- [变更记录](CHANGELOG.md)
- [共享协议](../../docs/shared/protocol.md)、[安全模型](../../docs/shared/security.md)
- [历史实现交接](../../docs/archive/handoff/2026-10-20-p3-gateway-impl.md)、[APK 管理交接](../../docs/archive/handoff/2026-10-24-gateway-apk-upload.md)

当前说明基于源码。历史自动化和部署记录应按各自日期、构建与环境理解；本模块文档更新不代表已运行生产发布或手机蜂窝网络验收。
