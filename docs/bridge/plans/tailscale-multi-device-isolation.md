# Tailscale 多设备接入、账号隔离与 OpenFilm 扩展技术方案

状态：规划；需求已确认，本文为实施方案，新增配置、接口和数据结构均尚未实现。

日期：2026-11-15。

主责：bridge；协作：App、共享 protocol；Gateway 仅在继续使用中继或更新分发时参与。

源码核对基线：`7b2f08f7ee5c8b3f32037f28b2931de99aacebdc`，编写时已有未跟踪验证目录，本方案不使用或修改其中内容。

入口：[Bridge 文档](../README.md) · [App 文档](../../app/README.md) · [文档中心](../../README.md)。

本文规定技术边界、改造位置、依赖和验收顺序。当前产品行为以[共享协议](../../shared/protocol.md)、[权限模型](../../shared/security.md)及源码为准；本方案不直接增加运行时能力。OpenFilm 的详细页面布局、工程编辑、预览与渲染业务在后续专项设计中展开。

## 1. 需求与主要决策

| 需求 | 技术决策 |
| --- | --- |
| 多台电脑、多部个人 Android 手机；Mac mini M4 / 24 GB / 1 TB 常驻 | 每台电脑独立安装 Tailscale；每个 DSH 实例保留独立 bridge 身份；同一使用者的多手机分别配对 |
| Mac 网络没有公网 IPv4；公网服务器带宽小 | Tailscale 作为首选接入网络；复用既有 pinned HTTPS/WSS；日常访问不依赖自建 Gateway 转发 |
| Mac 离线不影响其他服务 | 不将 Mac 设为其他节点的唯一出口、子网路由器、DNS 或统一业务入口；其他节点独立提供服务 |
| 电脑仍需 Clash 访问模型 | Tailscale 承担设备通信；执行电脑自己的模型客户端使用 Clash；分别验证路由、DNS 与代理生效 |
| NAS 经海康互联远程访问，型号和系统未知 | NAS 自身接入或由 NAS 所在网络的独立设备接入；先核实能力，不假设与 Mac 同网或支持容器 |
| 现在个人多设备，以后多账号 | 首期一使用者一独立 OS 普通用户与 DSH 实例；账号授权由目标 bridge 本地执行，不依赖在线中央登录服务 |
| 账号与工作区隔离 | 区分账号权限、项目组织和进程文件权限；工作目录与列表过滤不构成工具执行沙箱 |
| 多手机访问同一项目 | 多端可查看；发送和审批沿用宿主仲裁；工程写入、长任务另设版本和任务归属 |
| 预留 OpenFilm 资料库页面 | 按 DSH 实例启用可选 provider；预留能力发现、环境检测、资料库目录与会话关联 |
| NAS 按项目分目录，选择目录开新会话 | 素材来源、NAS 项目目录、执行工作区、OpenFilm 工程、会话分别建模并显式关联 |

首期不建设自研 NAT 穿透、内嵌 VPN、插件市场、中央业务 Gateway 集群或跨实例自动任务迁移。保持独立 Tailscale 客户端，降低第一轮部署和维护成本。

## 2. 已有能力与实际缺口

| 领域 | 源码现状 | 本方案改造 |
| --- | --- | --- |
| 多手机连接 | [transport](../../../packages/dsh-mobile-bridge/src/transport.ts) 的 `supersede(bindingId, current)` 仅替换同绑定旧连接；不同手机绑定可以同时在线；入站准入在当前追踪连接数达到[上限 8](../../../packages/mobile-protocol/src/constants.ts)时拒收，集合包含握手中与 relay 虚拟连接；虚拟连接注册本身未执行同一准入检查 | 保留替换规则；统一核对入站/虚拟连接预算，验证多手机与主/后台连接交接及容量提示 |
| 监听与配对 | [bridge](../../../packages/dsh-mobile-bridge/src/bridge.ts) 默认 `pickLanAddress()`；配对支持地址覆盖，claim 会返回端点 | 首期显式绑定 Tailscale 地址；增加受验证的端点维护流程，避免仅修改二维码但监听不可达 |
| TLS 身份 | [TLS](../../../packages/dsh-mobile-bridge/src/tls.ts) 持久保存证书/私钥；[Android pin 校验](../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PinnedTls.kt) 校验 SPKI | 改地址不应自动轮换身份或密钥；普通浏览器另需符合其证书和主机名规则 |
| 设备授权 | [store](../../../packages/dsh-mobile-bridge/src/store.ts) 的绑定只有 `operator`，没有账号归属；[auth](../../../packages/dsh-mobile-bridge/src/auth.ts) 检查绑定、吊销和 epoch | 增加实例 owner、绑定账号归属及统一资源授权上下文 |
| 工作区 | [workspaces](../../../packages/dsh-mobile-bridge/src/workspaces.ts) 已有列表、创建、重命名、移除；会话按工作区组织 | 复用已有业务，增加归属/授权；不重复实现注册表 |
| 会话等业务 | [分发器](../../../packages/dsh-mobile-bridge/src/bridge.ts) 对实例共享控制器调用；当前配对手机按同实例操作员使用 | 先隔离实例，再覆盖会话、pending、通知、文件等全部访问面 |
| App 作用域 | [聊天正文缓存](../../../apps/mobile/src/store/chat-history-cache.ts) 已有 host/binding/boot 分区；[store](../../../apps/mobile/src/store/store.ts) 的会话列表缓存 key 只含 archived/workspace/query | 列表与 sessionIndex 纳入完整实例作用域；该跨电脑路径有静态证据，需定向复现与回归，本文不宣称已修复 |
| 网络诊断 | [诊断契约](../../../apps/mobile/src/contracts/diagnostics.ts) 只有 `lan/relay`；该字段表示应用路径 | 保持线协议兼容，显示“主机连接 / Gateway 中继”；Tailscale P2P 类型作为独立、可未知的测量 |
| 插件交互 | [mobileInteractions](../../../packages/dsh-mobile-bridge/src/plugin-interactions.ts) 是已有会话内的受限表单/动作，handler 有短时限 | 顶级资料库采用独立可选契约；不把长任务塞入插件卡片 handler |
| 账号 | 手机已有本地模型服务账户流程，Gateway 有设备 session | 两者都不等同于本文的 Cetus 使用者账号；显式建立归属关系 |

