# 阶段 E 管理与发布验收交接

状态为待验收。基线为 `64c1107a8be8e564e08c0ac26271e694f7da934b` 上的开发工作区，2026-11-19，Windows，Node 24.14.1，pnpm 11.7.0。开工时 `master` 比 `origin/master` 超前 6 个提交，跟踪文件无修改。`tools/bridge-probe/phase-a-coordination-runs/` 下已有 32 个未跟踪 A 阶段探针文件，保留原状。B 以整改独立复核为准。D 以第二轮整改独立复核的隔离工程条件通过为准。实际命令结果和环境边界见下文。

## 管理业务链

1. 在批准的隔离 origin 打开 `/console`。先从待审核、过期策略、待同步或待核实条目进入详情。用户、主机和手机登记按 ID 区分。手机换钥先比对指纹再审核。同一手机的不同账号使用各自登记。
2. 在实例访问中核对账号、组织模式和登记，添加或移除成员、审核授权。模式与首次分配使用当前页面显示的期望修订。首次分配只看受限清单中的会话 ID、工作区、创建时间、当前归属和新鲜度。过期、重启或离线后等待新的主机报告再提交。
3. 保留每次操作的 `operationId`。操作页核对中心提交、期望修订、主机已应用修订和原操作结果。只有主机原操作确切 `applied` ACK 表示该操作已生效。`blocked` 或 `failed` 保留原原因，`unknown` 刷新同一 ID。修订冲突后重新阅读详情和变化再创建操作。审计从 `/console` 导航进入，可按账号、主机和操作 ID 查询，并核对提交和生效时间。
4. 用普通用户会话进入 `/me` 与 `/me/versions`，核对本人登记、实例授权和安装版本。审核、启用、在线、授权与同步分别读取。没有上报时保留未知，使用最后报告时间核对陈旧数据。

## 发布、撤回和恢复

1. `/console/releases` 创建 App、Bridge 或 Gateway 草稿，填写独立产品版本和兼容声明。App 由发布机离线签名，上传原 APK 与原始 `manifest`。Bridge 登记版本固定的 `@dsh-mobile/bridge@<version>` 或受控 GitHub release 产物、大小与 SHA-256。Gateway 登记受控 GHCR `@sha256:<digest>`。多目标逐一登记。Bridge/Gateway 填写经过实际验证的组合与人工升级步骤，DSH 仅报告安装版本。
2. 上传失败后核对草稿已有摘要再重传完整文件。校验后核对草稿和 feed 修订。提交前留存页面上的操作 ID。发布或撤回后查原 ID，记录 `previousFeedDigest`、`targetFeedDigest`、开始/结束时间、阶段和结果。写请求由当前管理员会话和 CSRF/Origin 授权。原提交者用相同 ID 与参数恢复。
3. 用发布服务自己的 HTTPS 入口请求 `/v1/updates/apk/manifest` 与签名清单里的 `/v1/updates/apk/<artifact>`，比对原清单字节、APK 大小与 SHA-256。附加 `HEAD` 和单段 Range 检查。撤回后两个新 GET 都应返回 404，已经开始的下载可能完成，已安装版本仍保持原版本。
4. 响应丢失、进程退出或数据库结算失败时，重新打开原 operation ID。`target` 摘要相同且制品完整时补结算；`previous` 相同且意图、制品和修订齐备时续行；两者都不匹配时停写该 feed，备份原目录、SQLite 与见证，记录实际摘要并交授权运维核实。不要手工替换 live、删除未知操作或重放新 ID。重启前后把账本、审计、live 和实际下载一起对照。

## A–E 独立交接矩阵

