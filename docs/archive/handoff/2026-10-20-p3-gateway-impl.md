# 2026-10-20 · P3 自托管 Gateway 核心实现与中继打通

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 状态标记：✅源码确认 / ✅已运行验证 / ⏳待验证。
> 本轮实现并跑通了 [p3-selfhost-gateway.md](../design/p3-selfhost-gateway.md) 定义的自托管 Gateway 核心架构与端到端中继通道。

## 1. 元信息

- 日期：2026-10-20（Asia/Shanghai）
- 触发：用户在评估 P2 验收现状与项目差额后指示「本轮把 P3 Gateway 做一下吧」
- 代码改动范围：
  - `packages/gateway/`（**新增包**：Node.js + SQLite 单进程网关核心）
    - `src/types.ts`
    - `src/db.ts`（基于 Node 内置 `node:sqlite` 的 WAL 单库事务存储）
    - `src/tls.ts`（自签证书生成与 SPKI 指纹固定）
    - `src/router.ts`（纯内存路由表 `hostId -> uplink`、`linkId -> (phoneWs, hostWs)`）
    - `src/routes.ts`（HTTP 入口：`/health`、`/v1/auth/challenge`、`/v1/auth/session`、`/v1/hosts`、`/v1/join`、管理面）
    - `src/uplink.ts`（电脑 bridge 端 `/v1/uplink` WebSocket 接入与 `auth/sync`）
    - `src/connect.ts`（手机 App 端 `/v1/connect` WebSocket 接入与 relay 预置握手）
    - `src/server.ts`（HTTPS + WSS 服务编排）
    - `src/cli.ts`（管理命令行：`start`、`join-code`、`revoke`、`status`）
    - `test/gateway.test.mjs`（存储 CRUD、HTTP 鉴权、接入码核销、R8-gw 网关重启恢复、R9 电脑重连免重扫）
    - `test/relay-e2e.test.mjs`（真实 ProtocolConnection 经 Gateway 中继连接 Bridge 的端到端测试）
  - `packages/mobile-protocol/`（扩充帧与上下文）：
    - `src/frames.ts`（`relay/challenge`、`relay/hello`、`relay/hello_ok`、`uplink/hello`、`auth/sync`、`link/open`、`link/frame`、`link/close`）
    - `src/sign.ts`（`gatewayAuthContext`、`relayProofContext`）
    - `src/errors.ts`（`gateway/*` 错误码）
  - `packages/dsh-mobile-bridge/`（电脑端接入）：
    - `src/gateway-uplink.ts`（**新增**：出站 pinned WSS uplink 客户端，双向虚拟通道 `VirtualRelaySocket`）
    - `src/transport.ts`（泛化支持 `TransportSocketLike` 与 `transportKind: "relay"`）
    - `src/bridge.ts`（集成 `GatewayUplinkClient`，启动自动连接并执行 `auth/sync` 快照同步）
    - `src/types.ts`（配置项支持 `gatewayUrl`、`gatewayPin`、`gatewayWorkerCredential`、`gatewayEnabled`）
  - `apps/mobile/`（移动端适配）：
    - `src/protocol/connection.ts`（支持 `transportKind: "relay"` 及 `relayParams` 预置握手，验证 gateway pin，校验主机证明）

## 2. 完成度与验收矩阵

| 验收项 | 状态 | 说明 |
|---|---|---|
| **自托管 SQLite 存储** | ✅已运行验证 | WAL 模式，单库事务；`hosts`、`devices`、`bindings`、`device_sessions`、`join_codes`、`audit` 数据表完整落地 |
| **自签证书与 SPKI Pin** | ✅已运行验证 | 首次自动生成 10 年自签证书，SAN 包含 IP 与 localhost；实时计算 SPKI SHA-256 base64url 指纹 |
| **手机短期 Session Token** | ✅已运行验证 | `/v1/auth/challenge` + `/v1/auth/session`；Ed25519 设备签名换取 token；只存 `sha256(token)` 不存明文；默认 12h，支持签名静默续期 |
| **电脑多设备在线列表** | ✅已运行验证 | `/v1/hosts` 根据 sessionToken 关联的 deviceId 查询未吊销电脑；由 uplink socket 连接状态实时计算 `online`，不落库不放大写 |
| **电脑出站 WSS Uplink** | ✅已运行验证 | Bridge 端主动向 Gateway 发起长连接；支持自签证书的 SPKI Pin 校验；`auth/sync` 自动同步本地 bindings 快照 |
| **手机到电脑的双向帧中继** | ✅已运行验证 | 手机 `/v1/connect` 收到 `relay/challenge`，发 `relay/hello`；Gateway 打开 `link/open`；Bridge 维持独立本地鉴权；后续 RPC/事件透明转发 |
| **R9 电脑重连免重扫** | ✅已运行验证 | 电脑断网或重启后重新连接 uplink，手机使用已有 sessionToken 重新拉取列表即可直连，无需重新扫码 |
| **R8-gw 网关重启恢复** | ✅已运行验证 | 网关进程重启后，SQLite 绑定与证书保持不变；电脑自动重连 uplink 并同步快照；手机已有 sessionToken 持续有效 |
| **R6-gw 吊销生效与断流** | ✅已运行验证 | 吊销 binding 后，活跃的中继链路被主动切断（关闭 WS 4001）；后续连接直接拒绝 |
| **全量自动化测试** | ✅已运行验证 | 全量 256/256 PASS（Bridge 61、Gateway 4、Mobile 191）；根与 Mobile 类型检查 0 error |