历史指南中的早期非目标或旧版本表不用于推断当前源码缺少工作区写操作或 E2EE。源码存在、自动化通过和真实设备/部署验收分别记录。

## 3. 网络拓扑与连接路径

```mermaid
flowchart TB
    Phones[Android 手机 A / B：Tailscale + Cetus]
    Mac[Mac mini：Tailscale]
    Win[Windows：Tailscale + 独立 DSH / bridge]
    Other[其他电脑：Tailscale + 独立服务]
    OwnerA[使用者 A：OS 用户 + DSH 实例 A]
    OwnerB[使用者 B：OS 用户 + DSH 实例 B]
    NasAccess[NAS 自身 Tailscale / NAS 现场子网路由器]
    Nas[远程 NAS：项目素材目录]
    Gateway[可选公网 Gateway：既有中继 / APK 分发]
    Phones -->|pinned WSS，经 Tailscale| Mac
    Phones -->|独立连接| Win
    Phones -->|独立连接| Other
    Mac --> OwnerA
    Mac --> OwnerB
    Phones -->|独立访问| NasAccess
    Mac -->|素材访问| NasAccess
    NasAccess --> Nas
    Phones -. 按需显式选择 .-> Gateway
```

图中边表示可达关系，不表示每条链路都已 P2P。Tailscale 可经直接 UDP、DERP 或 Peer Relay 传输；自建小带宽 Gateway 与 Tailscale 中继是两种不同服务。

### 3.1 首期接入方式

1. 每个服务电脑安装官方 Tailscale 客户端，加入同一 tailnet；不同使用者使用各自网络身份，共享个人手机可使用本人的身份。
2. 不选择默认出口节点。启用 MagicDNS 可简化人工访问，Cetus 首期仍可保存固定 Tailscale IPv4 地址。
3. bridge 显式监听当前电脑的 Tailscale 地址；本机管理接口保持 loopback。网络访问规则只放行需要的身份、目标和业务端口。
4. 一次性配对仍通过现有主机页面签发；每部手机单独签发并核销。手机保存 bridge 公钥、SPKI 与自己的绑定。
5. 普通聊天、审批和文件小数据复用现有 HTTPS/WSS，Tailscale 位于它们下层。
6. 默认保持 Gateway uplink 关闭；APK 更新等已配置的 Gateway 用途可以保留。更新服务器离线不影响已安装 App 对在线主机的业务访问。

Tailscale 地址随节点身份保留，重新安装、删除重加或网络配置调整后仍需核对。bridge `hostId` 是实例身份，不从 Tailscale IP、机器名或物理网卡推导。

### 3.2 当前配置示意与待改造

以下只展示当前已存在的 bridge 配置字段，放入目标 DSH profile 的对应插件配置；示例地址需要替换，并非可直接部署的完整 profile：

```yaml
host: 100.101.102.103
port: 3780
adminHost: 127.0.0.1
adminPort: 3781
gatewayEnabled: false
```

[配置 schema](../../../packages/dsh-mobile-bridge/src/config.ts) 中 `host`、`dataDir` 属于配置文件字段；配置在启动时读取。首期实施不依赖“自动选中 Tailscale 网卡”，也不通过关闭 TLS 验证解决连通问题。

需要改造的端点维护流程：

- 在 App 为已有绑定增加“连接地址”编辑，限定有效 `wss` 主机、端口和产品路径。
- 新地址先以已保存 SPKI 和挑战中的主机公钥证明预校验，再提交到原 `hostId + bindingId`；正式 hello 前由通知运行时交接原连接，避免探测连接先顶替正在使用的同绑定连接。旧连接的迟到成功不得覆盖新配置。
- 地址编辑不允许顺带覆盖 pin/主机公钥；身份变化进入重新配对。
- 第一轮端点迁移可使用重新配对，需明确清理旧绑定并同步已有草稿/缓存的迁移或失效规则。
- [App 传输选择](../../../apps/mobile/src/protocol/app-client.ts)会保存 relay 偏好与最近成功路径；显式 relay 失败不自动回退。迁移到 Tailscale 时显式选择直接 bridge 路径，清除旧中继优先偏好和路径记忆；关闭主机 uplink 不会自动清除手机已有 Gateway URL/pin。
- 更新源与业务中继分开处理。当前[在线更新](../../../apps/mobile/src/store/store.ts)依赖所选绑定的 Gateway URL/pin；若彻底移除这些字段，需另行安装签名 APK，或在后续改造中增加独立且固定公钥/pin 的更新源。不得为了保留更新而强制业务经 Gateway。
- 当前 Android 是 SPKI 固定路径，证书缺新地址 SAN 不应直接推导为必须轮换密钥。浏览器打开 OpenFilm 的 HTTPS、Cookie 与主机名验证另行设计。

### 3.3 启动、网络状态与 Clash

Tailscale 要在 bridge 绑定地址前就绪。macOS 采用经验证的官方 Tailscale 安装方式，DSH 以指定普通用户的受管理后台服务运行；启动定义明确 Node/DSH 的绝对路径、WorkingDirectory、DSH_HOME、profile/patch 和代理环境，不依赖交互 shell。用户登录后可采用 LaunchAgent；要求注销后或登录前持续运行时，评估指定普通用户的 LaunchDaemon 与 Tailscale 安装方式。FileVault 重启解锁、钥匙串和 NAS 凭据可用性分别验收，不将“开机自启”直接等同于断电后免人工恢复。记录登录、注销、重启、睡眠、唤醒和 VPN 接口延迟出现时的真实行为。首期可用外层进程监督重试启动；后续若在插件内做监听重试，应与整个 DSH 进程的生命周期分开，避免重复注册服务。

