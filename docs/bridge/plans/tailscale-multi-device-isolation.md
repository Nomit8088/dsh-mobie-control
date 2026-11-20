# Tailscale 多设备接入、账号隔离与 OpenFilm 扩展技术方案

状态：S1a 单 APK 用户态网络开发原型已有历史构建证据；mobile/v2 tailnet-only 破坏性改造已完成源码级实现，App 0.6.5 / vc18 已发布到更新通道，但尚未安装、未替换运行中 bridge、未完成现场验收。原型，完成离线 Go/JVM 回归、双 ABI AAR、Android 原生编译与签名 Release APK 构建；APK 的签名、双 ABI 与 16 KiB 打包对齐检查通过，真实设备结果仍待记录。全量同步升级、首期权限边界及“手机用户只安装一个 Cetus APK”已确认。账号/权限模块后置，代码与构建验证不等于真实授权、两手机、Clash 或 Mac/Android 现场验收完成。

日期：2026-11-15；2026-11-16 按确认调整为全量同步升级、网络优先、权限后置，并将手机接入路线改为单 APK 内嵌用户态节点。

> **2026-11-17 账号与管理范围调整（规划，尚未实施）：** 后续用户、设备审核、实例授权、独享/共享模式、会话共享及有限离线规则，以[统一管理平台设计](../../gateway/plans/unified-platform-user-permissions.md)为准。新设计将 Gateway 扩展为统一管理控制面，仍不转发会话业务；支持一 DSH 多账号共享工作区/执行环境、按会话 owner 或指定收件人隔离接口访问，不再要求每账号独占 OS/DSH，也不承诺工具执行沙箱。下文“一使用者一 OS 实例”“账号管理仅本机 owner”“Gateway 永久仅分发”“中央登录以后再议”等条款保留旧方案上下文，不作为新账号设计约束；新增/变更授权须在线，租约到期取签发后 24h 与本次登录绝对到期较早者，本机策略独立检查。平台控制面的公网化与手机 AuthKey 入网以[公网控制面规划](../../gateway/plans/public-control-plane.md)为准（2026-11-20 已在源码实现；公网部署与真机验收待完成）。新版本重新登记，不做旧 owner 映射/绑定继承；App 首期只保留一个账号登录态；模式转换明确失败不自动重试、不阻塞撤销。单 APK、业务 Tailnet/pinned TLS、未知副作用保护和 NAS/OpenFilm 后续专项仍有效。
>
> 本文旧基线中的“S2 全部未实施”“旧列表作用域”“授权先改内存再写盘”等现状不覆盖最新账号提交 `3a16f2bb9864f167e3c2c1290d1e0b460d39f616`：该提交已有单 owner schema 3、`account/context/v1`、写成功后发布、绑定/发布围栏及部分 App 账号作用域；仍没有本次统一平台、多成员或会话共享。设计初次核对时仅通过 Git 对象读取源码；2026-11-17 随后按用户要求已将工作树快进到该提交，未重建、重启服务或重新验证运行环境。旧测试、构建与发布记录保持原时点含义。

已确认升级边界（2026-11-16 原方案；账号与管理部分服从上述调整）：电脑插件与手机 App 配套升级，允许重新初始化 bridge 配置与 App 配对数据。不要求旧客户端接入新版、旧绑定继续使用或自动迁移旧连接配置；新版内部正常重连、同绑定前后台交接和多手机并发仍是必需行为。同账号手机按完整业务 operator 设计，账号归属、配对策略和 provider 安装/开关由本机 owner 管理。S1 升级为 mobile/v2 与本地 host-local 鉴权，清除旧设备/绑定后重配对，允许个人网络版本独立切换；S2 账号引导与动作契约在该阶段开发前冻结，不以网络地址推导身份。

主责：bridge 与 App；S1a 由 App 原生网络与构建模块负责，bridge 提供现有配对/业务验证端。共享 protocol 协作；Gateway 仅保留独立 APK 更新分发，旧业务中继彻底删除。

源码核对基线：`7b2f08f7ee5c8b3f32037f28b2931de99aacebdc`，编写时已有未跟踪验证目录，本方案不使用或修改其中内容。

入口：[Bridge 文档](../README.md) · [App 文档](../../app/README.md) · [文档中心](../../README.md)。

