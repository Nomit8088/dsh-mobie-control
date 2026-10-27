# 安全模型（mobile/v1 · v1）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 状态：**草案 v1（P1 实现依据）**。本文是 [protocol.md](../../shared/protocol.md) 的安全配套：协议定义「怎么做」，
> 本文定义「信任什么、不信任什么、如何验证」。
>
> 关系与边界：
> - DSH 源码事实一律引用 [implementation-facts.md](../../shared/implementation-facts.md)（✅/⏳ 标记同该文档）；
>   协议帧与语义引用 [protocol.md](../../shared/protocol.md) 的章节。
> - 已定方向不变：**方案 C**、**Android 先行**、**无账号**、**小米推送（P3）**、
>   **多电脑切换**。**P3 Gateway 部署形态已于 2026-10-19 改为自托管 Node.js + SQLite（纯公网 IP）**，
>   Cloudflare Workers + DO 降为备选；见 [p3-selfhost-gateway.md](./p3-selfhost-gateway.md)。
> - **v1 安全结论（先说清楚）**：**不提供端到端加密（E2EE）**。P3 的 Gateway 是**可信中继**，
>   **可以读取会话内容**。任何「中转看不到内容」「已经 E2EE」的说法在 v1 都是**错误声明**。
>   v1 的「Gateway 不存内容」是**保留策略（retention policy）+ 实现约束**，不是密码学保证（§9）。

---

## 1. 结论摘要

1. **身份根在主机**：P1 配对时手机通过 QR 拿到主机身份公钥（`hostPubKey`）与 TLS 证书 SPKI 指纹（`fp`）；
   之后的绑定证书由**主机私钥签名**、握手由主机证明持有该私钥。Gateway 不是信任根，P3 也不改变这一点。
2. **设备身份不依赖账号**：手机持有 Ed25519 设备密钥，`deviceId` 由公钥派生；连接时对服务端 nonce 签名。
   丢手机/换机 = 吊销 binding（或整机）后重新配对（无账号体系下没有「找回」）。
3. **授权权威分两层**（P3）：**bridge 是本地操作授权权威**（方法白名单/role/`authEpoch`/逐请求检查）；
   **Gateway 是准入与吊销传播权威**（短期 JWT、路由、关闭存量连接、`deviceAuthEpoch` 镜像）。
   Gateway 不能给手机「多开」任何 bridge 方法；bridge 也不能无视 Gateway 已吊销的 binding。
4. **短 JWT 不能替代存量连接处理**：JWT 过期只挡住新准入；已建立连接必须被**主动关闭 + 周期性再授权**
   （`link/revalidate`）+ bridge **逐请求授权检查**（`protocol.md` §8.3）。
5. **P1 的 LAN 路径不依赖 Gateway**：LAN 安全性由「TLS pin + 主机签名 + 设备挑战签名 + `authEpoch`」闭环；
   代价是没有公网可达（P3 才补）。
6. **P3 的信任扩大**：Gateway（自托管时即用户自己的服务器/VPS 提供方）能看到明文内容；被攻陷的 Gateway 可能读、可能改帧。
   v1 用「bridge 本地校验 + 审计 + 最小化 + 自托管」降低影响，但**不消除**内容机密性风险；E2EE 留 P4（§10）。
7. **安全状态单点提交**：配对/票据/授权版本/吊销只在**单个存储事务**内一次提交（自托管为 SQLite 单库事务；
   Cloudflare 备选为 DO 事务 + D1 单调投影），KV 不参与安全判定（§6.3）。**gateway-managed 的 LAN 连接使用授权租约**，断网分区时租约到期即关闭；
   `offline-lan` 是显式降级、不承诺全局吊销时限（§7.4）。

---

## 2. 资产、角色与信任边界

### 2.1 资产

| 资产 | 说明 | 泄露/破坏后果 |
|---|---|---|
| DSH Host 的执行能力 | agent 可在电脑上执行命令（这是产品核心） | 最高危：远程代码执行等价于主机失守 |
| 会话内容 | 对话、代码、工具输出、路径、可能含密钥 | 隐私/商业机密泄露 |
| 主机身份私钥 `hostKey` | 绑定证书签名根 | 可伪造「主机认可的绑定」⇒ 必须重装/全量重配 |
| 设备身份私钥 `deviceKey` | 手机端身份根 | 可冒充该设备；配合未吊销 binding 可远程操作 |
| 绑定记录 / `authEpoch` / `deviceAuthEpoch` | 授权状态 | 被篡改 ⇒ 吊销失效/越权 |
| P3 access JWT / refresh | Gateway 准入凭据 | 被窃后在有效期内可连 Gateway（仍需设备签名，见 §8） |
| 配对码 / QR | 一次性绑定秘密 | 被截获窗口内可抢绑 |
| 推送 regId / 通知元数据 | 设备可达性与通知摘要 | 泄露通知渠道/设备标识；内容泄露风险 |
| 审计日志 | 谁在何时做了什么 | 泄露设备/行为元数据；被篡改则失去追溯 |
| bridge 内部 loopback owner 凭据 | 官方 v2 cookie / launch token（⏳ §11） | 等价于本机 DSH 全权限（仅内存，见 §9.2） |

### 2.2 角色

| 角色 | 权限 | 备注 |
|---|---|---|
| 用户（单人所有者） | 全部 | 无账号；本机桌面端保留完整控制权 |
| 用户作为**更新发布者** | loopback 管理面 `127.0.0.1:<adminPort>`（默认 8444，Bearer `admin.token`）：`stage`/`activate`/`deactivate`/`remove` | 网关侧用**与 App 同一把 pin 公钥、同一份 `verifyApkUpdate`** 做前置校验（**纵深防御/操作安全，不是信任锚**）；更新真伪仍由离线 release key + App 内编译公钥判定（§13.2、§14 第 16 条） |
| 桌面浏览器（官方 Web UI） | DSH owner 全权限 | 官方 cookie/v2 凭据；**手机永远拿不到**（§9.2） |
| bridge（Host 插件） | 本地授权权威 + 官方 API 的进程内客户端 | 在 DSH 进程内运行，可信代码 |
| 手机 App（operator） | 白名单方法：会话/交互 | role v1 只有 `operator`（`protocol.md` §5.1） |
| Gateway（P3） | 准入、路由、吊销传播、推送 | 可信中继，可读内容 |
| VPS/云服务器提供方（P3） | Gateway 运行时与存储 | 子处理者（subprocessor）；自托管模式下信任对象是服务器提供方 |
| 小米推送（P3） | 通知投递 | 只应看到最小元数据 |
| 局域网攻击者 / 恶意 Wi-Fi | 网络层 | 不信任 |
| 丢失/被盗手机持有者 | 物理接触设备 | 直到吊销生效 |

### 2.3 信任边界图

```text
                         ┌──────────────────────── 同一台电脑（可信主机）────────────────────────┐
 [手机 App] ──TLS(P1 pin)──┤  bridge（Host 插件，可信代码）                                       │
      │      └─P3: TLS+JWT─┤    ├─ 本地授权：binding/role/authEpoch/方法白名单/逐请求检查         │
      │                   │    ├─ loopback 官方 owner 客户端（短生命周期凭据，仅内存）⏳           │
      │                   │    └─ 调用 ctx.sessionController / ctx.userQuestions / $events/result │
      │                   │                     │                                                │
      │                   │              [DSH Host 进程]                                         │
      │                   │                     ▲                                                │
      │                   │        loopback owner cookie / v2（桌面浏览器另有一条，全权限）        │
      │                   └──────────────────────────────────────────────────────────────────────┘
      │
      │ P3：WSS（自签 + pin）        ┌──────────── Gateway（可信中继，可读内容）────────────┐
      └──────────────────────────────┤ DO：配对码核销/一次性票据/限流/版本镜像/socket 路由   │
                                     │ 持久库：device/host/binding/push/audit 元数据          │
                                     │ KV：仅非权威缓存（不得用于安全判定）                  │
                                     └───────────────┬───────────────────────────┬──────────┘
                                                     │ TLS + worker credential    │ HTTPS
                                                     ▼                           ▼
                                              [bridge uplink]              [小米推送]（仅元数据）
```

### 2.4 信任假设（不成立则 v1 安全结论不成立）

1. 主机操作系统与 DSH 进程本身可信；主机被攻陷 ⇒ 一切失效（不是本方案能解决的问题）。
2. 手机操作系统 + Android Keystore/安全存储提供基本隔离；**越狱/root/恶意系统 App 不在防护范围**。
3. QR 展示与扫描之间的视觉/物理通道可信（用户自己扫自己的屏幕；截图泄露见 §5.3）。
4. 用户是单人所有者；Gateway 由用户自托管（P3），服务器/VPS 提供方是受信基础设施但不是「看不到内容」的保证。
5. 系统时间大致正确（协议以服务端时间为准，客户端时间仅参考）。
6. 依赖包与构建链未被投毒（§13.4）。