不同实例分别管理模型代理。系统代理或环境变量不保证所有 Node 模型 SDK 自动使用代理，须用实际模型客户端验证。Clash/Mihomo TUN 模式需要处理 Tailscale IPv4 `100.64.0.0/10`、IPv6 `fd7a:115c:a1e0::/48` 及 tailnet DNS 的路由，具体字段按所用客户端版本确认；代理规则的 DIRECT 与 OS 路由排除分开验证。

Android 标准 VPN 客户端通常共用一个系统 VPN 槽位。首期手机仅运行 Tailscale 即满足远端 DSH 控制；本地助手模型走手机代理属于另行接入项。

### 3.4 路径诊断与性能门槛

由电脑侧针对实际 peer 使用官方 CLI；下列是安装并登录 Tailscale 后的诊断命令，peer 名称替换为实际目标：

```text
tailscale status
tailscale ping <peer-name-or-tailscale-ip>
tailscale netcheck
```

App 的 `lan` 仍表示直接连接 bridge，可能底层经 DERP；`relay` 表示经过本项目 Gateway。两者都不用于推断 Tailscale 的 P2P。初期人工记录官方 CLI 结果；可选自动诊断将 connectionType、观察端、目标、采样时间和有效期分开保存，缺观测显示 unknown。Mac 观测到的 Mac→NAS 路径不代表手机→NAS 路径。

分别测试手机→Mac、手机→其他电脑、Mac→NAS 和手机→NAS。建议验收基线为两部真实手机同时在线 30 分钟，Wi-Fi/蜂窝切换各至少三次；结果记录延迟、断连恢复、实际吞吐及中继类型。该基线是待执行测试，不是已通过结果。

视频性能以代表性预览的实际码率验收：可持续吞吐应高于所选预览码率并保留余量，记录拖动定位和首帧延迟。原始素材、代理预览与成片下载分别测量，不给未测网络承诺统一速度。直连困难时先查 UDP、NAT、路由和代理；不默认把视频切回小带宽 Gateway，也不默认自建 DERP。

## 4. Mac 与其他电脑的运行隔离

### 4.1 一个使用者一个执行实例

- 个人多手机复用本人实例；不按手机数量复制 DSH。
- 不同使用者分别使用非管理员 OS 用户、独立 `DSH_HOME`、profile、bridge `dataDir`、会话存储、模型凭据和业务监听端口。
- 同一使用者的多个 profile 默认仍可能共享 `DSH_HOME`；只换 profile 名或端口不构成数据隔离。
- `DSH_AGENTS_HOME`、用户配置、插件目录、凭据存储、环境变量与 NAS 挂载权限一并审查；不把可写共享配置当作独立环境。
- 用户目录及敏感目录限制其他普通用户访问；桥接私钥和管理 token 仅实例用户可读；工具子进程保持该用户权限。
- 不同端口不隔离浏览器 Cookie。维护不同使用者的官方 DSH Web 时，采用独立浏览器资料和经核实的认证入口，不向手机分发官方 owner Cookie。
- OS 管理员仍有管理整机的能力；若需要比普通用户更强的隔离或独立运行依赖，再采用虚拟机。首期不为每个项目启动虚拟机。

以下只是端口规划例，实施前先检查占用，实际 DSH Web 端口随部署清单确定：

| 实例 | 主机身份 | 手机 bridge | loopback 管理 | DSH Web |
| --- | --- | --- | --- | --- |
| A | 独立 `hostId_A` | `TAILSCALE_IP:3780` | `127.0.0.1:3781` | 独立 loopback 端口 |
| B | 独立 `hostId_B` | `TAILSCALE_IP:3790` | `127.0.0.1:3791` | 另一个 loopback 端口 |

App 把两个实例作为两个可配对目标显示，可附相同电脑的展示分组。物理电脑分组只用于界面，不合并凭据或授权。同一台电脑上的 OS 用户通常共享该机器的 Tailscale 节点，并非每个用户自动获得独立节点。Tailscale 可以按端口控制网络可达性，bridge 仍执行应用鉴权。

### 4.2 故障范围

| 故障 | 受影响范围 |
| --- | --- |
| Mac 断电、睡眠或网络离线 | Mac 上所有实例；其他独立节点仍按各自网络和授权状态访问 |
| Mac 上某个 DSH 进程或 bridge 崩溃 | 对应实例；同机其他实例需各自监督和资源预算 |
| NAS 或 NAS 现场唯一子网路由器离线 | NAS 访问及依赖 NAS 的任务；已缓存素材可继续的范围由后续业务确定 |
| 公网 Gateway 离线 | 使用该 Gateway 的中继/更新；Tailscale 到 bridge 的既有独立路径不依赖它 |
| Tailscale 协调服务暂时不可用 | 已有连接、新设备接入和重建连接的表现依客户端状态与服务条件而定；不承诺控制面完全离线时无限可用 |
| 某手机被系统结束或移除网络权限 | 对应手机连接与通知；主机任务不因此自动取消 |

## 5. Cetus 账号与本地授权

### 5.1 账号含义与首期边界

本文账号是 Cetus 使用者身份，与 Tailscale 登录身份、模型服务账户及 Gateway 的 device session 分开。首期提供独立使用者档案、设备归属与本地绑定授权，不建设密码注册、跨设备云同步或 OAuth 登录服务；这些可后续接入统一身份提供者。

首期实例采用 `exclusive-owner`：一个实例只有一个 ownerAccountId；允许该使用者的多手机和明确委托设备接入。其他使用者有自己的实例。共享实例中的任意代码执行会触及整个实例的 OS 权限，因此首期不在同一 DSH 进程内宣称互不信任的多租户执行隔离。

