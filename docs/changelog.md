# 变更记录（追加式）

> 规则：每个可运行里程碑追加一条，不覆盖历史。日期用 Asia/Shanghai；commit 为代码/文档实际提交。
> 行为变更写「改了什么能力/语义」，不是文件清单；文档同步写清「改了哪个结论、依据是什么」；
> 与既有文档冲突时先按 DSH 源码/实测修正文档，再在此记录，禁止静默偏离。

---

## 2026-10-18 · P1 Host 适配原型 + LAN 设备鉴权 + 可靠性闭环

- 日期：2026-10-18
- 范围：**protocol / bridge / probe / docs**
- commit：`13766a4`（feat: bridge + protocol + bridge-probe）、`f7625d4`（fix: session-list 裁剪/超限帧显式失败）；
  本文档所在提交为同一里程碑的 docs 提交（见 `git log -1 -- docs/changelog.md`）。

### 行为变更（新增能力）

- 新增 `packages/mobile-protocol`：mobile/v1 帧（challenge/hello/hello_ok/ping/pong/req/res/error/bye/event/assistant/sub_end/approval/request/question/request/interaction/closed/binding/revoked）、
  错误码表（auth/protocol/transport/session/stream/interaction/internal）、默认 limits/关闭码/caps；
  Ed25519 身份与 5 类签名上下文、绑定证书（13 字段固定序）、QR payload/URI、设备/主机 id 派生、Crockford 配对码。
- 新增 `packages/dsh-mobile-bridge`（DSH Cordis Host 插件，TypeScript 源码由 Node 24 直接加载）：
  - 持久状态 `bridge-state.json`（version=1）：host 身份密钥、TLS 证书/SPKI 指纹、devices/bindings/pairings、hostBootCount；原子写（tmp+rename，0600 best-effort）。
  - LAN TLS 监听 `wss://<host>:<port>/mobile/v1`（自签 10 年证书，SAN 含 loopback+当前 LAN IP；SPKI 指纹用于 pin）+ `POST /mobile/v1/pair/claim`。
  - 配对：`available → claiming → claimed` 原子状态机，60s 码、同设备重试幂等、claimed 证书持久化、每 IP 5 次/分钟失败限速、跨设备复用拒绝。
  - 认证：challenge（hostBootId/nonce/hostProof/transport=lan）→ hello（nonce+hostId+deviceId+bindingId+authEpoch 的 Ed25519 签名）→ hello_ok（generation/host/binding/limits/caps）；
    同 binding 新连接 supersede 旧连接（4005）；每 host ≤8 连接；应用层 ping/pong、idle 75s、出站 2MiB/2000 帧背压。
  - 会话适配：`host/info`、`session/list|search|create|rename|fork|history|send|stop|subscribe|unsubscribe|projections`；
    持久事件原样转发（仅长叶子截断并置帧级 `truncated:true`）+ assistant start/chunk/end 原样转发；upstream seq 缺口发 `sub_end{resync-required}`。
  - `session/send` 幂等：按 `(sessionId, requestId)` 在途合并 + 内容哈希；60s「已接受」表拒绝同键不同内容（`session/request-id-conflict`），同内容重复返回 `duplicate:true`。
  - 审批/提问：插件内 loopback 官方 owner 客户端（`/connect?interactions=answer` + `/api/remote.mux` `$events` + `POST /api/$events/result`）；
    pending 按「每次发生」分配 `pendingId`，`eventId` 稳定、`clientId` 随连接代变化；
    审批以会话流中 `approval/asked`+`approval/decided` 为 durable 证据，把 `submitted` 升级为 `settled`；`cancel` 帧 3s 宽限后无证据才 `closed-unconfirmed`；
    `kind:'rejected'` 不映射为用户拒批；重复同值幂等、不同值 `interaction/conflict`。
  - 吊销：`POST /admin/revoke {bindingId|deviceId}` 原子置 `revokedAt`+`authEpoch++`；现有 WS 先 `binding/revoked` 再 4001 关闭；重连返回 `auth/binding-revoked`；其他设备不受影响。
  - 管理面：loopback-only `http://127.0.0.1:<adminPort>/admin`（info/pair-new/bindings/revoke/debug/health）；二维码/配对码由桌面端从此读取。
- 新增 `tools/bridge-probe`（假手机验收客户端 + 桌面等价 owner 客户端 + 场景编排 + 证据输出），可一条命令拉起/清理临时 DSH。
- 根 `package.json` 新增脚本 `probe:bridge`；新增依赖 `selfsigned@5.5.0`、`ws@8.22.0` 与 devDeps TypeScript/@types。

### 协议字段/错误码/状态机（新增或明确）

