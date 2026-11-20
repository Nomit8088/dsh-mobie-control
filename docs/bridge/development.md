# Bridge 开发与配置

命令均从仓库根目录执行。推荐 Node.js 24；依赖安装使用根锁文件与 pnpm 工作区。

平台模式将 `platformOrigin` 配为与 App 和 Gateway 一致的公网 HTTPS 域名，例如 `https://platform.example.com`。电脑通过官方 Tailscale 客户端入网。建议省略 `host`，使 Bridge 在启动时选择当前本机 Tailscale 地址。电脑重登换 IP 时保留原 `dataDir` 并重启 DSH，Bridge 用相同宿主密钥上报新 `socketUrl`，App 在下次获取 binding 时使用它。若 `host` 仍指定已移除的旧地址，监听将失败。

## 构建与检查

```powershell
pnpm install --frozen-lockfile
pnpm --filter @dsh-mobile/protocol build
pnpm --filter @dsh-mobile/bridge build
pnpm typecheck:bridge
pnpm test:bridge
pnpm test:protocol
```

[构建配置](../../packages/dsh-mobile-bridge/tsconfig.build.json)输出 `packages/dsh-mobile-bridge/lib`，同时生成类型声明并改写相对 `.ts` 导入。插件发行文件还包含 [client/index.js](../../packages/dsh-mobile-bridge/client/index.js) 和 [cordis.patch.yml](../../packages/dsh-mobile-bridge/cordis.patch.yml)。协议包导出编译产物，必须先构建；检查通过后也要重建 bridge，实际使用时在维护窗口重启使用该插件的 DSH；本轮未重启当前宿主。

已有真实进程探针命令是 `pnpm probe:bridge`，须显式指定 `--tailnet-host <本机tailnetIP>` 或 `CETUS_TAILNET_HOST`，不默认 loopback。该命令会启动隔离 DSH/bridge 并产生测试会话，应在需要真实联调时使用；普通模块测试使用上面的单元/协议命令。App 旧独立 bridge 客户端与对应的 `tools/mobile-e2e` 场景矩阵已于 2026-11-20 删除，托管版 App 使用 `apps/mobile/test` 与真机现场验收，不再有 Node 侧 Headless 联调入口。根 `pnpm typecheck` 覆盖各后端包与工具，不覆盖手机 App。

## 安装与页面

```powershell
dsh plugin --profile web add ./packages/dsh-mobile-bridge
```

重启对应 DSH profile 后：

- 「插件 → @dsh-mobile/bridge」：配置与配对入口。
- DSH Web 同源 `/mobile-bridge/pair`：扫码配对；`/mobile-bridge/bindings`：设备管理。使用已登录浏览器的 DSH 会话鉴权。
- 默认 `127.0.0.1:3781`：备用本机管理面，`/admin/*` 要求 admin token；可从启动提示进入。管理凭据保存在数据目录的 `admin.token`，不发送给手机。
- 默认 tailnet 端口 `3780`：手机 HTTPS/WSS，二维码携带地址和 SPKI pin。

只有 DSH engines 满足 `>=0.2.1-rc.2 <0.3.0` 才符合包安装约束。历史宿主核实对象是 `0.2.1-rc.2`；升级后复核[实现事实](../shared/implementation-facts.md)，不要将 engines 范围视为全版本验收结论。

## 配置

字段定义以 [config.ts](../../packages/dsh-mobile-bridge/src/config.ts)、[types.ts](../../packages/dsh-mobile-bridge/src/types.ts) 和 [bridge.ts](../../packages/dsh-mobile-bridge/src/bridge.ts) 为准。Web 配置页展示 `.volatile()` 字段；基础设施字段从 DSH profile 配置管理。配置在启动时取快照，修改后重启生效。

| 字段 | 默认/用途 |
| --- | --- |
| `host` / `port` | 自动选本机实际 Tailscale IP / `3780`；显式 host 必须是本机 tailnet IP，无地址则拒绝启动，手机 TLS 监听 |
| `adminHost` / `adminPort` | `127.0.0.1` / `3781`，本机管理面 |
| `hostName` | 留空使用 `DSH Host` |
| `dataDir` | `$DSH_HOME/mobile-bridge`；未设置 DSH_HOME 时按用户 DSH 目录派生 |
| `pairTtlMs` | 默认 60 秒，一次性配对码有效期 |
| `maxMessages` | 默认 50，订阅/历史消息窗口 |
| `outboundMaxBytes` | 默认 1 MiB，最终出站帧上限，按最终 JSON 字节计量 |
| `snapshotMaxBytes` | 默认 192 KiB，打开会话的首屏预算，旧历史可分页读取 |
| `defaultWorkspacePath` / `ensureDefaultWorkspace` | 新会话默认目录；默认不自动创建缺失目录 |
| `deviceWriteEnabled` | 默认 `false`，旧写工具注册开关；手机控制 v2 另受手机来源、资源与任务权限约束 |

数据目录含设备绑定和主机身份/TLS 材料，应随主机身份一并保护及备份；独立测试使用独立 `DSH_HOME`。更换身份或证书可能需要手机重新配对或更新 pin。

