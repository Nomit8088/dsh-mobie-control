# Bridge 开发与配置

命令均从仓库根目录执行。推荐 Node.js 24；依赖安装使用根锁文件与 pnpm 工作区。

## 构建与检查

```powershell
pnpm install
pnpm --filter @dsh-mobile/protocol build
pnpm --filter @dsh-mobile/bridge build
pnpm typecheck:bridge
pnpm test:bridge
pnpm test:protocol
```

[构建配置](../../packages/dsh-mobile-bridge/tsconfig.build.json)输出 `packages/dsh-mobile-bridge/lib`，同时生成类型声明并改写相对 `.ts` 导入。插件发行文件还包含 [client/index.js](../../packages/dsh-mobile-bridge/client/index.js) 和 [cordis.patch.yml](../../packages/dsh-mobile-bridge/cordis.patch.yml)。协议包导出编译产物，必须先构建；检查通过后也要重建 bridge，随后重启使用该插件的 DSH。

已有真实进程探针命令是 `pnpm probe:bridge`，App 联调入口为 `pnpm e2e:mobile`。这些命令会启动隔离 DSH/bridge 并产生测试会话，应在需要真实联调时使用；普通模块测试使用上面的单元/协议命令。根 `pnpm typecheck` 覆盖各后端包与工具，不覆盖手机 App。

## 安装与页面

```powershell
dsh plugin --profile web add ./packages/dsh-mobile-bridge
```

重启对应 DSH profile 后：

- 「插件 → @dsh-mobile/bridge」：配置与配对入口。
- DSH Web 同源 `/mobile-bridge/pair`：扫码配对；`/mobile-bridge/bindings`：设备管理。使用已登录浏览器的 DSH 会话鉴权。
- 默认 `127.0.0.1:3781`：备用本机管理面，`/admin/*` 要求 admin token；可从启动提示进入。管理凭据保存在数据目录的 `admin.token`，不发送给手机。
- 默认 LAN `3780`：手机 HTTPS/WSS，二维码携带地址和 SPKI pin。

只有 DSH engines 满足 `>=0.2.1-rc.2 <0.3.0` 才符合包安装约束。历史宿主核实对象是 `0.2.1-rc.2`；升级后复核[实现事实](../shared/implementation-facts.md)，不要将 engines 范围视为全版本验收结论。

## 配置

字段定义以 [config.ts](../../packages/dsh-mobile-bridge/src/config.ts)、[types.ts](../../packages/dsh-mobile-bridge/src/types.ts) 和 [bridge.ts](../../packages/dsh-mobile-bridge/src/bridge.ts) 为准。Web 配置页展示 `.volatile()` 字段；基础设施与 Gateway 字段从 DSH profile 配置管理。配置在启动时取快照，修改后重启生效。

| 字段 | 默认/用途 |
| --- | --- |
| `host` / `port` | 自动选非内部 IPv4 / `3780`，手机 TLS 监听 |
| `adminHost` / `adminPort` | `127.0.0.1` / `3781`，本机管理面 |
| `hostName` | 留空使用 `DSH Host` |
| `dataDir` | `$DSH_HOME/mobile-bridge`；未设置 DSH_HOME 时按用户 DSH 目录派生 |
| `pairTtlMs` | 默认 60 秒，一次性配对码有效期 |
| `maxMessages` | 默认 50，订阅/历史消息窗口 |
| `outboundMaxBytes` | 默认 1 MiB，最终出站帧上限；启用 E2EE 时包含加密封装 |
| `snapshotMaxBytes` | 默认 192 KiB，打开会话的首屏预算，旧历史可分页读取 |
| `defaultWorkspacePath` / `ensureDefaultWorkspace` | 新会话默认目录；默认不自动创建缺失目录 |
| `gatewayEnabled` | 默认 `false`；启用电脑主动出站 uplink |
| `gatewayUrl` / `gatewayPin` | Gateway WSS 地址及核实的 SPKI 指纹 |
| `gatewayWorkerCredential` / `gatewayEnrollCode` | Gateway 接入凭据与首次主机登记的一次性码 |
| `deviceWriteEnabled` | 默认 `false`，旧写工具注册开关；手机控制 v2 另受手机来源、资源与任务权限约束 |

数据目录含设备绑定和主机身份/TLS 材料，应随主机身份一并保护及备份；独立测试使用独立 `DSH_HOME`。更换身份或证书可能需要手机重新配对或更新 pin。

