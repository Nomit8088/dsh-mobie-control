# 阶段 D 共享对象隔离实施证据

状态为隔离实施交接，待独立复核。生产共享、独享转共享和共享转独享均保持 `blocked`。真实设备闭环仍待验。接口、修订与错误语义见[阶段 D 契约](phase-d-contracts.md)。

## 1. 基线与前置复核

实施起点为 `25e79d444cff13751b3e7f8c1035dc1166f6452d`。无已修改的跟踪文件或暂存项。保留阶段 A 三个原有协调探针运行目录中的 32 个未跟踪文件。工作范围为 21–29。

- Gateway 控制面沿用已关闭 B-01/B-02 的[阶段 B 复核第 8 节](phase-b-review.md#8-2026-11-18-整改后独立复核)。C 的独立复核记录仍停在首次验收。C 的实施整改和固定 owner 后续交接作为本轮代码基线，独立状态见[阶段 C 复核](phase-c-review.md)和[阶段 C 实施证据](phase-c-evidence.md)。
- D 直接依赖 C-01 的逐帧 Principal 与准入、C-02 的冻结签名与持久 ACK、C-03 的副作用和排空、C-04 的权威与信任失败关闭、C-05 的能力和旧路径隔离、C-07 的实际 App v3、C-08 的换号隔离、C-09 的原生 scope。对应回归位于 Bridge/Gateway/App 全量和下表的 D 定向测试。C-06/C-10 沿用前阶段交接，实际经过的控制路由、签名用途与构建产物在本轮也复跑。
- Bridge 在本机提交中心已签名的完整冻结快照和控制结果后才 ACK。同一 host 与 `policyRevision` 使用相同签名快照字节。注销、停用和手机授权撤销以各自更高的修订推进。迟到结果按原 ID 对账，已有更高策略保持有效。见[控制消费](../../../../packages/dsh-mobile-bridge/src/platform-control.ts)、[控制签发](../../../../packages/gateway/src/platform-control.ts)和[阶段 C 契约](phase-c-contracts.md)。

## 2. 工作项、入口与回归

以下复跑命令从仓库根执行。使用 Windows 上的 Node 24.14.1，测试账号、密钥和数据目录由夹具独立生成。

| 项 | 实施入口和结果 | 回归与缺口 |
| --- | --- | --- |
| 21 | `session/create`、`session/fork` 先提交调用者、原操作 ID、规范摘要和意图。宿主调用一次，原持久域可信证据与实际返回 ID 对账。归属、私有 ACL、结果与审计一起提交。未知候选和无可靠 ID 后出现的对象保留隔离。见[会话权威](../../../../packages/dsh-mobile-bridge/src/platform-session-service.ts)。 | [会话权威回归](../../../../packages/dsh-mobile-bridge/test/platform-session-service.test.mjs)覆盖回复前后故障、重载、错误候选和已有 ACL 的空会话。已安装控制器探针仍无法为生产宿主补齐原 ID 的创建关联。 |
| 22 | `session/access/get`、`session/access/set` 对接 Gateway `share-authorizations`。添加及移除均核验在线实例资格。本机事务复核 owner 与修订，消费签名回执并写 ACL、结果和审计。保留停用 owner 的归属和其他仍有效收件人。见[共享协议](../../../../packages/mobile-protocol/src/platform-session-access.ts)与[签发路由](../../../../packages/gateway/src/platform-api.ts)。 | [Gateway HTTP 回归](../../../../packages/gateway/test/platform-http.test.mjs)、[会话权威回归](../../../../packages/dsh-mobile-bridge/test/platform-session-service.test.mjs)覆盖主体与用途绑定、过期、异参、竞争 CAS、原 ID 恢复和提交失败回滚。 |
| 23 | `instance.mode.set` 共用 C 控制账本。单一同根全写者围栏覆盖模式、持久 ACL 枚举和提交。反向验证完整清单与所有残留权限。旧句柄、未知根或证据不足时阻断。见[Bridge 控制](../../../../packages/dsh-mobile-bridge/src/platform-control.ts)和[会话权威](../../../../packages/dsh-mobile-bridge/src/platform-session-service.ts)。 | [会话权威回归](../../../../packages/dsh-mobile-bridge/test/platform-session-service.test.mjs)、[控制回归](../../../../packages/dsh-mobile-bridge/test/platform-control-block.test.mjs)覆盖冷、隐藏、归档对象、未决创建、冻结提交和 ACK 恢复。A05-01～12 生产全写者证据未闭合。 |
| 24 | Bridge `reports` 和 Gateway 管理实例页只投影允许的标识、工作区、时间、归属状态、修订及新鲜度。`session.owner.assign` 在本机再次验证未占用、有效成员及 ACL CAS，以中心签名提案中的管理员身份审计。见[管理入口](../../../../packages/gateway/src/platform-web.ts)。 | 同 22、23 回归加 [Gateway–Bridge 联测](../../../../packages/dsh-mobile-bridge/test/phase-d-gateway-integration.test.mjs)。有效首次分配仅一次，所有者变更无该入口。 |
| 25 | 业务分派统一从 Principal 和会话 ACL 判定。列表、搜索、分页、工作区汇总和组织收据按可见集合计算。history、follow、活动子会话与 job 检查本机授权及关系。见[业务分派](../../../../packages/dsh-mobile-bridge/src/bridge.ts)、[会话读取](../../../../packages/dsh-mobile-bridge/src/sessions.ts)、[活动读取](../../../../packages/dsh-mobile-bridge/src/activity.ts)。 | [发布回归](../../../../packages/dsh-mobile-bridge/test/phase-d-publication.test.mjs)覆盖互换游标、旧修订、慢标题和延迟 follow。整改后，共享搜索把授权 ID 集合送入宿主作用域查询，能力缺失时不公布搜索入口。续页覆盖未授权命中占满全局窗口、跨主体和查询串用、撤销与慢查询竞争。 |
| 26 | pending 快照、实时投递、通知回放和 Android 原生 inbox 以当前会话 ACL 与 scope 判定。撤销 B/S 时只清理 B/S 的投递、动作和回放。整改后，同一收件人断线重连可恢复仍有权的通知。Android 冷启动 `open` 在原生围栏通过后进入 App 正常连接与会话授权检查，再决定是否导航。共享通知的快捷答复保留在已重新授权的 App 页面。见[Pending 服务](../../../../packages/dsh-mobile-bridge/src/pending.ts)、[通知服务](../../../../packages/dsh-mobile-bridge/src/notifications.ts)、[原生 inbox](../../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PlatformNotificationInbox.kt)。 | [发布回归](../../../../packages/dsh-mobile-bridge/test/phase-d-publication.test.mjs)与 [App 通知回归](../../../../apps/mobile/test/platform-notifications.test.mjs)。Android 真机的旧 PendingIntent 与系统杀进程冷启动待复验。 |
| 27 | 文件、预览、附件和上传仍使用会话 `present` 坐标或会话下的不透明句柄。在开始读取、异步返回、缓存命中和后续分块发送前复核主体和会话。见[文件读取](../../../../packages/dsh-mobile-bridge/src/files.ts)、[临时预览](../../../../packages/dsh-mobile-bridge/src/file-preview.ts)、[附件](../../../../packages/dsh-mobile-bridge/src/session-attachment.ts)。 | [发布回归](../../../../packages/dsh-mobile-bridge/test/phase-d-publication.test.mjs)与 Bridge 文件/附件全量回归覆盖慢读和 scope 交叉。已经合法下载到设备的内容可留在设备上。 |
| 28 | prompt、stop、queue 和 pending respond 在实际宿主调用前复核。账本按真实 Principal 记录 actor，单列对象 owner 与宿主证据，先查当前访问权限再按原 ID 查重。竞争以宿主证据表达，证据不足为 `operation/unknown`。见[会话权威](../../../../packages/dsh-mobile-bridge/src/platform-session-service.ts)与[Pending 服务](../../../../packages/dsh-mobile-bridge/src/pending.ts)。 | [会话权威回归](../../../../packages/dsh-mobile-bridge/test/platform-session-service.test.mjs)和[发布回归](../../../../packages/dsh-mobile-bridge/test/phase-d-publication.test.mjs)覆盖继续持权的原 ID 复查、队列和慢 resolve 后撤销、竞争处理、丢失结算关联和禁止重放。 |
| 29 | 实际平台业务 store、pinned v3 与 App 共享管理入口。owner 编辑、收件人只读，冲突刷新修订。界面区分提交中、生效、失权和中心不可用。fork 前展示实际创建者私有和合法复制历史保留的提示。见[平台业务状态](../../../../apps/mobile/src/store/platform-business.ts)和[会话界面](../../../../apps/mobile/src/ui/codex/PlatformBusinessPanel.tsx)。 | [App 平台业务回归](../../../../apps/mobile/test/platform-business-store.test.mjs)与[握手回归](../../../../apps/mobile/test/platform-handshake.test.mjs)覆盖换账号、延迟响应、ACL 刷新和原有 exclusive 检查。真机交互待验。 |

```powershell
node --test packages/dsh-mobile-bridge/test/platform-session-service.test.mjs packages/dsh-mobile-bridge/test/platform-control-block.test.mjs packages/dsh-mobile-bridge/test/phase-d-publication.test.mjs packages/dsh-mobile-bridge/test/phase-d-gateway-integration.test.mjs packages/dsh-mobile-bridge/test/phase-d-dispatcher.test.mjs
pnpm test:protocol
pnpm test:bridge
pnpm test:gateway
pnpm test:app
```

## 3. 业务入口与内容出口的授权时点

| 入口或出口 | 授权时点 | 移除 B 对 S 的共享后 |
| --- | --- | --- |
| v3、`host/info`、会话直达 | 协商当前账号、实例、设备和租约。每个共享对象请求额外验证当前 ACL。 | B 仍可使用自己的实例连接。已知 S 的直接访问按不可见处理。 |
| list/page/search、工作区计数、archive/pin/reorder | 先过滤后求分页、统计、顺序及组织集合。游标绑定主体、连接、查询和可见授权修订。异步结果交付前再检查。 | 与 S 有关的 B 的旧游标失效，重刷不含 S 或其计数。A 与未移除收件人保留访问。 |
| history/follow、活动/子历史、job 输出 | 请求时校验对象与真实父子关系。follow 在建立和每次发布前查捕获的授权代次。活动聚合与延迟输出在发布前复查。 | B/S 的观察终止，旧授权代次不会在重新分享后复活。 |
| access/get、access/set、operation/get | 先验证会话访问。ACL 修改在短回执返回后验证 owner、资格和 ACL CAS。结果再经发布检查。 | B 无法读取 S 的名单和原业务结果。A 仍可继续管理。 |
| create、fork、send/stop/queue、approval/question respond | 派发前检查真实 actor 与对象。已接收结果在发布前检查。原 ID 查询先验证当前访问。 | B 对 S 的排队调用在提交前拒绝。已经派发的调用按证据处理，不自动重放。B 私有 S2 和合法复制历史保留。 |
| pending/list、实时通知、回放、inbox 与冷启动动作 | 待处理投影、发送时、回放及本地动作 scope 均检查。动作到达 Bridge 后再次验证当前 ACL。 | 精确退役 B/S。A/S、其他收件人以及 B 其他会话保持。 |
| 文件 metadata、预览、下载、读缓存、字节分块、附件 | 按主体和会话绑定句柄，在宿主读取、异步交付和后续字节前检查。 | B/S 的句柄与在途交付失效。已合法落地设备的内容保留。 |
| 管理报告和首次分配 | 网关管理员会话和新鲜报告。Bridge 围栏内复核本机归属与修订。 | 管理入口只有受限元数据，角色仍需独立会话业务权限才能读取会话。 |

## 4. 复跑记录与交付产物

2026-11-19 在 Windows、Node 24.14.1 上从仓库根执行最终复跑。

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| Bridge 构建（含 protocol） | `pnpm build:bridge` | 通过，退出 0；Bridge 与 protocol 的跟踪 `lib` 按源码重建 |
| Gateway 构建 | `pnpm build:gateway` | 通过，`packages/gateway/lib` 重建 |
| 类型检查 | `pnpm typecheck:bridge`、`pnpm typecheck:gateway`、`pnpm typecheck:app` | 均通过 |
| 共享协议测试 | `pnpm test:protocol` | 133 项全部通过 |
| Bridge 回归 | `pnpm test:bridge` | 568 项：566 通过、0 失败、2 跳过 |
| Gateway 回归 | `pnpm test:gateway` | 134 项：132 通过、0 失败、2 跳过（Windows 无符号链接权限，跳过 symlink 用例） |
| App 回归 | `pnpm test:app` | 1949 项全部通过 |
| D 定向回归 | 第 2 节五行 `node --test` | 27 项全部通过（权威 8、控制 2、发布 11、联测 1、分派 5） |
| App JS 导出 | `pnpm --filter @dsh-mobile/mobile export:android` | 通过，907 模块，约 12 MB Hermes Android bundle |
| Android 主源码 | 离线 Gradle `:dsh-mobile-native:compileDebugKotlin` | 通过 |
| Android 单元测试 | 离线 Gradle `:dsh-mobile-native:testDebugUnitTest` | 未通过，阻塞在未改动的基线，见下 |
| 调试 APK | 离线 Gradle `:app:assembleDebug` | 通过，`apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk`（147.1 MB，2026-11-18 23:52:15），仅本隔离调试构建 |
| 安装版 DSH 探针 | 第 5 节命令 | 18 通过、0 失败 |
| 文档检查 | `pnpm docs:check` | 通过，链接与格式 0 错误 |
| 空白检查 | `git diff --check` | 退出 0，只有 Git 的 LF→CRLF 提示 |
| 真机 | 设备安装与实机操作 | 未执行，缺少设备授权 |

Bridge、Gateway、App、protocol 四套件在同一批并发运行中复跑，用于顺带施压端口和计时，四者均退出 0。

- `:dsh-mobile-native:testDebugUnitTest` 的失败只来自未改动的基线测试 `apps/mobile/modules/dsh-mobile-native/android/src/test/java/dev/dshmobile/nativemod/TailnetPinnedTlsTest.kt`：其辅助类位于 `apps/mobile/modules/dsh-mobile-native/android/src/test/tailnet-tls/LocalTlsFixtures.kt`，而 `apps/mobile/modules/dsh-mobile-native/android/build.gradle:23` 的测试源集未包含该目录。阶段 D 不修改该基线布局，Android 侧证据改用主源码 `compileDebugKotlin` 通过，另以 [通知策略测试脚本](../../../../apps/mobile/modules/dsh-mobile-native/scripts/test-platform-notification.ps1) 独立运行 63 项通过（其中 12 项是 D 的通知动作策略回归）。
- `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`（63.1 MB，2026-11-18 17:50:20）是基线既有产物，使用既有外部签名配置，不属于本轮，也不计入 D 证据。
- [Gateway–Bridge 联测](../../../../packages/dsh-mobile-bridge/test/phase-d-gateway-integration.test.mjs)不再在 `plane.start()` 之后发第二次即时签名时间请求。`plane.start()`（[platform-plane.ts:380](../../../../packages/dsh-mobile-bridge/src/platform-plane.ts)）已按生产路径完成唯一一次在线交换；Bridge 的本机时间只上抬，而 Gateway 下一次 `serverTime` 只按其自身单调经过推进，连续两次交换可能被高水位规则拒绝为 `auth/time-untrusted`（[platform-plane.ts:450](../../../../packages/dsh-mobile-bridge/src/platform-plane.ts)）。受载机器上连续 20 次交换实测 5 次拒绝，空载 0–1 次。生产按定时器刷新且容忍刷新被拒（[platform-plane.ts:664-684](../../../../packages/dsh-mobile-bridge/src/platform-plane.ts)），故未改产品代码，只把夹具断言改为验证 start 后的可信时间。该用例随后在空载与并发负载下均通过。
- 交付清点：HEAD 仍为 `25e79d444cff13751b3e7f8c1035dc1166f6452d`；`git status --porcelain` 共 128 项 = 112 个跟踪文件修改 + 16 个未跟踪交付；`git diff --stat` 为 112 文件、+4580/−1050。未跟踪交付含本证据与[阶段 D 契约](phase-d-contracts.md)、Bridge `platform-session-service` 和 `platform-session-state` 的源码与对应 `lib`、5 个新 Bridge 测试、protocol `platform-session-access` 的源码与 `lib`，以及阶段 A 原有协调运行目录（保留）。所有跟踪 `lib` 均由构建重新生成并审阅，未手改。
- 残余范围：共享白名单内的 `session/rename` 只在派发时检查，没有解析后的二次复核；`session/settings/update` 与 `session/goal/update` 在解析后、实际宿主调用前复核当前会话权限（[control-settings.ts](../../../../packages/dsh-mobile-bridge/src/control-settings.ts)、[goals.ts](../../../../packages/dsh-mobile-bridge/src/goals.ts) 及两处定向回归）。通用宿主命令执行 `command/execute` 与全局工作区、定时任务等变更不在共享白名单，仍只走本机通道（`protocol/unknown-method`）。共享搜索的宿主能力协商见第 2 节第 25 行。

## 5. 环境、可执行证据与生产缺口

- 隔离夹具覆盖 A owner、B 收件人、C 同实例无 S 共享、M 管理员，以及同原 ID 的状态恢复。联测使用实际 Gateway HTTP、Bridge 控制和 App 握手消费者。底层会话持久与全写者证据由测试适配器提供。各出口的撤销竞争见上表的定向测试。
- 本机已安装 DSH `0.2.2-rc.1`，在合成外部服务与独立临时数据中实际加载 `dsh-api-session-controller`、`dsh-session-query`。18 通过、0 失败。原根桌面创建协调、响应丢失后关联、首次平台模式和迁移准入均为 `blocked`。运行时间为 `2026-11-18T15:39:22.249Z`。报告的控制器 SHA-256 为 `4cf6c66e65cce865d270fa89405b96d048ffa62e493e4ffbd1a826be2207a4cd`。探针不访问现用 profile。复跑如下。

```powershell
node tools/bridge-probe/phase-a-host.mjs --runtime-root '<installed @deepseek-ai/dsh directory>'
```

- A05 复验按[路由审查的 A05-01～12 矩阵](phase-a-route-review.md)执行。需要证明生产 provider 与真实原持久域同一，盘点和围栏覆盖所有写者，覆盖归档、隐藏、无 cwd、后台和待持久对象，旧句柄无法再写，宿主返回后的 flush 及跨进程恢复可验证，按停止准入、排空、flush/close 的顺序取证。夹具、空根、两次相同列表或自报能力均无法关闭此门。现有固定 owner 首次独享走阶段 C 的独立认领域及 checkpoint 入口。
- 实机最小复验使用隔离 host、测试账号、测试手机授权及独立域。并排登录 A/B/C/M 后复跑共享、B 处理 pending 和 fork、A 撤销 B。保持 B 旧 PendingIntent、打开预览中途移除 ACL、杀进程后触发动作、换账号访问既有缓存。验证 B 继续拥有 S2、A 无自动访问、移除 A 的实例资格后其他有效收件人继续使用 S。真实生产数据、设备安装、Serve/Tailnet、部署及发布使用单独授权。

## 6. 首轮独立验收整改

首次判定和 D-01～D-13 的原反例保存在[阶段 D 独立复核](phase-d-review.md)。整改后的逐项覆盖、复跑命令与当轮结果见[同一报告的实施记录](phase-d-review.md#9-实施整改记录2026-11-19)。本节之前的测试统计及 APK 属于初次实施，当前整改仍待独立复验。生产门控沿用第 5 节。

## 7. 阶段 E 消费边界

阶段 E 可复用 [阶段 D 契约](phase-d-contracts.md)中的 v3 主体、`session/access/*`、精确授权退役、scope 绑定读写、原业务 ID 对账和专用控制账本。新增内容出口应接入相同的请求准入与发布时间复查，延迟副作用应在实际提交前复查。共享白名单外的全局路径需要自己的授权设计。生产准入由 A05 证据和独立验收决定。
