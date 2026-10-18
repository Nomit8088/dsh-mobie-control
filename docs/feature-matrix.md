# DSH 手机端功能盘点与取舍表（Android 先行 · 方案 C）

> 用途：给你做**功能取舍**用的决策清单。每项给出用户价值、成本、依赖、风险和建议档位。
> 你可以直接按 ID 回复"要做哪些 / 不要哪些"，不需要逐条看长文。
>
> 前提（已拍板）：**Android 先行、不做 iOS**；架构采用**方案 C：原生 App + 窄协议 Host 插件 + Gateway 中转**；
> **推送用小米 Mi Push**；**无账号体系**（扫码/手填一次性配对）；**多设备 = 多台电脑**。
> 协议/架构细节见 [native-mobile-remote-design.md](./native-mobile-remote-design.md)。

## 0. 口径

- **不做人日/工期估算**；用「规模 S/M/L/XL」表示相对范围（S 小、M 中、L 大、XL 很大），仅用于横向比较。
- 依赖列只写"必须先有"的东西；风险列只写会显著改变实现方式的点。
- 建议档位（= 先后顺序）：
  - **P0 验证**：用官方协议 + v1 cookie 直接在 Android 上跑通，验证协议/渲染假设。
  - **P1 MVP**：局域网可用（会话/流式/发消息/审批），单机也能用。
  - **P2 1.0**：4G 外网 + Gateway + 多设备切换 + 推送，产品可用。
  - **P3 增强**：体验与效率，按需。
  - **P4 暂缓/不做**：成本高或安全面过大，首年不建议。
- 推进方式：**按 P0 → P1 → P2 → P3 顺序逐步做**，每步独立可验证。

---

## 1. 先看结论：四档功能包

| 档位 | 包含 | 达到的效果 |
|---|---|---|
| **P0 验证** | V1–V3 | 局域网里用 Android 操控现有会话，验证官方协议可行 |
| **P1 MVP** | P0 + C1、C2、S1–S7、A1、E1、E2、N3 | 在家/公司 WiFi 下：设备配对、会话列表、流式对话、发消息、新建会话、审批 |
| **P2 1.0** | P1 + C3–C8、C13、S8–S12、A2、A4–A8、N2、N4、E3–E7、E11、E12、G1、G3、G4、G6 | 4G 可用、多台电脑切换、**小米推送**审批、设备吊销 |
| **P3 增强** | C9–C12、C14、C15、S13–S24、A3、A9、N5–N6、E8–E10、G2、G5、G7、G8 | 附件/搜索/fork、通知动作、离线缓存、E2E、电脑托盘等 |
| **P4 暂缓** | S25–S28、C11、N1 | 终端、设置/插件、账号/多账号、FCM（非小米设备） |

> 已定：N2 = **小米 Mi Push**；C11 账号体系不做（远期）；多设备按电脑。

---

## 2. 验证包（P0，可选捷径）

| ID | 功能 | 价值 | 成本 | 依赖 | 风险/限制 | 建议 |
|---|---|---|---|---|---|---|
| V1 | Android 薄协议客户端：v1 cookie + `POST /api` + `/api/remote.mux`，跑通 `session/list` / `session/follow` / `session/prompt` | 用最小代码验证 DSH 协议可被原生端消费 | M | 手填 `dsh web` 打印的 `?token=` URL | 抓 Set-Cookie 需原生网络模块（RN fetch 看不到 303 中间响应） | P0 |
| V2 | 扫码/手填 token URL 获取 v1 cookie（30 天） | 免改 DSH 的临时"配对" | M | V1 | token 每进程轮换、authority 变了失效、不能逐设备吊销 | P0 |
| V3 | 最简聊天页：会话列表 + 流式 + 审批卡（只连一台） | 端到端体验验证 | L | V1、V2 | 事件 schema 要自建渲染；长会话性能 | P0 |

> P0 的意义：不写 Host 插件、不写 Gateway，先证明"手机能舒服地看/发/批"。如果 P0 体验不达预期，及时改方案比 P1 后再返工便宜。

---

## 3. 连接与设备