同一账号跨电脑复用稳定 accountId，首次配对时由各目标实例的本机 owner 显式确认关联。账号名称只是展示；不能依据同名、Tailscale IP 或客户端自报 accountId 合并身份。首期不支持一个 hostId 同时保存多个账号绑定；不同使用者使用不同 hostId。

### 5.2 最小数据模型（规划）

| 实体 | 关键字段 | 权威与约束 |
| --- | --- | --- |
| Account | accountId、displayName、state | 稳定逻辑身份；手机档案不是授权凭据 |
| InstanceOwner | hostId、ownerAccountId、policyRevision | 本机管理配置；变更 owner 是显式迁移，不是改名称 |
| AccountDevice | accountId、deviceId、state | 同账号可有多设备；实际请求仍证明设备私钥持有 |
| BindingAuthorization | bindingId、accountId、role、scope、authEpoch | bridge 本地保存，关联现有绑定；角色不由客户端选择 |
| WorkspaceGrant | accountId、hostId、workspaceId、actions、revision | 业务可见性与动作集合；不作为 OS 文件沙箱证明 |
| SourceGrant | accountId、hostId、sourceId、rootRef、actions、revision | 本实例可访问的素材来源；凭据留执行端 |

首期以 owner 的全部私人工作区为默认业务集合，设备委托支持精确撤销。若增加 viewer 等角色，必须连同读取、写入、工具执行、审批和实例管理权限一起实现；当前 `operator` 不据名称自动获得新的跨账号权限。

账号绑定信息可先通过版本化本地授权存储扩展现有 bridge store，不为此立即引入独立中央数据库。变更沿用串行原子写入；长任务、关联和幂等记录进入独立本地事务存储，见第 8 节。

### 5.3 授权与吊销流程

1. 本机 owner 设置实例所属账号并生成一次性配对码；手机完成现有设备签名配对。
2. bridge 为真实 binding 写入账号、动作范围和 revision；手机提交的 accountId 只作为待核对的选择信息。
3. 每次连接从有效 binding 派生 principal；每次请求再验证绑定、epoch、证书、租约及资源权限。
4. 使用资源真实归属核验 sessionId、workspaceId、pendingId、jobId、sourceId、projectId，关联对象需落在同一授权上下文。
5. 异步完成、流式发送、文件窗口返回和下载前再次检查当前授权与连接代次。
6. 单手机吊销只影响相关设备/绑定；账号在本实例被撤销则关闭其所有连接、订阅、文件租约与扩展入口。

本地已授权的直连不因 Gateway 或另一台 Mac 离线而失效。跨主机“全局撤销”需逐主机提交并显示确认状态；离线主机尚未收到撤销时不能宣称已经全网即时生效。若以后引入短租约或中央账号服务，需显式取舍离线可用性与全局撤销时效。

### 5.4 全部业务面统一覆盖

授权守卫放在 bridge 的业务调用之前和结果发布之前，服务层接收经过验证的上下文。覆盖清单：

- 工作区列表、计数、增删改和默认目录；会话列表、搜索、分页、创建、fork、重命名、归档、排序。
- 历史、assistant/event 订阅、运行状态、目标、队列、计划和 job 输出/停止。
- pending 初始快照、实时广播、审批回答、问题回答与结算对账。
- 通知订阅、历史环恢复、通知按钮、目录/模型/skill 清单和实例级设置。
- 附件上传、交付物、图片、预览与关联资源；远端手机能力的来源和续接。
- OpenFilm 扩展状态、资料库、项目关联、媒体读取、服务租约和长任务。

当前 pending 与通知是实例共享模型；首期通过实例物理分离减少跨账号面，后续任何范围授权都要覆盖快照、广播和恢复，不能只过滤列表。宿主 Remote API 的 principal 不会自动成为 bridge 手机调用的 principal。

## 6. 工作区与手机端状态隔离

工作区保留 DSH 原生注册表和 `sessionController` 语义。创建时使用明确 workspaceId；不同时传 cwd，不将“未分组”作为授权失败的回退。权限未知或工作区不存在时停在错误状态，避免静默落入进程默认目录。

同账号不同项目的 cwd 用于组织上下文；允许工具执行后，模型可能访问该 OS 用户的其他可读文件。要求项目之间严格隔离时，需另设 OS/容器/虚拟机或已验证的执行沙箱；NAS root 校验只能约束资料库接口，不能限制其他终端工具。

App 新增账号后，推荐统一作用域结构：

```text
accountId + hostId + bindingId
  + [hostBootId / connectionGeneration：仅运行时数据]
  + [workspaceId / sourceId / projectId / sessionId：按资源选择]
```

持久草稿不以 bootId 作永久键，重启应可恢复文字；持久创建保护、订阅、游标、临时授权和在途结果有不同生命周期。实施时统一 Scope 类型，避免每个模块拼接不同字符串。

优先修补列表 `sessionScopeCache`、`sessionIndex` 与预设偏好：当前列表 key 只含 archived/workspace/query，切 host 清空 UI 不等于缓存已分区。回归需让两个 host 都有未分组列表并故意延迟第二个 host 响应，确认首帧也不显示第一台的记录。

账号切换时停止该账号的主连接、后台通知连接与原生动作分发；取消在途请求并围栏迟到结果，切换后的通知点击只导航到原账号可重新认证的目标。保留其他账号加密存储可供显式切换，撤销/忘记则按精确范围清理。手机端本地模型账户和手机资源授权另保留独立边界，不能因切换远端电脑自动共享。

## 7. 远程 NAS 与素材来源

### 7.1 按现场能力选择接入

