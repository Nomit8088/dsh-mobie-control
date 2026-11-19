# DSH Mobile Gateway 部署手册

状态为当前部署参考。阶段 E 的生产准入见[独立验收](../docs/gateway/plans/unified-platform-user-permissions/phase-e-review.md)。本文档的历史章节仅保留原服务器与中继证据。

## 1. 选择运行入口

| 需求 | 入口与数据目录 |
| --- | --- |
| 保留经批准的旧 APK 快照 | 编译后的 `lib/cli.js start`，使用旧分发库和原快照目录。`status`、`audit` 和经过本机 Bearer 的查询仍可用，旧发布 POST 返回 410。旧监听只对外提供 `/health` 和 `/v1/updates/apk/*`。 |
| 管理台及阶段 E 发布 | 编译后的 `lib/cli.js platform-start`，使用独立 authority、独立见证和 `<data-dir>/release-catalog`。Web 管理通过 Tailnet HTTPS 到本机上游。App 分发使用独立只读 HTTPS 监听，保留现有 App 信任的下载地址与 SPKI。发布和撤回从 `/console/releases` 提交。 |

从仓库根用锁定的 pnpm 安装并构建 `pnpm build:gateway`，准备 Gateway `lib`、protocol `lib` 及运行依赖。推荐 Node.js 24。服务账号使用专用身份和绝对数据目录，目录设为 0700，密钥和凭据设为 0600 或等效 ACL。授权见证留在 authority 的备份恢复域之外。