| ID | 功能 | 价值 | 成本 | 依赖 | 风险/限制 | 建议 |
|---|---|---|---|---|---|---|
| C1 | 局域网直连（同 WiFi 直连 host） | 家庭/办公室主场景，零服务器成本 | S | host 用 `--host <LAN IP>` | 需同一网段；DSH 拒绝 `0.0.0.0` 绑定 | P1 |
| C2 | 手填地址 + token 配对 | 兜底/开发调试 | S | — | 用户要会看终端打印的 URL | P1 |
| C3 | 扫码配对（一次性码 + QR） | 上手体验（对标扫码登录） | M | Host 插件配对接口、Gateway（P2） | 无账号：码一次性/限时/限速；别把码/token 放 URL/log | P2 |
| C4 | **Gateway 外网中转**（电脑 outbound WSS） | 4G/公司网可用，不开端口不配公网 IP | L | Gateway 服务（自建） | 需运维成本、限流/防滥用 | P2 |
| C5 | 设备列表 + 在线状态（presence） | 多设备切换的基础 | M | Gateway | 心跳/TTL、断线误判 | P2 |
| C6 | 设备切换器（当前操控哪台电脑） | **核心体验**（对标 ChatGPT/HA 多服务器） | M | C5 | 每主机独立凭据/缓存；切换要恢复 `lastSeq` | P2 |
| C7 | 设备重命名/图标/排序 | 多设备可辨认 | S | C5 | — | P2 |
| C8 | 设备解绑/吊销（踢掉某台手机） | 安全底线（丢手机/分享） | M | E4 | 必须真生效，不能依赖 30 天 cookie 自然过期 | P2 |
| C9 | LAN ↔ 中转自动切换 | 回家自动走局域网，快且省流量 | M | C1、C4 | 探测/回退逻辑复杂 | P3 |
| C10 | 恢复码/短码配对 | 所有手机丢失时自救；不方便扫码时 | M | C3 | 需防爆破；服务端只存哈希 | P3 |
| C11 | 账号自动绑定（电脑/手机登同一账号自动出现） | 零摩擦（像 ChatGPT） | L | 自建账号服务/OAuth | **已定不做**（无账号）；仅远期可选 | **P4** |
| C12 | 多主机并行连接（后台同时连多台） | 切换更快、聚合提醒 | M | C6 | 费电、连接管理复杂；默认"只连当前一台"更稳 | P3 |
| C13 | Gateway Cloudflare 部署（wrangler 配置 + D1/KV/DO + 文档） | 一键部署、降低门槛 | M | C4、E3 | 需要 CF 账号/域名；本地可先 wrangler dev | P2 |
| C14 | 固定域名/TLS 反代指南（含 Nginx/Caddy 示例） | 公网稳定地址 | S | C4 | 证书/合规由用户负责 | P3 |
| C15 | 电脑端托盘/开机自启/守护（可选） | 电脑开机即在线 | M | — | 不必须；`dsh web` 手动跑也能用 | P3 |

---

## 4. 会话与对话（App 核心）