## 平台控制消费端（待启用）

电脑使用官方 Tailscale 客户端，Bridge 的 `platformOrigin` 与 App 的公网 HTTPS origin 相同，`platformId` 与该平台身份对应。省略 `host` 以自动选择本机 Tailscale IP。电脑重登入网且地址变化后，保留 `dataDir`、重启 DSH，Bridge 以原主机钥登记新 endpoint。手机下次连接获取新的 binding；清除主机钥则须重新登记。`platformControlEnabled` 控制是否运行平台控制轮询。配置本身不授予权限。平台业务使用独立授权数据和精确的 `/mobile/v3` 入口，现有本地绑定不参与平台授权。已接受的 v3 连接在每个业务请求与内容发布前重验完整授权（binding、证书截止、租约与登录绝对期限、当前策略）；模式 `applied` 只有在本机 authority 已 fsync 持久化中心签名的完整提案后才 ACK，与在途模式交叉的限制性控制以下一个更高修订收敛。首次固定 owner 实例级独享另需中心整域认领；全写者协调与独立恢复域高水位仍是共享、换主和迁移的前提。参见[阶段 C 交接](../gateway/plans/unified-platform-user-permissions/phase-c-contracts.md)和[实施证据](../gateway/plans/unified-platform-user-permissions/phase-c-evidence.md)。

### 原历史域 provider

`platformProviderEnabled` 默认关闭。显式开启时，bridge 以 `platformHistoryRoot` 指定原历史根，消费同包 provider 行登记的服务。该行接收 `runtimeRoot`（宿主安装目录）与 `root`（原历史目录），通过受支持的 profile 补丁替换库存 JSONL 行。当前适配限定 DSH `0.2.2-rc.1` 与 Cordis `4.1.0` 的已核对产物。目录物理身份、服务所属 fiber 或启动代次变化时须重新取得身份。原配置只读取证见[组合记录](../../tools/bridge-probe/phase-c-original-composition-evidence.md)。

生产身份只供只读核验。磁盘清单在扫描间变化时拒绝推进水位。整域认领落盘后，bridge 只在 provider 身份、认领记录、新鲜 checkpoint、当前策略与 authority 代次同时一致时提交模式、解析业务绑定或允许准入；`transport` 启动后再以标准 base64 pin 补报 `/mobile/v3` endpoint 并重新登记。全写者围栏与独立恢复域水位仍是共享、换主与迁移的前提。

### 阶段 D 共享会话隔离（待验收）

阶段 D 在同一 authority 中保存 ACL、业务意图、原操作结果、消费过的回执 nonce 和审计。共享模式按 `Principal` 与当前 ACL 投影会话。创建和 fork 只在同根宿主证据确认后发布新 ID，fork 初始仅调用者可见。受影响的收件人失权后，发布、重放、pending、通知、文件和附件沿原会话授权代次退役。故障排查使用客户端原 `operationId` 查询，不能用再次创建、fork 或答复替代原操作对账。首次 owner 分配要求新鲜 `unassigned` 报告、当前共享策略和 ACL 修订 CAS。线协议和状态见[阶段 D 契约](../gateway/plans/unified-platform-user-permissions/phase-d-contracts.md)。

Bridge 的 `coordinatedTest` 注入点只供测试。夹具使用隔离会话根并证明同根完整清单、同步全写者围栏和水位。普通插件配置无法提供该能力。生产共享、转换和依赖授权继续受 A-05 门控。验证须区分隔离回归、真实宿主证据与 A-04 Android/Serve 验收。

## Tailscale 接入与现场验收

当前业务仅 `mobile/v2` / `tailnet` / `host-local`，不保留 LAN、公网 Gateway 中继或 E2EE。电脑使用官方 Tailscale，手机使用 Cetus 内嵌用户态节点；网络登录不代替 bridge 本地配对。地址与签名规则见[协议](../shared/protocol.md)。配套 App 0.6.5 / vc18 已发布到更新通道；本轮未重载真实宿主、未替换运行中 bridge，也未进行真实节点/双手机验收。

1. 电脑登录 Tailscale，以 `tailscale ip -4` 核实实际本机地址；手机从“设置 → 远程网络”授权各自节点。访问策略与主机防火墙仅放行业务端口，管理面保持 loopback。
2. 在目标 DSH profile 中配置 `host: <实际本机tailnetIP>`、`port` 与独立 `dataDir`。未指定 host 时只选择实际本机 tailnet 地址；不存在就 fail closed，不自动选择 LAN 或 loopback。重启前先使 Tailscale 就绪。
3. 构建配套插件，在维护窗口重载目标 profile。新 schema 清除旧设备、绑定和配对码，保留身份/TLS 与 DSH 会话、项目；不从旧授权导入，重新扫码。
4. 每部手机分别生成一次性码，QR 端点固定为实际监听地址的 `wss://<tailnetIP>:<port>/mobile/v2`，无地址覆盖或 gu/gp。更换地址首期吊销、忘记并重新配对；未知派发先查账，不自动重发。
5. 两部真实手机同时操作明确测试会话，验不同 binding 不互踢、同 binding 前后台交接、单手机吊销、Wi-Fi/蜂窝、锁屏及暂停/退出围栏。关闭 APK 分发服务仍能访问在线 bridge；关闭一台电脑不影响其他电脑。
6. 另验目标 Android/ROM、Clash 代理/TUN、Mac 启停与断网恢复；记录 APK、插件加载路径、宿主版本、监听、网络与每项结果。`tailscale ping` 只反映观察节点路径，不证明手机 TLS、认证、P2P 或会话成功。