---

## 3. 威胁模型

| # | 威胁 | 入口/前提 | 影响 | v1 缓解 | 残余风险 | 阶段 |
|---|---|---|---|---|---|---|
| T1 | 局域网被动嗅探 | 同一 Wi-Fi | 内容/凭据泄露 | 强制 WSS/TLS 1.2+；禁止明文；凭据不进 URL | 流量元数据（连接时间/大小）仍可见 | P1 |
| T2 | 局域网主动 MITM / 伪装主机 | 恶意 AP、ARP 欺骗 | 骗取设备签名/内容 | QR 固定 TLS SPKI + 主机 Ed25519 proof + 绑定证书；pin 失败即中止且不发送设备身份 | 首次配对前无任何信任（TOFU）；手填路径更弱（§5.3） | P1 |
| T3 | 配对码爆破/截屏/肩窥 | 60s 窗口、公网（P3） | 被抢绑 | 8 字符 40bit、一次性、60s、原子核销、常量时间、限速（每 IP 5 次/分钟）、不落日志、只本机展示 | 用户自己的屏幕截图/泄漏；P3 公网扫描 | P1/P3 |
| T4 | 手机丢失/被临时控制 | 物理接触、解锁状态 | 远程操作主机 | 设备密钥在安全存储；吊销闭环（§7）；P3 审批可要求生物识别（A9）；通知默认不含敏感内容 | 解锁状态下的短期操作；Android Keystore 软件密钥的内存提取（⏳） | P1/P3 |
| T5 | JWT/refresh 被盗 | 设备被入侵、备份泄漏 | 冒充设备连 Gateway | access TTL ≤ 15 分钟（建议 10）；refresh 轮换且**刷新也需设备签名**；Gateway 可关链+拒发；binding 可吊销 | refresh 未轮换检测（P3 待做）；同设备恶意 App | P3 |
| T6 | 重放 | 抓包、旧帧重发 | 冒充连接/重复结算 | 每次连接新 nonce（32B/30s/一次性）+ 域分隔签名；`authEpoch` 严格相等；`pendingId` 结算幂等；连接 generation | 时钟/实现 bug 导致的 nonce 复用（需测试） | P1 |
| T7 | 恶意/被攻陷 Gateway | 平台账号被盗、供应链、运营者 | **读内容、改帧、注入答复、拒绝服务** | v1 明确「可信中继」；bridge 本地方法白名单+参数校验+逐请求授权；审批不可被 Gateway 凭空变成 `allowed-once` 之外的业务值？——**不能**：v1 的答复帧无逐帧签名，Gateway 可伪造/篡改（§9.6）；审计+自托管+最小化 | 机密性与完整性在 P3 依赖对 Gateway 的信任；**必须等 P4 E2EE/签名信封** | P3 |
| T8 | 陌生人注册 worker/管理接口 | 公网 Gateway | 抢占/滥用 | 一次性 host 接入码（服务器本地生成）；admin 接口仅 loopback + admin token；限流；worker 凭据可轮换 | 用户泄露接入码 | P3 |
| T9 | 被吊销设备继续操作 | 旧证书/旧 JWT/存量 WS | 吊销无效 | 版本递增 + 主动关 WS + 逐请求检查 + Gateway 关链/拒发 token + 周期再授权（`protocol.md` §8.3/§8.5） | 见 §7.4 时间界限（最坏受 revalidate 间隔约束） | P1/P3 |
| T10 | 推送通道元数据/内容泄露 | 小米推送、通知栏 | 设备标识、任务摘要 | 通知只带 `kind/hostName/sessionTitle/pendingId` 等最小字段；不含代码/命令全文/问题详情；点开 App 拉取真实 pending | 锁屏通知的会话标题/主机名可见；provider 可见投递元数据 | P3 |
| T11 | 公司/公共网络中的其他设备 | 同网段 | 探测/尝试连接 | 监听仅特定 LAN IP；TLS；设备级鉴权；无明文；可关闭 LAN 监听（仅 relay） | 端口/IP 可被发现 | P1 |
| T12 | 主机磁盘上的凭据被读 | 同机其他用户/恶意进程 | 主机密钥/绑定泄露 | `hostKey`/TLS 私钥文件权限最小化；优先放 DSH credentials provider（⏳）；不入库、不打印 | 同机提权后无法防护 | P1 |
| T13 | 手机拿到官方 owner 凭据 | 误把 `/api` 暴露给手机 | 手机获得 DSH 全权限（terminal/settings/plugin） | **不把官方 Web API 暴露给手机**；官方接口仅 bridge 进程内 loopback；手机只有 mobile/v1 白名单 | 若实现走捷径（如复用 v1 cookie）将直接破坏模型 | P1 |
| T14 | 依赖/上游协议漂移 | DSH 升级、npm 供应链 | 行为变化/兼容失败 | 锁定 peer 范围 + 运行时 capability 探测 + 版本栅栏；lockfile；审查升级 | 上游语义变化（如 approval 机制）需回归 | 全程 |
| T15 | 用户误批/UI 欺骗 | 审批卡片信息不足 | 误放行危险命令 | 卡片展示 `toolName/reason/displayReason`；不允许把 `unavailable` 伪装成拒绝（`protocol.md` §7.7）；高风险操作生物识别（P3）；富上下文（命令全文/diff）P2 | 官方审批帧信息有限（§B2：只有 toolName/reason 等） | P1/P2 |
| T16 | 审计日志泄露/篡改 | 本地文件、Gateway 库 | 隐私、追溯失效 | 字段白名单、不记录内容/令牌、保留期、只读导出；P3 库文件权限最小化 | v1 审计无签名，非密码学不可篡改 | P1/P3 |
| T17 | 主机密钥丢失/重装 | 换机、磁盘损坏 | 所有手机需重配 | 明确「重装 = 重新配对」；不默认导出主机密钥；可选加密备份（P2+ ⏳） | 用户摩擦；错误备份反而泄露 | P1 |
| T18 | 时序/时钟攻击 | 客户端时间被改 | nonce/证书有效期绕过 | 以服务端时间为准；nonce/证书窗口独立；dev 时钟偏差有上限 | 无 | P1 |

---

## 4. 传输安全

### 4.1 P1：LAN TLS + 指纹固定

- 强制 `wss://` + TLS 1.2+（推荐 TLS 1.3）；禁用明文 `ws://` 产品路径；客户端**不提供**「忽略证书」开关。
- bridge 使用**自签证书**，手机固定 **SPKI SHA-256**（QR 的 `fp`）；不依赖 CA/主机名校验（LAN IP 会变）。
- 固定失败（pin mismatch）⇒ 立即中止连接，**不发送** `hello`/设备身份；提示「网络可能被劫持或主机已重装」。
- 证书私钥位于主机本地（P1 原型：受保护文件；⏳ 之后可考虑 OS 证书存储）；证书轮换 = 重新配对（v1 不做平滑轮换）。
- QR 里同时给 `fp`（TLS）与 `hk`（主机身份公钥）：**TLS pin 保护信道，主机签名保护身份**；缺一不可
  （只有 pin：主机私钥泄露/替换时无法发现；只有主机签名：首次握手前的信道可被中间人）。

### 4.2 P3：Gateway 传输

- 手机 ↔ Gateway：**自签证书 + SPKI pin（gateway pin）**，WSS；pin 随首次绑定二维码下发，之后的连接都必须匹配
  （轮换 Gateway 证书 = 所有手机需重新 pin，见 [p3-selfhost-gateway.md](./p3-selfhost-gateway.md) §12.3）。
- **TLS 固定按 transport 分支**：LAN 固定主机 SPKI（`fp`）；relay 的手机 TLS 对端是 Gateway，
  只校验 **Gateway 证书的 pin**，**不得**拿主机 LAN 证书指纹（绑定 `tlsFp`）去比 Gateway 证书。
  主机身份仍由 `hostPubKey` + `hostProof` + 绑定证书保证（`protocol.md` §3.3.1）。
- Gateway ↔ bridge：bridge **主动出站** WSS（不需要公网 IP/端口映射），worker 凭据鉴权；TLS + 凭据双要素。
- 手机↔bridge 的业务帧仍由 bridge 再做一次设备签名鉴权（`protocol.md` §2.7 第 5 步），Gateway 只是转发通道。
- 降级防护：客户端只接受 `relay/hello_ok` 之后由 bridge 发起的标准握手；任何「跳过 bridge challenge」的路径拒绝。

### 4.3 运行环境