| 需求 | 工作项 | 正常入口 | 实施证据 | 独立复核 | 剩余条件 |
| --- | --- | --- | --- | --- | --- | --- |
| 传输、契约与宿主能力 | A | Android 内嵌 Tailnet、Mac Serve、DSH 适配器 | [契约](phase-a-contracts.md)、[探针](phase-a-evidence.md) | [阶段 A §9](phase-a-review.md) | A-04、A05-01～12 逐项见下文 |
| 中心会话、审批、撤销和主机 ACK | B 7–13 | Gateway Web、App login、Bridge 控制轮询 | [契约](phase-b-contracts.md)、[证据](phase-b-evidence.md) | [阶段 B §8](phase-b-review.md#8-整改独立复核2026-11-18) | 目标设备与实际宿主依赖保留 |
| 独享准入、固定 owner、Android 退役 | C 14–20 | 正常 App 登录/连接与 Bridge 平台入口 | [契约](phase-c-contracts.md)、[整改证据](phase-c-evidence.md) | [阶段 C](phase-c-review.md) 与 [阶段 D §10.5](phase-d-review.md#105-ac-门槛与真实环境复核) | C20 真实三端、原生退役与切网 |
| 共享、精确 ACL、首次分配和转换 | D 21–29 | App / Bridge 会话业务、控制 ACK | [契约](phase-d-contracts.md)、[证据](phase-d-evidence.md) | [阶段 D §10](phase-d-review.md#10-整改独立复核2026-11-19第二轮) | D23–28 实际宿主、真实共享及双向转换 |
| 概览、管理、自助和逐主机核验 | E30–31 | `/console`、`/me`、控制轮询/原 ACK | [Web](../../../../packages/gateway/src/platform-web.ts)、[控制](../../../../packages/gateway/src/platform-control.ts) | [待整改复核](phase-e-review.md#7-整改复核记录) | 真实多设备与真实宿主 ACK |
| 制品、持久操作与对外分发 | E32–33 | `/console/releases`、`/v1/updates/apk/*` | [目录](../../../../packages/gateway/src/platform-release.ts)、[Web](../../../../packages/gateway/src/platform-release-web.ts) | [待整改复核](phase-e-review.md#7-整改复核记录) | 目标系统文件系统、现有 App 下载与旧服务接管 |
| 版本库存 | E34 | `/console/versions`、`/me/versions`、认证上报 | [库存](../../../../packages/gateway/src/platform-version.ts) | [待整改复核](phase-e-review.md#7-整改复核记录) | 安装态 Android、多个账号与主机 |
| 启用、回退、跨端证据 | E35–36 | [Gateway 运维](../../operations.md)和本交接 | 下文命令与验收步骤 | [待整改复核](phase-e-review.md#7-整改复核记录) | 授权环境、设备、部署与真实签名 |

本阶段实施期间已复核管理与版本上报、发布与恢复。首次独立验收及 E-01–E-08 整改后的实施方复跑见[阶段 E 独立验收 §7](phase-e-review.md#7-整改复核记录)。下列记录保留初次实施的命令和环境。APK 准入的最新结果以真实 SDK 签名夹具的整改复跑为准。下一轮独立结论以整改工作树与目标环境证据为准。

## 本次验证记录

命令从仓库根运行。隔离样本使用临时 SQLite、独立见证和 feed、测试账号、Ed25519 签名夹具及 loopback 监听。测试签名与 APK 格式夹具只用于验证目录和传输，设备安装仍按 Android 规则另行验收。

| 检查 | 实际结果与范围 |
| --- | --- |
| 构建和类型 | `pnpm build:bridge`、`pnpm build:gateway` 通过并重建 protocol、Bridge、Gateway 的 `lib`。`pnpm typecheck:gateway`、`pnpm typecheck:bridge`、`pnpm typecheck:app` 通过。早期并行构建遇到 `TS5033`，按顺序重跑通过。 |
| 产品回归 | `pnpm test:gateway` 119 通过、2 跳过，跳过项需要 Windows 文件符号链接权限。`pnpm test:protocol` 134 通过。`pnpm test:bridge` 585 通过、2 跳过，分别为安装态只读 catalog、需 `DSH_PHASE_A_RUNTIME_ROOT` 的安装态 JSONL 服务探针。解除沙箱限制后，协议与 Bridge 用标准命令复跑通过。App 合在单一进程时测试加载器互相影响，逐文件隔离检查与标准 `pnpm test:app` 复跑均 1955 通过。 |
| Chrome 157.0.8103.79 | 使用真实浏览器、仅绑定 loopback 的 HTTPS 测试代理和编译产物。390 px 下访问管理导航、表单、空状态、个人页、普通用户 403、真实文件控件、上传校验、发布、版本筛选、匿名下载和撤回。12 次浏览器 POST 通过 Origin 门。清单 501 字节，SHA-256 `a448aa3920ef62b6a3537202f3790a443c8a58d527b40921c3b10e3dda2ffc1a`。APK 492 字节，SHA-256 `27a0d7f7e13ac2f9695038d04421474c3c4a90fb49b668929662c58730f821f3`。独立 HTTPS 监听 HEAD 200、Range 206、管理页 404，撤回后两个监听的新清单和 APK GET 均 404。首轮 Chrome 沙箱启动受阻。解除限制后，首轮登录暴露 `Referrer-Policy` 导致 `Origin: null`，修正同源 HTML 策略后保留 Origin 精确检查，复跑全链通过。 |
| JS 导出 | `pnpm --filter @dsh-mobile/mobile export:android` 通过，Metro 908 个模块，生成约 12 MB Hermes bundle，位于 App 的 `dist` 输出目录。首次沙箱内 esbuild 子进程 `EPERM`，复跑通过。 |
| 文档和工作区 | `pnpm docs:check`、`git diff --check` 通过。审阅新增源文件、测试和生成物，保留开工前未跟踪探针。 |
| 发布工具 | `pnpm release:check` 通过。`pnpm test:release` 初次因临时 Git/Node 子进程 `EPERM` 失败，经授权复跑 34 通过。覆盖旧上传脚本拒绝、离线签名、临时仓库 tag 行为及独立版本。 |
| HTTPS 分发与 App 消费 | [Gateway HTTP 测试](../../../../packages/gateway/test/platform-release-web.test.mjs)使用 HTTPS/SPKI 核对清单原文、APK 字节、Range、同 ID 响应重试与撤回；[App 消费测试](../../../../apps/mobile/test/update.store.test.mjs)验证固定公钥、摘要和 404 行为，使用原生调用适配器。两者均使用隔离数据。 |
| APK 结构兼容 | 格式检查通过两个工作区已有的 Android 产物。它们是 `dev.dshmobile.app` 0.6.5 / 18 的旧本地文件。Release 66,165,873 字节，SHA-256 `4351526b80120ea5d0aa33a93158149b6fa2ce051016d73c35fb3cb579cc492b`。Debug 154,234,259 字节，SHA-256 `dff7b304ecf2c22ef961dc0a5c6c7d2252a5047df83502c474c2307611041888`。本阶段的 APK 构建、Android 安装签名和设备安装留待授权环境。 |

### 跨阶段场景证据

| 场景 | 本轮入口与可观察结果 |
| --- | --- |
| 非管理员和旧 token 写拒绝 | [平台发布 Web](../../../../packages/gateway/test/platform-release-web.test.mjs)用普通账号、错 Origin/CSRF、旧凭据提交，目录无变化；[历史 HTTPS 服务](../../../../packages/gateway/test/update-admin.test.mjs)用真实旧 token 访问四个旧写路径并核对原下载字节。 |
| 旧协议/schema 拒绝、信任重建 | [存储](../../../../packages/gateway/test/platform-storage.test.mjs)核对旧协议数据、未知 schema 及见证回退拒绝；[平台 HTTP](../../../../packages/gateway/test/platform-http.test.mjs)用两个独立信任根跑真实 HTTP 认证和登记，新信任拒绝旧 Web/App 凭据，原工程和会话文件保持逐字节一致。 |
| 逐登录撤销、共享收件人失权、模式中限制推进 | [控制](../../../../packages/gateway/test/platform-control.test.mjs)和[平台 HTTP](../../../../packages/gateway/test/platform-http.test.mjs)复跑签名轮询和逐登录撤销、两个主机不同 ACK，以及旧在途模式后续限制推进。Bridge 与 App 的测试覆盖隔离共享权限、会话通知和退役行为，目标宿主和 Android 实际通知留在 C20、D23–28 验收。 |
| 发布与撤回崩溃恢复 | [发布回归](../../../../packages/gateway/test/platform-release.test.mjs)覆盖持久准备后退出、制品写失败、切换前后退出、数据库结算失败、响应丢失与暂存清理，逐项对照账本、审计、live 和下载。[双管理员 HTTP 回归](../../../../packages/gateway/test/platform-release-web.test.mjs)让发布和撤回竞争同一 feed 修订，只有获胜操作生效，另一操作收到 409，再依据获胜操作核对下载响应。进程退出验证进程被终止后可重新读盘并恢复，Windows 同步文件本身。目录项断电耐久性和目标存储由部署环境验证。 |

## 真实环境验收门槛

- **A-04** 需要目标 Mac mini 与 Tailscale Serve、两部目标 Android（至少覆盖受支持 Android 版本和生产 ROM）、同 Tailnet 的测试账号和隔离 Gateway origin。先验证 Serve HTTPS/正确与错误信任材料，再测试 App 内嵌 Tailnet 登录、Wi-Fi/蜂窝交接、锁屏/回前台、进程重启、退出 Tailnet。对照握手、控制游标和资源隔离；错误信任、撤销和不匹配 schema 必须拒绝。
- **A05-01～12** 均继续开放。需在目标 DSH、真实扩展 provider、临时宿主工程与会话根中按下表核对，记录精确版本、磁盘/进程观察和桌面及其他插件的行为。早期探针和 D 的隔离 Provider 结果见[阶段 A 证据](phase-a-evidence.md)和[阶段 D 独立复核](phase-d-review.md#105-ac-门槛与真实环境复核)。
- **C20** 通过目标 Mac Serve、真实 Android 内嵌 Tailnet 与真实目标 Bridge 完成新信任/登记/独享访问。逐登录撤销时，同机另一登录保持正常，撤销登录的连接、通知、文件、缓存和 Headless 动作全部退役。冷启动与真实系统通知点击均复测。
- **D23–28** 用管理员、owner、共享收件人、外部账号至少四种身份，以及真实宿主和两部手机，完成共享授权/撤销与实际对象访问。验证独享→共享、共享→独享两方向，限制性操作在模式在途时先到达本机围栏，旧会话由合法 CAS 首次分配。发生未知创建或 ACK 丢失，核对原 ID 和本机产物、ACL、游标。
- **E 发布恢复** 在部署目标文件系统复测同一 feed 两管理员竞争、重启与复原，核对生产拓扑的写者退出、下载 origin 与 SPKI、清单/字节摘要、撤回与新请求 404。需要经授权的部署窗口、App 安装签名和更新签名操作。隔离夹具使用测试密钥和临时根。整机断电、存储控制器写缓存与跨机器复制耐久性需要目标环境另验。

### A05 目标宿主逐项通过条件

| 条件 | 观察点与通过标准 |
| --- | --- |
| A05-01 | 识别物理根、所有宿主进程及协议/Provider；同根不兼容或未加围栏的写者拒绝服务。 |
| A05-02 | 冷热清单与真实权威一致；保留、删除、镜像、未知格式及无工作区对象不被误投影。 |
| A05-03 | 启动核对宿主、扩展、根、schema、围栏和恢复能力的精确组合；错配在准入前拒绝。 |
| A05-04 | 验证所有入口，包括桌面、本地 API 和其他插件；每个对象访问都经过适用协调边界。 |
| A05-05 | 所有业务写与权威围栏使用同一提交顺序；外部写者和旧运行代际无法越过围栏。 |
| A05-06 | 创建、重试、冲突和重启都保留原操作 ID；未知结果按原 ID 查询，不重复生成会话。 |
| A05-07 | ACK 仅在权威归属、修订及副作用终结后生效；用实物及账本对账。 |
| A05-08 | 在途业务期间注入登录或共享撤销；限制推进后禁止过期主体继续读写、收事件和下载。 |
| A05-09 | 停止、排空、刷新及依赖动作遵守围栏；目标工作实际停止或终结后才确认。 |
| A05-10 | 启动恢复核对绑定、未知副作用及现场；凭原 ID 补结算或保持隔离。 |
| A05-11 | 注入真实事务与文件副作用之间的崩溃；确认各窗口的 ACL、锁与宿主数据一致。 |
| A05-12 | 在正式支持的 DSH/Provider/OS 组合上复跑整套场景，签署支持结果并保留可复查证据。 |