| 现场条件 | 实施方式 | 前置验收 |
| --- | --- | --- |
| NAS 支持合适的 Tailscale 安装方式 | NAS 本身作为节点 | 型号/系统、持久化、重启启动、服务监听、实际文件协议 |
| NAS 不支持，所在 LAN 有可管理常开设备 | 该设备作为独立 subnet router | 到 NAS 的 LAN 可达性、路由审批、访问规则、Android 路由接受和网段冲突 |
| 只有海康互联云入口，现场接入条件未知 | 保留现有路径，先完成调查 | 供应商支持的文件/API 能力；不从控制入口推断存在 SMB、WebDAV、SSH 或 Docker |

subnet router 必须位于能访问 NAS 的网络，远端 Mac 不因能打开海康互联就自动成为 NAS 的 LAN 路由器。需要冗余时，在 NAS 现场增加同前缀的第二台路由器，另验切换；不在首期假设存在。

多个站点常用相同私网网段。优先 NAS 直接节点，或使用最小必要主机路由；重叠路由仍冲突时在现场规划地址/转换，不能批准两条相同路由后凭名称区分 NAS。手机与 Mac 对 NAS 的授权、文件协议和凭据分别验证。

### 7.2 目录、缓存与凭据

NAS 使用按使用者授权的账号与目录；公共素材可显式只读共享，原始素材默认只读，项目工程、代理、缓存与导出放独立可写位置。Mac SSD 保存活跃工程与有预算的缓存；清理只处理可重建缓存，不自动删除原片、工程或已交付成片。

素材来源配置分两层：

- 逻辑层 sourceId / 项目目录引用，可供 App 展示和关联会话。
- 本机 locator，由执行端将 sourceId 解析为挂载点或后续受支持的连接器；NAS 凭据不传入聊天、二维码或诊断包。

首期选择一种经验证的文件服务和本地挂载/访问适配即可，不同时建设多种 NAS 驱动。SMB、WebDAV 等是候选，选择由设备能力决定。

遍历和读取只接受 sourceId 与服务端签发的目录引用；执行端校验真实路径、root、符号链接/重解析、挂载身份和权限。NAS 掉线时，本地残留挂载目录不能被当作空 NAS 自动创建项目或写入；必须确认预期挂载来源仍在。目录分页、有界缩略图、超时和取消是第一轮接口要求，全盘递归索引不是默认动作。

## 8. OpenFilm 可选扩展预留

### 8.1 本轮范围与后续边界

本轮实施阶段只落扩展基础设施：实例级开关、可信 provider 注册、环境状态契约、资料库/工程/会话关联类型及 App 预留路由。可用受控 provider 验证目录与会话流程。正式资料库视觉设计、OpenFilm Studio 手机嵌入、时间线编辑、自动素材理解、预览和渲染调度另立专项。

资料库是素材目录及关联关系，不默认等同 RAG、向量库或全量内容上传。插件可选不是要求手机运行主机下发的 JavaScript：App 内置可选页面组件，主机只传版本化数据和状态，未知扩展只显示基本信息。

### 8.2 组件与边界

```text
App：本地编译的扩展页面注册表
  → 扩展状态 / 资料库业务契约
  → 已认证的 bridge 请求与事件
  → 扩展注册表 + 统一账号/资源授权
  → OpenFilm provider（可选、版本化）
       ├─ 环境探测
       ├─ SourceAdapter（NAS / 本地映射）
       ├─ ProjectResolver（工程与工作区）
       └─ 后续 Preview / Render 适配
```

provider 由实例管理员显式安装或配置，通过可信进程内接口注册；可单独卸载。bridge 不将 provider 缺失设为启动失败，普通聊天继续工作。插件进程与宿主共享 OS 权限，不能宣称能隔离恶意 provider。

`mobileInteractions` 可在将来辅助已有会话的简单确认，但不承载顶级资料库或渲染。长任务返回任务 ID 和状态，不能等待卡片 handler 完成视频处理。

### 8.3 开关与分维度状态

启用项归属 hostId 对应实例，账号级开关控制该账号是否展示/使用；普通手机偏好不能替代主机授权。启动检测、用户重新检测和配置变更触发有界探测；安装变化可在短时缓存到期后重查，避免每次心跳启动子进程。

建议数据维度：

| 维度 | 状态举例 | 解释 |
| --- | --- | --- |
| enabled | true / false | 管理员是否启用 |
| provider | present / absent / incompatible | 集成模块是否存在且版本兼容 |
| environment | unchecked / checking / ready / missing / incompatible / error | 当前实例运行用户的 OpenFilm 条件 |
| source | unconfigured / checking / reachable / unavailable / permission-denied | 某个素材来源的状态 |
| project | absent / ready / needs-repair / unknown | 某个工程的状态 |

NAS 离线只改变相关 source，不把 OpenFilm 标成未安装。关闭功能保留关联数据；重新启用后重新检测，不自动运行历史任务。主机离线时状态失去实时性，App 标记未知或旧快照时间。

### 8.4 环境检测

探测发生在 DSH 服务用户上下文，支持管理员配置可执行文件的明确路径，解决后台进程 PATH 与桌面终端不同的问题。按以下层级判断：

1. 找到可执行文件；有界运行 `openfilm --version`，记录可解析版本与退出码。
2. 对适配器声明支持的版本检查兼容范围，未知版本显示待确认。
3. 基本工程能力与预览/渲染依赖分开检查；Node、浏览器、ffmpeg、图形环境和 Studio 可达性按实际操作需要检查，未测试项保持 unknown。
4. 重型诊断、启动 Studio、浏览器初始化和下载依赖仅由显式动作触发；环境发现不自动安装/升级或启动渲染。
5. 子进程使用参数数组、超时、输出上限及取消；不把用户目录拼为 shell 命令。只向手机返回结构化状态，完整本地诊断不自动上传。

本次只在当前 Windows 进程 PATH 核实 OpenFilm CLI `0.3.2`、`--help` 与 `doctor --help`；后者列出 Studio、ffmpeg、浏览器等诊断项。未运行 `doctor`、未打开/修改工程，不能据此宣称 Mac 环境可用。当前 CLI 没有经本次核实的 JSON 诊断契约；适配器不得假定存在 `doctor --json`。正式支持版本以 Mac 上锁定版本验证为准。