| ID | 功能 | 价值 | 成本 | 依赖 | 风险/限制 | 建议 |
|---|---|---|---|---|---|---|
| S1 | 会话列表（未读、最近活跃、搜索入口） | 每天第一眼 | M | `session/list`、事件增量 | 列表水位/重连对齐 | P1 |
| S2 | 打开会话 + 历史分页（上滑加载） | 基础 | M | `session/follow`、`session/page` | 超长会话内存/渲染 | P1 |
| S3 | **实时流式输出**（assistant 文本/推理/工具调用增量） | 核心爽点 | L | `session/follow {assistantStream:true}` | RN 高频渲染性能；需按 seq 幂等合并 | P1 |
| S4 | 发消息（文本） | 核心 | S | `session/prompt` | 忙态/队列语义 | P1 |
| S5 | 停止当前回合 | 核心 | S | `session/cancel` | — | P1 |
| S6 | 新建会话（选 workspace/cwd/preset） | 手机上开新任务 | M | `session/create`、`workspace/list` | 目录选择 UI（手机端可简化） | P1 |
| S7 | 工具调用卡片（基础折叠） | 看懂 agent 在干什么 | M | 事件渲染 | 事件 `data` 是自由 JSON，需自建 schema/兜底 | P1 |
| S8 | 工具卡片详情：命令全文/diff/结果 | 审批和排错需要 | M | S7、Host 插件补 context | 官方审批帧只有 toolName/reason，diff 需插件/文件 API 补 | P2 |
| S9 | 消息排队编辑 / steer（打断并引导） | 高级交互 | M | `session/updateQueue` | 交互复杂，容易做错 | P2 |
| S10 | 模型切换 | 不同任务不同模型 | S | `modelCatalog`/`selectModel` | 模型列表可能长（搜索/分组） | P2 |
| S11 | todo/goal 进度展示 | 长任务可见性 | S | 事件/投影 | — | P2 |
| S12 | 会话重命名/归档/fork | 管理多任务 | M | `session/rename/fork`、`workspace/*` | — | P2 |
| S13 | 消息搜索 | 找回历史 | M | `session/search` | 服务端索引可用性 | P3 |
| S14 | 图片发送（拍照/相册） | 截图/参考图 | M | `prompt` image(base64) | 压缩/流量 | P3 |
| S15 | 文件发送/附件（receipt/上传） | 传代码/文档 | L | `session/uploadFileBinary`、file receipt | 分片、断点、大文件 | P3 |
| S16 | 图片/文件预览与下载 | 看 agent 产物 | M | `session/attachment`、`workspaceFiles` | — | P3 |
| S17 | 语音输入 | 走路/躺着发指令 | M | Android STT | 权限、方言/隐私 | P3 |
| S18 | 消息复制/反馈/重试 | 日常小便利 | S | `messageFeedback` | — | P3 |
| S19 | 子 agent 查看 | 复杂任务排查 | M | 事件/subagent API | UI 复杂 | P3 |
| S20 | Job 列表 + kill | 管后台任务 | M | `job/list/follow/kill` | — | P3 |
| S21 | 文件浏览（只读） | 看产物/仓库 | M | `workspaceFiles/*` | 安全面（路径/大文件） | P3 |
| S22 | 定时任务 schedule 管理 | 定时跑任务 | M | `schedule/*` | —— | P3 |
| S23 | 命令/skills 触发（/命令、技能） | 高级用户 | M | `commands/*`、`skills/list` | 发现性与 UI | P3 |
| S24 | 会话分享/导出（markdown） | 交付/记录 | S | — | — | P3 |
| S25 | 终端（交互式 attach） | 手机应急 | L | `terminal/attach` 双向流 | 小屏体验差、风险高（DSH 可执行代码） | **P4** |
| S26 | 设置/插件管理 | 桌面功能 | M | `settings/*`、`pluginManager/*` | 权限面过大，手机无必要 | **P4** |
| S27 | DeepSeek 账号/余额 | 桌面已有 | S | `account/*` | 这不是 App 登录账号；loopback 回调手机做不了 | **P4** |
| S28 | 多账号登录（多个 DSH 身份） | 团队/多身份 | L | 账号体系 | 首版单人多设备，没必要 | **P4** |

---

## 5. 审批与人机交互

| ID | 功能 | 价值 | 成本 | 依赖 | 风险/限制 | 建议 |
|---|---|---|---|---|---|---|
| A1 | App 内审批卡片（同意/拒绝） | **核心卖点**：人不在电脑前也能放行 | M | `$events` waterfall + `$events/result` | 必须活跃 WS；超时/取消语义 | P1 |
| A2 | 审批推送（锁屏收到，**小米推送**） | 真正"随时批" | M | Gateway、N2（Mi Push） | 仅覆盖小米系设备；通知只提醒，点开进 App | P2 |
| A3 | 通知动作「同意/拒绝」直接处理 | 少点两层 | M | A2、通知 action | **Mi Push 通知按钮支持有限 → 降级 P3**；后台完成 RPC 不可靠 | P3 |
| A4 | 审批详情（命令全文/diff/风险说明） | 敢批的前提 | M | S8、Host 插件补 context | 官方帧信息有限，需插件补 | P2 |
| A5 | 提问回答（选项 + 自定义） | agent 卡住时救场 | M | `userQuestions` waterfall | 超时/attachWait 语义 | P2 |
| A6 | 多端审批仲裁（谁有资格答） | 避免桌面+手机抢答 | M | A1、presence | 官方是"广播抢答"语义，必须自己定规则 | P2 |
| A7 | 桌面在线时静默（不推手机） | 少打扰 | S | presence | 需要桌面端上报活跃 | P2 |
| A8 | 通知去重/冷却/分类 | 不轰炸 | S | Gateway | — | P2 |
| A9 | 高风险审批要求生物识别 | 防误触/丢手机 | S | Android BiometricPrompt | 增加操作成本 | P3 |