## 3. 关键设计与安全实现

1. **寻址与身份分离（三个 Pin 不混淆）**：
   - `gatewayPin`：固定 Gateway 服务的 SPKI 指纹，手机和电脑连接 Gateway 时仅校验证书是否匹配 `gatewayPin`；
   - `tlsFp`：仅在 LAN 直连时使用；relay 模式下手机与电脑两端均不拿 host 的 `tlsFp` 去比对 Gateway 证书；
   - `hostPubKey`：电脑的主机身份公钥，即使经由 Gateway 中继，手机依然会强校验电脑 bridge 发出的 `hostProof`，确保中继不可伪造主机。
2. **Bridge 虚拟通道（适配器模式）**：
   - Bridge 端定义了通用的 `TransportSocketLike` 接口；
   - 收到来自 Gateway 的 `link/open` 后，实例化 `VirtualRelaySocket`，直接挂载到现有的 `MobileConnection` 上；
   - 保证了电脑端完整的本地鉴权（challenge/hello/hello_ok）、权限检查、会话订阅、审批仲裁逻辑 100% 复用，代码零冗余。
3. **零外部二进制依赖的 Node.js 原生技术栈**：
   - 数据库选用 Node 22+ 原生内置的 `node:sqlite`（`DatabaseSync`），彻底规避了 native C++ 编译（better-sqlite3）在 Windows/Linux 跨平台上的环境痛点。

## 4. 运行与验证手册

```powershell
# 1. 运行 Gateway 单元测试与端到端中继测试
node --require ./.tmp/p2-acceptance/native-realpath.cjs --test --test-isolation=none packages/gateway/test/*.test.mjs

# 2. 全量类型检查
pnpm run typecheck
pnpm run typecheck:mobile

# 3. 运行全量 Bridge 与 Mobile 测试
node --require ./.tmp/p2-acceptance/native-realpath.cjs --test --test-isolation=none packages/dsh-mobile-bridge/test/*.test.mjs
node --require ./.tmp/p2-acceptance/native-realpath.cjs --test --test-isolation=none apps/mobile/test/*.test.mjs

# 4. 启动 Gateway 服务（本地开发/服务器部署）
node packages/gateway/src/cli.ts start --port 8443 --data-dir ./data

# 5. 生成单次接入码
node packages/gateway/src/cli.ts join-code --purpose host-enroll --data-dir ./data
```

---

## 勘误（2026-10-20 晚些时候 · 安全加固后）

> 不删上文历史。下文修正 R6-gw「重连被拒」的**操作入口**，并划清本轮仍未做的范围。

1. **吊销不是公网 admin。** 公网 `:8443` 不再服务 `/admin/*`。即时关掉存量中继（WS 4001）走**正在运行的进程**的 loopback admin：`127.0.0.1:8444` + 强制 Bearer（`<dataDir>/admin.token`）。`POST /admin/revoke-binding`（以及 revoke-device / revoke-host）才会在本进程 `router.closeLinks*`。
2. **CLI `revoke` 只写 SQLite。** 它另开 db 句柄，**不会**立刻关掉运行中 Gateway 的 socket。存量链路靠 `link/revalidate`（约 60s）或下一次握手失败收敛。「重连被拒」指库里 binding 已吊销之后的新连接，不是「任意 revoke 命令瞬间 4001」。
3. **电脑侧 `auth/sync` 带 `revokedBindings`** 时，运行中 Gateway 会吊销并关链路——这是 uplink 路径，同样不是公网 `/admin/*`。
4. **上文「全量 256/256 PASS」是当时记录，本勘误不复述、不更新该数字。** 安全加固后的行为以源码与 [deploy/README.md](../../../deploy/README.md) 为准。
5. **仍未做**：小米推送；App 经 Gateway 的真机 4G。不要把进程级 R8-gw 说成外网真机通过。
