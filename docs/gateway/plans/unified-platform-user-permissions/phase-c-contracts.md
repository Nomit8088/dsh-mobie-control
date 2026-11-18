# 阶段 C 消费端和本机交接

状态为隔离实现，生产业务启用待 A-04/A-05。共享签名、时间、握手和 HTTP 的权威定义见[阶段 A 工程契约](phase-a-contracts.md)与[阶段 B Gateway 契约](phase-b-contracts.md)。本页补充消费者边界，结果见[阶段 C 实施证据](phase-c-evidence.md)。

## Bridge 授权与控制

- 显式配置的单平台 Serve origin、平台标识和中心签名钥链是信任输入。Bridge 持久化信任和本机控制状态，在使用策略或租约前检查可信时间、新鲜度及签名用途。中心不可达时，已建立的可信时间和现有有效授权共同限定离线时长。重启后须重建可信时间锚。
- [本机 authority](../../../../packages/dsh-mobile-bridge/src/platform-authority.ts)把策略、逐登录撤销、投递游标、原操作结果和审计随一次状态变更提交。[控制消费者](../../../../packages/dsh-mobile-bridge/src/platform-control.ts)从提交结果生成 ACK。响应丢失按原 `operationId` 查询或重送同一结果。处理限制性投递时仍以最新已应用的完整快照为准，模式结果必须对账原操作。
- [服务端握手](../../../../packages/dsh-mobile-bridge/src/platform-handshake.ts)在通过 offer、宿主 challenge、设备证明后提供 `Principal` 与 `AccountContextV2`。[准入门](../../../../packages/dsh-mobile-bridge/src/platform-admission.ts)消费当前策略、绑定、逐登录撤销及连接代次，在允许接收请求和发布结果前复核。平台绑定必须来自独立的平台授权证据，包含账号、实例、已批准登记、设备钥和 binding。旧本地 owner、设备登记、配对记录和证书仅属于原 `mobile/v2`。
- 控制消费约定（[阶段 C 证据](phase-c-evidence.md)第“独立复核整改”节）：模式投递携带中心已签名的完整 `host-policy` 提案快照；Bridge 只有在该提案通过签名、用途、`policyRevision`、宿主、模式与 owner 校验并通过一次本机 authority 提交（fsync）持久化完整 mode/owner/策略后，才返回 `applied` ACK。中心提交 ACK 后接收方推进投递游标；ACK 响应丢失时按原 `operationId` 与本机原结果对账。由于中心按 `${hostId}:${policyRevision}` 固定签名内容，同一修订不能以不同字节重签，因此 ACK 精确确认已投递的冻结提案；与在途模式操作交叉的限制性控制以各自更高的 `policyRevision` 投递，并在下一次轮询进入本机策略。窗口内中心仍按实时登录撤销/成员/手机授权表拒绝签发新租约。
- 租赁拒绝的结构化细节（C-10）：仅 `POST /api/v1/business-leases` 的成员/手机授权拒绝在 `permission/denied` 之外附带 `reason: "missing-member" | "missing-phone-grant"`。未知宿主与缺成员使用同一 `reason`，以保持枚举防护。其他路径和错误响应不扩张字段。
- Gateway 的生产能力门保持原样。[Bridge 平台装配](../../../../packages/dsh-mobile-bridge/src/platform-plane.ts)可运行控制消费者，生产模式提交和业务准入依赖经验证的宿主 provider。宿主身份、catalog 观察值和全写者准入分别判定。D 的消费者应按下表使用它们。生产配置中没有测试 provider 入口。

| D21–25 消费的输入 | 允许使用的范围 | 失效后的处理 |
| --- | --- | --- |
| 握手得到的 `Principal` 和当前绑定 | 每次读、写、发布前按当前 authority 重验登录、主体和连接代次 | 拒绝当前请求并停止发布，按原 `operationId` 查询先前操作 |
| 同包 provider 的活跃身份 | 关联本机 `hostId`、canonical 根、实际加载产物和本次启动，仅用于识别生产参与者 | 更换服务、卸载、重启或迁移后重新取证，旧对象和备份中的身份不可授权 |
| catalog 清单与水位 | 对照 provider 枚举与磁盘，观察范围、内容解码状态和水位分别记录 | 域改变、清单差异、扫描间移动、内容未知均须保留阻断原因 |
| 写者登记与排空 | [登记表](../../../../packages/dsh-mobile-bridge/src/platform-writer-registry.ts)只保证持有当前进程令牌的操作可以完成或被拒绝 | 未归属变化关闭当前代准入。全域冻结及持久恢复 CAS 的证据缺失时，继续拒绝模式提交 |

以上为本机接口增量。跨端 `Principal` 的来源、签名目的和原操作 ACK 继续使用 A/B 契约。

## 首次固定 owner 独享接口（D26 起消费）