本文规定技术边界、改造位置、依赖和验收顺序。当前产品行为以[共享协议](../../shared/protocol.md)、[权限模型](../../shared/security.md)及源码为准；网络接入和现场步骤见[bridge 开发与配置](../development.md#tailscale-接入与现场验收)，后续能力不能因写入本方案就视为已实现。OpenFilm 的详细页面布局、工程编辑、预览与渲染业务在后续专项设计中展开。

## 1. 需求与主要决策

| 需求 | 技术决策 |
| --- | --- |
| 多台电脑、多部个人 Android 手机；Mac mini M4 / 24 GB / 1 TB 常驻 | 每台电脑独立安装 Tailscale；每个 DSH 实例保留独立 bridge 身份；同一使用者的多手机分别配对 |
| 手机用户只安装一个 Cetus APK | App 内嵌用户态 Tailscale 节点，通过原生网络适配连接电脑；不依赖独立 Tailscale App，不注册系统 VPN；首次网络授权与业务配对由 App 引导 |
| Mac 网络没有公网 IPv4；公网服务器带宽小 | Tailscale 作为唯一业务接入网络；复用既有 pinned HTTPS/WSS；日常访问不依赖自建 Gateway 转发 |
| Mac 离线不影响其他服务 | 不将 Mac 设为其他节点的唯一出口、子网路由器、DNS 或统一业务入口；其他节点独立提供服务 |
| 电脑仍需 Clash 访问模型 | Tailscale 承担设备通信；执行电脑自己的模型客户端使用 Clash；分别验证路由、DNS 与代理生效 |
| NAS 经海康互联远程访问，型号和系统未知 | NAS 自身接入或由 NAS 所在网络的独立设备接入；先核实能力，不假设与 Mac 同网或支持容器 |
| 现在个人多设备，以后多账号 | 首期一使用者一独立 OS 普通用户与 DSH 实例；账号授权由目标 bridge 本地执行，不依赖在线中央登录服务 |
| 账号与工作区隔离 | 区分账号权限、项目组织和进程文件权限；工作目录与列表过滤不构成工具执行沙箱 |
| 允许电脑插件与 App 全量升级、完全重新配置 | 配套发布后清洁初始化并重新配对；取消旧绑定迁移、旧客户端兼容和旧地址在线交接要求；历史业务数据及未完成副作用按第 11 节保留证据 |
| 多手机访问同一项目 | 多端可查看；发送和审批沿用宿主仲裁；工程写入、长任务另设版本和任务归属 |
| 预留 OpenFilm 资料库页面 | 按 DSH 实例启用可选 provider；预留能力发现、环境检测、资料库目录与会话关联 |
| NAS 按项目分目录，选择目录开新会话 | 素材来源、NAS 项目目录、执行工作区、OpenFilm 工程、会话分别建模并显式关联 |

首期不建设自研 NAT 穿透、整机 VPN、出口节点管理、插件市场、中央业务 Gateway 集群或跨实例自动任务迁移。电脑保留官方 Tailscale 客户端；手机只为 Cetus 受控连接内嵌用户态节点。独立手机 Tailscale 客户端可作开发对照，不作为产品交付前置条件。

## 2. 已有能力与实际缺口

| 领域 | 源码现状 | 本方案改造 |
| --- | --- | --- |
| 多手机连接 | 初稿基线的 [transport](../../../packages/dsh-mobile-bridge/src/transport.ts) 仅替换同 binding；不同手机可并发，但入站按总集合限流，虚拟连接未统一准入 | 当前工作区只保留 tailnet，最多 [8 条已认证连接](../../../packages/mobile-protocol/src/constants.ts) 加 8 条待认证握手，满额可验证同绑定替换并对异步认证围栏；代码回归已执行，真实主/后台与多手机验收仍待完成 |
| 监听与配对 | [bridge](../../../packages/dsh-mobile-bridge/src/bridge.ts) 自动选择实际本机 tailnet 地址；非本机/非tailnet拒绝，配对无地址覆盖，claim 返回监听端点 | 新版显式绑定 Tailscale 地址后重新配对；首期不建设已有绑定的在线地址编辑和迁移 |
| TLS 身份 | [TLS](../../../packages/dsh-mobile-bridge/src/tls.ts) 持久保存证书/私钥；[Android pin 校验](../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PinnedTls.kt) 校验 SPKI | 改地址不应自动轮换身份或密钥；普通浏览器另需符合其证书和主机名规则 |
| 设备授权 | [store](../../../packages/dsh-mobile-bridge/src/store.ts) 的绑定只有 `operator`，没有账号归属；[auth](../../../packages/dsh-mobile-bridge/src/auth.ts) 检查绑定、吊销和 epoch | 增加实例 owner、绑定账号归属及统一资源授权上下文 |
| 工作区 | [workspaces](../../../packages/dsh-mobile-bridge/src/workspaces.ts) 已有列表、创建、重命名、移除；会话按工作区组织 | 复用已有业务，增加归属/授权；不重复实现注册表 |
| 会话等业务 | [分发器](../../../packages/dsh-mobile-bridge/src/bridge.ts) 对实例共享控制器调用；当前配对手机按同实例操作员使用 | 先隔离实例，再覆盖会话、pending、通知、文件等全部访问面 |
| App 作用域 | [聊天正文缓存](../../../apps/mobile/src/store/chat-history-cache.ts) 已有 host/binding/boot 分区；[store](../../../apps/mobile/src/store/store.ts) 的会话列表缓存 key 只含 archived/workspace/query | 列表与 sessionIndex 纳入完整实例作用域；该跨电脑路径有静态证据，需定向复现与回归，本文不宣称已修复 |
| 手机内嵌网络 | 当前开发原型经 [Go 模块](../../../apps/mobile/modules/cetus-tailnet-go/README.md) 与受认证 loopback SOCKS 接入；[原生客户端](../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PinnedTls.kt) 继续 OkHttp pin 校验并按 pin/网络代次缓存，[传输契约](../../../apps/mobile/src/contracts/transport.ts) 补请求取消 | 已完成构建与离线 TLS/WSS 纵向回归；仍须第 3.5 节真实授权、两手机及成本门槛 |
| 网络诊断 | [诊断契约](../../../apps/mobile/src/contracts/diagnostics.ts) 仅 `tailnet`；该字段表示应用路径 | 复用应用路径定义，显示 tailnet 主机连接；Tailscale P2P 类型作为独立、可未知的测量，不为旧客户端保留专门兼容路径 |
| 插件交互 | [mobileInteractions](../../../packages/dsh-mobile-bridge/src/plugin-interactions.ts) 是已有会话内的受限表单/动作，handler 有短时限 | 顶级资料库采用独立可选契约；不把长任务塞入插件卡片 handler |
| 账号 | 手机已有本地模型服务账户流程，Gateway 仅 APK 分发 | 两者都不等同于本文的 Cetus 使用者账号；显式建立归属关系 |

历史指南中的早期非目标或旧版本表不用于推断当前源码缺少工作区写操作，旧 E2EE 已移除。源码存在、自动化通过和真实设备/部署验收分别记录。

## 3. 网络拓扑与连接路径

```mermaid
flowchart TB
    Phones[Android 手机 A / B：Cetus APK 内嵌用户态 Tailscale]
    Mac[Mac mini：Tailscale]
    Win[Windows：Tailscale + 独立 DSH / bridge]
    Other[其他电脑：Tailscale + 独立服务]
    OwnerA[使用者 A：OS 用户 + DSH 实例 A]
    OwnerB[使用者 B：OS 用户 + DSH 实例 B]
    NasAccess[NAS 自身 Tailscale / NAS 现场子网路由器]
    Nas[远程 NAS：项目素材目录]
    Gateway[独立公网 Gateway：仅 APK 分发]
    Phones -->|pinned WSS，经 Tailscale| Mac
    Phones -->|独立连接| Win
    Phones -->|独立连接| Other
    Mac --> OwnerA
    Mac --> OwnerB
    Phones -->|独立访问| NasAccess
    Mac -->|素材访问| NasAccess
    NasAccess --> Nas
    Phones -. 独立更新源 .-> Gateway
```

图中边表示可达关系，不表示每条链路都已 P2P。Tailscale 可经直接 UDP、DERP 或 Peer Relay 传输；自建小带宽 Gateway 与 Tailscale 中继是两种不同服务。

### 3.1 首期接入方式

1. 每个服务电脑安装官方 Tailscale 客户端，加入获准的 tailnet；手机只安装 Cetus APK，在 App 内启动用户态节点并引导浏览器登录授权。不同使用者保留自己的网络身份，不提供预置共享 auth key 的免登录包。
2. 首次引导区分“网络登录授权”和“Cetus 设备配对”。节点获准并达到可连接状态后再进行配对；取消登录、等待审批或离线时显示对应状态，不把已保存绑定当作网络已就绪。初版不提供多 tailnet 并行节点。
3. 不选择默认出口节点。启用 MagicDNS 可简化人工访问，Cetus 首期仍可保存固定 Tailscale IPv4 地址；域名解析若后续开放，必须走内嵌网络适配并单独验收。
4. bridge 显式监听当前电脑的 Tailscale 地址；本机管理接口保持 loopback。网络访问规则只放行需要的身份、目标和业务端口。
5. 一次性配对仍通过现有主机页面签发；每部手机单独签发并核销。手机保存 bridge 公钥、SPKI 与自己的绑定；网络授权不直接授予业务权限。
6. 普通聊天、审批和文件小数据复用现有 HTTPS/WSS，通过第 3.5 节统一原生适配进入用户态网络；普通系统请求不会因库已打包而自动走该网络。
7. Gateway uplink 与所有业务路由删除，仅独立 APK 更新分发保留。更新服务器离线不影响已安装 App 对在线主机的业务访问。

Tailscale 地址随节点身份保留，重新安装、删除重加或网络配置调整后仍需核对。bridge `hostId` 是实例身份，不从 Tailscale IP、机器名或物理网卡推导。

### 3.2 当前配置示意与待改造

以下只展示当前已存在的 bridge 配置字段，放入目标 DSH profile 的对应插件配置；示例地址需要替换，并非可直接部署的完整 profile：

```yaml
host: 100.101.102.103
port: 3780
adminHost: 127.0.0.1
adminPort: 3781
```

[配置 schema](../../../packages/dsh-mobile-bridge/src/config.ts) 中 `host`、`dataDir` 属于配置文件字段；配置在启动时读取。首期实施不依赖“自动选中 Tailscale 网卡”，也不通过关闭 TLS 验证解决连通问题。

首期采用重新配置与重新配对，不实现已有绑定的在线地址编辑、无 hello 探测或保留旧连接的地址交接：

- 升级时按第 11 节停用旧实例、隔离旧 bridge 身份与手机配对数据；新版读取明确配置的 Tailscale 监听地址后，再签发新的配对码。只更改二维码地址但监听不可达仍视为配置失败。
- 新配对只接受有效 `wss` 主机、端口和产品路径，重新保存经配对验证的 SPKI、主机公钥与新 binding；不从旧配对记录复制信任或账号归属。
- 新版后续若需要改变地址，首期要求断开并忘记该绑定、在本机管理端撤销对应绑定后重新配对；不提供保留原 binding 的在线编辑承诺。旧订阅、通知客户端及原生动作必须随精确解绑退役，迟到回调不能恢复已忘记的绑定。
- [App 连接](../../../apps/mobile/src/protocol/app-client.ts)只保留 tailnet；清除旧 relay 偏好、绑定及远端授权，不导入旧路径或凭据。
- 更新源与业务中继分开处理。首轮升级使用另行交付的签名 APK；独立更新源仅从当前旧电脑或唯一合法旧源提取公开 HTTPS origin/pin，多源不猜，不迁移凭据，用户可单独配置；APK 固定验签公钥保持，不为更新强制业务经 Gateway。
- 当前 Android 是 SPKI 固定路径，证书缺新地址 SAN 不应直接推导为必须轮换密钥。全量初始化产生新身份时按新配对建立信任；浏览器打开 OpenFilm 的 HTTPS、Cookie 与主机名验证另行设计。

### 3.3 启动、网络状态与 Clash

Tailscale 要在 bridge 绑定地址前就绪。macOS 采用经验证的官方 Tailscale 安装方式，DSH 以指定普通用户的受管理后台服务运行；启动定义明确 Node/DSH 的绝对路径、WorkingDirectory、DSH_HOME、profile/patch 和代理环境，不依赖交互 shell。用户登录后可采用 LaunchAgent；要求注销后或登录前持续运行时，评估指定普通用户的 LaunchDaemon 与 Tailscale 安装方式。FileVault 重启解锁、钥匙串和 NAS 凭据可用性分别验收，不将“开机自启”直接等同于断电后免人工恢复。记录登录、注销、重启、睡眠、唤醒和 VPN 接口延迟出现时的真实行为。首期可用外层进程监督重试启动；后续若在插件内做监听重试，应与整个 DSH 进程的生命周期分开，避免重复注册服务。

不同实例分别管理模型代理。系统代理或环境变量不保证所有 Node 模型 SDK 自动使用代理，须用实际模型客户端验证。Clash/Mihomo TUN 模式需要处理 Tailscale IPv4 `100.64.0.0/10`、IPv6 `fd7a:115c:a1e0::/48` 及 tailnet DNS 的路由，具体字段按所用客户端版本确认；代理规则的 DIRECT 与 OS 路由排除分开验证。

Android 标准 VPN 客户端通常共用一个系统 VPN 槽位；本方案的 Cetus 用户态节点不注册 `VpnService`，不要求停止 Clash 来腾出该槽位。但其控制面、UDP/DERP 等底层流量仍受手机网络和代理影响，必须真机验证与 Clash 的路由、DNS 和后台组合，不承诺天然共存。本地助手模型继续使用自己的网络配置，不自动改走内嵌节点。

### 3.4 路径诊断与性能门槛

由电脑侧针对实际 peer 使用官方 CLI；下列是安装并登录 Tailscale 后的诊断命令，peer 名称替换为实际目标：

```text
tailscale status
tailscale ping <peer-name-or-tailscale-ip>
tailscale netcheck
```

App 仅 `tailnet`，不用于推断底层 P2P/DERP；本项目 APK Gateway 不承载业务。初期人工记录官方 CLI 结果；可选自动诊断将 connectionType、观察端、目标、采样时间和有效期分开保存，缺观测显示 unknown。Mac 观测到的 Mac→NAS 路径不代表手机→NAS 路径。

分别测试手机→Mac、手机→其他电脑、Mac→NAS 和手机→NAS。建议验收基线为两部真实手机同时在线 30 分钟，Wi-Fi/蜂窝切换各至少三次；结果记录延迟、断连恢复、实际吞吐及中继类型。该基线是待执行测试，不是已通过结果。

视频性能以代表性预览的实际码率验收：可持续吞吐应高于所选预览码率并保留余量，记录拖动定位和首帧延迟。原始素材、代理预览与成片下载分别测量，不给未测网络承诺统一速度。直连困难时先查 UDP、NAT、路由和代理；不默认把视频切回小带宽 Gateway，也不默认自建 DERP。

### 3.5 单 APK 内嵌网络架构与原型门槛

产品路线采用应用内用户态节点。当前原型已锁定 Go `1.27.4`、Tailscale `v1.104.7`、gomobile `v0.0.0-20261011034528-197770444867`、JDK 17、NDK `27.1.12297006`、API 24 和 `arm64-v8a` / `x86_64`，从受跟踪源码构建 AAR 并验证 16 KiB ELF LOAD 段。实现与 API 见 [Go 模块](../../../apps/mobile/modules/cetus-tailnet-go/README.md)及 [App 开发](../../app/development.md#应用内-tailscale-网络原型)。Android 编译与离线回归已执行，真实节点授权和运行成本尚未验证。底层选用独立受认证 loopback SOCKS，直接调用锁定 SDK 的 netstack TCP 分支，不使用同时暴露 LocalAPI 的 SDK Loopback，也不允许公共 DNS/系统拨号回退；该内部 SDK 适配点升级时必须重验。

| 模块 | 责任与边界 | 维护约束 |
| --- | --- | --- |
| 原生网络模块 | 节点登录、状态保存、启动/停止、网络变化和受控拨号；一个 App 安装在初版只管理一个活动网络身份 | 前台界面与 Headless/后台运行共用节点所有者，不为每个 host、页面或 binding 启动独立节点；与现有后台开关及手动暂停策略接线 |
| 原生传输适配 | 让配对 HTTPS 与业务 WSS 进入内嵌网络；优先复用现有 OkHttp 的 TLS pin 校验与错误映射 | 封装原生拨号或受控本地代理；原型确定其一，不并行维护两套 TLS 信任实现；若使用代理，只在 loopback 以受控凭据开放，不暴露 LocalAPI |
| App 业务契约 | 继续经 `PinnedTransport` 请求和连接；bootstrap 注入实现，网络状态由独立服务提供 | 页面、store、配对协议不直接调用 Go/JNI；现有同步 `openSocket` 返回句柄与关闭/错误回调语义需保留，等待节点的拨号必须有界、可取消 |
| bridge 身份与授权 | 保持 SPKI、主机签名、设备绑定、吊销和后续账号守卫 | 网络登录状态、tailnet 用户、节点 IP 不成为 owner 或业务授权来源 |
| 构建与升级 | 将锁定版本的 Go/原生产物、所需 ABI 与许可声明编入签名 APK | 从源码固定依赖并可重复构建；维护在受跟踪 native module/构建入口，不能只改 prebuild 生成目录；升级后重新验证节点状态兼容与真机矩阵 |

连接池不能继续只以 pin 区分客户端：必须纳入所选网络路径和节点代次，节点停止、退出或重新登录后取消在途拨号并退役旧池、WSS 与迟到回调。前台/后台共享节点不改变每个 binding 只有一个实际业务连接的规则。节点暂时不可用时保留用户的暂停选择，不能由另一运行时偷偷恢复连接。

网络身份状态与 Cetus 设备私钥、主机绑定分库存放，使用 App 私有受保护存储并核对系统备份边界；节点密钥、auth key、完整登录 URL/token 不进入二维码、业务 payload、通用日志或诊断导出。登录 URL 通过经过校验的官方授权入口交给系统浏览器；返回 App 后以节点实际状态确认成功，不能只根据页面回跳判定。首次仍需网络账户及 tailnet 策略允许；单 APK 不等于取消外部网络授权。

退出网络登录时停止该节点的全部连接并清理本地网络凭据，保存业务绑定仅供重新认证使用；它不等同于在电脑上撤销 binding，也不能宣称已删除控制面的节点记录。节点被远端撤销或需要重新授权时停止业务恢复并明确提示。业务请求已派发而结果未知时继续保留对账保护，不通过重登自动重放。pin/主机身份失败不触发信任降级或静默切换 Gateway；业务无 Gateway 回退，独立 APK 更新不受此路径影响。

当前文件读取复用已认证业务通道；后续新增 HTTP 媒体、Range、WebView 和 NAS 连接时必须明确其适配入口。普通 `fetch`、WebView 或第三方文件客户端不会自动取得内嵌网络能力；图中的手机→NAS 是后续可达目标，不属于首轮原型已经支持的协议。

按下列顺序推进；原型不通过时修正集成实现或重新评审，不把“另装 Tailscale”记作最终单 APK 交付：

| 原型工作项 | 通过门槛 |
| --- | --- |
| 可重复构建和启动 | 锁定上游/工具链和目标 ABI，从干净构建得到可安装 APK；无独立 Tailscale App、无系统 VPN 服务时节点可以启动、停止并复用受保护状态 |
| 登录与故障恢复 | 首次网页授权可完成；取消、待审批、断网、进程重启、节点撤销及重新登录状态可区分；没有共享内置密钥，也不无限阻塞界面 |
| HTTPS/WSS 纵向打通 | 在原型 APK 内完成真实 bridge 配对、握手及一次受控业务读取；有效 pin 成功，错误 pin 在请求/hello 发出前失败；验证取消与旧代次回调退役 |
| 生命周期和代理 | 两部目标 Android 上分别验证 Wi-Fi/蜂窝切换、锁屏、后台开关、手动暂停、进程重启和 Clash；前后台不重复创建节点或顶替同绑定业务连接 |
| 成本与可维护性 | 对比现有 APK 记录包体、启动时延、空闲/在线内存、后台电量及恢复时长；结果经评审确定预算，未测前不承诺固定增量；明确升级和故障诊断入口 |

当前原型的接口、状态/错误分类、存储和连接池已由源码及离线测试约束；真实设备通过上述门槛后再冻结交付契约，完成完整通知/文件及 S1 多手机回归。原生工作在收到请求时捕获操作修订，排队和等待节点锁期间也受暂停/退出/重新登录退役保护；不能在后来新节点上派发旧 POST 或 WSS。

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
| 公网 Gateway 离线 | 仅该服务的更新；tailnet 到 bridge 的业务不依赖它 |
| Tailscale 协调服务暂时不可用 | 已有连接、新设备接入和重建连接的表现依客户端状态与服务条件而定；不承诺控制面完全离线时无限可用 |
| 某手机被系统结束或移除网络权限 | 对应手机连接与通知；主机任务不因此自动取消 |

## 5. Cetus 账号与本地授权

### 5.1 账号含义与首期边界

本文账号是 Cetus 使用者身份，与 Tailscale 登录身份、模型服务账户分开；Gateway 不再有 device session。首期提供独立使用者档案、设备归属与本地绑定授权，不建设密码注册、跨设备云同步或 OAuth 登录服务；这些可后续接入统一身份提供者。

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

已确认首期同账号手机均为完整业务 operator，可读取、发送、修改、执行和审批，设备委托支持精确撤销；账号归属、配对授权策略和 provider 安装/开关只由本机 owner 管理。以 owner 的私人工作区为默认业务集合。若增加 viewer 等角色，另行定义动作矩阵；现有 `operator` 名称不自动证明新的账号归属或跨账号权限。

账号绑定信息可先通过版本化本地授权存储扩展现有 bridge store，不为此立即引入独立中央数据库。全量升级仅初始化新 schema，不自动导入旧 binding 或推断其账号归属。授权变更必须串行提交，并在成功持久化后才替换正在使用的内存状态；持久化失败返回错误，当前授权保持原状态。现有 store 先改内存再 flush 的实现不可直接作为此提交保证，临时文件加 rename 只解决文件替换原子性。长任务、关联和幂等记录进入独立本地事务存储，见第 8 节。

### 5.3 授权与吊销流程（S2）

1. 本机 owner 设置实例所属账号并生成一次性配对码；手机完成现有设备签名配对。
2. bridge 为真实 binding 写入账号、动作范围和 revision；手机提交的 accountId 只作为待核对的选择信息。
3. 每次连接从有效 binding 派生 principal。新版只开放已初始化 owner 的账号模式；在 ready、替换同绑定连接和任何业务快照之前，强制校验客户端账号能力及 binding 的账号归属，不满足则明确拒绝，不能回落旧 operator 模式。每次请求再验证绑定、epoch、证书、租约及资源权限。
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

### 5.5 网络阶段的权限适配架构

S1 使用 mobile/v2 设备身份、binding、V2 签名、吊销、epoch 和证书校验；不生成临时 accountId，不把 Tailscale 登录者映射为 owner。S2 以后加入账号权限时沿用以下接线，避免每种网络和业务各写一套授权：

| 层次 | 输入与职责 | 后续接入位置 |
| --- | --- | --- |
| 传输层 | pinned HTTPS/WSS、唯一 tailnet、连接生命周期与容量；输出已验证设备/绑定和连接代次 | 业务使用 [transport](../../../packages/dsh-mobile-bridge/src/transport.ts)，不携带从 IP 推导的权限 |
| 身份解析 | 从本地权威存储解析 binding → principal；S1 只使用现有绑定信息，S2 强制补齐 account/owner/policyRevision | 以 [auth](../../../packages/dsh-mobile-bridge/src/auth.ts) 为边界，账号能力检查置于 ready、supersede 和业务快照之前 |
| 资源授权 | 统一接收 principal、明确 action 与资源引用；从真实对象解析归属，不接受客户端声明代替授权 | 在 [bridge 分发](../../../packages/dsh-mobile-bridge/src/bridge.ts) 前统一守卫，并向 session/workspace/pending/file/provider 适配器传验证后的上下文 |
| 异步发布 | 请求开始与发布前都检查绑定/策略 revision、连接 generation 和资源归属；撤销、切换或 provider 退役使在途结果失效 | 订阅、通知、文件窗口和长任务共用上下文及取消信号；派发后的未知副作用保留账本，不自动重放 |
| 手机作用域 | S1 保留 hostId + bindingId 与运行代次；S2 统一加入权威 accountId，持久数据和运行数据分别选生命周期 | 单一 Scope 构造入口供 store、缓存、草稿、通知和原生动作使用；账号上下文未就绪时停止恢复业务 |
| 授权存储 | 修改先持久提交再发布有效内存状态；schema/owner 初始化失败不准入 | S2 改造现有 store 提交语义，不让网络模块自行写角色或补默认 owner |

上述账号上下文、动作分类和存储改造是 S2 的实现契约方向，不在 S1 添加空策略实现或虚假账号字段。S1 已在网络认证的异步边界增加状态/当前授权复核；后续扩展从该鉴权边界进入，不能绕过到直接读取宿主服务。S2 协议评审须覆盖版本/必需能力、principal/Scope 的精确类型、对象归属解析器及完整业务覆盖清单。

## 6. 工作区与手机端状态隔离

工作区保留 DSH 原生注册表和 `sessionController` 语义。创建时使用明确 workspaceId；不同时传 cwd，不将“未分组”作为授权失败的回退。权限未知或工作区不存在时停在错误状态，避免静默落入进程默认目录。

同账号不同项目的 cwd 用于组织上下文；允许工具执行后，模型可能访问该 OS 用户的其他可读文件。要求项目之间严格隔离时，需另设 OS/容器/虚拟机或已验证的执行沙箱；NAS root 校验只能约束资料库接口，不能限制其他终端工具。

新版 App 在取得并核实 bridge 的权威账号上下文后，才恢复列表、草稿、pending、通知与资源入口；账号上下文缺失时保持配置/错误状态。旧 App 的配对、缓存和偏好不自动迁入新版作用域，按第 11 节重新初始化；旧草稿、未确认派发和创建保护先保留人工对账证据，不自动重投。

App 新增账号后，统一作用域结构：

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

### 8.1 S3 范围与后续边界

S3 阶段只落扩展基础设施，当前 S1 网络阶段不实施本节模块：实例级开关、可信 provider 注册、环境状态契约、资料库/工程/会话关联类型及 App 预留路由。可用受控 provider 验证目录与会话流程。正式资料库视觉设计、OpenFilm Studio 手机嵌入、时间线编辑、自动素材理解、预览和渲染调度另立专项。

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

以下命名是设计草案，未出现在当前能力清单中；实施时先在共享 protocol 定义 DTO、校验与错误，再同步当前协议正文及消费者。电脑插件和 App 配套升级，不要求新版接入旧端或运行旧授权模式。当前已升级 `mobile/v2` 和 V2 签名；未来账号权威放在服务端 binding 授权中，不向现行证书直接追加未版本化签名字段；若实施中确需改变签名输入，必须显式使用新版本上下文并同步升级相关消费者，不保留旧验证分支。

| 候选能力 / 接口族 | 用途 | 准入与可选性 |
| --- | --- | --- |
| `account/context/v1` | 返回从有效 binding 派生的账号、实例 owner、动作与策略 revision | 新版必需能力；握手在 ready/supersede/快照之前检查客户端显式声明并完成 principal 核验；缺失、旧端或未初始化时明确拒绝，不退回共享 operator |
| `extension/catalog/v1` | 返回受当前账号过滤的扩展、开关、状态、版本及已实际提供的子能力 | provider 缺失可显示配置状态，但不广告其业务方法可用 |
| `library/read/v1` | 来源、项目目录和关联概要的分页只读查询 | 仅 provider 与授权同时满足时开放 |
| `library/session/v1` | 草稿项目引用、持久创建操作与关联结果查询 | 独立幂等契约；不假设旧 session/create 具备同样语义 |
| 后续媒体、工程写入与渲染能力 | 分别开放读取、工程变更和长任务 | 本轮只预留命名空间与引用，不提前冻结未验证的 wire 细节 |

能力可调用条件是“客户端支持 ∩ 实例实现 ∩ 当前授权”，具体业务另复核环境与来源状态。未协商客户端不接收新事件。provider 卸载或状态变化时退役租约与在途结果，更新目录快照；依赖重连才能重协商的能力不偷偷在旧连接中生效。

| 模块 | 主要位置 | 实施内容 |
| --- | --- | --- |
| protocol | 现有 frames/methods/constants；新增 account/extension/library 类型文件 | 版本化类型、校验、错误、资源作用域和能力协商；不复制常量 |
| bridge | config、store、auth、bridge 分发、各业务 service | owner 与授权上下文、端点配置、结果发布守卫；扩展注册、探测与本地关联账本 |
| App | contracts、bootstrap、host-store、store、notification-runtime | 新账号分区、重新初始化与精确解绑、统一 Scope；编译期页面注册与独立扩展状态；不建设旧绑定迁移与在线地址编辑 |
| App 原生 | 独立用户态网络模块、现有 pinned TLS、通知与构建接线 | 单 APK 节点登录/存储/生命周期与 HTTPS/WSS 适配；连接池按网络路径和节点代次隔离；保留 pin 和权限边界，原型通过后冻结接口并真实 Android 回归 |
| Gateway | 独立 APK 分发 | 无业务准入、透传或账号权威；保留签名清单与产物 |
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

## 11. 全量升级、重新配置与恢复

本方案的实例切换采用配套升级与清洁初始化，不提供旧客户端接入、旧 binding 导入或旧地址在线迁移。此决定取消兼容开发要求，实际重置按明确列出的数据范围执行。

执行状态：当前 mobile/v2 新程序本地迁移已经实现，App 0.6.5 / vc18 已上传并激活到更新通道，但未安装到手机、未部署新 bridge/Gateway，以下生产清洁切换未执行。历史 0.6.3 的网络原型分发只覆盖安装 App，没有停止或重建旧 bridge，也没有清空手机原配对档案。以下清洁切换尚未执行，因此旧机器仍能通过原通道连接；这不证明内嵌网络已连通。0.6.4 的崩溃恢复同样保留这些数据，不将故障修复当作自动撤销授权或删除用户数据的操作。

1. 升级前备份 DSH 数据、bridge 身份/配置、NAS 配置，并记录恢复所需版本与文件权限。待发送草稿可人工留存文字；对已派发而结果未知的会话创建或任务，先保留请求、已知 sessionId 和人工对账记录。未完成对账时保留阻断记录，重置后不得自动恢复发送、创建或执行。
2. 停止目标旧 bridge/DSH 服务并停用其自动重启配置，断开 App 主连接、后台通知和原生动作，取消订阅并围栏迟到回调。旧身份存储隔离为备份，不继续接受新配对；不把仍在线的旧服务当作新版的自动回退。
3. 重新配置 bridge 的独立 `dataDir`、Tailscale 监听地址、端口与管理入口。S1 schema 2 保留 host/tls/hostBootCount/manualOrders，清除旧绑定和远端权限后重新配对，不等待账号模块；S2 切换新账号 schema 时才强制 owner 初始化，先通过第 14 节门槛。S2 遇旧 schema、旧 binding 或 owner 缺失时明确报错并停止业务准入，不自动导入、降级或覆盖旧状态。
4. 手机只安装配套签名 Cetus APK，在 App 内完成内嵌节点的网络登录授权，再重新初始化远端账号档案、配对凭据、路径偏好、派生缓存、订阅与通知状态；独立官方 App 的节点状态不复制到 Cetus。旧草稿和创建保护只作为前述对账证据，不自动 rekey 到新账号。手机本地模型凭据和资源权限保持各自独立边界，不能因重置远端绑定而隐式分享给新实例。
5. S1 各手机按现行设备签名流程重新建立信任和 binding。S2 账号版本仅在本机 owner 初始化和授权提交成功后签发配对码；该版本在业务前拒绝缺少必需账号能力的 App，App 缺少权威账号上下文时停止恢复。业务只用 tailnet 到 bridge，APK 更新源单独配置。
6. DSH 历史会话、工作区、工程、原片和 NAS 文件不属于 bridge/App 连接重置的删除范围。需要保留的私有数据由本机 owner 确认归属后装入对应独立实例；不自动归入手机当前档案，也不复制同一个 bridge-state 给两个实例。多使用者必须先建立独立 OS 环境。
7. OpenFilm 默认关闭；启用仅在选定实例，未配置 NAS 时仍可正常聊天。关闭扩展保留关联数据；新版本内部重新配对、崩溃或 provider 卸载也不得清除已派发操作的 unknown/已知结果保护。
8. 故障恢复优先修复新版配置，回到旧版需要停机并核对完整备份、身份与绑定撤销状态、任务账本和数据格式；不支持旧代码直接打开新授权 schema。不得通过丢弃新授权或 unknown 账本实现回退，回退 provider 不删除工程。

三个产品仍独立管理版本和发布，App 与 bridge 的配套安装包及必要的 Gateway 版本必须列入升级清单；不要求给无改动产品同步升版本。实现变化同步对应产品 CHANGELOG 与受影响的当前指南。本轮将业务破坏性升级为 mobile/v2/tailnet/host-local，删除旧中继与帧级 E2EE，清理旧绑定并保留独立更新，保持版本不变，不重启或清理运行环境；账号 schema 与对外接口在 S2 落地时再同步其现状。

## 12. 实施阶段与完成条件

本文的阶段编号仅属于本方案，不复用历史协议 P0–P4。

| 阶段 | 交付与依赖 | 完成条件 |
| --- | --- | --- |
| S0：环境调查与基线 | 核实 Mac/Android/Clash/DSH、NAS 型号和现场接入，建立实例与端口清单 | 记录每条路径、协议、未知项和实际版本；没有 NAS 条件不阻塞手机→电脑试点 |
| S1a：单 APK Android 原型 | 独立用户态节点、网络登录与受保护存储、统一 HTTPS/WSS 原生适配、可重复构建；依赖 S0 的目标 Android 条件 | 仅安装 Cetus 即可完成第 3.5 节全部原型门槛；无独立 Tailscale App、无系统 VPN 服务；接口与成本预算评审后才进入完整接入 |
| S1b：个人 Tailscale 与多手机 | 依赖 S1a；将内嵌网络接入完整配对/通知/文件路径，配置电脑节点、bridge 监听；修复列表/sessionIndex 作用域；仅保留独立 APK 分发，不实现旧业务地址迁移 | 两手机只安装 Cetus，重新配对并同时访问 Mac、独立撤销、切网/后台恢复；Mac 关机后其他电脑可访问，结果有设备记录 |
| S2：账号与执行隔离 | 冻结账号引导和首期权限后实现新账号作用域、新授权 schema、实例 owner 与全业务授权；至少两独立 OS 用户/实例；依赖 S1 | 清洁初始化后 A/B 历史、pending、通知、文件、凭据和 NAS 权限互相隔离；旧端在业务准入前拒绝，初始化或持久化失败不开通新授权 |
| S3：NAS 与扩展骨架 | 经核实的一种 NAS 接入；可信扩展注册、开关、环境状态、App 路由与资料库关联契约；依赖 S2 | 未安装 OpenFilm 或 NAS 断线不影响聊天；切实例不串状态；受控 provider 完成目录选择与幂等/unknown 用例 |
| S4：OpenFilm 专项设计与实现 | 详细资料库页面、正式目录→工程→会话流程、服务认证、媒体和编辑/渲染方案；依赖 S3 | 另有设计与代表性真实工程验收；不能仅凭扩展骨架通过宣布剪辑集成完成 |

已确认先闭合网络：S1 可独立交付个人多设备网络版本，按第 11 节重新配置并完成真实设备验收，不依赖 S2 账号模块，也不增加 legacy 兼容层。S2 再开放不同使用者，在开发前冻结账号引导、精确动作及适配契约，发布时启用必需账号能力和新 schema。S3 的类型可在 S2 协议评审时预留，剪辑引擎由 S4 专项实施。

此前在旧版本实现直连/relay 共用有界容量；当前只保留 tailnet，继续使用有界容量、满额同绑定重连、认证异步退役保护及 App 网络文案；对应代码回归单独记录。单 APK 目标确认后已实现内嵌原生网络与 S1a 开发原型，并完成构建及离线 HTTPS/WSS 验证；此前 0.6.3/0.6.4 APK 包含内嵌网络原型及其修复，但不包含本轮 mobile/v2 改造，真实授权和设备门槛仍未通过。列表/sessionIndex 作用域修复仍待实施，S1b 的两手机、切网/后台、Clash、Mac 离线及重启恢复也仍待现场验收，不能仅凭此前网络补丁或独立手机客户端验证将整个 S1 标为完成。

## 13. 验收矩阵

| 编号 | 场景 | 预期 |
| --- | --- | --- |
| E1 | 两部手机仅安装 Cetus，未安装独立 Tailscale App | App 内完成网络授权、配对 HTTPS 与业务 WSS；不申请系统 VPN；不以手机外置客户端代替验收 |
| E2 | 网络登录取消/待审批、节点撤销、退出并重新登录、进程重启 | 状态准确；受保护状态按策略恢复/清理；退出退役全部旧连接，迟到结果不发布；未知业务不自动重放 |
| E3 | 经内嵌网络发送错误 pin、节点切换时复用连接池 | 身份失败在业务请求/hello 前中止；旧节点代次与错误网络路径的连接不复用；不降级信任 |
| E4 | 前台/Headless 竞争启动，锁屏、切网、手动暂停并启用 Clash | 单个节点由统一所有者管理；暂停不被另一运行时解除；记录恢复和资源消耗，未支持组合明确报错 |
| N1 | 两部真实手机分别配对同一实例、同时看同一会话 | 两个 binding 均在线；更新一致；不相互 supersede |
| N2 | 同手机前台/后台切换、重连 | 同绑定连接正确交接；无重复审批、发送和通知 |
| N3 | Mac 关闭、Gateway 关闭分别测试 | 其他独立电脑仍可访问；已独立接入 NAS 按自身条件可访问；不误报 Mac 任务继续执行 |
| N4 | Wi-Fi/蜂窝切换、Clash 系统代理与 TUN | WSS pin/身份正常；模型请求可用；区分直接 bridge 与 Tailscale 底层路径 |
| N5 | Tailscale 启动迟于 DSH、注销/睡眠/重启 | 受管理服务可恢复；错误可见；不重复注册或产生新 hostId |
| N6 | 待认证握手、同绑定重连和不同绑定业务连接容量 | 上限含义与实际准入一致，连接关闭释放预算；容量耗尽不造成已有手机反复互顶 |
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
| V1 | 配套新版 App/bridge，旧端或必需账号能力缺失 | 配套新版正常工作；旧端和能力缺失明确拒绝；拒绝前不 ready、不替换有效连接、不发 pending/通知等业务快照；不回落旧授权模式 |
| V2 | 停机重配后旧绑定、缓存或迟到通知再次出现 | 旧服务已停用，旧 binding 不被导入；新 App 不恢复旧凭据或派发，通知/回调不能重建旧状态；历史业务文件保留 |
| V3 | owner/授权提交写盘失败、初始化不完整或读取到旧 schema | 失败可见；失败变更不发布为有效内存授权，缺 owner 或旧 schema 不开放业务；不覆盖原状态 |
| V4 | 重置前存在已派发但结果未知的创建/任务 | 留有可人工对账证据与阻断记录；重配后不自动重放，原有工程、已知结果和后续新版账本不因重配被清除 |

纯类型和受控 provider 测试不替代 Mac/Android/NAS 实测。所有结果记录基线、构建产物、版本、网络、命令、预期与实际，并区分未执行项。

实施改 protocol 时，运行 protocol 构建/测试及受影响三产品类型/测试；App 原生依赖变化需新 APK 与真机。命令遵循[仓库检查规则](../../../AGENTS.md)和[独立发布规范](../../releases.md)。

## 14. 尚需调查的输入与决策门槛

| 输入 | 影响 | 处理时点 |
| --- | --- | --- |
| NAS 型号、系统、本地协议、现场常开设备与管理权 | 直接节点还是子网路由器；文件适配和目录权限 | S0，NAS 集成前必须落实 |
| Mac Tailscale 安装渠道、实际 DSH/Node/OpenFilm 版本 | 服务启动、API/CLI 适配和环境探测 | S0；不以当前 Windows 结果替代 |
| 两部目标 Android 的系统/ROM、是否需要手机本地代理 | 用户态节点、Clash 底层网络与后台运行的真实组合；单 APK 目标已确认 | S0/S1a |
| 内嵌上游版本、Go/NDK/ABI、原生拨号接入与状态存储 | 第 3.5 节已锁定工具链、代理和私有存储并执行构建/离线回归；包体记录随产物，真实内存/电量预算仍待测 | S1a 真机后冻结交付契约，完整接入前落实成本 |
| 各站点私网网段、NAT/UDP、上行带宽 | NAS 路由冲突、P2P 成功率与视频可用性 | S0/S1，按实际链路测量 |
| 后续不同使用者数量、是否存在不互信成员 | OS 用户是否足够、是否需要 VM | S2 开放多使用者前 |
| accountId 首次生成、其他手机/电脑取得同一 ID、本机 owner 确认与冲突处理 | 账号引导及一次性配对记录的权威关联；手机不能自报即授权 | S2 开发契约冻结前；全量重配不消除此门槛 |
| 首期委托设备的精确 action 与资源映射 | 已确认同账号完整业务 operator、本机 owner 管理账号归属/配对策略/provider 安装与开关；受限角色另议 | S2 开发前细化类型和覆盖测试，不阻塞 S1 |
| S3 operation 去重范围、重新配对后的查账权限、provider 卸载与恢复 | 同账号新 binding 能否查询旧 unknown、持久结果和 registration generation 的处理 | S3 protocol 评审前；不阻塞 S1 |
| OpenFilm 是否需要多人同时编辑、目标预览码率和原片体量 | 写入协议、缓存与媒体预算 | S4 专项前 |
| 跨电脑账号统一登录与全局撤销期望 | 中央身份服务与离线授权取舍 | 个人试点后另评审，不作为 S1 依赖 |

调查项不阻塞已经具备条件的手机→电脑接入，也不通过假定 NAS 型号来补齐缺失事实。

## 15. 参考与本次验证边界

- [Tailscale tsnet](https://tailscale.com/docs/features/tsnet)、[tsnet 源码](https://github.com/tailscale/tailscale/blob/main/tsnet/tsnet.go)与 [libtailscale](https://github.com/tailscale/libtailscale)：进程内用户态节点基础；Android 工具链、原生适配与运行成本仍须本项目原型验证。
- [Tailscale 连接类型](https://tailscale.com/docs/reference/connection-types)：直接 UDP、DERP、Peer Relay 及官方路径诊断。
- [Tailscale 子网路由器](https://tailscale.com/docs/features/subnet-routers)：现场接入、路由审批、访问策略及冗余。
- [Tailscale NAS 与文件访问](https://tailscale.com/docs/use-cases/personal-or-at-home-use/access-nas-media-file-servers)：支持平台、服务地址和客户端访问方式；不据此推断海康互联设备兼容性。
- [当前架构](../../shared/architecture.md)、[权限模型](../../shared/security.md)、[兼容规则](../../shared/compatibility.md)：已有产品边界；本方案中的新增能力仍处于规划。
- OpenFilm 工程约定参考本会话读取的 `openfilm-edit` 技能；CLI 能力以本次 Windows `openfilm --version`、`openfilm --help`、`openfilm doctor --help` 输出为依据。

初稿只核对源码与 CLI 帮助；此前已修改网络准入、认证生命周期和 App 文案，补充测试及接入说明。用户自行安装 Tailscale 后，2026-11-16 只读复核确认当前 Windows 服务运行及本机 tailnet 地址的 TCP 可达；该本机自测不代表远端手机链路。本次已实现内嵌 Go 节点、Android 原生路由/TLS 适配与登录界面，执行锁定双 ABI AAR、16 KiB ELF、Kotlin 及离线真实 OkHttp HTTPS/WSS 回归；最终 Release APK 已构建并验证签名、`arm64-v8a` / `x86_64` 及 16 KiB ZIP 对齐，大小为 109,479,141 字节；维持现有 `0.6.2` / versionCode `15`，属于本地开发原型，不是新的正式发布。该 APK SHA-256 为 `9d165b437f215d062ff053b6d1701d4c5f0287877300c845c8a977c424abc9f4`。本轮 Go 离线测试、JVM socket/意图 8 项、真实 OkHttp HTTPS/WSS 13 项、App 类型检查及定向 JS/UI 42 项通过；10 份改动 Markdown 的本地链接检查通过，标准 `docs:check` 的既有 sandbox `spawnSync git EPERM` 不记为通过。没有变更网络/Clash、注册真实节点、操作 NAS、运行 OpenFilm 工程、安装或部署新版本。自动化结果不替代实际单 APK、Mac/Android 网络验收。
