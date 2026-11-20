# 阶段 E 独立验收与 A–E 总验收

状态：2026-11-19 首次验收，待原实施会话整改。适用于本报告所列工作树。后续复核在末尾按原编号追加原反例、命令和结果，保留本次结论。2026-11-19 追加 7.3 独立复核（adb 以外）结论。

## 1. 三项决策

1. **E 工程交付不通过。** 隔离环境可使用浏览器账号激活、登录、概览导航、用户和设备页、审计查询及 App 发布页面。实际 HTTPS 客户端已取得与已发布清单相符的 APK，撤回后新请求返回 404。隔离文件系统和 SQLite 已复跑切换后恢复、原 ID 对账与确认分歧后的冻结。控制台仍有原 ID 无法查询和按账号遗漏操作的问题，发布校验与异常恢复还有 E-03 至 E-06。
2. **A–E 真实端到端未完成。** 本次复现 Windows + Chrome + 当前生成的 Gateway + 独立回环 HTTPS 下载，以及回环 Gateway + Bridge 进程和签名手机主体夹具。SDK 验证了实际下载的测试签名 APK。目标 Android、目标 Mac/Serve、真实宿主 provider 的组合仍待 A-04、A-05、C20、D23–28 和 Android 系统级退役复验，实际升级和生产源接管待验证。
3. **生产只读分发具备条件，范围限于独立只读监听和已批准、可重新核对的不可变快照。** 控制台仅登录、自助与只读审核具备受限启用条件。完整控制、发布写入、真实独享、真实共享和双向转换继续阻断。生产流量切换的实际 origin、SPKI 和下载仍须现场核实。

## 2. 基线与证据

- 工作目录 `D:\dev\agent_dev\dsh-mobie-control`，`master` 相对 `origin/master` 领先 6，HEAD `64c1107a8be8e564e08c0ac26271e694f7da934b`。开始时无暂存修改，69 个已跟踪文件有未暂存差异，增 2,313 行、删 5,993 行。范围包括 Gateway Web、控制、发布、库存与 schema、App/Bridge 上报、协议导出、工具及当前指南。67 个既有未跟踪文件包括 E 交接、Gateway 新模块源码与 JS/声明、协议版本类型及生成物、三组 Gateway 测试与 APK fixture，另有 33 个历史 Bridge Probe 样本。验收仅新增本报告并更新索引。临时脚本、签名、下载、SQLite 和浏览器 profile 在 `.tmp/phase-e-independent/`，未加入交付。
- Windows NT `10.0.26200.0`、PowerShell `7.7.0`、Node `24.14.1`（`node:sqlite`）、pnpm `11.7.0`、Chrome `157.0.8103.79`、本机 DSH CLI `0.2.2-rc.1`、JDK 17、Android SDK Build Tools `36.0.0`。`adb devices -l` 无设备。无已获准且可用的目标 Mac/Serve、真实双手机业务组合、生产分发或生产制品凭据。
- Chrome 验收直接加载工作树生成入口，由回环 TLS 代理承接表单，经独立 HTTPS listener 对照分发。使用临时证书及精确 SPKI，不使用系统 CA 已通过作为结论。发布断点测试运行 TypeScript 模块、真实文件与 SQLite，其中包括独立进程退出。未重建用户工作树产物或验证生产包一致性。

| 实际生成入口 | SHA-256 |
| --- | --- |
| [Gateway server](../../../../packages/gateway/lib/platform-server.js) | `1eb09221be68acdd6868b1f63ed63f17a20aa9860fb377ce064702e073750c64` |
| [Gateway release](../../../../packages/gateway/lib/platform-release.js) | `e938b991daafc83a25d07d540deae2005b2a3ee7274d2737f9d40bceae842` |
| [Protocol index](../../../../packages/mobile-protocol/lib/index.js) | `4fe8a5ba8e21b0b47df6e701c0a01fc79f6282887ba515a66f10fa14ee62e5af` |
| [Bridge index](../../../../packages/dsh-mobile-bridge/lib/index.js) | `cebf5f3b669099e68b76b22ab7def5c0ee2730c949a4eb7c2f444d605c25e570` |

基线参考[主设计工作项 30–36](../unified-platform-user-permissions.md)、[E 实施交接](phase-e-evidence.md)、[网关运维](../../operations.md)、[发布规范](../../../releases.md)和[部署指南](../../../../deploy/README.md)。历史测试计数及截图只作定位，A–D 结论的引用范围见第 5 节。

## 3. 执行记录

命令在仓库根目录运行。通过项按实际入口记账，失败的验收反例见第 6 节。