最多 8 条已认证连接，另有最多 8 条未完成 hello 的握手；只有证明当前同 binding 的连接能替换旧连接，第九个不同 binding 以 `transport/rate-limited` / `4011` 拒绝。关闭立即释放预算。排障先核对内嵌节点、策略、实际监听、QR、pin 与绑定；不存在 Gateway 回退。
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
- 历史分页按最终 JSON 字节预算保留紧邻 beforeSeq 的最新连续后缀，确保不漏页；详见[协议 §5.7.1](../shared/protocol.md#571-快照与分页的字节预算协议定义)。旧 E2EE 故障与测试只属于历史版本，当前源码已删除该握手和封装。
- 手机连接失败：核对 tailnet 状态、访问策略、监听 IP/端口、QR、SPKI pin 与本地绑定；不降级到 LAN 或 Gateway。
- 页面有入口但调用不可用：核对实际 capability、宿主可选服务和双方版本；队列、工作区及设备控制均有条件启用。
- 修改源码未生效：检查加载的插件路径及 `lib` 是否已重建，并重启对应 profile。

## 定时计划与 Host 扩展

[ScheduleService](../../packages/dsh-mobile-bridge/src/schedules.ts)适配可选 `ctx.get("schedule")`，按实际方法分别公布读、历史和编辑能力；暂停、恢复、立即运行及完整 CAS 删除还要求版本化 `capabilities().version === 1` 与对应方法。旧宿主的编辑仅用于 active，省略它尚不识别的 expectedStatus，仍由宿主比较完整记录；不以先读后删替代原子 CAS。请求、时区和错误定义集中在[协议 §5.16](../shared/protocol.md#516-已有定时计划管理)。

真正的调度管理依赖[本仓库 schedule-v1 扩展](../../tools/host-extensions/schedule-v1/README.md)，只支持锁定版本与源哈希的 DSH `0.2.1-rc.2`。扩展修改原服务、存储和定时器，不另建 scheduler、不用新 Session 模拟手动运行；目前仅应用受控副本，运行中宿主未安装。更新 bridge 或重建 lib 不能替代安装扩展；安装、数据备份、回滚限制及宿主重启按工具说明独立协调，不宣称整个 engines 范围均兼容。

## 可信插件交互 provider

bridge `0.2.0` 在支持 `ctx.provide` 的宿主上提供 `ctx.provide("mobileInteractions", service)`，可用后才公布 `plugin/interactions/v1`。可信进程内插件通过 `ctx.get("mobileInteractions")` 取得 version 1 服务，调用 `register(callerCtx, definition)`；传插件自己的 Cordis context，使卸载/注销能退役其卡片和工作。定义包含真实 sessionId、pluginId、标题、actions 及 invoke handler；字段/效果闭合类型与限额见[协议 §5.17](../shared/protocol.md#517-可信插件交互)，代码入口为[注册表](../../packages/dsh-mobile-bridge/src/plugin-interactions.ts)。

handler 接收原 actionId、校验后的 values 和 `{sessionId, deviceId, signal}`，应响应取消信号，自行落实业务授权与幂等；超时/取消仅退役结果，不能强制停止任意插件代码或回滚已发生的操作。此服务不隔离恶意宿主插件，不执行原始工具 metadata、URL、命令或手机下发的 JavaScript。可选[演示 provider](../../packages/dsh-mobile-bridge/src/plugin-interaction-demo.ts)供显式加载，不会自动给所有会话注册卡片或发送模型消息。

bridge 在签发租约及调用前后核对绑定、operator、连接代次、本地证书及授权、实际 Agent 和当前可见非归档会话；断连、provider 卸载及过期退役租约。单次租约 60 秒，handler 时限 3 秒，unknown 不自动调用第二次。App 另有原始点击 3 秒的效果限制与草稿修订校验；复制需新 APK，真实宿主加载及 Android 设备交互仍待验收。

`skill/list` 仍可用 `sessionId` 列出当前会话的可手动调用技能。新建草稿还没有 Agent 时改为 `{draft:true, workspaceId?}`：有工作区就用它的目录，未分组则不传目录。这种列表不检查同名命令冲突，也不提供 `command/list` 或 `command/execute`。旧 bridge 仍要求 `sessionId`，会拒绝草稿请求。

源码存在与自动化通过不能替代真机权限、ROM、后台恢复或完整模型链路验收。参考[控制 v2 验证范围](../archive/handoff/2026-10-27-phone-control-v2.md)逐项记录实际设备结果。