- 不要把官方 DSH Web 监听器（owner cookie、全 API）暴露到 LAN/公网给手机用；它只允许 loopback 与桌面浏览器
  （`implementation-facts.md` §D2：官方 listener 可绑具体 LAN IP，但**不是本产品给手机用的路径**）。
- 主机防火墙：只对需要的网络开放 bridge 端口；P3 不需要入站端口（出站 uplink）；关闭 UPnP/端口映射。
- 开发/测试的 `ws://127.0.0.1` 仅限本机，且不得打包进产品配置默认值。

---

## 5. 设备身份、配对与凭据

### 5.1 设备密钥

- 算法：Ed25519（`protocol.md` §3.1/§3.3.4）；私钥只存在于手机安全存储；
  `deviceId = "d_" + sha256(pubKey)[0:32]`（公钥派生，换配对不变）。
- **P2 实现（Android，✅源码确认 + ✅已运行验证）**：**Android Keystore 不支持 Ed25519**（AOSP
  `KeyProperties.KeyAlgorithmEnum`/`KeyFactorySpi`/Conscrypt 均无 ED25519，任何 API level；证据见
  `docs/archive/reports/p2-spikes.md` §2.4）。因此 P2 采用自研原生 Expo Module（`DshMobileNative`）：
  - 设备 Ed25519 私钥 seed 由**原生模块**生成并持久化，用 Android Keystore 的 AES-256-GCM 密钥包装后存放在
    app-private 存储；签名在原生模块内完成，**JS 永远拿不到私钥**（只发签名上下文文本、收 base64url 签名）；
  - 签名算法用 BouncyCastle 1.78.1 的 RFC 8032 实现（与 Node/OpenSSL 逐字节一致，见
    `tools/mobile-spikes/out/hermes-ed25519-report.json`）；`expo-secure-store` 只存绑定证书/host 元数据；
  - **残余风险**：这是「Keystore 包装的软件密钥」，**不是硬件密钥/不具备 attestation**；root/恶意进程内存提取
    仍是风险，不能宣称「硬件级」。验证/验签路径可在 JS（Hermes + @noble/ed25519，已实测，见 `p2-spikes.md` §2.2），
    私钥路径始终在原生。
  - 未来若上游/ROM 提供 Ed25519 Keystore（不可依赖），只需替换 native 签名 provider，协议不变；若必须
    ECDSA P-256 才是算法迁移（需 `alg` 字段与版本协商，当前 v1 仅 Ed25519）。
- 不把设备密钥写入日志、崩溃报告、备份、剪贴板；`deviceId` 可公开，`deviceKey` 不行。

### 5.2 主机身份密钥

- `hostKey` 首次运行生成；`hostId = "h_" + sha256(hostPubKey)[0:32]`；用于签绑定证书与 `challenge` 主机证明。
- 存储：P1 原型用受保护文件（仅当前用户可读）或 DSH credentials provider（若可用，⏳）；
  **不入 git、不入日志、不打印**；桌面 UI 只展示指纹（`hostId`/公钥哈希）。
- 丢失/重置主机密钥 ⇒ 所有已配对手机必须重新配对（`protocol.md` §8.2）；不默认提供导出；
  若未来加密备份，必须用独立口令/系统密钥保护（P2+ ⏳）。

### 5.3 配对码与配对流程的安全要求

- 码熵：Crockford Base32 8 字符 = 40 bit；有效期 60s；一次性；**显式状态机
  `available → claiming(claimId,devicePubKey) → claimed(certificate)`**（`protocol.md` §3.2.3）：
  核销与发证必须在同一原子提交里记录中间态，不能「先消费、后异步发证」而没有 claiming 记录。
- 限速：每来源 IP 每分钟 ≤ 5 次失败；每次配对码只允许绑定一个 `devicePubKey`；失败统一返回
  `auth/pairing-code-invalid`（不区分错误/过期/已用，防枚举）。
- **claim 幂等窗口**：`claimed` 保留 `{codeHash, devicePubKey, certificate}` 120s；同码+同公钥重试返回同一证书；
  不同公钥 ⇒ `auth/pairing-code-used`。核销后发证失败/响应丢失时，同设备重试**接续原 claim**，
  不得只回「码已使用」。
- `claimProof`：设备对 `DSHMOBILE-PAIR-CLAIM-V1\n{code}\n{hostId}\n{deviceId}` 签名，
  证明 claimant 持有私钥（降低码泄露后的抢绑价值）。
- **手填短码的局限（必须写清）**：没有扫 QR 就没有可信的 `fp`/`hk` 渠道，
  「输入正确码」只能证明**知道配对码**，**不能证明主机身份**（可被同网段 MITM/假热点欺骗）。
  v1 处理：手填路径必须要求用户在两屏上**比对主机指纹**（桌面显示完整 `hostId`/证书指纹，
  手机输入后展示已连接主机指纹并要求确认），或仅在开发环境启用；产品默认推荐扫码。
- QR 只在本机桌面展示；提醒用户不要截图/转发；扫码由 App 内相机完成，拒绝从相册导入
  （减少来源不可控的 QR）；扫码后拒绝 `http://`、拒绝非 `dshmobile://` scheme。
- 配对是 TOFU：v1 没有第三方可验证的主机身份目录；安全依赖「用户扫的是自己屏幕上的 QR」这一物理前提。

### 5.4 绑定证书与本地存储

- 绑定证书只有公开字段 + 主机签名，**本身不是 bearer 凭据**（不含秘密）；它的价值：
  - 让手机验证「这台主机 = 配对时那把 hostKey」；
  - 记录 `bindingId/role/authEpoch/tlsFp`。
- 存储：secure-store（加密）；与设备私钥一起受保护；证书过期（默认 180 天）= 重新配对（v1）。
- **卸载/换机**：Android Keystore 密钥随卸载销毁（`implementation-facts.md` 无此事实，属平台常识/⏳验证），
  secure-store 中依赖该密钥的数据会不可读 ⇒ 首次启动做「凭据自检」，失效则引导重新配对。
  旧 binding 不会因为手机重装而自动失效：桌面端设备列表必须能吊销旧 binding（§7）。
- 建议关闭对该 App 的自动备份/多设备迁移，避免「证书能恢复、私钥不能恢复」的错位；恢复失败时走重新配对。

### 5.5 P3：JWT 与 refresh

- access JWT：≤ 15 分钟（建议 10 分钟），claim 含 `deviceId/hostId/bindingId/role/authEpoch/deviceAuthEpoch/jti`；
  只用于 **Gateway 准入与路由**，不用于 bridge 的操作授权（bridge 仍验设备签名与本地 epoch）。
- refresh：7–30 天，**轮换**；刷新请求同样要设备签名（`protocol.md` §3.2.4），降低「只偷到 refresh 文件」的价值。
- 存储：secure-store 加密；不写日志/URL/通知；失效即重新配对（无账号恢复）。
- P3 待做 ⏳：refresh 复用检测（旧 refresh 被再次使用时吊销 token family）、设备指纹/风控、异常登录告警。

### 5.6 角色与最小权限

- v1 只有 `operator`：会话列表/历史/发送/停止/订阅/pending/交互；无 terminal/settings/plugin/files。
- 方法白名单在 bridge **本地**强制执行（不依赖 Gateway）；role 变更需要 `authEpoch += 1` 并断开重连。
- 桌面端保留完整控制：随时查看已配对设备、撤销、重置主机身份（§7）。
- 未来 role（只读 viewer、受审批限制的 operator 等）属于 P3+；实现时必须同时更新 `protocol.md` §5.1 白名单与本文。

---

## 6. 授权模型与权威划分

### 6.1 bridge = 本地操作授权权威

- 每个 `req` 在执行前检查：连接已认证、binding 存在且未吊销、`authEpoch` 与连接时一致、
  方法在 role 白名单、参数通过 schema 校验。**不通过 → 不执行 + 关闭连接**（`protocol.md` §8.3）。
- bridge 不接受「由 Gateway 断言即可执行」的捷径：Gateway 的 `link/open` 上下文只是**准入声明**；
  bridge 仍独立验证设备签名与本地授权版本（`protocol.md` §2.7 第 5 步）。

### 6.2 Gateway（P3）= 准入与吊销传播权威

- 职责：签发/校验 access JWT、验设备签名与绑定状态、路由到在线 worker、维护 `deviceAuthEpoch`、
  关闭被吊销/被替换的存量连接、限流、配对码原子核销、推送路由。
- 不职责：解析/执行 mobile/v1 业务方法；决定手机能否调用某方法（那是 bridge 的白名单）；
  存储会话内容（保留策略，§9）。
