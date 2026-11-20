# 统一平台：未验收项清单（2026-11-19）

> 状态：跟踪用清单（非验收报告）。汇总截至 2026-11-19 各阶段仍**未完成独立验收**的功能项，供后续逐项关闭。基线 HEAD `f2c5a359ae0665a886783945f9082e446d25796d`。各阶段详细报告见同目录 `phase-a-*`、`phase-b-*`、`phase-c-*`、`phase-d-*`、`phase-e-*`。

## 1. 本机已搭好的联调环境（本轮）

- Mac（`ssh macmini`，Tailnet IP `100.102.47.126`）真实 dsh profile（`~/.dsh/profiles/web`）已**正式安装** `@dsh-mobile/bridge@0.2.0`（`package.json` 依赖 + `dsh.profile.bundles`，`cordis.patch.yml` 追加 `mobile-bridge` 配置）；`dsh web` 已在 `127.0.0.1:3080` 运行，bridge 监听 `100.102.47.126:3780`(TLS) 与 `127.0.0.1:3781`(admin)，hostId `h_6a14fc66e6dd3ea4fbbf7b934cc9b4eb`。
- 持久平台控制面部署在 `~/dsh-platform`（`authority`/`witness.db`/`signing-key.pem`/`gateway`），`platform-start` 监听 `127.0.0.1:18444`；`tailscale serve` 将 `https://ymingmac-mini.tail80d7b0.ts.net/` 代理到 18444（仅 Tailnet）。
- 平台 origin `https://ymingmac-mini.tail80d7b0.ts.net`，issuer `platform_Fv7Pcri-iXbDZvOHl9pi3w`，管理员账号 `lab-admin`（口令见会话交付，勿入库）。
- 平台 audit 已记录 bridge 宿主登记 `instance.register`；账号 `lab-admin` active/admin。
- 已按本平台 issuer 重打包 arm64 APK（`EXPO_PUBLIC_PLATFORM_ORIGIN=https://ymingmac-mini.tail80d7b0.ts.net`、`EXPO_PUBLIC_PLATFORM_ID=platform_Fv7Pcri-iXbDZvOHl9pi3w`）。
- **已搭好专用 A-05 组合**：profile `cordis.patch.yml` 将标准 `session-persistence-jsonl` 置 `disabled: true`，新增 `mobile-platform-provider`（`@dsh-mobile/bridge/platform-provider`，`root=/Users/chan/.dsh/platform-sessions` 独立空目录），`mobile-bridge` 开启 `platformProviderEnabled: true` / `platformHistoryRoot`。`dsh --dump-config` 校验通过；`dsh web` 运行（pid 26751，3080/3780/3781）。
- **平台侧已批准并认领该实例**：`instance.approval.set`(approved) → `fixed-owner.claim`(mode=exclusive，owner=acc_fi5z6guVati7C0LlHHcjxA) → bridge ACK；`platform_control_hosts` entity 为 `approval=approved, mode=exclusive, appliedRevision=2=desiredRevision`。
- **bridge 业务面已开放**：`businessAvailable=true`（诊断日志 `A05BA … "ok":true`，policy.fixedOwnerDomainId==domain.domainId==`1e5f703af75…`、checkpoint 光标/版本匹配、`domain.floor(claim)==commitGeneration==3`）；`/admin/info` `wsUrl = wss://100.102.47.126:3780/mobile/v3`，`tailnet bridge ready: wss://…/mobile/v3`。

## 2. 仍未验收项

状态缩写：未验 = 未完成独立验收；阻断 = 依赖前置能力未具备。

### A 契约与宿主验证
| 编号 | 项目 | 现状 | 验收所需条件 |
| --- | --- | --- | --- |
| A-04 残余 | 真机网络信任链的设备侧细分项 | 正向（DNS/SNI/主机名/系统CA）+ 负向（3xx 零泄漏、错误证书拒绝）已在真实 Serve + 小米15 通过；**错误主机名(设备侧)、generation 失效语义(切网/锁屏/冷启动)、取消/超时分类、v3 精确路径 pin 仍未取证** | 需可插桩/可控 APK + 真机，或对上述子项用可观测日志逐条取证 |
| A-05 | 宿主完整库存 / 全入口 create·fork 协调 / 持久 fence / 恢复 | **provider 装配 + 业务准入门已在真实 rc.4 打通**（专用组合下 `businessAvailable=true`）；A05-01~A05-12 的**全写者/原历史完整性/原创建证据/恢复水位逐项证据仍未独立验收** | 需真实同根全写者、原历史完整性、原创建证据、恢复水位等逐项证据（本轮已具备可运行组合） |
| A-11 | 可信时间中间算术越界（P3） | 待跟踪 | 接入真实时钟前修复并复核 |
| A-12 | 证据路径错误（P3） | 待跟踪 | 修正证据路径 |
| A-13 | 全量探针复跑（P2） | 未完成（Windows 环境 spawn/IPC EPERM） | 在允许子进程的环境全量复跑 |

### B 账号控制面
- 工作项 7–13 隔离层已通过；**生产业务准入仍阻断**（依赖 A-04/A-05）。真实租约签发、真实业务 API 未验。

