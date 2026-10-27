# 2026-10-24 · Gateway APK 上传/管理面（loopback `/admin/updates*`）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 标记：✅源码确认 / ✅已运行验证 / ⏳待验证。
> 范围：给已有的「App 在线更新（APK 层，2026-10-22）」补上**发布侧**：一个只监听 loopback 的管理面，
> 把「上传 → 校验 → 原子激活」放到服务器上完成，并留下激活账本与审计。
> 协议面（端点/字段/错误码的规范描述）见 [`docs/shared/protocol.md`](../../shared/protocol.md) §15.4；本文记录**实现与证据**。

## 1. 背景与动机：为什么必须有这一层

在本次之前，发布 = 在发布机上用 `tools/release/publish.mjs` 离线签名，然后 `scp` 两个文件进网关的发布目录，
**顺序还必须对**，而且**没有任何一处校验这两个文件是否自洽**。这条流程允许的每一类错误都有一个共同特征：
**发布者无感，只有用户能看见**。

| 错误 | 发布者看到 | 用户看到 |
|---|---|---|
| 清单先传、或漏传 APK | `scp` 成功 | 所有手机 404（`not-published`），更新入口永久失效 |
| 清单的 `sha256`/`sizeBytes` 与实际 APK 不符 | `scp` 成功 | 用户**下完几十 MB 才**被丢弃（校验失败） |
| `versionCode` 没递增 | `scp` 成功 | 更新对**已经升级过**的手机不可见（显示「已是最新」） |
| 清单过期/签名不对 | `scp` 成功 | 所有手机拒绝更新；只能从用户反馈里得知 |

管理面把这四类检查搬到**字节成为「当前更新」之前**，失败即拒绝并写审计，同时记录「谁在什么时候激活了什么」。

## 2. 涉及文件

| 文件 | 职责 | 本轮 |
|---|---|---|
| `packages/gateway/src/update-admin.ts` | **唯一事实来源**：全部 `/admin/updates*` 路由、校验顺序、原子写、账本与审计 | 新增（900 行） |
| `packages/gateway/src/updates.ts` | 公开只读路由；导出被管理面复用的名字规则 `isArtifactName()` 与 `MAX_ARTIFACT_BYTES` | 复用（未改） |
| `packages/gateway/src/admin.ts` | 管理面 Bearer 鉴权（`timingSafeEqualString`）+ 把 `/admin/updates*` **委派**给 `UpdatesAdmin` | 改（委派分流） |
| `packages/gateway/src/server.ts` | 接线：loopback admin 监听、构造 `UpdatesAdmin`、`updatesDir`/`updatePublicKey` 默认值 | 改 |
| `packages/gateway/src/db.ts` | `update_releases` 账本表 + `recordUpdateRelease` / `listUpdateReleases` / `markLatestUpdateReleaseDeactivated` | 改 |
| `packages/gateway/src/types.ts` | `GatewayConfig.updatesDir` / `updatePublicKey` | 改（注释） |
| `tools/release/upload.mjs` | 客户端：本地验签 → 预检 → 上传 → 激活（**本轮由 task-4 交付**） | 新增 |
| `tools/release/publish.mjs` | 离线签名（未改）——私钥始终只在发布机 | 未改 |
| `packages/gateway/test/update-admin.test.mjs` | 管理面契约/对抗用例（由本轮的对抗测试任务交付） | 新增 |

## 3. 管理面端点

全部只在 **loopback** `http://127.0.0.1:<adminPort>`（默认 **8444**），强制 `Authorization: Bearer <adminToken>`
（`<dataDir>/admin.token`，与其它 `/admin/*` 同一套）。公网 `:8443` **不提供** `/admin/*`。
跨机发布用**人工**隧道（代码里**没有**内置 ssh 隧道实现）：