- 即使 Gateway 想「放宽」，bridge 的白名单/role/epoch 仍会拒绝；即使 bridge 想「无视吊销」，
  Gateway 关闭链路+拒发 token 也会阻断新准入/存量链路。**任一单方都不能同时完成「放行 + 越权」**。
- **整机吊销权威在 Gateway 的持久库**（`deviceAuthEpoch` + 吊销记录，单事务提交）；各 Worker/链路必须应用
  `epoch >= 权威值` 才能继续转发该设备。传播失败时不能靠「互相比版本」证明拿到了最新授权；
  此时 relay 由 Gateway 拒绝，LAN 由授权租约到期关闭（`offline-lan` 显式降级、不承诺时限）。

### 6.3 存储分工（自托管 SQLite 为主；Cloudflare 为备选）

> 2026-10-19 起 P3 主方案为**自托管 Node.js + SQLite**：一次性核销、授权版本、吊销都在**单库事务**内提交，
> 不需要「投影/单调守卫」。下表保留 Cloudflare 备选方案的分工，仅作参考。
> 自托管实现见 [p3-selfhost-gateway.md](./p3-selfhost-gateway.md) §7/§9。

| 数据 | 存储 | 理由 | 禁止 |
|---|---|---|---|
| 配对码核销、一次性票据、限流计数、短时挑战、socket 路由、`authEpoch` 镜像 | **DO**（单线程、原子读改写） | 安全判定必须强一致、可原子 compare-and-delete；KV 最终一致会「一码多用」 | 不能放 KV；不能只放 D1 事务（不适合做一次性锁） |
| device / worker / binding / push regId / 吊销记录 / 审计 | **D1**（SQLite） | 持久事实、可查询、可审计 | 不能把「一次性核销」的并发锁放 D1 |
| 非权威缓存（worker 最后在线提示、静态配置快照） | **KV**（TTL） | 允许短暂陈旧、可重建 | **不得**用于配对/票据/鉴权版本/限流等安全判定 |
| 小米 AppSecret、admin/enroll token | **服务器环境变量/受限文件**（Cloudflare 备选为 Workers Secrets） | 不入库、不下发客户端 | 不写库/日志 |

- 分工原则（**Cloudflare 备选**）：**D1 = 持久事实，DO = 瞬时安全状态 + socket，KV = 允许陈旧的缓存**；
  任何权限判定必须有**唯一权威位置**，不能两处各自决定权限（`implementation-facts.md` §E）。
- **唯一持久提交点**：每个安全事实（配对 claim 状态、一次性票据、binding/device 的 `authEpoch`+吊销、
  吊销传播 outbox）只在**所属 DO 的存储事务内**一次提交；吊销与版本递增必须同事务，不允许
  「先 D1 后 DO」或「先 DO 后异步 D1」两种提交都成为权威。
  **自托管主方案**对应为：同一 SQLite 事务内完成吊销与版本递增，不存在第二权威。
- **D1 是幂等投影，不是第二权威**（Cloudflare 备选）：DO 提交后异步写 D1（管理查询/审计/恢复）；D1 写入必须带单调版本守卫
  （拒绝低于已有 `authEpoch`/`deviceAuthEpoch` 的写入）。DO 重建时只能从 D1 恢复，并且**不得**因 D1 较旧而
  回退版本；无法确认时 fail-closed。旧镜像不能恢复较低授权版本。
- 读权限决定的一方必须是权威存储（自托管为 SQLite 主库；Cloudflare 备选为 DO 或其签发的快照）；**缓存旧值不得用于放行**。
- P1 无 Gateway：所有一次性状态（配对码/限速/绑定）在 bridge 进程内存中，单进程单线程处理；
  bridge 重启丢失限速计数与未消费配对码（可接受：码本身 60s 过期；重启即全部失效更安全）。

### 6.4 授权版本与变更

- `bindingAuthEpoch`：单 binding 的授权版本（重新配对/role 变更/单 binding 吊销时 +1）。
- `deviceAuthEpoch`（P3）：整机版本（整机吊销/恢复时 +1），Gateway 权威，bridge 通过 `auth/sync` 镜像。
- 客户端必须以**服务端下发的当前版本**为准；不做「版本比较取大」的客户端策略（防止回滚漏洞）。
- 版本不匹配 = 授权状态已变：手机不得带旧版本反复重连（`protocol.md` §3.6/§8.6）。

---

## 7. 吊销闭环

> 本节与 `protocol.md` §8 一一对应；这里从「权威、传播、可验证、时间界限」角度补充。

### 7.1 范围

| 操作 | 权威 | 传播 | P1 | P3 |
|---|---|---|---|---|
| 单 binding 吊销（一台手机 ↔ 一台电脑） | bridge（本地 binding 记录） | bridge 内立即；P3 通知 Gateway 关链/拒 token | ✅ | ✅ |
| 整机吊销（丢手机，本 host 范围） | bridge（本 host 全部 binding） | 同上 | ✅ | ✅ |
| 整机吊销（丢手机，所有电脑） | Gateway（`deviceAuthEpoch`） | Gateway 关 socket；各 bridge `auth/sync` 镜像后本地拒绝 | — | ✅ |
| 主机身份重置 | bridge（admin/桌面端） | 旧证书签名失效；P3 通知 Gateway 该 host 全部 binding 失效 | ✅ | ✅ |
| 取消吊销/恢复 | 不允许「恢复旧证书」；只能重新配对 | 版本再 +1 | ✅ | ✅ |

### 7.2 传播步骤（吊销一次完整动作）

1. 权威侧写入吊销事实：`revokedAt` + 版本 +1（P3 在 Gateway 持久库的单事务内）。
2. 关闭该 binding/device 的**全部存量 WS/link**（bridge 本地；Gateway 侧按 binding 索引关闭 relay link）。
3. 通知手机（`binding/revoked` 帧 + `bye{4001}`）并清理 pending。
4. 之后的每次操作：bridge 逐请求检查拒绝；P3 Gateway 拒绝新 JWT/refresh。
5. P3 bridge uplink 重连时**先 `auth/sync`**，成功后才接受 relayed 操作（失败按 §7.4 fail-closed）。
6. 审计：记录吊销操作者、时间、binding、原因、传播结果（成功/失败/待同步）。

### 7.3 「吊销成功」的可验证条件（验收标准）

一条吊销只有在下面全部可观察成立时才算成功（与 `protocol.md` §8.5 一致）：

1. binding/device 记录出现 `revokedAt`，相应 `authEpoch`/`deviceAuthEpoch` 已递增（桌面端/管理接口可见）。
2. 旧证书/旧版本重新连接被拒（`auth/binding-revoked` 或 `auth/epoch-mismatch`）。
3. 存量连接被主动关闭（客户端收到 `bye{4001}` 或 relay link 关闭）；关闭后该连接**不再执行任何新 `req`**
   （吊销前已进入执行阶段的单个操作可能完成，v1 不承诺回滚——见 §7.4）。
4. 吊销后即使连接尚未断，任何 `req` 都不被执行（bridge 逐请求检查）。
5. 该设备的 pending 全部撤销（`interaction/closed{reason:"revoked"}`），再答复返回 `interaction/revoked`。
6. P3：Gateway 拒绝为该设备续发 access/refresh。
7. P3 整机：所有 host 上该设备均失效（`deviceAuthEpoch` 一致）。
8. 手机侧清除绑定证书与 token，停止自动重连（客户端行为，可测）。

### 7.4 生效时间界限与失败策略

| 层 | 界限 |
|---|---|
| P1 LAN 单 binding / 本 host 整机 | 版本提交 + 主动关闭 socket 后：**当前连接立即失效**；逐请求检查兜底；最坏 1 网络 RTT（close 在途） |
| P3 relay | 上限 = min(JWT 剩余 TTL, `revalidateIntervalMs` + 宽限)。建议 `revalidateIntervalMs = 60s`、宽限 10s；**不允许**把 JWT 最长 15 分钟当作吊销时间 |
| P3 gateway-managed 的 LAN 连接（整机吊销） | 上限 = 当前**授权租约**剩余时间 + 一次续租尝试（默认租约 10 分钟、60s 续租）；租约到期不可续 ⇒ 关闭 LAN 连接。见下方分区反例 |
| P3 `offline-lan` 显式降级模式 | **不承诺**固定时间界限：全局吊销只能在 host 下次 `auth/sync` 后生效；UI/文档必须显示「待同步」，不得宣称已吊销 |
| P3 host 离线时吊销 | Gateway 立即生效（版本 + 拒 token/关链路）；host 上线 `auth/sync` 后本地生效；host 持续离线则 LAN 受租约约束 |
| `auth/sync` 失败 | relay：bridge **fail-closed**，拒绝新的 relayed link、关闭现存 relayed 连接（`bye{4010}`）；LAN：gateway-managed 模式服务到 `authLeaseExpiresAt` 后关闭并拒绝新 `req`；`offline-lan` 显式降级模式除外（不承诺全局吊销时效） |
| 手机离线 | 无连接可关；下次连接被拒；本地凭据由用户手动清除（App 提供「移除设备」入口） |
| 被吊销设备无视关闭继续发帧 | bridge 逐请求检查拒绝并关闭；P3 Gateway 已移除路由 |
| bridge 重启 | 从持久记录恢复版本与吊销；未持久化的临时会话状态丢弃（不因重启放宽） |