### 8.5 素材与会话数据关联（规划）

| 实体 | 内容 |
| --- | --- |
| LibrarySource | sourceId、ownerAccountId、实例定位、已授权 root、只读/写动作与 revision |
| LibraryProject | projectId、sourceId、目录引用、显示名；标识不由目录名唯一决定 |
| ExecutionProject | hostId、projectId、workspaceId、工程引用、缓存/输出位置；只保存本机适配所需信息 |
| SessionProjectBinding | accountId、hostId、sessionId、projectId、sourceRevision、创建操作引用 |
| ExtensionOperation | operationId、账号/绑定/资源范围、请求摘要、状态、已知副作用与结果引用 |

同一 NAS 目录可以关联多个会话，也可在不同执行电脑有独立工程映射；不复用另一台电脑的绝对路径。目录重命名/迁移需要显式重新定位并校验来源，不按同名目录猜测对应关系。

素材目录和 OpenFilm 工程分别保存。工程使用 OpenFilm 的 `film.html`、资源相对路径和项目结构；素材导入、代理或复制规则在后续设计中确保引用成立，不默认把整块 NAS 目录当作可直接编辑的工程，也不自动把原片搬到手机。

### 8.6 选目录开启会话与幂等

建议流程为：账号/实例就绪 → 读取有权来源 → 分页选择项目目录 → App 建本地草稿并保存 projectRef → 首次发送时执行“解析工程 + 创建关联会话” → 返回真实 sessionId 后沿用现有聊天。

单独的“创建空会话”若后续 UI 需要，必须是显式动作；浏览资料库、返回或切换目录不创建后台会话。创建操作以 operationId、principal 和资源范围去重，重复 ID 的参数变化返回冲突。

DSH、文件系统和 bridge 数据库之间没有分布式事务。实施时为关联操作使用独立 SQLite 本地事务账本（Node 24 环境核对后采用现有 `node:sqlite` 技术），记录 prepared、dispatched、known-result、completed、unknown。关联记录与幂等账本同库提交；已有绑定私钥保持在 bridge 身份存储中，避免无关迁移。

现有 `session/create` 并非通用持久幂等接口。只有确认目标宿主支持显式指定 sessionId 且行为满足去重时才使用；否则在派发后崩溃/失联标 unknown 并提供人工对账，不按会话列表差集猜结果，不自动再次创建或删除已存在工程。关联失败保留已知 sessionId 以供修复；取消不假定远端已停止。

### 8.7 媒体与服务入口预留

后续视频媒体采用受授权的 HTTP 流、Range 和缓存预算；聊天 WSS 只传项目、任务状态及小型元数据。大文件访问凭据绑定账号、实例、项目和期限，支持撤销与结果复核；不通过任意目录路径下载，也不扩展现有 present 文件接口为全盘文件浏览器。

预留 ServiceHandle / MediaHandle 作为结构化受控引用，不由手机随意指定目标 URL。真正嵌入 Studio 前核对 HTTP/WebSocket、Cookie、origin、TLS 和媒体请求认证。现有交付物离线 WebView 禁外网和原生桥的边界继续保留；OpenFilm 远程页面另设专用容器与授权通道。此阶段不承诺嵌入现有 Studio 已可用。

## 9. 协议演进与模块改造清单

以下命名是设计草案，未出现在当前能力清单中；实施时先在共享 protocol 定义 DTO、校验与错误，再同步当前协议正文及消费者。保持 `mobile/v1` 现有签名和必需字段，不直接给 v1 证书增加参与签名的 accountId。

| 候选能力 / 接口族 | 用途 | 兼容策略 |
| --- | --- | --- |
| `account/context/v1` | 返回从有效 binding 派生的账号、实例 owner、动作与策略 revision | 新增可选方法；账号管理模式可要求客户端协商，缺失时给升级提示，不退回共享 operator |
| `extension/catalog/v1` | 返回受当前账号过滤的扩展、开关、状态、版本及已实际提供的子能力 | provider 缺失可显示配置状态，但不广告其业务方法可用 |
| `library/read/v1` | 来源、项目目录和关联概要的分页只读查询 | 仅 provider 与授权同时满足时开放 |
| `library/session/v1` | 草稿项目引用、持久创建操作与关联结果查询 | 独立幂等契约；不假设旧 session/create 具备同样语义 |
| 后续媒体、工程写入与渲染能力 | 分别开放读取、工程变更和长任务 | 本轮只预留命名空间与引用，不提前冻结未验证的 wire 细节 |

能力可调用条件是“客户端支持 ∩ 实例实现 ∩ 当前授权”，具体业务另复核环境与来源状态。未协商客户端不接收新事件。provider 卸载或状态变化时退役租约与在途结果，更新目录快照；依赖重连才能重协商的能力不偷偷在旧连接中生效。

| 模块 | 主要位置 | 实施内容 |
| --- | --- | --- |
| protocol | 现有 frames/methods/constants；新增 account/extension/library 类型文件 | 版本化类型、校验、错误、资源作用域和能力协商；不复制常量 |
| bridge | config、store、auth、bridge 分发、各业务 service | owner 与授权上下文、端点配置、结果发布守卫；扩展注册、探测与本地关联账本 |
| App | contracts、bootstrap、host-store、store、notification-runtime | 账号分区与迁移、地址编辑、统一 Scope；编译期页面注册与独立扩展状态 |
| App 原生 | 现有 pinned TLS、通知、诊断与原生动作接线 | 保持原 pin 与权限边界；新诊断字段按 schema 兼容，真实 Android 回归 |
| Gateway | 既有准入与透明转发 | 不作为直连账号权威；确认新字段透传/帧预算与吊销，保持按需使用 |
| 部署/工具 | 后续新增各模块脚本和运维指南 | Mac/Windows 实例清单、启动监督、备份恢复、诊断；不把账号清单写成秘密分发包 |