- 协议实现裁决写入 [protocol.md](../protocol.md) §14：QR 的精确 URI 编码（显式 query 参数）、配对签名输入的规范化（UTF-8/LF/base64url、码用 `XXXX-XXXX` 形式）、
  P1 loopback 管理 API、C→S 256 KiB / S→C 1 MiB 的方向性、caps 语义（hello 请求子集 vs hello_ok 启用集）、
  pin 失败不走 4013、吊销帧序列、`hostBootId/generation` 语义、pending durable 证据与 `outcome` 单层形状、`bridge-restarted` 实际不可达、
  `session/send` 60s 已接受幂等表、`session/list` 投影裁剪、follow 激活冷会话等。
- 新增错误码实现（与协议 §4.3 一致）：`auth/pairing-*`、`session/request-id-conflict`、`interaction/*`、`transport/*` 等；
  `interaction/closed.outcome` 统一为 `{value: <DSH outcome 原值>}`。

### 文档同步（修正/补充了什么、依据）

- `docs/protocol.md` 新增 §14（实现裁决与补充）：解决 §3.2.1 URI/签名规范化、§2.2 管理入口、§2.4/§3.3.2 caps 与帧上限、
  §3.6 pin 失败、§7.5 durable 证据/取消宽限/bridge-restarted、§5 列表裁剪等未定项；依据 = 本机 DSH 源码 + bridge-probe 实测。
- `docs/implementation-facts.md` 新增 §J：`Agent.id===SessionId`、SessionSummary 无 title（投影 title）、approval displayReason 为对象、
  question callId 在 `wait.callId`、follow 激活冷会话、插件内 owner 客户端与重连/重投实测、持久审计事件可作结算证据（均标 ✅）。
- `docs/security.md` 新增 §17：P1 已运行验证的安全性质 + 实现选择与残余限制（密钥落盘、admin 无鉴权、审计缺失、测试污染）。
- `docs/feature-matrix.md` §9 增加 P1 实现状态（R1–R6 LAN 全部 ✅已运行验证，R7/R8 未做）。
- `README.md` 增加 P1 验收/变更/交接链接、P1 进度与 `pnpm probe:bridge` 快速验证。
- `docs/p0-probe-report.md` 未改（其范围声明仍然有效；P0 结论不因 P1 通过而升级）。

### 兼容 / 迁移

- 新增协议与插件，无旧数据/旧配置迁移；`bridge-state.json` 首次启动自动生成。
- 运行要求：Node ≥ 22.18（验证 24.18.0，依赖默认类型剥离；TS 只用可擦除语法）；DSH `0.2.1-rc.2`；Windows/Linux/macOS 的 Node 均可（已验证 Windows）。
- 重新生成 TLS 证书 = 旧手机 pin 失效，必须重新配对；换 LAN IP 不影响 pin 校验（SAN 不用于身份）。
- 测试副作用：bridge-probe 使用默认 DSH profile，会创建测试会话；后续版本用隔离 `DSH_HOME` 修正。

### 验证命令与实际结果

```powershell
npx tsc -p tsconfig.base.json --noEmit     # 通过（无输出）
pnpm probe:bridge                          # 退出码 0；7/7 场景 PASS
node tools/bridge-probe/bridge-probe.mjs --only basic,r6,r5  # 定向回归 PASS
```

- 最终完整运行：`2026-10-18T14:25:17Z`–`14:26:12Z`，basic/r1/r2/r3/r4/r5/r6 全 PASS；dsh/桥/管理端口清理确认（result.json cleanup 全 true）。
- 首次完整运行 `14:20:56Z`–`14:21:48Z` 亦 7/7 PASS；中间重复运行发现 session-list 超帧预算问题并修复（见 `f7625d4`）。
- 详细证据、逐场景实际输出与未验证项：[docs/p1-bridge-report.md](./p1-bridge-report.md)、[handoff](./handoff/2026-10-18-p1-bridge-probe.md)。

---

## 2026-10-18 · 文档基线（历史补记，commit `f73f66c`）

- 范围：docs/protocol、docs/security、docs/implementation-facts、docs/native-mobile-remote-design、docs/feature-matrix、docs/p0-probe-report、README
- 行为变更：无代码；冻结 mobile/v1 规范、安全模型、DSH 0.2.1-rc.2 事实基准、P0 三分口径（source-verified / run-verified / pending）。
- 文档同步：按 DSH 源码修正 assistant revision/end.index/settlement、pending 身份/结算、prompt 幂等窗口、配对 claiming 中间态、CF DO/D1 权威划分、relay TLS 分支等。
- 兼容/迁移：无。验证：`git show f73f66c`；P0 探针结果为当时唯一运行证据。