**分区反例（必须处理）**：手机与电脑保持 LAN、电脑断公网，此时从 Gateway 整机吊销。
本地 bridge 收不到新版本，若 LAN 永久放行，吊销就不生效。v1 的默认策略是 **gateway-managed 的 LAN
授权租约**：租约内可继续 LAN，租约到期即关闭并要求 `auth/sync`；这样「全局吊销」最坏在一个租约
（不是无限期）内生效。代价是长时间断网的局域网会中断——这是**显式取舍**。若用户选择 `offline-lan`
降级模式，则保留离线局域网可用性，但必须显示「待同步」，且不承诺任何全局吊销时限。Registry/WorkerDO
的本地旧镜像不能通过互相比版本证明「拿到最新授权」；只能以 Gateway 权威版本/租约为准。

### 7.5 关键结论：短 JWT 不能替代存量连接处理

- access JWT 的有效期只约束**新的准入**；它不会让已经建立的 WS 自动失效。
- 因此 P3 必须同时具备：**吊销即关链** + **bridge 逐请求检查** + **周期性再授权（`link/revalidate`）**
  + **refresh 失效/轮换**。任何一项缺失，都会出现「已吊销但还能用」的窗口，社区方案已踩过
  （`implementation-facts.md` §G 五：旧文档只写「删 binding + 拒发 token」不足以闭环）。

---

## 8. 重放、连接生成与幂等防护

| 机制 | 规则 | 位置 |
|---|---|---|
| 挑战 nonce | 32B CSPRNG；每连接新生成；服务端一次性保存；30s 过期；只接受本连接使用 | `protocol.md` §3.3 |
| 签名域分隔 | 每类签名有独立前缀与字段顺序（`DSHMOBILE-*`），防跨场景签名复用 | `protocol.md` §3.3.4 |
| `authEpoch` 严格相等 | 防止旧证书在新授权状态下复用；不采用「大于即通过」 | `protocol.md` §3.4 |
| connection generation | 新连接 = 新 generation；旧订阅/临时流全部失效；supersede 旧连接 | `protocol.md` §2.3/§2.6 |
| 配对码 | 一次性 + 60s + atomic + 限速 + 幂等窗口（同公钥） | §5.3 |
| `requestId` | 客户端生成并复用；bridge/DSH `hasPromptRequest` 去重（§A4）；**同一 requestId 永远不重复产生消息** | `protocol.md` §4.4 |
| `pendingId` | 稳定持久身份；已结算登记表做幂等；重复答复不二次执行；异值 → conflict | `protocol.md` §7.3/§7.5 |
| P3 relay nonce | Gateway 自己的 `relay/challenge` nonce + 设备签名 + JWT 双要素；防 JWT 被窃后单纯重放 | `protocol.md` §2.7 |
| JWT | 短 TTL + `jti`；refresh 轮换；刷新需签名；P3 待做复用检测 ⏳ | §5.5 |
| 帧重放 | 已结算的审批/提问答复重放只得到幂等成功/冲突，不会二次执行 | `protocol.md` §7.3 |

- **禁止**：把 token/配对码/设备公钥以外的东西放 URL query（日志/Referer 泄露）；用 URL 传 `deviceToken`
  正是旧方案被否掉的原因之一（`implementation-facts.md` §H4）。
- 时钟：服务端时间权威；nonce/证书窗口用服务端时间判断；客户端时间只用于 UI。

---

## 9. Gateway 信任模型与隐私

### 9.1 明确声明（对外口径）

- **v1 不提供 E2EE。** P3 的 Gateway 是**可信中继**，能看到经它转发的**明文帧**（会话内容、工具输出、
  审批/提问摘要等）。不得在文档/商店描述/UI 中声称「端到端加密」「中转不可读」。
- **「Gateway 不存内容」是保留策略**：指实现上不持久化内容、日志脱敏、尽量短的内存生命周期；
  它不是密码学性质，不能对抗「被攻陷的 Gateway / 有权限的运营者 / 被要求配合的基础设施」。
- 只有 P4 的 E2EE（§10）才可能把「不存内容」升级为「**无法**读取内容」的**可验证**性质；
  并且需要先解决身份认证前提（QR 含 Worker/主机公钥指纹 + 认证握手 + 密钥确认）。

### 9.2 Gateway 能看到什么（P3）

| 可见 | 说明 | 处理 |
|---|---|---|
| 帧 payload | 会话/事件/assistant 增量/审批 reason/问题文本等明文 | 不落盘、不入日志、尽量短驻留内存 |
| 路由元数据 | deviceId、hostId、bindingId、linkId、IP、连接时间/大小 | 最小化保留（运维指标聚合） |
| JWT/refresh | 自己签发的 token | 只存哈希/记录，不记录明文 refresh |
| pending/答复 | 转发过程中的帧内容 | 不持久化 |
| 推送请求 | 标题/`pendingId` 等最小元数据 | 不含会话内容（§9.5） |

- P1 LAN 路径**不经过 Gateway**：内容只在手机与主机之间（TLS 内），不产生云端可见性。
- 桌面浏览器/其它 owner 客户端的官方凭据**不经 Gateway**。

### 9.3 数据最小化与保留策略（实现约束）

- Gateway 不落盘会话帧；持久库只存 device/host/binding/push/audit 元数据；socket 路由只在内存。
- 日志字段白名单：`deviceId/hostId/bindingId/method/resultCode/duration/bytes/auth 事件/限流命中`；
  **禁止**记录帧 payload、审批 reason 正文、问题文本、命令全文、token、配对码。
- 保留期：审计建议 30 天（可配置）；一次性状态 TTL；内存缓冲有上限；崩溃转储不含内容。
- 删除/清理：吊销设备后清理其 push regId 与路由；Cron 清理过期配对/离线 presence（`implementation-facts.md` §E）。

### 9.4 托管方作为子处理者（P3）

- **主方案（自托管）**：Gateway 跑在用户自己的服务器/VPS 上；信任对象是**服务器提供方**，不是 Cloudflare。
  TLS 在 Gateway 进程终止，内容在 Gateway 可见（与「可信中继」一致）。
- 缓解：服务器 SSH 仅密钥登录、防火墙最小放行、数据库与证书文件权限最小化、日志不含内容、
  及时打补丁；管理面只监听 loopback（[p3-selfhost-gateway.md](./p3-selfhost-gateway.md) §11）。
- **备选（Cloudflare Workers/DO/D1）**：Cloudflare 运行 Worker/DO/D1；TLS 边缘终止；内容在边缘可见。
  缓解为账号强 2FA、最小权限 API Token、Secrets 管理密钥、关闭不必要日志；细节标 ⏳。
- 两者都不改变「v1 无 E2EE」的性质，只是把信任对象换成自己/VPS 提供方或 Cloudflare。

### 9.5 小米推送（P3）

- 通知只作为「去 App 处理」的提醒：payload 仅含 `kind`（approval/question/turn-end）、`hostName`、
  `sessionTitle`（可选、可由用户关闭）、`pendingId`；**不含**命令/代码/问题正文/密钥。
- regId 存 device 记录；按 device→binding 路由；离线段设 TTL；去重/冷却避免轰炸。
- 用户可关闭通知或按类型过滤；锁屏可见性与系统设置由用户决定，文档需提示。
- 通知点开 = 打开 App → 先 `pending/list` 再定位（`protocol.md` §7.6）；
  **不在通知 action 里直接执行审批 RPC**（后台可靠性差，且扩大攻击面；该项已降级 P3/延迟）。

### 9.6 Gateway 被攻陷时会发生什么（诚实评估）

- **机密性**：v1 无 E2EE ⇒ 内容可被读取（P3）。这是已知、接受的风险，必须在产品文案中如实说明。
- **完整性**：v1 的 mobile/v1 帧没有逐帧设备签名/密封，Gateway 理论上可篡改/注入转发帧
  （例如伪造一条 `approval/respond`，或改写 `question/respond`）。bridge 的本地白名单与参数校验只能防
  「越权方法」，防不住「在允许方法内伪造业务值」。
  ⇒ 因此 P3 的 Gateway 必须是**你信任的组件**；E2EE/签名信封（P4）是把完整性也变成可验证性质的路径。