### C 独享闭环
| 编号 | 项目 | 现状 | 验收所需条件 |
| --- | --- | --- | --- |
| C20 | 真实独享闭环（新信任→登记→独享访问→逐登录撤销） | 新信任(A-04)+宿主登记+**专用 A-05 组合下 `businessAvailable=true`（本机已达成）**；**仍待**：真机配对（本地 owner 初始化后开启配对）→ 手机连 `wss://…/mobile/v3` 跑真实独享会话 → 逐登录撤销时同机另一登录保持正常 | 真机在线 + 本机已就绪的平台/bridge + 按当前 issuer 的 APK；逐登录撤销双向证据 |
| C-系统退役 | 锁屏/切网/进程被杀后的原生退役、通知动作、Headless 冷启动 | 未在真机覆盖 | 真机 + 可插桩 APK |
| provider 动态适配 | JSONL provider 版本/摘要动态适配 | **已在真实 rc.4 真产物验证** APPLY_OK / BIND_OK（`backendVersion=0.2.2-rc.4`，hostMatch=true），版本门改为随安装动态适配；见 `phase-c-evidence.md` | 已完成（隔离层） |

### D 共享对象隔离
- D-01~D-13 隔离层**有条件通过**；**真实共享会话 / 显式双向转换 / 宿主准入继续阻断**（依赖 A-05 真实同根全写者/原历史/原创建证据/恢复水位）。证据需来自真实宿主而非 `coordinated-test`/`fixture-1` 内存夹具。

### E 管理体验与版本目录
| 编号 | 项目 | 现状 | 验收所需条件 |
| --- | --- | --- | --- |
| E-01~E-08 | 首验 8 项缺陷 | **已独立复核关闭**（代码+回归+类型+文档检查；见 `phase-e-review.md` §7.3） | 已完成（隔离层） |
| E-真实端到端 | 真实浏览器端到端（发布写入/APK 验签公钥/撤回对账/只读分发接管） | 实施方曾称全过，独立复核目前止于代码+测试层；**真实 UI 端到端独立复核未做** | 真实 Chrome/Tailnet 操作 + 独立观察 |
| E36 | 多设备联调记录与受影响当前指南收口 | 未完成 | 真实多设备联调 |

### 跨切面
- 生产只读分发 + 管理控制台登录/自助/只读审核：**具备受限条件**（可继续；写入/真实独享/共享/双向转换仍阻断）。
- Android 系统级退役、通知/Headless 冷启动：缺执行环境，未验。

## 3. 结论

隔离/工程层验收基本关闭（B、D 隔离、E-01~08、provider 动态适配）。**本轮关键进展**：在真实 Mac（dsh rc.4）上搭起专用 A-05 组合，provider 真正装配、平台批准+认领为 exclusive、bridge `businessAvailable=true` 且对外发布 `wss://…/mobile/v3` —— 即 A-05 的“业务准入门”首次在真实产物上打通。**仍开放的实质能力**：A-04 设备侧残余子项、A-05 的全写者/原历史/恢复水位逐项证据、C20 端到端（真机配对→独享会话→逐登录撤销）、D 真实共享/双向转换、E 真实端到端与 E36。均需真实宿主 / 可插桩真机。

## 4. 本轮代码改动（未提交，位于工作树）

- `packages/dsh-mobile-bridge/src/platform-provider.ts`：`serviceName` 导出；版本门改为随已安装 dsh/cordis 动态适配（`supportedDsh` 0.2.x+patch≥1、`majorOf(cordis)===4`），`backendSha256` 装载时计算。
- `packages/dsh-mobile-bridge/src/bridge.ts`：`startPlatformPlane` 增加 provider service 的 5s 等待；端点上报在 `wsUrl===""` 时用监听地址（tailnet IP + 3780）回退构造 `wss://…/mobile/v3` 并回填 `this.wsUrl`。
- `packages/dsh-mobile-bridge/cordis.patch.yml`：新增默认 `disabled` 的 `mobile-platform-provider` 行（profile 层启用）。
- 测试/文档：`test/platform-provider.test.mjs` 断言改动态；`CHANGELOG.md`、`phase-c-evidence.md`、`phase-e-review.md` 已更新。
- 提醒：以上为源码改动，需 `pnpm build:bridge` 并提交审阅；本机联调用的是对应 lib 直编产物。

## 5. 真机 C20 测试步骤（用户回来测）

1. 手机安装按当前 issuer 重打包的 arm64 APK（`EXPO_PUBLIC_PLATFORM_ID=platform_Fv7Pcri-iXbDZvOHl9pi3w`），登录 lab-admin。
2. 在 Mac 的 DSH Web UI（`http://127.0.0.1:3080/mobile-bridge/pair`）“初始化实例 owner”后，配对页会给出配对码/二维码（当前日志：`pairing stays closed until this instance owner is initialized`）。
3. 手机配对后经 `wss://100.102.47.126:3780/mobile/v3` 走真实独享业务（`businessAvailable=true` 已就绪）。
4. 验证逐登录撤销：撤销某一登录后，同机另一登录仍正常；撤销记录见平台 `/api/v1/admin/audit`。
5. 平台管理页：`https://ymingmac-mini.tail80d7b0.ts.net/console`（lab-admin）。

## 6. 清理指引（联调结束）

- 停平台：`kill $(lsof -ti tcp:18444)`；停 bridge 随 dsh web 停止即可。
- 关闭 Serve：`/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --https=443 off`。
- 删平台数据与临时目录：`rm -rf ~/dsh-platform ~/.dsh/platform-sessions /tmp/a05-*`。
- 还原 profile：`~/.dsh/profiles/web/cordis.patch.yml` 有 `.bak-a04`/`.bak-a05`/`.bak-freshroot` 备份；`package.json` 有 `.bak-a04`。
- 卸载 bridge：从 `~/.dsh/profiles/web/package.json` 移除 `@dsh-mobile/bridge` 依赖与 bundles 条目，删除对应 `node_modules/@dsh-mobile/bridge`。