首次独享按实例级授权验收（见[实施证据](phase-c-evidence.md#固定-owner-首次独享路径2026-11-18工作区交付)）：管理员显式把同一物理域的全部历史与未来桌面会话授予一个账号，合法桌面写入可以继续。以下是本轮新增的跨端输入；均为隔离实现，真实设备与原组合验收仍待 A-04/C20。

| 输入 | 形状与校验 | 消费方边界 |
| --- | --- | --- |
| `HostPolicySnapshot.fixedOwnerDomainId` | 可选 64 位小写十六进制。字段存在时参与精确策略指纹；要求 `mode=exclusive`、owner、members/phoneGrants/subjectEpochs 全属 `exclusiveOwnerAccountId` | Bridge 只用带该字段且与本机认领一致的快照提交模式；旧新域不同或固定域换主一律 `revision/conflict`，不可追加、移除或换域 |
| 整域认领 | `POST /api/v1/admin/control-operations` 顶层 JSON `fixed-owner.claim`：`{type, operationId, expectedRevision, hostId, domainId, ownerAccountId, consent}`；`consent` 必须精确等于 `all-existing-history-and-future-desktop-business` | 仅管理员；host 未注册固定域、已有 applied 模式、第二域或换主均拒绝；认领成功后不可再换 owner/domain |
| 固定域注册 | Bridge 注册可选 `fixedOwnerDomainId` + `endpoint {socketUrl, tlsSpkiSha256B64}`；其余键仍精确。`endpoint` 只能 wss、Tailnet 主机、路径恰 `/mobile/v3`、无凭据/hash/search，pin 为标准 base64 32 字节 | 仅 endpoint 无 domain 拒绝；domain 无 endpoint 合法；Bridge 在 transport 启动后补报 endpoint 并重新登记 |
| 固定 owner checkpoint | `ControlPoll.fixedOwnerCheckpoint {domainId, ownerId, policyRevision, controlCursor}` | 只在 host 已有整域认领时出现。Bridge 要求 domain、owner、策略修订与游标同时匹配当前 authority 代次且新鲜（60 秒内）才提交模式、解析绑定或允许准入 |
| 手机绑定供给 | `ControlPoll.phoneBindings [{bindingId, accountId, registrationId, deviceId, publicKey}]` | 只在认领 host 出现，限 owner 且当前已应用策略中 `enabled` 的手机授权。Bridge 逐条严格解析，非法条目跳过 |
| 业务绑定 | `POST /api/v1/business-bindings` 响应 `{binding}`，`PlatformBusinessBinding` 含 accountId/hostId/registrationId/deviceId/platformId/platformOrigin/deviceKeyFingerprint/bindingId/socketUrl/tlsSpkiSha256B64/hostPublicKey/hostKeyFingerprint/expiresAt | 中心派生 `bindingId = 'b_' + sha256(platformBindingIdInput(subject)).slice(0,32)`（7 元组 domain-separated）。App 必须重算比对，校验 subject、有效期、精确路由、pin 与宿主钥指纹 |
| provider 身份 | `PlatformVerifiedProvider.identity()`：`hostId`、`bootId`、`canonicalRoot`、`physicalDomain`、`providerGeneration`、`bridgeVersion`/`providerSha256`、`backendVersion`/`backendSha256` | 只在默认关闭的生产配置中显式启用；与 canonical 根、认领 `authorityPath`、`hostId`、`platformId` 和 authority 代次 floor 绑定。冷启独立高水位 `minimumGeneration` 尚未接生产恢复域（A05-10 仍能力阻断） |
| 平台 schema | SQLite `user_version=2`，新增 `platform_fixed_hosts` 与 `platform_fixed_claims` | v1 打开即迁移；v2 缺表、application_id 不符与未来版本拒绝。迁移竞态未做跨进程测试 |

已知偏离：`/api/v1/business-bindings` 的证明 purpose 暂用 `lease-request`，因为 protocol 的 `PlatformProofPurpose` 尚未包含 `binding-request`；D 若需要独立 purpose，必须先改共享协议并同步三端，不能各自扩张字符串。

## App 平台会话和业务直连

[平台传输契约](../../../../apps/mobile/src/contracts/platform-transport.ts)仅接受配置 origin 下的平台 API。Android 平台网络使用内嵌 Tailnet 和系统 CA，由 OkHttp 检查主机名，禁止重定向。信任 API 不带账号凭据。业务连接单独通过 [SPKI pin 的直连适配器](../../../../apps/mobile/src/transport/platform-business.ts)，仅允许精确 `wss://…/mobile/v3`。完整准入需要可信的 bridge 地址、SPKI 和实例钥。租约校验成功无法单独建立这些绑定材料。

[App 账号消费者](../../../../apps/mobile/src/agent/platform-account.ts)在持久安全存储提交后发布会话，围绕同一个安装钥和当前账号序列化刷新与退出。切换需要使旧请求和旧连接代次失效。[App 握手](../../../../apps/mobile/src/contracts/platform-handshake.ts)使用平台验签、可信时间和已钉住的宿主公钥，并在原生签名结束后再次检查当前代次。只有符合租约和 scope 的独享 `accepted` 可打开业务收发。

[平台 scope](../../../../apps/mobile/src/store/platform-scope.ts)持久区分 `accountId + hostId + registrationId + bindingId`，运行期另外携带 boot、连接和任务代次。缓存、通知和动作须按完整 scope 读取。在失权或换号时，顺序为封闭代次、持久退役，随后清理缓存、通知和凭据。中心注销未获确认时对外保留未确认状态，设备不得据此恢复旧登录。

## 原生退役和后续宿主接管

[原生通知 inbox](../../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PlatformNotificationInbox.kt)提供本地持久 scope 与退役标记。先保存退役，再取消可见通知、清理动作和记录。旧 intent 重入必须检查当前 scope 与代次，Headless 启动也走退役围栏。[JS 通知消费者](../../../../apps/mobile/src/native/platform-notification-runtime.ts)提供等价的 scope 检查和有序退役编排。

D21 可复用经过验证的 `Principal` 和原操作结果查询接口。真实使用时，provider 必须以同一个宿主和原持久域启动，验证插件/宿主版本和启动代次，交付完整 catalog、所有入口和持久写者参与的证据，并支持有序停止、排空、flush、关闭和恢复。发现域、版本、代次变化或无法识别参与者时须先封闭业务与模式提交。后续中心生产接入还需独立验证这些绑定和恢复规则。独享的成功条件仅覆盖初始独享，任何共享 ACL、转换与会话归属发布另由 D21–29 完成。