- **可用性**：Gateway 可拒绝服务；此处属一般云依赖风险。
- 缓解（v1）：自托管、最小化数据、审计、快速吊销能力、把 Gateway 代码维持在最小面（转发+鉴权+推送）。

---

## 10. E2EE 未来方案与可信身份前提（P4）

### 10.1 为什么 v1 不能声称 E2EE

E2EE 要求「中继无法解密内容」，前提是双方能**认证**对方身份并协商只有双方知道的密钥。
旧设计（`implementation-facts.md` §G 七）只写「配对交换公钥 + Gateway 只见密文」，缺少：
- 手机如何确认拿到的是**真主机**的公钥（否则 Gateway 可替换公钥做中间人）；
- 主机如何确认手机公钥（配对码只能证明「知道码」）；
- 握手是否认证、是否有密钥确认、是否能抗降级。
因此 v1 把 Gateway 定义为可信中继；E2EE 留到 P4，并先补身份前提。

### 10.2 未来 E2EE 的可信身份前提

1. **QR 必须是身份渠道**：扫码内容除现有 `fp`（TLS）与 `hk`（主机签名公钥）外，增加
   **Worker/主机加密公钥指纹**（如 `ek`，X25519；与签名密钥分离）；手机在配对时固定该指纹。
2. **认证握手**：双方在 TLS 内再交换 ephemeral 密钥（X25519），并对包含
   「双方身份公钥 + ephemeral 公钥 + 角色 + 协议版本 + nonce」的 transcript 做身份签名
   （手机设备签名 + 主机签名）；用 HKDF 派生会话密钥；加 **key confirmation**（finished MAC）
   确认双方密钥一致；拒绝降级（未协商 E2EE 版本则不允许发送内容）。
3. **密钥确认与显示**：可在两端显示短认证码（SAS）供人工比对（高安全场景）；至少要有
   「主机密钥变化」告警（TOFU 连续性）。
4. **多设备**：主机需为每个已绑定设备分别加密（每设备 X25519 公钥加密内容密钥/会话密钥），
   或使用主机生成的组密钥 + 逐设备封装；吊销设备后停止为其封装（前向安全靠 ephemeral 密钥）。
5. **签名信封（可选但推荐）**：即使不做内容加密，也可先对关键业务帧（审批答复、提问答复）
   加设备签名，使 Gateway 无法伪造业务值——这可以独立于 E2EE 先做，是 P3/P4 之间的加固点（⏳）。

### 10.3 手填短码的边界（重要）

- 手填 `地址+短码` 只能证明**知道配对码**，**不能证明主机身份**：同网段攻击者可提供假主机/假热点，
  用户输入码后把设备公钥交给攻击者，或在握手时做中间人。
- 因此：
  - 扫码是唯一带身份信息的配对路径（QR 带 `hk`/`ek`/`fp`，且是带外渠道）；
  - 手填路径必须要求用户**比对主机指纹**（桌面显示、手机确认），否则不得作为产品路径；
  - 未来 E2EE 若沿用无身份的手填路径，等于把「端到端加密」建在未认证的公钥上——**没有意义**。

### 10.4 E2EE 不解决的问题

端点被攻陷（手机/主机）、用户误操作/误批、元数据（谁在何时连了哪台电脑）、推送内容、
Gateway 的可用性/拒绝服务、审计与合规要求。产品文案不能把 E2EE 当成「绝对安全」。

---

## 11. Android 客户端安全

- **凭据存储**：`deviceKey`、绑定证书、P3 token/refresh 全部走 secure-store（加密）；不写入
  AsyncStorage/日志/崩溃报告；不导出到剪贴板；不放进 WebView。
- **签名**：P2 已实现原生模块内签名（私钥不出原生安全存储；§5.1 更新）；Android Keystore 不支持 Ed25519，
  故为「Keystore AES-GCM 包装的软件 Ed25519」——**不得宣传「硬件密钥/StrongBox」**；P3 再评估平台/ROM 扩展。
- **截图/最近任务**：会议/审批界面默认不建议全局防截屏（体验差），但配对二维码、凭据详情页可禁止截屏；
  最近任务快照可遮罩敏感页面（P2）。
- **通知**：默认不含敏感内容；锁屏可见性由用户选择；通知 deep link 只带 `pendingId/sessionId`，
  打开后必须重新校验归属（属于当前 binding/host），不得根据通知参数执行任意方法。
- **生物识别**：P3 可对「允许一次」等高风险操作要求 BiometricPrompt（A9）；失败/取消不回落成拒绝语义。
- **网络**：使用系统/原生网络栈并固定 bridge 证书（P1）；禁止在 App 内提供「信任所有证书」调试开关
  （开发构建单独隔离）；证书 pin 失败不重试降级。
- **WebView**：不使用 WebView 承载主界面或凭据；如未来用于文档预览，必须禁用 JS bridge/文件访问最小化。
- **QR 扫码**：仅 App 内相机；校验 scheme 与字段完整；拒绝 `http://`、拒绝未知字段过多/超长的 QR；
  扫码后展示主机名与指纹确认再配对。
- **Root/越狱**：检测仅作风险评估信号，不作为唯一门槛；root 设备上的软件密钥提取属残余风险。
- **自动更新**：Android App 签名/Play App Signing 或自有签名校验；EAS 更新（如用）需保住签名与回滚策略。
- **后台**：前台服务/常驻通知（如 P3 做实时模式）必须透明告知；不把后台长连接当作可靠推送替代。

---

## 12. 审计日志

### 12.1 记录范围（白名单）

| 类别 | 字段（示例） | 说明 |
|---|---|---|
| 认证 | 时间、`deviceId`、`bindingId`、结果（成功/失败码）、来源 IP（LAN/P3）、`hostBootId/generation` | 失败也记录（用于发现爆破） |
| 配对 | 时间、结果、`deviceId`、码哈希前缀、限速命中 | **不记录完整码** |
| 授权变更 | 吊销/重配/role 变更、操作者（桌面/管理）、旧/新 `authEpoch` | 变更前后版本 |
| 方法调用 | 时间、`deviceId`、method、`sessionId`（可选）、结果码、耗时、请求字节数（不记录 args 内容） | 用于溯源 |
| 交互 | `pendingId`、kind、结果（settled/cancelled/...）、结算来源（deviceId/external）、是否重复答复 | 不记录 reason/questions 正文 |
| 推送 | regId 哈希/ID、结果、去重命中 | 不记录通知内容外的东西 |
| 安全事件 | TLS pin 失败（若可见）、auth/rate-limit 命中、`auth/sync` 失败、relay link 拒绝 | P3 加告警 |

### 12.2 不记录（硬性）

- 会话内容、工具输出、审批 `reason`/问题正文、命令全文、代码片段；
- `deviceKey/hostKey`、access/refresh token、配对码、QR 完整载荷；
- 官方 owner cookie/launch token（bridge loopback 客户端凭据只存内存，不写日志）。

### 12.3 三类 ID 不得混用（依据 `implementation-facts.md` §B4）

- DSH 审批审计 ID（`ApprovalRequestId`，出现在 `approval/asked`）与 Gateway 的 `eventId`/`clientId`
  **没有映射**；bridge 自己还有 `pendingId`。三者不是同一个东西。
- 审计记录与应用日志必须写清用的是哪个 ID；**不得**用审计 ID 去恢复 `$events/result` 的答复句柄，
  也不得把 `eventId` 当跨重连的稳定身份。

### 12.4 保留、访问与完整性

- P1：本地文件（bridge 日志/审计），保留默认 30 天（可配置），桌面端可查看/导出；文件权限最小化。
- P3：Gateway 审计表（元数据）+ 保留 30 天（可配置）；管理接口需 admin 凭据且只监听 loopback；导出脱敏。
- v1 审计**不是**密码学不可篡改日志（无签名/链）；若未来需要，可做 append-only + 定期哈希锚定（P4 ⏳）。
- 隐私政策/商店说明中写清记录范围与保留期。

---

## 13. 部署与运维安全

### 13.1 P1（LAN）

- bridge 只监听指定 LAN 接口；不开放 UPnP/端口映射；不把官方 3080 暴露给手机；
- 主机防火墙限制来源网段（可选）；
- `hostKey`/TLS 私钥文件权限仅当前用户；备份策略明确（不默认备份，丢 key = 重配）；
- 日志不落敏感内容（§12）。

### 13.2 P3（Gateway）