| 命令或操作 | 结果 |
| --- | --- |
| `git log -1 --format='%H %s'`、`git status --porcelain=v1 -uall`、`git diff --stat`、`git ls-files --others --exclude-standard`、`Get-FileHash` | 通过，确定上述基线及生成物。 |
| `pnpm typecheck`、`pnpm typecheck:app`、`pnpm test:protocol` | 类型检查通过，协议 134/134。早期进程隔离因 `spawn EPERM` 未执行断言，随后复跑通过。 |
| `node --test --test-isolation=none packages/gateway/test/platform-storage.test.mjs packages/gateway/test/platform-identity.test.mjs packages/gateway/test/platform-fixed-domain.test.mjs` | 42/42，未来 schema 零写入、见证高水位、并发引导、最后管理员与固定域授权夹具。 |
| `node --test --test-isolation=none packages/gateway/test/platform-control.test.mjs packages/gateway/test/platform-http.test.mjs packages/gateway/test/platform-version.test.mjs` | 25/25。另用 `node:module.registerHooks` 在隔离双主机 HTTP 夹具运行原 ID/账号审计与 Presence 反例，见 E-01、E-02、E-07。 |
| `node --test --test-isolation=none apps/mobile/test/platform-gateway.test.mjs packages/dsh-mobile-bridge/test/platform-plane.test.mjs` | 10/10，App 设备报告及 Bridge 注册报告路径。 |
| `node --test --test-isolation=none packages/dsh-mobile-bridge/test/phase-d-gateway-integration.test.mjs` | 1/1，实际回环 Gateway/Bridge 的首次分配、ACL、fork 与撤销，手机和 provider 使用夹具。 |
| `node --test --test-isolation=none packages/gateway/test/platform-release.test.mjs packages/gateway/test/platform-release-web.test.mjs tools/release/publish.test.mjs tools/release/upload.test.mjs apps/mobile/test/update.store.test.mjs` | 62/62，发布授权、文件/SQLite 断点、并发、暂存、下载及 App 拒绝异钥。以 `--test-name-pattern='exact App target\|canonical release root\|divergent live bytes'` 单独复跑三个用例，3/3。 |
| `node --test --test-isolation=none packages/gateway/test/update-admin.test.mjs` | 1/1，旧 Bearer 路由无法修改旧只读服务。 |
| `node --test --test-isolation=none --test-name-pattern='independent' .tmp/phase-e-independent/recovery-boundaries.mjs` | 3/3，含两条反例观察，断言锁定现存缺陷，验收结果失败。真实文件和 SQLite 重开复现 E-03、E-04。 |
| `node .tmp/phase-e-independent/browser.mjs` | 通过。Chrome 正常表单提交并跟随页面，独立 listener 核对下载。早期 Crashpad 权限失败及脚本等待页面重载问题已通过复跑排除。 |
| `node --input-type=module -e …`，用 `DatabaseSync` 只读打开 Chrome 夹具关闭后的 authority 文件 | 通过。执行 `SELECT operation_id,host_id,revision,ack FROM platform_control_outbox WHERE operation_id=?`，核对原手机授权 ID 的 `ack.status`、`ack.resultRevision` 和 `ack.resultDigest`。 |
| `aapt2 link`、`keytool -genkeypair`、`java -jar apksigner.jar sign`、下载后 `Get-FileHash`、`java -jar apksigner.jar verify --verbose`、`aapt dump badging` | 通过。自建无代码 APK `org.example.cetusacceptance`，临时 RSA 签名的 v2、v3 均验证成功，实际 `versionCode=7910`、`versionName=79.1.0`。 |
| `node packages/gateway/lib/cli.js platform-init`、`platform-bootstrap`、`platform-status`、`platform-audit --limit 5` | 通过。使用新 authority、独立 witness 和测试 Ed25519，返回 schema 4 和引导审计，抑制一次性凭据输出。浏览器单独用 `startPlatform` 走新目录和独立分发启动。 |
| `adb devices -l` | 成功枚举，设备列表为空。跳过真实安装、锁屏、换网、原生退役、目标 Serve 与宿主恢复。 |

各测试运行零框架跳过。Chrome 点验完成管理员激活登录、概览定位、创建普通用户、一次性凭据只在发放页显示、设备页、按账号查询审计及发布表单。普通用户使用独立浏览器会话激活并登录，首页显示自身身份和版本入口，访问用户/发布管理返回 403。另一次 Chrome 运行通过实例与手机审核、启用成员、手机授权的正常表单。Bridge 夹具以签名协议轮询并逐条 ACK。浏览器显示 `policy authorization current` 后，关闭 Gateway，从 SQLite 只读打开 `platform_control_outbox`，按原授权 ID `op_5A3SiexDUt2cTh_8raStQg` 查询到主机 `h_11111111111111111111111111111111` 的 `applied`、修订 4 和结果 SHA-256 `1a334b593906df10f7619cc7fc6e75afc26ef75525d7a522614c4399d96aac24`。双账号个人范围的交叉检查来自独立 HTTP 夹具。正常账号用例与服务端 Origin/CSRF、actor、并发最后管理员检查分开运行。内容边界来自控制台最小元数据投影及 Bridge ACL 夹具，未做真实宿主正文/文件验收。

### 3.1 下载和撤回证据