## Tailscale 接入与现场验收

Tailscale 位于现有 pinned HTTPS/WSS 下面，不需要新增业务传输协议。App 的“主机连接”包括局域网地址与 Tailscale 地址，内部仍记为 `lan`；`relay` 专指自建 Gateway。Tailscale 自身的 UDP 直连、DERP 或 Peer Relay 都可能承载 `lan` 路径，App 当前不探测这些底层连接类型。

已发布的 0.6.2 APK 尚未内嵌 Tailscale；当前开发源码已接入单 APK 用户态原型，构建与登录见[App 开发](../app/development.md#应用内-tailscale-网络原型)。下列电脑监听、策略、配对和双手机验收步骤通用；手机原型从 Cetus 的“设置 → 远程网络”授权，旧 APK 才需要独立客户端。原型的真机门槛见[实施方案](plans/tailscale-multi-device-isolation.md#35-单-apk-内嵌网络架构与原型门槛)，独立客户端或本机 TCP 自测不能代替单 APK 验收。

首次接入按以下顺序执行：

1. 目标电脑安装并登录 Tailscale；两部手机在原型 Cetus 的“远程网络”中分别授权节点，旧 APK 对照测试则安装独立客户端。用目标电脑的 `tailscale ip -4` 核实地址；按 tailnet 访问策略和主机防火墙允许目标 bridge 端口。不要把 loopback 管理端口或 DSH owner Web 暴露给手机。
2. 在实际运行的 DSH profile 中显式设置 bridge 的 `host` 为上述 Tailscale IPv4，核对 `port`、独立 `dataDir` 和 loopback `adminHost`。自动选址不保证选中 Tailscale；只改配对页的地址选项也不会修改监听。仅使用主机连接时保持 `gatewayEnabled: false`，避免业务验证混入中继回退；APK 分发另行安排。
3. 在约定的维护窗口加载已构建插件并重启该 profile。配置在启动时取快照，Tailscale 地址尚未出现时不能认为 bridge 已成功监听；先恢复 Tailscale，再重启并检查监听。首次安装和实际宿主版本按上文约束核实。
4. 在电脑同源配对页为每部手机分别生成配对码，确认二维码中的地址是该 Tailscale 地址，再扫码并核对身份。手机详情选择“主机连接”。更换地址按本机吊销旧绑定、手机忘记电脑、重新配对处理；本轮不提供旧地址在线迁移。保留未知派发的对账证据，重新配对不自动重发。
5. 两手机同时打开会话，验证不同 binding 不互踢、同手机前后台正常交接；再分别验证 Wi-Fi/蜂窝切换、锁屏恢复和单手机吊销。关闭 Gateway 后重测 Tailscale 路径；关闭一台电脑后用手机访问另一台独立电脑。执行写入或审批用明确选定的测试会话。
6. 另验 Clash 系统代理/TUN 和 Android VPN 组合。必要时在另一台有 CLI 的 tailnet 节点使用 `tailscale ping <目标电脑地址>` 判断底层路径；该读数不能替代手机的 TLS pin、设备认证或实际会话验收。Android 的 VPN 占用与 ROM 后台行为以目标设备记录为准。

连接失败时，先确认 Tailscale 节点在线、访问策略、监听 IP/端口和防火墙，再检查配对地址、SPKI pin 及绑定状态。App 显示“主机连接”只表示到 bridge 的业务路径，不能据此宣布 Tailscale 已建立 P2P。记录实际插件路径/构建、宿主版本、手机 APK/ROM、网络组合和每项结果；没有真机结果时只记代码验证完成。

连接容量由直连和 Gateway 虚拟连接共同管理：最多 8 条已认证连接，另有最多 8 条未完成 hello 的握手；等待 E2EE 完成的连接占已认证预算。满额时可先进行有界握手，只有通过签名和当前绑定校验的同绑定重连才能替换旧连接；第九个不同绑定以 `transport/rate-limited` / `4011` 拒绝。关闭立即释放本地预算，不等待底层 close 事件。

## 开发约束与排障

- `index.ts` 使用命名导出暴露 `Config` 和 `apply`，并返回异步 disposer。改变导出形状或遗漏释放会影响配置页和插件重载。
- 会话发送适配 `sessionController.prompt`，bridge 按请求身份合并在途发送；审批采用 owner 事件流和 durable 结算。详见[共享协议](../shared/protocol.md)。
- [会话配置](../../packages/dsh-mobile-bridge/src/control-settings.ts)仅更新 permission 时允许运行中执行，经宿主官方 `commands.execute` 的 `/permission` 命令修改实时沙箱与审批策略，并读回结果；模型、Agent 预设及含它们的混合补丁仍要求空闲。operator、会话归属、能力与选项校验保持有效。当前源码核对 DSH 0.2.2-rc.1 的官方权限 UI/命令链路；受控回归不等于实际运行 profile 已更新或手机联调通过。
- 会话列表、分页、搜索与工作区计数共用可见性入口：隐藏明确 `blank: true`，保留 `false` 和未知状态，不按标题判断。标题恢复只扫描请求页，不因补标题重分类行或改分页总数。新建后可按返回 ID 直接订阅；已订阅 `turn/start` 使列表缓存失效。历史空白不会自动删除或归档。
- 会话目标经可选本地 `ctx.get("goals")` 服务适配；`session/goal/get` 与 `session/goal/update` 分别按实际方法公布能力。通过 `resolveAgent` 查找时可能 attach 已有持久化会话（与官方 Remote 相同），不创建新会话、不自动启用目标。写入使用精确目标 ID/revision，冲突不自动重试，清除不调用取消回合。入口见 [Goal 适配](../../packages/dsh-mobile-bridge/src/goals.ts)。
- 交付物扩展的 [FilePreviewService](../../packages/dsh-mobile-bridge/src/file-preview.ts)分别公布 `file/resource` 与 `file/preview`。资源始终由 present 根坐标解析相对路径并检查同目录/子目录包含关系；Office 转换仅在可选 `officeToPdf.convert` 与 generation 可用时启用，不给手机透传任意路径 API。字节走窗口，取消/断连清理转换缓存和在途任务；详见[协议 §5.11](../shared/protocol.md#511-交付物文件读取s16主机手机字节通道)。宿主受控转换测试不代替实际 profile 服务验收。
- 历史图片经 [SessionAttachmentService](../../packages/dsh-mobile-bridge/src/session-attachment.ts) 适配实际 `sessionController.attachment`，只接收持久图片引用，不给手机新增磁盘路径 API。宿主一次返回整图，bridge 校验完整性后做受限窗口和连接/会话隔离的短时缓存；字段、限额与内存边界见[协议 §5.10.5](../shared/protocol.md#5105-历史消息图片读取可选-sessionattachment)。定向测试为 `node --test packages/mobile-protocol/test/session-attachment.test.mjs packages/dsh-mobile-bridge/test/session-attachment.test.mjs`；普通测试不重启已安装 DSH，也不能代替真实图片与断线场景验收。
- 手机管理页暂停任务后，[控制通道](../../packages/dsh-mobile-bridge/src/device-control.ts)只按原连接/owner 和递增 seq 接受新暂停代次，通过 status 收敛。暂停期间禁用执行、请求和上传，清除旧响应/图片变换及尚未投递的旧通知，结算不唤醒模型；同一旧 callId 不能在恢复后换代重放。只在原 owner 的一次性续接凭据成功消费并得到 ready 新代次后恢复通知，要求重新观察；没有新增模型暂停/恢复工具。与新版 App 一起更新才具备完整远端链路，安装宿主及真机另验。
- 配对页缺失：先查插件加载、engines、构建产物及宿主 Web 服务；本机 admin 端口占用不应让同源 GUI 入口一起消失。
- 可选 `e2ee/v1` 由 [transport](../../packages/dsh-mobile-bridge/src/transport.ts) 在双方 hello 都声明后强制握手；缺任一方保持明文，失败不降级。Gateway 仍能看到外层路由、长度和身份。
- 打开会话正常、加载更早历史却断连并报 `protocol/bad-frame / e2ee open failed`：旧版历史预算只计算明文，可能在加密膨胀后超限；若先加密再拒发，还会令随后错误帧的计数器跳号。当前 [SessionService](../../packages/dsh-mobile-bridge/src/sessions.ts) 预留加密开销，[transport](../../packages/dsh-mobile-bridge/src/transport.ts) 在加密前检查限额；历史裁剪保留紧邻 `beforeSeq` 的最新连续后缀，确保继续翻页不漏记录。预算与错误语义见[协议 §5.7.1](../shared/protocol.md#571-快照与分页的字节预算协议定义)。定向回归为 `node --test packages/mobile-protocol/test/e2ee.test.mjs packages/dsh-mobile-bridge/test/e2ee-history.test.mjs packages/dsh-mobile-bridge/test/snapshot-budget.test.mjs`，使用真实鉴权和加密、受控 socket，不代替已安装宿主及手机验收。
- 手机连接失败：核对二维码地址、主机网络可达性（局域网或 Tailscale）、端口和 SPKI pin；公网中继另查 Gateway 主机在线状态及授权同步。加密握手失败会关闭连接，不会退回明文。
- 页面有入口但调用不可用：核对实际 capability、宿主可选服务和双方版本；队列、工作区及设备控制均有条件启用。
- 修改源码未生效：检查加载的插件路径及 `lib` 是否已重建，并重启对应 profile。

## 定时计划与 Host 扩展

[ScheduleService](../../packages/dsh-mobile-bridge/src/schedules.ts)适配可选 `ctx.get("schedule")`，按实际方法分别公布读、历史和编辑能力；暂停、恢复、立即运行及完整 CAS 删除还要求版本化 `capabilities().version === 1` 与对应方法。旧宿主的编辑仅用于 active，省略它尚不识别的 expectedStatus，仍由宿主比较完整记录；不以先读后删替代原子 CAS。请求、时区和错误定义集中在[协议 §5.16](../shared/protocol.md#516-已有定时计划管理)。

真正的调度管理依赖[本仓库 schedule-v1 扩展](../../tools/host-extensions/schedule-v1/README.md)，只支持锁定版本与源哈希的 DSH `0.2.1-rc.2`。扩展修改原服务、存储和定时器，不另建 scheduler、不用新 Session 模拟手动运行；目前仅应用受控副本，运行中宿主未安装。更新 bridge 或重建 lib 不能替代安装扩展；安装、数据备份、回滚限制及宿主重启按工具说明独立协调，不宣称整个 engines 范围均兼容。

## 可信插件交互 provider

bridge `0.2.0` 在支持 `ctx.provide` 的宿主上提供 `ctx.provide("mobileInteractions", service)`，可用后才公布 `plugin/interactions/v1`。可信进程内插件通过 `ctx.get("mobileInteractions")` 取得 version 1 服务，调用 `register(callerCtx, definition)`；传插件自己的 Cordis context，使卸载/注销能退役其卡片和工作。定义包含真实 sessionId、pluginId、标题、actions 及 invoke handler；字段/效果闭合类型与限额见[协议 §5.17](../shared/protocol.md#517-可信插件交互)，代码入口为[注册表](../../packages/dsh-mobile-bridge/src/plugin-interactions.ts)。

handler 接收原 actionId、校验后的 values 和 `{sessionId, deviceId, signal}`，应响应取消信号，自行落实业务授权与幂等；超时/取消仅退役结果，不能强制停止任意插件代码或回滚已发生的操作。此服务不隔离恶意宿主插件，不执行原始工具 metadata、URL、命令或手机下发的 JavaScript。可选[演示 provider](../../packages/dsh-mobile-bridge/src/plugin-interaction-demo.ts)供显式加载，不会自动给所有会话注册卡片或发送模型消息。

bridge 在签发租约及调用前后核对绑定、operator、连接代次、证书/授权租约、实际 Agent 和当前可见非归档会话；断连、provider 卸载及过期退役租约。单次租约 60 秒，handler 时限 3 秒，unknown 不自动调用第二次。App 另有原始点击 3 秒的效果限制与草稿修订校验；复制需新 APK，真实宿主加载及 Android 设备交互仍待验收。

`skill/list` 仍可用 `sessionId` 列出当前会话的可手动调用技能。新建草稿还没有 Agent 时改为 `{draft:true, workspaceId?}`：有工作区就用它的目录，未分组则不传目录。这种列表不检查同名命令冲突，也不提供 `command/list` 或 `command/execute`。旧 bridge 仍要求 `sessionId`，会拒绝草稿请求。

源码存在与自动化通过不能替代真机权限、ROM、后台恢复或完整模型链路验收。参考[控制 v2 验证范围](../archive/handoff/2026-10-27-phone-control-v2.md)逐项记录实际设备结果。