---

## 6. 通知与后台

| ID | 功能 | 价值 | 成本 | 依赖 | 风险/限制 | 建议 |
|---|---|---|---|---|---|---|
| N1 | FCM 推送（非小米/海外设备，可选） | Android 通用推送 | M | Gateway、Google 服务 | 首版不做：国内无 GMS 收不到；留作后续扩展 | **P4** |
| N2 | **小米推送 Mi Push（首版选定）** | 小米系设备锁屏提醒 | L | 小米开放平台 AppID/AppKey/AppSecret + App 原生模块 + Gateway push provider | 只覆盖小米/Redmi/POCO；Expo Go 不支持；有配额/频次限制 | **P2（已定）** |
| N3 | 前台/后台自动重连（AppState/网络切换/在线恢复） | 打开就能用 | M | — | 事件流不重放，需 follow/page 重建 | P1 |
| N4 | 通知设置（按类型开关/免打扰时段） | 控制打扰 | S | — | — | P2 |
| N5 | Android 前台服务常驻连接（"实时模式"开关） | 非小米设备/无推送时的替代 | M | — | 常驻通知、耗电、被 ROM 杀；只建议作为可选模式 | P3 |
| N6 | 静默推送唤醒 | 努力保持实时 | S | — | 不可靠，别依赖 | P3 |

> **已定：N2 小米推送为主通道**。接入要点：① 小米开放平台注册应用（包名+签名）拿 AppID/AppKey/AppSecret；
> ② App 内嵌 Mi Push SDK（Expo config plugin + dev build，**Expo Go 不可用**），注册得 `regId`；
> ③ `regId` 随配对/启动上报 Gateway；④ Gateway 用 AppSecret 调小米服务端 API；⑤ 去重/冷却/合并，遵守配额。
> 非小米设备收不到通知——接受该限制，provider 接口预留 FCM/其它厂商（N1/N5 兜底）。

---

## 7. 安全与运维

| ID | 功能 | 价值 | 成本 | 依赖 | 风险/限制 | 建议 |
|---|---|---|---|---|---|---|
| E1 | 协议包（TS 类型 / codec / 版本协商） | 三端唯一协议真相源 | M | — | 版本不兼容策略要早定 | P1 |
| E2 | **Host 插件骨架**（`mobile/v1` 白名单 + 事件适配 + 审批 answerer） | 方案 C 的核心 | L | `ctx.sessions`/`ctx.approval` 等 | DSH 内部 API 变化快；只依赖稳定缝 | P1 |
| E3 | **Gateway 核心**（Cloudflare Worker + Durable Object + D1/KV：worker enrollment、配对、presence、帧转发；无账号） | 外网与多设备的地基 | L | — | CF 配额/DO 计费；本地 `wrangler dev` 开发 | P2 |
| E4 | 设备级凭据（短 JWT + refresh 轮换 + 吊销） | 长期登录 + 可踢人 | L | E3 | 官方无此能力，必须自建且真吊销 | P2 |
| E5 | 方法白名单/角色（operator 默认；插件侧强制） | 手机≠全权 owner | M | E2 | 本版本 DSH 只有 owner，插件必须自己拦 | P2 |
| E6 | TLS/WSS（证书校验） | 否则 cookie/内容明文 | S | — | 自签需证书固定 | P2 |
| E7 | 配对/登录限速防爆破 | 公网暴露的底线 | S | E3 | — | P2 |
| E12 | Gateway 自托管管理凭据（admin token / worker enrollment token） | 防止陌生人注册 worker、管理设备 | M | E3 | 无账号体系的必要安全层 | P2 |
| E8 | 审计日志（设备操作/审批记录） | 事后追溯 | S | E2/E3 | 隐私边界 | P3 |
| E9 | 证书固定（自签/自托管场景） | 防中间人 | S | E6 | 换证流程 | P3 |
| E10 | 端到端加密（帧级，Gateway 只见密文） | "中转不存内容"可验证 | L | 配对公钥体系 | 复杂度高，可后置 | P3 |
| E11 | 隐私政策/权限说明/安全提示 | 上架与信任 | S | — | — | P2 |