```bash
ssh -L 8444:127.0.0.1:8444 <user>@<gateway> -N
```

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/admin/updates` | 库存：`policy`（公钥指纹/是否可校验）、`live`、`artifacts[]`、`releases[]` |
| GET | `/admin/updates/artifact?name=<name>` | 单个产物的 `sizeBytes`/`mtime`/**`sha256`**（按需完整哈希） |
| POST | `/admin/updates/stage?artifact=<name>[&overwrite=1]` | body = **APK 原始字节**，流式写入后原子落盘 |
| POST | `/admin/updates/activate[?allowDowngrade=1]` | body = **清单原始字节**，校验通过后原子成为 live |
| POST | `/admin/updates/deactivate` | 撤回 live 清单（幂等） |
| POST | `/admin/updates/remove` | JSON `{"artifact":"x.apk"}`，删除**未被 live 引用**的产物 |

### 3.1 错误码（运维会碰到的）

| 码 | HTTP | 出现在 |
|---|---|---|
| `updates-disabled` | 409 | 全部（未配置 `updatesDir`） |
| `invalid-artifact-name` | 400 | stage / artifact / remove |
| `artifact-too-large` | 413 | stage（> 256 MiB） |
| `artifact-exists` | 409 | stage（同名但内容不同；需 `overwrite=1`） |
| `empty-body` | 400 | stage / activate / remove |
| `manifest-too-large` | 400 | activate（> 64 KiB） |
| `manifest-invalid` | 400 | activate（非 JSON 对象 / 未知字段 / 判别符 / 字段形状） |
| `artifact-missing` | 409 | activate（清单引用的产物不在发布目录） |
| `artifact-mismatch` | 409 | activate（`sizeBytes` 或 `sha256` 与磁盘字节不符） |
| `signature` `expired` `not-yet-valid` `not-newer` `malformed` | 409 | activate（**手机端判据原样透出**） |
| `verification-unavailable` | 409 | activate（无可用校验公钥，fail-closed） |
| `artifact-not-found` | 404 | artifact / remove |
| `artifact-live` | 409 | remove（被 live 引用，必须先 `deactivate`） |
| `invalid-arguments` / `body-too-large` | 400 | remove（非 JSON 对象 / body > 8 KiB） |
| `method-not-allowed` | 405 | 方法不匹配 |
| `not-found` | 404 | 未知的 `/admin/updates/<子路径>` |
| `internal-error` | 500 | 本地文件系统 / SQLite 故障 |

> 完整表见 `protocol.md` §15.4.5。**「客户端中途断开」不在错误码表里**：socket 已死，服务器没有可答复的
> 对象——它只清理掉 `.tmp-*`、不留半成品（见 §7）。本地 I/O 故障（例如磁盘写失败）则如实报
> `500 internal-error`，不会伪装成「你的 body 有问题」。

### 3.2 校验顺序（决定你拿到哪个码）

`activate` 刻意按 **结构(400) → 产物一致性(409) → 真实性/新鲜度/版本(409)** 排列：
先报「这不是一份合法清单」，再报「清单与字节不符」，最后才用**手机自己的校验器**报真伪。
最后一步 `verifyApkUpdate` 与 App 是**同一份代码 + 同一把 pin 公钥**，所以网关无法发明手机不认的策略。

## 4. 版本策略

- 默认要求 `versionCode` **严格大于**当前 live 的 `versionCode`——这与手机端判据等价，
  因此「网关接受了」就意味着「每台会看到它的手机都会行动」。
- `allowDowngrade=1` 放开为 `<=`，只有两种正当用途：给**落后**的手机提供上一个可用版本；或清单过期后用
  **同样的 `versionCode` 重新签发更长的窗口**（续期）。
- **这不是回滚**：Android 不允许低 `versionCode` 覆盖安装，App 也判 `not-newer`，所以对**已经装上更高版本**的
  手机**没有任何回退手段**；把 live 换成更低的清单只会让它对所有人变成空操作。
  唯一的补救是 **`deactivate` 撤回**，或发一个 `versionCode` 更高的新构建。

## 5. 信任模型（**没有改变**；这一节必须保持为真）

- 网关**不是**更新真伪的权威。真伪仍由**离线 release key + App 内编译的公钥**判定；服务器上**没有任何私钥**。
- 本节的校验是**纵深防御 / 操作安全**（把发布错误挡在用户前面），**不是信任锚**：它复用**同一份**
  `verifyApkUpdate` 与**同一把** pin 公钥，所以「网关接受」≈「手机会接受」——这也是关掉 `updatePublicKey`
  会让 activate **fail-closed** 的原因：宁可拒绝激活，也不静默放行一份没人校验过的清单。
- 被攻陷的网关仍然只能**让你收不到更新**或**反复给你同一份已签名更新**，不能伪造一份新的。
- 清单**逐字节**存储与分发，绝不重新序列化：签名覆盖精确字节，重新编码会破坏手机的校验。

## 6. `deactivate` / `remove` 语义

- **`deactivate`**：删除 `<updatesDir>/manifest`，公开路由**随即** 404 `not-published`；**幂等**
  （没有 live 时返回 `{ok:true, removed:false, previousVersionCode:null}`）。它只停止**新的**下载，
  **不会**通知已经装上坏版本的手机。
- **`remove`**：删除产物；**被 live 清单引用的产物拒绝删除**（`409 artifact-live`），必须先 `deactivate`
  ——否则等于让所有下载 404。
- 账本保存每份已激活清单的**原文**，所以撤回后仍可把原文重新 activate（对还没更新的手机有效）。

## 7. 原子性与并发

- **产物**：写入隐藏 `.tmp-<random>` → `fsync` → 原子 `rename`。公开路由的名字规则不允许前导点，
  所以半成品**永远不可能**被按名下载（临时名带点是双重保险）。
- **清单**：`writeAtomic()` 同样是「临时文件 + `fsync` + `rename`」。
- 变更路径用进程内 promise 链 `exclusive()` 串行化（网关是单进程，进程内锁就是完整锁）；
  **刻意不做跨进程锁**——唯一的另一个写者是手工替换文件的操作者，任何锁都看不见他（见 §10 已知限制）。
- 同名同 `sha256` 的重复 stage 是**幂等 no-op**（`{alreadyPresent:true}`），不是冲突：重跑一次发布脚本是正常操作。
- 被拒绝的请求会把未读 body **drain** 掉：上传方按背压写，服务端若「停止读取同时回答」会让客户端卡死。
- **客户端中途断开**：服务器**不回答**（socket 已死，没有可答复的对象），但**一定**删掉 `.tmp-*`，不留下半成品；
  其它本地 I/O 故障（磁盘满等）则抛出交给外层 → `500 internal-error`。
- **账本取代关系（supersession）**：`recordUpdateRelease()` 先**把上一行标记 `deactivatedAt`**，再插入新行
  （`deactivated_at = NULL`），所以账本里**恰好一行** `deactivatedAt === null`，它就是当前 live。
  `deactivatedAt` 的语义是「这一行从什么时候起不再 live」——被新版本取代的旧行同样会被关闭。

## 8. 审计事件

`update-staged` / `update-activated` / `update-deactivated` / `update-removed`；所有拒绝路径统一为
`update-rejected`（**`subject` 是错误码**，如 `artifact-mismatch`）。用 `GET /admin/audit`（Bearer）或
CLI `audit` 查看；审计按 30 天修剪，不记 body 内容。

## 9. 配置

| 配置 | 默认 | 说明 |
|---|---|---|
| `updatesDir` | `<dataDir>/updates` | 传 `""` **同时**关闭公开路由与管理面（管理面回 409 `updates-disabled`） |
| `updatePublicKey` | **App 里 pin 的那把** release 公钥（同一份源码常量） | 只有轮换密钥时才需要覆盖 |

⚠️ **「完全不传」与「显式不提供」是两回事**（`??` 的直觉在这里是错的）：

- **完全不传**（配置里根本没有这一项）⇒ 用 App pin 的那把 release 公钥，网关与手机不会漂移。
- 显式 **`""`**（**运维面——配置文件 / CLI——唯一能表达的写法**）⇒「本网关无法校验」⇒ activate 一律 409
  `verification-unavailable`（**fail-closed**；stage 仍可用）。
- JS 调用方的**等价**写法是 `null`：`UpdatesAdminOptions.publicKey` 与 `GatewayConfig.updatePublicKey`
  的类型都是 `string | null`，`server.ts` 已改为 `config.updatePublicKey === undefined ? DEFAULT : …`，
  所以显式的「没有密钥」**不会**被落回默认 pin 公钥。

限额：APK 256 MiB（与公开路由一致，避免「上传收下、下载拒发」）；清单 64 KiB；`remove` 的 JSON body 8 KiB。

## 10. 验证证据（✅实际运行，2026-10-24 13:40 前后）

```powershell
pnpm typecheck
# $ tsc -p tsconfig.base.json --noEmit
# exit 0（0 error）