[systemd](dsh-gateway.service)、[Dockerfile](Dockerfile)和 [Compose](docker-compose.yml)示例启动旧只读快照。部署新目录时，按[网关运维](../docs/gateway/operations.md#阶段-e-启用与回退)设置 `platform-start`、Web origin、发行验签公钥、Android 包签名门禁与独立 TLS 参数。核对进程管理器实际入口、服务账号、宿主挂载、权限及防火墙。Android 业务连接继续经 Tailnet 直连 Bridge。

## 2. 接管实际下载入口

1. 先备份原库、已批准快照、TLS 与见证，记录 App 实际访问的 origin、SPKI、清单与 APK 的 SHA-256、HEAD 和 Range。旧分发库的向前迁移见[数据与不兼容迁移](../docs/gateway/operations.md#数据与不兼容迁移)。
2. 清点并停止旧写进程、定时任务、发布脚本和直接文件投递。移除旧账号对新根的写权限，检查服务、容器卷和 SSH/文件复制访问。保留新根专用写者。使用旧 token 重试旧写路径，验证拒绝且两边快照的摘要没有变化。
3. 用独立端口预验准备发布的签名制品。以 Web 提交发布，记录原操作 ID，独立 HTTPS 校验签名和实际字节。执行接管后，旧快照从用户所用地址摘除，重复 SPKI、清单、APK 和 Range 检查。撤回后从同一地址核对两个新请求均为 `404`，并从原 ID 核对已生效结果。完整步骤及停机处理见[发布写者与下载接管](../docs/gateway/operations.md#发布写者与下载接管)。
4. 目标 origin、签名、字节、见证或唯一写者无法核实时停在当前检查点，保留现场。根据[回退前检查](../docs/gateway/operations.md#回退前检查)恢复已批准快照或暂停分发。目标 Android 安装与 Mac/Serve、真实宿主接入分别验收。

## 历史说明

以下 §3.1 及公网中继排查保留原环境事实和当时接口，当前分发版禁止按其中步骤配置业务接入；worker credential、uplink 数量、旧路由与旧诊断均不再是新版接口。原生产服务是否升级必须实查，本轮没有连接或修改该机器。
### 3.1 历史生产机形态（原中继版本记录）

`114.132.184.78` 上的 `dsh-gateway` 不是按上面「源码目录 + `src/cli.ts`」跑的，而是**编译产物部署**：

| 项 | 实际值 |
|---|---|
| 工作目录 | `/opt/dsh-gateway` |
| 启动命令 | `/usr/bin/node lib/cli.js start --port 8443 --data-dir /opt/dsh-gateway/data --public-ip 114.132.184.78` |
| 代码 | `/opt/dsh-gateway/lib/*.js`（**编译后的 JS**，不是 `.ts`） |
| protocol 依赖 | `/opt/dsh-gateway/protocol/lib`；`node_modules/@dsh-mobile/protocol` 是**软链**指向它 |
| 数据目录 | `/opt/dsh-gateway/data`（`gateway.sqlite` / `gateway.cert` / `gateway.key` / `admin.token` / `worker.credential`） |
| 更新发布目录 | `/opt/dsh-gateway/data/updates`（公开只读，**不要放凭据**） |

所以更新网关代码的正确姿势是：**本地 `pnpm --filter @dsh-mobile/gateway build` 后上传 `lib/`**，
而不是在服务器上跑 `src/*.ts`。

> 正常重启会**复用有效的 `admin.token` 与 `worker.credential`**；缺失或格式无效时才生成。若主动轮换凭据，调用方需重新读取并同步更新配置。
> 重启会中断现有连接；bridge 随后自动重连并重新同步。2026-10-22 原环境记录中 uplink 恢复为 2，不代表所有部署均能无中断恢复。

---

## 11. 公网中继排查（2026-10-22 实测口径）

先分清三层，不要从「手机连不上」直接改 Gateway：

| 检查 | 命令 / 入口 | 健康值 |
|---|---|---|
| Gateway 进程与端口 | `systemctl status dsh-gateway`；`ss -lntp \| grep 8443` | `active (running)`；`0.0.0.0:8443` + `127.0.0.1:8444` |
| 防火墙 | `sudo ufw status` | 含 `8443/tcp ALLOW Anywhere` |
| Gateway 在线数 | `curl -H "Authorization: Bearer $(sudo cat /opt/dsh-gateway/data/admin.token)" http://127.0.0.1:8444/admin/status` | `uplinks` ≥ 1（电脑在线）、`links` 为当前手机中继数 |
| 电脑 uplink | DSH 终端或 bridge `/admin/info` 的 `gateway` 块 | `connected:true`、`authSynced:true` |
| 公网 WSS | 手机/电脑外网执行 `wss://<IP>:8443/v1/connect` 握手 | 收到 `relay/challenge`，证书 SPKI 与 `gatewayPin` 一致 |
| 手机是否真的到达 | bridge 日志（重启后）`relay link opened` + `phone authenticated … transport=relay` | 出现即手机已到电脑；没有则停在手机/运营商/Gateway 之前 |

DSH Web 登录后可直接打开 `http://127.0.0.1:<dsh 端口>/mobile-bridge/info` 看 bridge 的 `gateway` 状态块；
未配置时会列出 `missing: gatewayUrl|gatewayPin|gatewayWorkerCredential`，不会再静默重连。

> **`/mobile-bridge/pair` 返回 404 时先查运行进程，不要重装插件。** 该路由是 10-22 的
> `web-pages.ts` 才加入的；如果 DSH 进程启动早于当前 `lib/` 的构建时间，仍会走旧的
> 「read it from the loopback admin API」逻辑。重启 `dsh web` 后路由才会出现。重启前用
> `/admin/pair?format=html&token=<admin.token>` 仍可扫码。

> 2026-10-22 实测：Gateway 自 10-20 起持续在线、公网 TCP/WSS 可达、电脑 uplink 自 10:03:58 起
> `synchronized 1 bindings`；手机 11:47:44 拿到过 Gateway session，11:48:20 断线后未再到达 bridge。
> 因此该次「切流量连不上」的故障域在手机侧，不在 Gateway。详见
> [docs/archive/handoff/2026-10-22-public-relay-diagnosis.md](../docs/archive/handoff/2026-10-22-public-relay-diagnosis.md)。