Chrome 以管理员新建草稿，上传 APK 和离线 Ed25519 清单，校验后提交 `op_gpiaWHphY4yyqfBwr4KWfA`。暂存期间匿名 APK 请求返回 404。发布后独立 HTTPS listener 返回与离线文件相同的清单字节，SHA-256 为 `5ef72774393f38e89cd370910e45ec2f42659defd6ffbe749f7c1bde9222b81c`。下载文件 8,536 字节，独立落盘和 SDK 核验的 SHA-256 为 `ec024aca6b1260efc1c0b6897ed2a52630af51c8dd5de7d20e8598fbff2ef386`，与清单一致。HEAD 200、空响应体且长度 8,536。Range 206，前 32 字节与源文件一致。独立监听 `/console/releases` 返回 404。Chrome 提交撤回 `op_QfLK9AsOdojAu8Td_BwJlw`，清单 URL 与同一 APK URL 均返回 404。

Bridge/Gateway 代表性 target 在[目录测试](../../../../packages/gateway/test/platform-release.test.mjs#L275)核对兼容字段、制品 SHA-256 或 OCI digest、多个 target 与同 target 换摘要拒绝。该路径登记引用，由实际制品源负责下载，未访问外部制品站或 registry，也未部署这些 target。[发布 Web 测试](../../../../packages/gateway/test/platform-release-web.test.mjs#L105)复核普通用户和无效 Origin，[旧入口测试](../../../../packages/gateway/test/update-admin.test.mjs)复核保留的旧路由，[脚本](../../../../tools/release/upload.mjs)仅输出退役说明。旧 CLI 无发布写命令，离线签名只生成本地文件。真实切换前仍需核对进程、卷和其他写者。

### 3.2 文件与 SQLite 恢复

| 故障窗口 | 观察结果 |
| --- | --- |
| App live 已切换，最终 SQLite 提交/响应中断 | 注入 before-commit、after-commit、after-witness 时返回 `release/unknown`，公开清单保持目标字节，同 ID 复试为 `reconciled`，发布审计一条。另一个子进程在切换后 `exit(77)`，重开按原 ID 收敛，公开清单和 APK 与目标一致。两个测试分别证明提交断点和进程重启。 [实际断点](../../../../packages/gateway/test/platform-release.test.mjs#L472) |
| 撤回切换后，中断最终记录或响应 | SQLite 尚为 `published`，两个公开 URL 已 404。关闭/重开后原撤回 ID 为 `reconciled`，状态为 `withdrawn`，发布和撤回审计各一条。 [撤回断点](../../../../packages/gateway/test/platform-release.test.mjs#L487) |
| live 保持 previous | 受控文件替换失败，去除占位后重开，从同 ID 继续，审计一条。另复跑多阶段断点及过期候选，未到 live 的过期 App 候选失败，公开清单仍 404。 [previous 与过期](../../../../packages/gateway/test/platform-release.test.mjs#L440) |
| 已读到的 live 与 previous/target 均不同 | 保留人工写入的不同字节，原 ID `unknown/live-diverged`，App 公开入口 503，拒绝新写，Bridge feed 仍可操作。临时读失败路径另记 E-04。 [分歧冻结](../../../../packages/gateway/test/platform-release.test.mjs#L542) |
| 两管理员用相同旧修订，或同 ID 更换参数；清理与重试 | 两账号并发提交分别得到 303 和 409，使用同 ID 不同参数冲突。重复同请求只有一次效果。重开清理无引用暂存，保留已引用对象并修复候选。入口和磁盘观察来自不同测试。 [并发](../../../../packages/gateway/test/platform-release-web.test.mjs#L164) [暂存](../../../../packages/gateway/test/platform-release.test.mjs#L364) |

Windows 的进程退出测试覆盖此文件系统上的关闭重开，目标卷断电、目录持久化及大制品并发 HEAD/Range 时延尚无证据。文件打开后在同一描述符上核验并传输，下载字节与库记录均纳入判定。 [只读返回](../../../../packages/gateway/src/platform-release-public.ts#L80) [文件刷新](../../../../packages/gateway/src/platform-release-files.ts#L25)

## 4. E30–36 验收矩阵

| 工作项 | 首次结果 | 实际范围、缺口 |
| --- | --- | --- |
| E30 管理 Web | 有条件通过 | 浏览器入口、账号、设备页、个人身份、按 ID 查询与角色拒绝已见。HTTP 覆盖服务端授权、Origin/CSRF、一次性凭据、真实 actor；SQLite 覆盖最后管理员。实例和手机审核、成员及手机授权在浏览器完成，逐操作 ACK 由签名主机夹具提交。普通用户跨账号拒绝由浏览器与 HTTP 验证，按账号审计缺项见 E-02。 |
| E31 控制与首次分配 | 不通过 | 双主机逐个签名 ACK 与离线/未证实、同 ID、较高修订及不同操作隔离、修订冲突、清单过期、已归属拒绝与首次分配 CAS 在 HTTP/Bridge 夹具复跑。原 ID 存在结果孤岛，按账号漏审计，见 E-01、E-02。只给管理端会话最小元数据。 |
| E32 发布和授权 | 不通过 | 浏览器实测 App 发布、撤回及实取字节。旧 token、普通用户、跨 Origin 拒绝与多 target 通过隔离套件。签名信任跨重开、APK 内版本元数据、APK 包签名准入见 E-03、E-05、E-06。 |
| E33 恢复 | 有条件通过 | 文件/SQLite 常规故障矩阵实跑，原 ID 与实际下载互证，确认不同摘要停写并保留现场。临时无法读取标记误判为确认分歧，见 E-04。 |
| E34 库存、兼容、分发 | 有条件通过 | 广播发布状态、设备最后安装报告、报告时间、主机联系和兼容字段有独立来源；协议、App/Bridge、Gateway 复跑账号/设备/公钥绑定及去重。撤回停止下载，已装版本由历史报告继续显示。DSH 只有库存与兼容，无发布或远程升级。主机在线判断分裂，见 E-07。 |
| E35 启用、回退与集成 | 有条件通过 | 新目录和独立见证 CLI 确立，回环表单及只读分发启动；夹具核对旧绑定拒绝、未来 schema 零写、旧主库高水位拒绝、原 ID 恢复。目标宿主目录保留与平台退役还没有完整现场演练。部署入口有冲突，见 E-08。 |
| E36 多设备、指南与产物 | 未完成 | 工作树 JS/声明及 Chrome 实际加载物已核对，A–D 门槛保留。设备列表为空，生产镜像、目标 DSH/Android 和真实分发组合留待验收。 |

库存输入为 App 安装报告及 Bridge 注册、poll/ACK；最后版本报告与接触时间各自更新，匹配由主体和绑定公钥判定。中心目录提供“可下载”和兼容声明，签名报告提供“最后上报版本”，撤回没有改写安装记录。未上报在 schema 迁移和专门单测复跑。完整的两台实机一旧一离线并跨撤回组合仍待点验。 [库存实现](../../../../packages/gateway/src/platform-version.ts) [库存测试](../../../../packages/gateway/test/platform-version.test.mjs)

## 5. A–E 总验收与生产门槛

| 阶段 | 工程证据 | 真实能力及最低复验 |
| --- | --- | --- |
| A | A 独立复核的条件结论保留。协议复跑 134/134，含安全整数时间 oracle，对 A-11 补充当前协议证据。A-12、A-13 未按原范围复跑，不改原结论。 | **A-04** 在授权 Mac 上运行目标 Serve，使用实际 Android 内置 Tailnet 访问固定 HTTPS origin，检查系统 CA、SNI、路由/重定向及旧连接代次拒绝。**A-05 / A05-01–12** 核对同一原持久域、完整库存、生产 provider 启动、全部入口和写者、原 ID、可信提交/ACK、并发撤销、生命周期围栏、恢复、崩溃持久化和整体组合。 [A 独立复核](phase-a-review.md) [A 路线复核](phase-a-route-review.md) |
| B | B7–13 隔离通过，B-01/B-02 按原复核关闭。E 复跑身份、固定域、见证、角色及最小控制路径。 | 随 A-04/A-05 真组合验证。须先确立生产 HTTPS、信任和见证，再复查设备绑定、逐主机 ACK 和实际同步。 [B 独立复核](phase-b-review.md) |
| C | 原始 C 不通过，D §10.5 的 C-01–10 整改通过仅限其隔离范围。E 加跑旧绑定拒绝、授权和安装报告。 | **C20** 目标 Mac/Serve、实际 Android、实际 Bridge pinned v3，走登记→租约→直连→离线→续期→逐登录撤销→换号。现场检查冷启动、Headless、通知清单/点击动作及在途访问退役；含锁屏、进程被杀与恢复。复核 **C-H1–H7** 的生产宿主同域证据与崩溃前后原 ID。 [C 首验](phase-c-review.md) [D 对 C 的补充](phase-d-review.md#105-ac-门槛与真实环境复核) |
| D | §10.6 隔离有条件，D-01–09、D-13 的原隔离结论保留。D-10–12 条件关闭保留。复跑回环 Gateway/Bridge 的首次分配及 ACL。 | **D23–28** 目标 provider、至少双手机和真实 owner、收件人、未授权访问者、管理员。逐项检查双向转换与并发撤销，初次分配与未知保持原 ID，列表/历史/子对象 ACL，通知实时与重放退役，附件/预览/缓存及在途 IO，审批或答题竞争的真实 actor 和幂等。D-10–12 的真实通知、文件、UI 仍需现场。 [D 独立复核 §10.6](phase-d-review.md) |
| E | 本次不通过，正常账号页面、匿名下载及故障矩阵有隔离证据。 | Android 系统级退役、生产 App 下载/安装更新、原发布源 SPKI 及真实写者切换仍待验证。首启和回退的宿主业务目录保留须在目标组合证明。 |

| 生产功能 | 判定 | 理由及解除标准 |
| --- | --- | --- |
| 管理控制台登录、自助与只读审核 | 具备条件 | 可在受控管理域开放已点验的登录、自助与只读审核页面。当前操作详情与账户审计有已知漏项，完整控制、授权和按账号审计待 E-01/E-02 整改并复跑双主机原 ID。 |
| 只读分发 | 具备条件 | 限单一独立监听、已批准快照和受控目录。切换前在目标 origin 核对 SPKI、签名、已发布清单原文、APK SHA-256、HEAD/Range 及旧路径摘除。 |
| 发布写入 | 继续阻断 | E-03–E-06、E-08 整改后按原 ID 复跑和重开。核实发布签名边界、临时 I/O 安全对账及新旧写者权限，按既有 App pin 验证实际源。 |
| 真实独享 | 继续阻断 | A-04、A-05、C20、C-H1–H7 及系统级退役通过，在真实持久域复验。 |
| 真实共享 | 继续阻断 | 独享共用信任/宿主门槛满足后，真实身份组合通过 D24–28、D-10–12。 |
| 独享↔共享双向转换 | 继续阻断 | A-05 和 D23–28 通过，保留逐主机相应修订的事实、精确 ACK 和在途撤销记录。 |

隔离回退已验证未来 schema 在 rollback journal、活动 WAL、已关闭 WAL 下拒绝修改，独立见证拒绝旧主库，旧绑定与旧证明被新协议拒绝。现场最小回退复验沿运维指南停止远程准入与发布写流量，备份实际宿主文件及当前库，独立见证留在恢复域外，使用旧备份确认高水位拒绝，按原 ID 核对未知，重新登记确认旧绑定仍无效，最后比对宿主资料和实际下载基线。目标 Mac/Android 和现用分发源未接入本次演练。 [隔离回退](../../operations.md#回退前检查)

## 6. 首次问题记录

| 编号、严重度 | 定位及最小复现 | 用户影响 | 可验证整改标准 |
| --- | --- | --- | --- |
| E-01 P2，运行时复现 | App 正常注销，独立手机登录保持可用，Bridge 对单登录移除提交签名 `applied` ACK。审计显示 `Bridge applied` 且无结果摘要，从原交付 ID 进入 `/console/operations/<id>` 返回 404。单次限制生成交付而未形成能被详情和审计完整查询的记录。 [注销与投影](../../../../packages/gateway/src/platform-auth.ts#L621) [交付](../../../../packages/gateway/src/platform-control.ts#L976) [查询](../../../../packages/gateway/src/platform-control.ts#L398) | 管理员无法证明该次注销在指定主机生效，审计页面有状态提示但缺少结果证据。 | 双主机持有效租约，一台 ACK、一台离线或未知。重开后原 ID 可查到两台各自修订、状态、时间及结果摘要。另一操作或较高修订的 ACK 不替代原 ACK，另一登录保留。 |
| E-02 P2，运行时复现 | Admin B 撤销用户 A 手机。按原 ID 检索可见，按用户 A 账号检索漏掉提交和 ACK。注册 ID 写入操作，审计按账号查询未关联登记属主。 [表单](../../../../packages/gateway/src/platform-web.ts#L168) [控制提交](../../../../packages/gateway/src/platform-control.ts#L636) [审计](../../../../packages/gateway/src/platform-console-audit.ts#L42) | 用户失去设备权限后，管理者从受影响账号追查得出不完整时间线。 | 从所属账号、管理员、两台受影响主机及原 ID 查询批准和撤销，均能看到对应范围内的原提交、真实 actor 和逐主机结果，审计保持最小元数据。 |
| E-03 P2，运行时复现 | 用测试公钥 A 校验实际测试签名 APK 的草稿，停止实例，重开时配置 B，再提交原草稿。原操作为 `reconciled`，公开端仍返回 A 签名的清单字节，App 异钥拒绝已在独立套件验证。清单校验持久化时间与过期，提交沿用其状态。无公钥重开属于同一代码路径，尚未单独复跑。 [公钥加载](../../../../packages/gateway/src/platform-release.ts#L106) [校验记录](../../../../packages/gateway/src/platform-release.ts#L249) [提交](../../../../packages/gateway/src/platform-release.ts#L319) [CLI](../../../../packages/gateway/src/platform-cli.ts#L41) | 运维可能看到发布成功，当前信任配置的 App 拒绝该清单，已 live 或中断操作也可能继承旧校验证明。 | 用 A→A、A→B、A→无钥覆盖已校验草稿、live、切换前/后 pending。异钥须启动拒绝或显式可信交接，在公开流量开放前使可下载清单与目标信任一致。 |
| E-04 P2，运行时复现 | 在 live 切到 target 后中断，重开时对该标记的文件打开注入暂时 `EBUSY`。移除注入后再次重开，live 字节未变，原操作仍为 `release/live-diverged` 且 feed 冻结。读失败与确认不同摘要使用同一冻结路径。 [文件读取](../../../../packages/gateway/src/platform-release-files.ts#L504) [恢复](../../../../packages/gateway/src/platform-release.ts#L437) [冻结](../../../../packages/gateway/src/platform-release.ts#L493) | 短暂文件故障可能长期停写，按运维指南恢复访问权限后仍无法正常补账。 | 注入一次可恢复读错误，故障期间拒绝写和不确定的读取，保留原 ID 与盘面。权限恢复或重启后用真实摘要按同一 ID 对账一次。真实不同摘要继续永久冻结并保留现场。 |
| E-05 P2，代码路径确认 | 验证缺少 APK `android:versionCode` 的实验室打包产物。解析允许返回 `undefined`，Gate 接受该分支，并用声明值推高发布高水位。本次实际签名 APK 的 7910 一致，缺字段用例尚未运行。 [解析](../../../../packages/gateway/src/platform-release-files.ts#L152) [准入](../../../../packages/gateway/src/platform-release.ts#L281) [高水位](../../../../packages/gateway/src/platform-release.ts#L319) | APK 实际构建号无法证明，可能出现安装失败及错误抬高更新门槛。 | 缺字段与不匹配均拒绝，库的发布状态、feed 和高水位保持不变。合法 APK 的实际可支持构建号等于清单值。 |
| E-06 P2，既有测试路径及代码确认 | [发布测试夹具](../../../../packages/gateway/test/fixtures/apk-zip.mjs)生成 ZIP 和二进制 AndroidManifest， [正常发布路径](../../../../packages/gateway/test/platform-release.test.mjs#L152)用其加有效 Ed25519 清单进入 live。Gateway 校验清单签名与 APK 字节/格式，缺少 Android 包签名和预期发布证书检查。独立 SDK 对本次真测试签名包验证通过，属于下载侧证据。 [准入](../../../../packages/gateway/src/platform-release.ts#L281) [设计](../unified-platform-user-permissions.md) | 管理员可发布经清单签名认可但 Android 无法安装，或无法覆盖已安装包的字节，导致更新中断。 | 用正常测试制品分别验证有受信包签名、缺包签名及签名主体不符，合法包可发布，后二者无法入 live 或推进高水位。若设计将包签名门禁置于离线签发，须明确门禁位置并用端到端证据证明这两类包无法通过交付准入。 |
| E-07 P3，运行时复现 | 双主机夹具推进到最后接触后 60 秒，第二台主机操作卡片显示离线，Bridge/DSH 库存仍显示 `Reported`。控制台使用进程内 60s 联系窗口，库存使用持久 `lastSeenAt` 的 90s 窗口，签名会话库存报告仅更新前者。 [控制联系](../../../../packages/gateway/src/platform-control.ts#L303) [库存状态](../../../../packages/gateway/src/platform-version.ts#L147) [库存页](../../../../packages/gateway/src/platform-release-web.ts#L185) | 管理员排查一项未生效操作时会从不同页面获得不同在线提示。 | 对同主机在 60s 和 90s 边界、签名会话报告后、重开后比对两页。统一在线依据，或明确各自联系来源和时间窗，版本报告新鲜度维持独立。 |
| E-08 P2，文档复现 | 当前部署步骤仍要求隧道上传、原子激活及旧 CLI 口径，页末又要求通过新版 Web 并隔离发布根。按前面的运维入口走会指向已退役路径。 [当前段落](../../../../deploy/README.md#L37) [阶段 E 段落](../../../../deploy/README.md#L97) [切换手册](../../operations.md#发布写者与下载接管) | 值班者可能在切换时保留旧写任务或误用旧目录，破坏单写者和撤回结果。 | 从部署首页只沿当前路径走一次隔离切换，列明旧进程、脚本、卷、账号权限及旧端点摘除。证明旧路径无写、新根唯一写者，并用原 URL 核对撤回后的实际 HTTP。 |

## 7. 整改复核记录

首次结论保留。E-01 至 E-08 交原实施会话。复核在本节追加日期、改后 HEAD 或工作树、原编号、原反例和原 ID、实际命令、盘面与 HTTP 证据、通过或仍失败。真实环境缺口继续沿用 A-04、A-05、C20、C-H1–H7、D23–28 和 D-10–12。此次未进行真实发布、打 tag、部署或设备升级。

### 7.1 实施方整改复跑（2026-11-19）

基线 `64c1107a8be8e564e08c0ac26271e694f7da934b` 加整改工作树，Windows、Node 24.14.1、pnpm 11.7.0。沿原反例重跑并增加回归。结果用于下一轮独立复核，首次结论沿用。控制场景使用真实 Ed25519 签名、Gateway HTTP 和隔离宿主适配器。发布场景使用测试签名、独立目录与 TLS 监听、Android SDK Build Tools 36.0.0 和 JDK 17。

| 编号 | 整改与实施方复跑结果 |
| --- | --- |
| E-01 | 通过。两个宿主持有被注销登录的有效租约，原交付 ID 均可从控制台查询。一个先 `applied`、一个 `unknown`，后者的更高无关修订不能补生效证据。重启后逐主机核对签名 ACK 的修订、时间和摘要，迟到确切 ACK 仅更新原交付，历史仍可查。第二次 App 登录的租约继续可用。见[双主机 HTTP 回归](../../../../packages/gateway/test/platform-http.test.mjs)。 |
| E-02 | 通过。沿同一 HTTP 场景，从登记属主、管理员、两台主机和批准/撤销 operationId 检索。提交显示实际管理员，ACK 显示签名宿主，记录均保留受影响账号。按主机过滤只显示对应交付，输出不包含公钥、指纹、登录凭据与手机登记标识。 |
| E-03 | 通过。发布根原子记住清单验签公钥指纹。对已固定和尚未固定密钥的目录分别复跑已校验草稿、已 live、切换前和切换后 pending。A→A 保留可信历史和原操作，A→B 与 A→无钥在开放监听前失败。未固定的旧目录先重验可验证的历史清单及在途记录。见[发布回归](../../../../packages/gateway/test/platform-release.test.mjs)。 |
| E-04 | 通过。注入 `EBUSY`、检查后消失及重启窗口。实际 live 暂时不可核实时，下载返回 503 且不发代表内容的 ETag，保留原操作。访问恢复后同一操作补结算一次，字节与审计对齐。可确定的摘要分叉仍冻结对应 feed。 |
| E-05 | 通过。真实二进制清单缺 `android:versionCode` 或与更新清单值不符时拒绝。拒绝前后比较草稿状态、是否进入 live 及 `maxVersionCode`。SDK 签名正例覆盖实际构建号一致。 |
| E-06 | 通过。正常 APK 准入需 Android SDK 包签名验证成功且唯一签名者匹配配置证书。真实 SDK 夹具通过，未签名、签名后字节被改及错误签名者均拒绝，保留原高水位。当前准入要求唯一预期证书，含证书轮换谱系的 APK 需另行完成信任交接。验证记录绑定摘要、大小、构建号和证书。缺验证记录的旧草稿需重新校验，已有 live 或已切换的 pending 缺记录时保留现场并隔离分发。 |
| E-07 | 通过。签名库存报告刷新统一主机联系时间。控制和版本页在距报告 59.999 秒时均在线，在 60 秒和 90 秒均离线。Gateway 重启后均等待新的签名联系，并保留上次上报时间。版本上报状态单独展示。见[版本库存回归](../../../../packages/gateway/test/platform-version.test.mjs)和双页 HTTP 检查。 |
| E-08 | 通过。沿[部署入口](../../../../deploy/README.md)和[接管手册](../../operations.md#发布写者与下载接管)核对实例、脚本、权限与停机顺序。临时旧 TLS 监听的有效 Bearer 写返回 410，向新 Web 写提交返回 401，旧清单和 APK 字节保持。新目录预发布后停掉旧监听，新监听接管原端口和 SPKI，原 URL 返回新清单及既定 APK 字节，撤回后同一 URL 两个新 GET 都是 404。见[实际 HTTPS 接管回归](../../../../packages/gateway/test/platform-release-web.test.mjs)。目标环境服务账号、卷权限和进程清点留待安装态执行。 |

真实 Chrome 沿首次独立验收探针复跑控制、正常文件上传、发布、原 ID 查询、重启及撤回。发布原 ID `op_GY4MYVE76mF2oVdWJJH8PQ`，APK 8,536 字节，SHA-256 `ec024aca6b1260efc1c0b6897ed2a52630af51c8dd5de7d20e8598fbff2ef386`，签名清单 SHA-256 `b20fff411e4b07a672ff316820636c050c514734c90452bec992ba2921c7d7d8`。独立 TLS 监听 HEAD 200、Range 206。重启后原 ID、清单和 APK 保持一致。撤回原 ID `op_pQkvJF3wosCUpoJGsxNKxw`，两个新 GET 均 404。普通账号管理路径返回 403。Chrome 关闭时记录临时 service worker 数据库删除错误，业务和网络断言均通过。

双宿主注销复跑中，原 ID `op_W9v4xWbMHjD8wDjd9AldYQ` 的 `applied` 摘要为 `70a4fbc3fa200babc79472480050d4a5ef6c4f440b458449f6cc6ecea9192a57`，原 ID `op_B9qWXnCrC0JolLKJJ7bksA` 的 `unknown` 摘要为 `02a5e07dd5f78995c868b19271a0cb087f25131ae0ee478c6e9c08001f4c884c`。后者在重启后仍可按原 ID 核对，收到同一交付的终态 ACK 后变为 `applied`。

### 7.2 复跑命令

从仓库根执行。SDK 相关测试使用本地路径与预先生成的测试签名夹具。

```powershell
$env:APK_TEST_JAVA_PATH = 'D:\dev\jdk-17\bin\java.exe'
$env:APK_TEST_APKSIGNER_JAR = 'D:\dev\android-sdk\build-tools\36.0.0\lib\apksigner.jar'
node --test packages/gateway/test/platform-release.test.mjs packages/gateway/test/platform-release-web.test.mjs
pnpm typecheck:gateway
pnpm build:gateway
pnpm test:gateway
pnpm release:check
pnpm test:release
pnpm docs:check
docker compose -f deploy/docker-compose.yml config --quiet
git diff --check
```

发布目录与 Web 定向回归 53 通过。Gateway 全量 143 通过，2 项因 Windows 文件符号链接权限跳过，APK 校验用例均执行。发布工具 34 通过，版本检查、Gateway 构建与类型检查、文档和差异检查通过。Docker Compose 校验覆盖示例配置解析，未构建镜像、启动容器或安装 systemd 单元。真实宿主、Mac Serve、Android Tailnet、设备安装和生产接管条件继续沿用本报告和[阶段 E 总交接](phase-e-evidence.md)。

### 7.3 独立复核（2026-11-19，adb 以外）

本节由独立复核方在 §7.1 实施方复跑之后追加，仅覆盖不依赖设备（adb）的 E-01 至 E-08 代码与回归；真机、宿主与生产接管仍属真实环境缺口（A-04、A-05、C20、D23–28、Android 系统级退役等）。

- 基线：`master` HEAD `f2c5a359ae0665a886783945f9082e446d25796d`（阶段 E 实现提交），`git diff --stat` 空；仅 `data/gateway.sqlite`、[A-04 设备证据](phase-a-a04-device-evidence.md) 与 `tools/bridge-probe/phase-a-coordination-runs/*` 未跟踪。
- 环境：Windows NT `10.0.26200`、Node `24.14.1`、pnpm `11.7.0`、JDK 17、Android SDK Build Tools `36.0.0`；`adb devices -l` 为空，设备层项不在本复核范围。
- 方法：按第 6 节原反例逐条读改动源码并核对回归断言；随后用 `node --test` 直接复跑、`tsc --noEmit`（`packages/gateway`）做类型检查。因 pnpm 在无 TTY 下执行 `runDepsStatusCheck` 触发 `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`（要求 purge 后 `install --production`），故直连底层命令。
- 逐项结论（均确认关闭，代码与测试双证）：
  - **E-01**：`packages/gateway/src/platform-control.ts:398-422` `consoleOperation` 在操作账本过期时回退查 `platform_control_outbox WHERE operation_id=? AND parent_operation_id IS NULL AND kind='login-revocation'`，按 loginSessionId/accountId/revokedAt 重建逐主机 deliveries；回归 `packages/gateway/test/platform-http.test.mjs:1148-1183` 断言原交付 ID 详情含 Original delivery ID、逐主机 ACK 卡片、`env.restart()` 后仍可查、迟到确切 ACK 仅更新原交付。
  - **E-02**：`packages/gateway/src/platform-console-audit.ts:51-87` `affected_account = coalesce(r.account_id, revocationAccount)`，`LEFT JOIN platform_control_phones r` 关联登记属主；回归 `packages/gateway/test/platform-http.test.mjs:1201-1227` 断言按账号/管理员/主机/operationId 查询均含提交与 ACK 且带受影响账号，输出不含公钥、指纹、凭据与登记标识。
  - **E-03**：`packages/gateway/src/platform-release-files.ts:412` `pinUpdateKey` 持久化 `update_manifest_trust(singleton=1,fingerprint)`；回归 `packages/gateway/test/platform-release.test.mjs:738-739,775` 断言 `release/update-key-mismatch` 与 `release/update-key-unavailable`。
  - **E-04**：`packages/gateway/src/platform-release-files.ts:565 actual()`（`release/live-unreadable`）与 `:624 candidateInaccessible`（EACCES/EPERM/EBUSY），`platform-release.ts:544` 使瞬时读错上抛不冻结；回归 `platform-release.test.mjs:824`（live-unreadable）与 `:679`（live-diverged）。
  - **E-05**：`platform-release-files.ts:252` 缺 `versionCode`/`versionCodeMajor≠0` 拒绝，`platform-release.ts:425` 高水位 `versionCode-not-newer`；回归 `platform-release.test.mjs:327`。
  - **E-06**：新模块 `packages/gateway/src/platform-apk-signature.ts`（唯一签名者匹配 `certificateSha256`）+ `platform-release.ts:375/384/392` 记录并核对准入；回归 `platform-release.test.mjs:209` `release/apk-signer-mismatch`，含真实 SDK 正例。
  - **E-07**：`platform-control.ts:66-68`（`hostContactLifetimeMs=60_000`）、`:303-307`、`:537-551`，`platform-api.ts:329-330` 会话报告同时刷持久 `recordHostContact` 与内存 `noteHostContact`，`platform-version.ts:151-153` 版本页同一 `presence.hostContact` 且报告新鲜度用 `APP_OFFLINE_MS=86_400_000` 独立；回归 `packages/gateway/test/platform-version.test.mjs:78-139` 断言两页同源、重启后 `unobserved`、报告新鲜度独立。
  - **E-08**：`deploy/README.md` §1/§2 已改为 `platform-start` + `/console/releases` + `#发布写者与下载接管`，旧 token 写入口摘除与唯一写者说明就位，历史 §3.1 明确标注"当前分发版禁止按其中步骤配置业务接入"；`docs/gateway/operations.md` 存在 `## 阶段 E 启用与回退`、`### 发布写者与下载接管`、`### 回退前检查` 锚点，文档断言通过。
- 复跑结果：`node --test packages/gateway/test/*.test.mjs` 145 测试 / 143 通过 / 0 失败 / 2 跳过（Windows 无符号链接权限，与 §7.1 一致）；`node --test tools/release/*.test.mjs` 34/34 通过；`tsc --noEmit`（`packages/gateway`）通过；`node tools/docs/check-links.mjs` 通过。
- 结论：E-01 至 E-08 的隔离层整改在代码与回归层面独立确认关闭，与 §7.1 口径一致。本复核不改变第 1 节"真实端到端未完成"：A-04（真机侧错误主机名、generation 失效、超时分类、v3 pin 需 adb/插桩）、A-05、C20（真实 Bridge 宿主）、D 真实共享与双向转换、Android 系统级退役仍需目标设备与环境。