新增源码文件名仅表示预期职责，当前不生成空实现。实施阶段不将全部业务继续堆进单个 bridge 分发函数或 App store；以小型 service 和显式依赖在现有 bootstrap / Cordis 生命周期接线。

## 10. 多端并发、任务与资源预算

### 10.1 聊天与控制

- 一个 binding 保持一条实际业务连接，主界面/通知客户端共享或交接；不同手机各自 binding，不复制 Keystore 身份。
- 多端可以订阅同一会话；会话发送沿用 requestId 与宿主 queue/steer 语义，两个手机不同 requestId 是两次真实输入。
- 审批沿用现有 first-result-wins / durable 对账；先接受与已结算分别显示，其他手机刷新结果，不另建手机独占会话锁。
- 断线后重新验证授权和订阅快照；不自动重放未知副作用。手机离线不自动终止电脑的既有任务。

### 10.2 工程写入与后续渲染

工程修改由执行端接受 expectedRevision，通过串行项目操作队列和短租约控制同项目写入；租约带代次，过期旧写入失效，提交前复核版本。租约不是 OS 文件锁；OpenFilm Studio 或本机用户的外部修改必须通过文件版本核对检测，冲突时重新读取。

未来渲染任务绑定账号、实例、projectId 和项目版本；每次输出独立目录，后台任务返回 operation/job ID，取消、成功、失败、unknown 分别表达。Tailscale 连通不提供这些任务语义。

Mac 24 GB 先以一个重型渲染任务并发作为测量起点，远端模型任务另设实例/机器并发预算；这不是性能承诺。多个 OS 用户的任务会共同消耗物理内存和磁盘，需要整机资源观测。缓存设置总容量/单项目上限和 LRU，低磁盘时暂停新增缓存与重任务并提示，保留工程及原片。

## 11. 迁移、备份与回滚

1. 先备份当前 DSH 数据、bridge 身份/绑定、App 配对数据的恢复说明及 NAS 配置；记录文件权限，不在日志中打印私钥或 token。
2. 个人 Tailscale 接入可以在 legacy 单 owner 实例上先验证，保留现有 LAN/Gateway 配置供显式回退，不自动关闭正在使用的服务。
3. App 地址变更、Scope 和列表缓存修复优先交付，确认旧绑定与通知不回流。
4. 账号存储采用新 schema version。既有绑定不默认为任意新增账号所有；本机 owner 审阅后迁移到指定 ownerAccountId。迁移中存在未归属绑定则账号模式不启动。
5. 新 App 先支持账号上下文，再开启实例 account-managed 模式；旧 App 连接受管理实例时显式要求升级。legacy 模式不宣传已具备多账号隔离。
6. 多使用者先建立独立 OS 环境，再迁移其私有会话/凭据；不复制同一个 bridge-state 给两个实例，防止身份冲突和互相替换。
7. OpenFilm 默认关闭；启用仅在选定实例，未配置 NAS 时仍可正常聊天。关闭扩展保留数据，后续清理由独立显式操作处理。
8. 回滚到旧版只在备份、存储兼容和绑定撤销状态核对后执行；不能为兼容旧码丢弃新授权或 unknown 操作账本。回退 OpenFilm provider 不删除工程。

每个阶段的应用/bridge 版本独立发布。只有 schema 或协议改造落地时才更新对应产品 CHANGELOG、当前协议/权限/兼容指南；本次纯规划不升级版本、不改变现行协议、不重启运行环境。

## 12. 实施阶段与完成条件

本文的阶段编号仅属于本方案，不复用历史协议 P0–P4。

| 阶段 | 交付与依赖 | 完成条件 |
| --- | --- | --- |
| S0：环境调查与基线 | 核实 Mac/Android/Clash/DSH、NAS 型号和现场接入，建立实例与端口清单 | 记录每条路径、协议、未知项和实际版本；没有 NAS 条件不阻塞手机→电脑试点 |
| S1：个人 Tailscale 与多手机 | 配置独立节点、bridge 监听、端点维护和路径显示；修复列表/sessionIndex 作用域；保持 Gateway 可选 | 两手机同时访问 Mac、独立撤销、切网/后台恢复；Mac 关机后其他电脑可访问，结果有设备记录 |
| S2：账号与执行隔离 | 新账号作用域/存储迁移、实例 owner、全业务授权；至少两独立 OS 用户/实例；依赖 S1 | A/B 历史、pending、通知、文件、凭据和 NAS 权限互相隔离；旧客户端和迁移失败保持明确状态 |
| S3：NAS 与扩展骨架 | 经核实的一种 NAS 接入；可信扩展注册、开关、环境状态、App 路由与资料库关联契约；依赖 S2 | 未安装 OpenFilm 或 NAS 断线不影响聊天；切实例不串状态；受控 provider 完成目录选择与幂等/unknown 用例 |
| S4：OpenFilm 专项设计与实现 | 详细资料库页面、正式目录→工程→会话流程、服务认证、媒体和编辑/渲染方案；依赖 S3 | 另有设计与代表性真实工程验收；不能仅凭扩展骨架通过宣布剪辑集成完成 |

代码实施以 S1 为第一批，S2 再开放不同使用者。S3 的类型可以在 S2 协议评审时预留，避免为尚未验证的剪辑流程提前实现完整引擎。

## 13. 验收矩阵