- **host 接入码**：一次性、限时、服务器本地生成；防止陌生人把电脑接入你的 Gateway。
- **admin token**：独立于 worker/device 凭据；仅管理接口；最小权限；可轮换。
- **更新发布面（`/admin/updates*`）**：与其它 `/admin/*` 一样**只监听 loopback**（`127.0.0.1:8444` + 强制
  Bearer），公网 `:8443` 不提供；跨机发布靠人工 `ssh -L` 隧道（**没有**内置隧道实现）。
  发布目录（`<dataDir>/updates`）是**公开只读**的 —— 里面绝不能放 `admin.token`/`worker.credential`/私钥。
  该面的校验是**纵深防御**，不是信任锚（§14 第 16 条）；服务器上**没有任何清单私钥**。
- **服务端密钥**：小米 AppSecret、admin/enroll token 等；只放服务器环境变量/受限文件，不入库、不进日志、不下发客户端。
- **限流**：配对 claim、relay/hello、token refresh、连接数、消息速率分别限流；异常告警。
- **服务器**：SSH 仅密钥登录并禁用密码、强 2FA（如有）、最小端口放行、系统与依赖及时更新；
  磁盘/内存/出流量监控（[p3-selfhost-gateway.md](./p3-selfhost-gateway.md) §12.4）。
- **Gateway 库备份**：只含元数据；恢复流程演练；吊销记录不可因恢复而回退（恢复后校验版本）。
- **事故响应**：发现 Gateway 被攻陷 ⇒ 轮换 Gateway 签名密钥/worker 凭据、吊销全部 device token、
  通知用户重新配对；LAN 路径可继续用（不依赖 Gateway）。

### 13.3 主机侧（bridge/Worker）

- 插件安装/更新走可信来源；npm 2FA、lockfile、版本固定；
- bridge 进程崩溃/重启后不得放宽授权；
- **桌面端 UI 已落地（P2）**：由 bridge 自己的 loopback 管理页提供
  `http://127.0.0.1:<adminPort>/admin/bindings?format=html&token=…`——设备列表（设备名/截断 deviceId/平台/
  角色/配对时间/证书到期/authEpoch/状态）、解绑单条 binding、「吊销此设备」（device 级）与二次确认
  （勾选 + 输入设备名）。**没有**「最后活跃时间 / IP 区域」（bridge 不采集，页面如实标注而不是编造），
  **没有**「主机身份重置」入口（需停机删 `bridge-state.json`，属 P3 待办）。
  另有一个 DSH Web 内的插件配置页（侧边栏「插件」→ `@dsh-mobile/bridge`），只编辑端口等配置，不做吊销。

### 13.4 供应链与版本

- `@deepseek-ai/dsh-*` 用 peer 范围 + 启动时 capability/版本探测（`implementation-facts.md` §H8）；
- 上游协议/机制变化（审批、follow、assistant）必须回归安全相关用例（§15）；
- 发布 APK 校验签名；构建环境隔离；依赖审查。

---

## 14. 已知限制与残余风险（v1）

1. **无 E2EE**：P3 Gateway 可读内容；「不存内容」是策略而非密码学保证（§9）。
2. **P3 完整性依赖可信中继**：v1 帧无逐帧密封/签名，被攻陷的 Gateway 可在允许方法内伪造业务值（§9.6）。
3. **LAN TLS/指纹固定、配对码流程均为 P1 原型待验证项** ⏳（`protocol.md` §11）；未验证前不能对外宣称安全闭环。
4. **P1 设备私钥可能是软件密钥**（secure-store 加密存储、内存签名）⏳；不是硬件级保护。
5. **无账号、无恢复**：换机/重装/丢主机密钥 = 重新配对；没有「找回」流程（已定方向）。
6. **旧 binding 不会自动消失**：重装后新 deviceId 产生新绑定，旧绑定必须由用户/桌面端吊销。
7. **推送覆盖与元数据**：小米推送只覆盖小米系设备；通知/推送服务可见少量元数据（§9.5）。
8. **审批信息有限**：官方 approval 帧只有 toolName/reason 等（§B2）；富上下文（命令全文/diff）是 P2+，
   目前用户可能信息不足（§T15）。
9. **端点安全**：手机或主机被攻陷时，本方案不提供保护；root/越狱设备风险更高。
10. **主机被攻陷 = 全失守**：DSH 本身可执行代码，这是产品前提而非缺陷。
11. **审计非密码学不可篡改**：v1 只是日志与元数据记录（§12.4）。
12. **P3 细节待验证**：Gateway 事务原子性、session token 续期、吊销时间界限、自签 pin 在公网的成功率
    均需 P3 原型实测 ⏳。
13. **P1 限速/一次性状态在内存**：bridge 重启会丢失限速计数与未消费码（安全性更好，但会丢失幂等窗口内的证书重试）。
14. **手填配对路径**：无身份保证，必须靠人工指纹比对或仅开发使用（§10.3）。
15. **错误文案**：协议错误 `message` 不直接展示给用户，需本地化（`protocol.md` §4.2），避免钓鱼式误导文案。
16. **在线更新发布面只保护「经管理面的写入」**：`/admin/updates*` 只在 loopback（Bearer `admin.token`），
    但发布目录（`<dataDir>/updates`）**仍然公开可读**（按精确名字下载）：已 stage 但未 activate 的 APK 也能被
    猜到名字的人下载 —— 与 `scp` 时代相同；它不会被任何手机安装（没有签名清单指向它）。`activate` 的校验
    **只覆盖经本 API 的路径**：用 `scp` 或手工替换文件依旧**绕过全部校验**（磁盘始终是事实来源，账本只是记录）。
17. **同机同用户进程可读 `<dataDir>/admin.token`**（措辞同 §17.2）：这条防线只挡「本机其他用户 / 浏览器里的
    恶意页面」，挡不住已在本用户下运行的进程；对管理面而言即等价于「可以发布或撤回更新」。但服务器上
    **没有任何清单私钥**，所以最多是让用户**收不到更新**或**重放同一份已签名更新**，不能伪造
    （`protocol.md` §15.1/§15.4.6）。

---

## 15. 安全验收清单（可测试）

> 列出的项必须在 P1/P3 原型中逐条验证；未通过不得把对应能力标为「已实现」。

| # | 验收项 | P1 | P3 |
|---|---|---|---|
| 1 | 明文 `ws://` 被客户端拒绝；TLS pin 错误时中止且不发送设备身份 | ✅（tls-lab 23/23：pin 错误零 WS upgrade；bridge-probe pinned WSS） | ☐ |
| 2 | 伪造 `challenge.hostProof`/错误 `hostId` 被手机拒绝 | ◐（probe 用配对 hostPubKey 验真实 hostProof；伪造场景未单独注入，⏳） | ☐ |
| 3 | 错误设备签名/nonce 重放/过期 nonce 被 bridge 拒绝 | ✅（unit：forged proof / nonce mismatch / expired challenge / epoch / revoked） | ☐ |
| 4 | 配对码：过期、重复使用、并发 claim、错误码限速、claim 响应丢失后同公钥幂等重试；`available→claiming→claimed` 中间态可见/可恢复 | ✅（并发 8 路同设备=1 binding/同证书；双设备并发单赢家；`pairing.test.mjs` 覆盖过期/限速/成功清零；`stress-pairing-race.mjs` 100×2/100×8+双设备 100 轮 failures=0） | ☐ |
| 5 | `authEpoch` 不匹配连接被拒；版本变更后旧证书不能重连 | ✅（hello.unit epoch-mismatch；R6 吊销后重连 auth/binding-revoked；逐请求 epoch 检查单测） | ☐ |
| 6 | 吊销：旧连接被关闭、逐请求检查拒绝、pending 撤销、重连被拒（`protocol.md` §8.5 全 8 条） | ✅ P1 1–5（bridge-probe r6：撤销记录+epoch、4001、逐请求拒绝、pending/revoked 通知、interaction/revoked、重连拒绝）；#6/#7 P3；#8 App P2 | ☐ |
| 7 | P3：JWT 过期/伪造被拒；refresh 必须设备签名；吊销后 Gateway 拒发 token | — | ☐ |
| 8 | P3：`auth/sync` 失败时 relay fail-closed；**gateway-managed LAN 在租约到期后关闭**（不是无限可用）；`offline-lan` 模式明确显示「待同步」 | — | ☐ |
| 9 | P3：`link/revalidate` 到期未通过时 link 被关闭（时间界限测试） | — | ☐ |
| 10 | 审批/提问答复：`submitted/queued/settled/closed-unconfirmed` 状态正确；重复答复幂等、异值 conflict、`kind:'rejected'` 不显示成用户拒绝、`cancel` 不被当成「桌面已答」 | ✅（r4 双向仲裁 durable settled、重复幂等、异值 conflict；q1-open/q1-continued/q1-nosub 提问 settled；`cancel→closed-unconfirmed` 由 `pending.test.mjs` 单测覆盖，probe 只覆盖 durable settled 方向） | ☐ |
| 11 | 存储检查：secure-store 中无明文、日志无 token/内容、QR 不落日志 | ◐（probe evidence token 已脱敏、bridge 启动不再打印配对码/URI；host/TLS 私钥仍以 0600 文件存放在 `$DSH_HOME/mobile-bridge` ⏳） | ☐ |
| 12 | 通知 payload 不含内容/命令/密钥；deep link 参数校验 | — | ☐ |
| 13 | Gateway 日志/存储抽查：无会话内容、无 token、无配对码（代码审查+日志样本） | — | ☐ |
| 14 | 断线/重连后无「吊销后仍可操作」窗口（按 §7.4 最坏路径测试） | ✅（逐请求检查 + 吊销后立即 4001；即使 socket 未断也会在下一次 req 被拒） | ☐ |
| 15 | P3 relay TLS：网关证书校验通过、主机 `hostProof` 校验通过；**不会**用主机 LAN `tlsFp` 误拒 Gateway | — | ☐ |
| 16 | 分区反例：LAN 在线、电脑断公网、Gateway 整机吊销 → 租约到期后 LAN 连接关闭（或 `offline-lan` 明确显示待同步） | — | ☐ |
| 17 | 单点提交：吊销/版本在同一存储事务提交；不存在第二权威可回退授权版本 | — | ☐ |
| 15 | 上游升级回归：follow/assistant/approval 安全相关用例不回归 | ✅（`pnpm test:unit` 19/19 + `pnpm probe:bridge` 11/11 作为回归基线） | ☐ |