---

## 8. 工程与体验

| ID | 功能 | 价值 | 成本 | 依赖 | 风险/限制 | 建议 |
|---|---|---|---|---|---|---|
| G1 | e2e 测试（假手机 ↔ Gateway ↔ 真 DSH） | 防回归 | M | E1–E3 | 搭测试环境要投入 | P2 |
| G2 | 本地缓存/离线只读 | 地铁/弱网可看 | M | S1–S3 | 按 `(host, session, seq)` 建模 | P3 |
| G3 | 多语言（中/英） | 覆盖面 | S | — | — | P2 |
| G4 | 深色模式/字号/无障碍 | 夜间/长辈 | S | — | — | P2 |
| G5 | 崩溃/性能监控 | 线上排障 | S | — | 可选自建/第三方 | P3 |
| G6 | 应用分发（内测 APK / 上架） | 装到手机 | M | — | 商店审核（远程控制类要说明定位） | P2 |
| G7 | 桌面小组件（待审批数/最近会话） | 一眼可见 | M | — | — | P3 |
| G8 | EAS 热更新（JS 层） | 快速修 bug | S | — | 审核政策 | P3 |

---

## 9. 依赖关系（先做什么）

```
P0: V1 → V2 → V3
P1: E1 → E2 → (C1/C2) → S1→S2→S3→S4/S5→S6 → A1
                 S7 可并行；N3 在 S2 后加
P2: E3 → E12/E7/E4/E5 → C3/C4/C5 → C6/C8
    → N2（Mi Push 原生模块 + Gateway provider）→ A2/A5/A6 → A4、S8、S9–S12、G1/G6
P3: C9/C10/C12/C14/C15、S13–S24、A3/A9、E8–E10、N5/N6、G2/G5/G7/G8
```

**关键路径**：E2（Host 插件）与 S3（流式渲染）决定"能不能用"；E3/E4/E12（Gateway/凭据/管理凭据）
决定"敢不敢用"（公网）；N2（小米推送）决定小米用户"收不收得到通知"。

---

## 10. 如果不想逐项选：默认勾选建议

**"先能用"最小集（推荐直接勾）**

```
V1 V2 V3（可选合并进 P1）
C1 C2
S1 S2 S3 S4 S5 S6 S7
A1
E1 E2
N3
```

**"可以对外说可用" 1.0 集**

```
上面的全部 +
C3 C4 C5 C6 C7 C8 C13
S8 S9 S10 S11 S12
A2 A4 A5 A6 A7 A8
N2 N4
E3 E4 E5 E6 E7 E11 E12
G1 G3 G4 G6
```

> 按已定决策：N2=小米推送；A3（通知内直接同意/拒绝）移到 P3；N1（FCM）不做；C11（账号）不做。

---

## 11. 决策状态与还需要你回复的

**已定**：方案 C（Host 插件 + Gateway）；Android 先行、iOS 不做；**推送以小米 Mi Push 为主、预留其它厂商
provider**；**无账号**（扫码/手填一次性配对）；**多设备 = 多台电脑切换**；**Gateway 部署到 Cloudflare
（Workers/DO/D1/KV）**；**按 P0→P1→P2→P3 逐步推进**；不做人日评估；视觉风格采用 neumorphism
（见 [mobile-ui-style.md](./mobile-ui-style.md)）。

**待你提供/确认**：

1. **功能取舍**：P1 是否全做？P2/ P3 里要哪些？（按 ID 回复）
2. **Cloudflare 配置**：账号 + API Token（Workers/D1/KV）+ 域名或 `workers.dev` 子域；也可先用本地
   `wrangler dev` 开发、部署后补配置。
3. **小米开放平台配置**：应用包名 + 签名、AppID/AppKey/AppSecret（Mi Push 必需）。
4. **视觉确认**：先看 neumorphism 静态稿/组件预览，确认后固化 tokens。

> 回复形如："P1 全做；P2 要 C3–C8/C13/A2/A4–A8/N2/N4/E3–E7/E11/E12/G1/G3/G4/G6，砍 S9/S12/A4；P3 暂缓"。