| 编号 | 场景 | 预期 |
| --- | --- | --- |
| N1 | 两部真实手机分别配对同一实例、同时看同一会话 | 两个 binding 均在线；更新一致；不相互 supersede |
| N2 | 同手机前台/后台切换、重连 | 同绑定连接正确交接；无重复审批、发送和通知 |
| N3 | Mac 关闭、Gateway 关闭分别测试 | 其他独立电脑仍可访问；已独立接入 NAS 按自身条件可访问；不误报 Mac 任务继续执行 |
| N4 | Wi-Fi/蜂窝切换、Clash 系统代理与 TUN | WSS pin/身份正常；模型请求可用；区分直接 bridge 与 Tailscale 底层路径 |
| N5 | Tailscale 启动迟于 DSH、注销/睡眠/重启 | 受管理服务可恢复；错误可见；不重复注册或产生新 hostId |
| N6 | 握手未完成、同绑定重连、relay 虚拟连接共同占用预算 | 上限含义与实际准入一致，连接关闭释放预算；容量耗尽不造成已有手机反复互顶 |
| A1 | 伪造 accountId、另一个实例的 sessionId/workspaceId | 由真实 binding 与对象归属判定，拒绝跨账号读取/操作 |
| A2 | A/B 账号切换，故意延迟旧列表/图片/通知/插件结果 | 首帧、缓存、sessionIndex、后台动作都不进入新账号范围 |
| A3 | 单绑定/整账号撤销与在途流/媒体窗口竞争 | 旧连接和租约失效；结果发布前复核；离线主机的未确认撤销单独显示 |
| A4 | 从 A 的工具进程访问 B 的用户目录、凭据及 NAS 目录 | OS/NAS 权限阻断；证明来自实际运行用户，不以页面隐藏代替 |
| A5 | 只改 cwd、只换 profile 的对照组 | 明确这些不提供跨使用者执行隔离，避免验收口径错误 |
| W1 | 两台 host 都有未分组列表，第二台响应延迟 | 不显示第一台缓存，不携带另一台的分页游标/索引 |
| L1 | 缺 OpenFilm、版本不支持、探测超时、provider 卸载 | 状态准确且有界，普通聊天持续可用；不自动安装或下载 |
| L2 | NAS 掉线/重新挂载/同名目录/符号链接越 root | 不误写残留本地目录，不越来源授权；OpenFilm 环境状态独立 |
| L3 | 选目录返回、首次发送、重复 operationId、创建后响应丢失 | 浏览不创建会话；已知结果复用；参数冲突报错；未知状态不自动重建 |
| L4 | 两账号同名项目、两个实例同 sourceId 展示名 | 实际引用含账号/实例/来源身份，不靠名称猜测或串缓存 |
| C1 | 同会话多手机发不同输入、竞争审批 | 遵循真实两次输入与宿主仲裁；不宣传天然单写者 |
| C2 | 项目租约过期、Studio 外部改工程、重复渲染请求 | 后续专项验证版本冲突、fencing、独立输出与操作幂等 |
| V1 | 新旧 App/bridge/Gateway 组合、能力缺失与未知事件 | 只调用协商能力；受管理实例不退回全权 legacy；不影响已有可用业务 |

纯类型和受控 provider 测试不替代 Mac/Android/NAS 实测。所有结果记录基线、构建产物、版本、网络、命令、预期与实际，并区分未执行项。

实施改 protocol 时，运行 protocol 构建/测试及受影响三产品类型/测试；App 原生依赖变化需新 APK 与真机。命令遵循[仓库检查规则](../../../AGENTS.md)和[独立发布规范](../../releases.md)。

## 14. 尚需调查的输入与决策门槛

| 输入 | 影响 | 处理时点 |
| --- | --- | --- |
| NAS 型号、系统、本地协议、现场常开设备与管理权 | 直接节点还是子网路由器；文件适配和目录权限 | S0，NAS 集成前必须落实 |
| Mac Tailscale 安装渠道、实际 DSH/Node/OpenFilm 版本 | 服务启动、API/CLI 适配和环境探测 | S0；不以当前 Windows 结果替代 |
| 两部目标 Android 的系统/ROM、是否需要手机本地代理 | VPN 与后台运行的真实组合 | S0/S1 |
| 各站点私网网段、NAT/UDP、上行带宽 | NAS 路由冲突、P2P 成功率与视频可用性 | S0/S1，按实际链路测量 |
| 后续不同使用者数量、是否存在不互信成员 | OS 用户是否足够、是否需要 VM | S2 开放多使用者前 |
| OpenFilm 是否需要多人同时编辑、目标预览码率和原片体量 | 写入协议、缓存与媒体预算 | S4 专项前 |
| 跨电脑账号统一登录与全局撤销期望 | 中央身份服务与离线授权取舍 | 个人试点后另评审，不作为 S1 依赖 |

调查项不阻塞已经具备条件的手机→电脑接入，也不通过假定 NAS 型号来补齐缺失事实。

## 15. 参考与本次验证边界

- [Tailscale 连接类型](https://tailscale.com/docs/reference/connection-types)：直接 UDP、DERP、Peer Relay 及官方路径诊断。
- [Tailscale 子网路由器](https://tailscale.com/docs/features/subnet-routers)：现场接入、路由审批、访问策略及冗余。
- [Tailscale NAS 与文件访问](https://tailscale.com/docs/use-cases/personal-or-at-home-use/access-nas-media-file-servers)：支持平台、服务地址和客户端访问方式；不据此推断海康互联设备兼容性。
- [当前架构](../../shared/architecture.md)、[权限模型](../../shared/security.md)、[兼容规则](../../shared/compatibility.md)：已有产品边界；本方案中的新增能力仍处于规划。
- OpenFilm 工程约定参考本会话读取的 `openfilm-edit` 技能；CLI 能力以本次 Windows `openfilm --version`、`openfilm --help`、`openfilm doctor --help` 输出为依据。

本次只编写方案与索引、核对源码和 CLI 帮助；没有安装 Tailscale、变更网络/Clash、创建账号、操作 NAS、运行 OpenFilm 工程或部署新版本。文档链接及差异检查的执行结果在交付时单独报告，不将本节当作产品验收记录。