---

## 16. 参考

- DSH 实现事实（本文 ✅ 断言来源）：[implementation-facts.md](../../shared/implementation-facts.md)
  - §B 审批/提问的两层机制、`kind:'rejected'`、审计 ID 与 `eventId` 无映射；
  - §C 持久事件 vs assistant 临时流；§D 官方认证只有 cookie/无吊销、loopback owner 客户端 ⏳；
  - §E Cloudflare KV/DO/D1 语义（备选方案）；§F P0 已运行验证范围；§G 评审结论；§H 修订决策
- 协议规范：[protocol.md](../../shared/protocol.md)
- 主设计文档（正在重写）：[native-mobile-remote-design.md](./native-mobile-remote-design.md)
- 功能取舍：[feature-matrix.md](./feature-matrix.md)
- P0 验证记录：[p0-probe-report.md](../reports/p0-probe-report.md)

> 标记说明：✅源码确认 / ✅已运行验证 / ⏳待验证 / 【协议定义】/【P2】【P3】与 `protocol.md` §0.1 一致。
> 本文不引入未核实的 DSH 行为断言；凡涉及 DSH 的结论均以上述事实文档节号为据。

---

## 17. P1 原型实现安全状态（2026-10-18，第二轮验收修复后）

> 本节记录 P1 原型（LAN + Host bridge）实际落地后的安全状态；不改变 §1–§16 的威胁模型与 P3 结论。
> 证据：[p1-bridge-report.md](../reports/p1-bridge-report.md)、`tools/bridge-probe`、`tools/owner-client-lab`、`tools/tls-lab`、
> `packages/dsh-mobile-bridge/test/`。

### 17.1 ✅已运行验证的安全性质

- **TLS + SPKI 固定**：bridge 监听 `wss://<lan-ip>:<port>/mobile/v1`（TLS 1.2+，自签 10 年证书）；
  pin 错误时客户端在 TLS 层中止（tls-lab 实测零 WS upgrade/零设备帧）；bridge-probe 全链路使用 pinned WSS。
- **配对原子性**：claim 串行化 + 两阶段 store 事务（预留 bindingId、事务内复核）。并发 8 路同设备只产生
  1 条 binding 且返回同一证书；两设备并发只有 1 个赢家（unit + probe pair-race；reviewer 压测 100×2/100×8 全过）。
- **设备认证**：challenge/hostProof + hello 设备签名（nonce/hostId/deviceId/bindingId/authEpoch）+ 严格 epoch 相等；
  unit 覆盖 forged proof、nonce 不匹配、challenge 过期、epoch mismatch、revoked binding、未知 binding、非法 caps。
- **逐请求授权**：每个 `req` 分发前检查 binding/device 未吊销且 `authEpoch` 未变；失败关闭（4001/4003），
  被吊销设备的审批/提问答复返回 `interaction/revoked`（probe r6 用 `closeConnections:false` 诊断开关实测）。
- **吊销闭环（P1 §8.5 1–5）**：binding `revokedAt`+epoch+1；`binding/revoked` 带 `authEpoch` 后 4001；
  已答复 pending 全局关闭 revoked 且后续答复 `interaction/revoked`；未答复 pending 只向被吊销设备发
  `interaction/closed{reason:"revoked"}`，其他设备仍可 settled；重连 `auth/binding-revoked`。
- **审批/提问不假成功**：`submitted/queued` 不等于结算；只有 durable 证据（approval/asked+decided、
  tool/result answers、userQuestions 投影 settled、user-question-reply）才发 `settled`；`cancel` 统一
  进 `closed-unconfirmed` 路径（3s 宽限先取证）。probe R3/R4/q1-* 覆盖。
- **日志/证据**：bridge 启动不再打印配对码/URI；probe evidence 对 token 全量脱敏（`token=…(redacted)`）；
  测试运行证据已复核无原始 token。

### 17.2 实现选择与已知限制（⏳）

- **主机身份私钥 / TLS 私钥**仍在 `$DSH_HOME/mobile-bridge/bridge-state.json`（0600 best-effort）；Windows 依赖
  用户目录 ACL，未接 DSH credentials provider/OS keystore。⏳ P2 前迁移或明确接受。
- ~~**管理 API 无鉴权**~~ **已缓解（P2）**：`127.0.0.1:<adminPort>/admin` 现在要求 admin token
  （`Authorization: Bearer` 或 `?token=`，`crypto.timingSafeEqual` 比较，loopback 检查在前）。
  token 存 `<dataDir>/admin.token`（POSIX 0600 / Windows 依赖用户目录 ACL）。仍然成立的剩余风险：
  **同机同用户的进程可以读该文件**，因此这条防线只挡「本机其他用户 / 浏览器里的恶意页面」，
  挡不住已在本用户下运行的恶意程序（那本来就能读 `bridge-state.json` 和 DSH 配置）。
  破坏性操作另有服务端 `confirm` 校验与页面二次确认。`.tmp` 证据里的 token 已在日志中脱敏。
- **timed 提问的 attachWait 未实现**：bridge 不认领前台等待；open→continued 依赖 DSH 自身超时。
  DSH 默认 preset 是 legacy 提问（不进 `userQuestions` 投影）；只有 timed 工具或存在会话订阅事件时，
  bridge 才能拿到提问结算证据；两者都没有时只能 `closed-unconfirmed`（如实 fail-open 到未知）。
- **bridge 重启后的提问投影恢复未实现**：旧 pending 不重建；手机按 `pending/list` 对账。
- **审计**：仍只有 admin 内存日志环，无持久、脱敏审计日志 ⏳。
- **密钥轮换**：TLS 轮换=重新配对；绑定证书 180 天到期=重新配对（P2 再议续期）。
- **重放防护**：challenge nonce 30s 一次性、每连接独立；未做跨连接全局 nonce 缓存（P3 另行设计）。
- **测试副作用**：bridge-probe 使用默认 DSH profile（未隔离 `DSH_HOME`），会新增测试会话；probe 的 timed preset
  覆盖只作用于临时实例。
- **App 侧（P2 已落地）**：吊销后清除凭据/不自动重连、reducer 展示契约已实现并在 Android 模拟器验证
  （见 §17.3 与 [p2-report.md](../reports/p2-report.md)）；真机 Doze/后台冻结仍 ⏳。

### 17.3 P2 App 端安全状态（2026-10-18）

- 设备身份/签名：原生模块实现（Keystore AES-GCM 包装软件 Ed25519；私钥不出原生）；TLS pin/WS 亦在原生模块
  （独立 OkHttp + SPKI TrustManager）；P2 在模拟器上的实测状态见 [docs/archive/reports/p2-report.md](../reports/p2-report.md)。
- 绑定证书/host 列表存 `expo-secure-store`（Keystore 加密 SharedPreferences；app.json 已启用
  `configureAndroidBackup:true` 的备份排除）；设备私钥不经过 secure-store。
- App 不记录 token/配对码/私钥/帧内容；与 bridge 的日志纪律一致。
- ⏳ 真机（Doze/后台冻结/卸载清除/root）与 release R8 仍待验证。