node --test packages/gateway/test/*.test.mjs
# ℹ tests 70   ℹ pass 69   ℹ fail 0   ℹ skipped 1   ℹ cancelled 0
# exit 0
```

分文件（同一轮实测）：

| 文件 | 结果 |
|---|---|
| `gateway.test.mjs` | 4 / 4 |
| `relay-e2e.test.mjs` | 1 / 1 |
| `updates.test.mjs`（公开只读路由） | 16（pass 15 / **skip 1**） |
| `update-admin.test.mjs`（管理面） | 49 / 49 |

- 唯一的 skip 是 `a symlink pointing outside the publish directory is not served`：本机是 **Windows**，
  测试环境无法创建符号链接（`EPERM`），用例**自报跳过**——这是跳过，**不是通过**；`lstat` 不跟随软链的
  行为在源码上成立（`updates.ts:160`、`update-admin.ts:277`），但「指向外部的软链被 404」这一条在本机**未实测**。
- **Kotlin/App 侧本轮未跑**（与本次改动无关，App 未改）。
- 本轮**没有**跑真机、也没有在生产机上部署（见下）。

## 11. 未验证的缺口（⏳）

1. **生产机未部署**：管理面是新路由，需要 `pnpm --filter @dsh-mobile/gateway build` 后上传 `lib/`（`deploy/README.md` §3.1）
   才存在；本文只验证了源码与进程内测试。
2. **真机整链路未跑**：没有「经管理面发布 → 手机收到并安装」的端到端实测（上一轮的受信路径是 `scp` + 公网下载）。
3. **`ssh -L` 隧道发布未实测**：文档给的是人工步骤，没有自动化验证。
4. **并发/压力未做**：两路同名并发 stage、~90 MB 上传中途断连、超限 body 的实际拒绝行为只有单元/契约级覆盖。
5. **POSIX 符号链接用例未跑**（Windows `EPERM`，见上）。
6. **客户端 CLI（`tools/release/upload.mjs`，task-4）在本轮收尾中**：本文的发布流程一律写成 **HTTP 序列**
   （stage 原始 APK 字节 → activate 原始清单字节），CLI 只是同一套调用的封装；它的参数以 `--help` 为准，
   本文**不写死**。

## 12. 后续可做项

- **断点续传上传**：当前中断就重传整个文件（stage 对同内容幂等，不会破坏已发布产物）。
  公开下载路由**已经**支持 `Range`，缺的只是上传侧的分片/续传语义。
- **可选 Web UI**：管理面已返回结构化 JSON（`GET /admin/updates`），做一个只读看板成本很低。
- **跨进程锁**：如果将来出现第二个写入者（例如另一个进程的清理任务），需要文件锁或 SQLite 级协调。

## 13. 起手步骤

1. 本地 `pnpm --filter @dsh-mobile/gateway build`，把 `lib/` 上传到 `/opt/dsh-gateway/lib` 并重启服务。
2. 在服务器本机自检：`curl -sS -H "Authorization: Bearer $(cat /opt/dsh-gateway/data/admin.token)" http://127.0.0.1:8444/admin/updates`。
3. 在发布机开隧道（`ssh -L 8444:127.0.0.1:8444 <user>@<gw> -N`），按
   [`deploy/README.md`](../../../deploy/README.md)「App 在线更新（APK）的服务器侧」的两步 HTTP 序列
   （stage 原始 APK 字节 → activate 原始清单字节）走一遍真实发布，再在手机上走「设置 → 应用更新」验证。
