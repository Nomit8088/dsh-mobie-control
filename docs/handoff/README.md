# 会话交接索引（docs/handoff）

> 每个会话/里程碑一个文件；**新会话第一步：读本索引最新条目，再读 [implementation-facts.md](../implementation-facts.md)**。
> 标记：✅源码确认 / ✅已运行验证 / ⏳待验证。真实进程验证与 mock/模拟必须分开写。

| 日期 | 主题 | 代码 commit | 状态 | 下一步 | 文件 |
|---|---|---|---|---|---|
| 2026-10-22 | **公网中继不可用排查**：服务器 Gateway/8443/UFW/pin/worker credential/host 登记/uplink 同步全部健康；手机已持有 gateway 配置并在 11:47 拿到过 session；11:48 断网后未再到达 bridge。新增 bridge 的 gateway 状态与 `transport=`/relay link 日志，待手机蜂窝复现 | 未提交（工作区改动） | ✅ 服务器只读实测 + 公网 WSS 探测；✅ bridge 187/187、protocol 5/5、tsc 0；⏳ 手机蜂窝复现 | 重启 DSH 使诊断生效后按 §6 复现；确认是运营商路径还是 App 回退 | [2026-10-22-public-relay-diagnosis.md](./2026-10-22-public-relay-diagnosis.md) |
| 2026-10-22 | **工作区横条卡片 + 会话信息环状读数**：首页把「当前 / 设为当前」按钮换成顶栏下的**单条工作区横条**（`WorkspaceStrip`，与会话活动横条同款；点击开选择弹层，空工作区仍可选、未分组按需出现），分组头只剩展开/折叠；会话页右上控件改为「18dp 环 + `轮 T 步 S · R tok/s` / `P%`」，未知项逐段省略不猜数。顺带修 Metro 被 pnpm `.ignored*` junction 打断与 release 包不加载 Metro 代码的排障文档 | 未提交（工作区改动） | ✅ tsc 0、mobile 378/378、ui-preview 38/38；Android 模拟器实测横条渲染与切换、会话控件与弹层（截图在 `.tmp/ui-shots/`，不入 git）；真机 ⏳ | 真机复核环状仪表与横条滚动手感；提交拆分 | [2026-10-22-workspace-rail-and-session-chip.md](./2026-10-22-workspace-rail-and-session-chip.md) |
| 2026-10-22 | **GUI 内扫码入口**：配对/设备页注册到 DSH Web origin 的 `/mobile-bridge/*`（cookie 鉴权，页面无 token）；配置页加真实链接；启动用 `console.log` 打印入口；修 `adminPort` 被占用导致整体启动失败、service 方法丢 `this` 两个静默故障 | 未提交（工作区改动） | ✅ bridge 186/186、admin 35/35、tsc 0；隔离 `DSH_HOME` 真实 `dsh web` 实测 GUI 页 200 + 真二维码（headless Edge）；真机扫码 ⏳ | 提交拆分；真机扫码验收 | [2026-10-22-gui-pairing-entry.md](./2026-10-22-gui-pairing-entry.md) |
| 2026-10-21 | **首页会话组织改造（用户 5 点诉求）**：顶部只留一行药丸；删除「已连接」行（改为再次点击已选中的在线电脑进入连接设置）；工作区切换下沉到会话分组标题行；`会话 · N` 增归档三态筛选（隐藏已归档 / 全部对话 / 仅显示已归档）；会话卡片左侧新增 6 点手柄（点击=置顶/重命名/分叉/归档菜单，长按拖拽排序）；卡片 meta 去掉项目地址。协议新增 `ArchivedFilter`、`session/archive\|unarchive\|pin\|unpin\|reorder`、`SessionSummary.archived/pinned`、`workspace/list.pinnedSessionIds`。**顺序语义经一次修正**：否决「按 registry `sessionIds` 投影」，改为桥接自持 `manualOrders`（依据 DSH 源码+本机 `workspace.json` 实测；桌面默认按 `updatedAt` 排序，不显示该数组顺序） | 未提交（工作区改动） | ✅ tsc 0、protocol 5/5、bridge 167/167（本次新增 34）、mobile 379/379、gateway 5/5、ui-preview verify 36 checks（含真实 PointerEvent 拖拽回归）；真机手势/边缘自动滚动 ⏳ | 真机验收拖拽与长按手感；提交拆分 | [2026-10-21-session-organization.md](./2026-10-21-session-organization.md) · [2026-10-21-verification.md](./2026-10-21-verification.md) |
| 2026-10-21 | **会话返回导航修复**：从会话页返回卡在空会话页/返回键失效（`openSession` 对根路由 `replaceTop` 导致栈内只剩 chat） | 本次提交 | ✅ 25/25 单测 + 318/318 移动端套件 + 类型检查全通过；模拟器/真机 ⏳ | 模拟器/真机手动验证返回键 | [2026-10-21-chat-back-navigation.md](./2026-10-21-chat-back-navigation.md) |
| 2026-10-21 | **会话活动（S19/S20）**：子代理目录/只读历史/分页；后台任务列表/非消费输出/二次确认停止；仅会话页 UI | `5aa6e04` | ✅ 移动端 315/315、桥接+协议 138/138、类型检查、模拟器真实组件深浅色交互；真实 DSH 全链路 ⏳ | 更新 bridge 与 App；物理设备验收 | [2026-10-21-session-activity.md](./2026-10-21-session-activity.md) |
| 2026-10-21 | **附件发送（拍照/相册/文件）端到端**：`mobile/v1` 分片上传、bridge→DSH image/file content part、手机 picker/上传/store/UI、聊天附件元数据；真实 e2e PASS | `5aa6e04` | ✅ 单测/类型检查/e2e/Android debug 构建；真机相机/SAF/S16 预览 ⏳ | 真机验收；S16 字节预览；进度节流 | [2026-10-21-attachments.md](./2026-10-21-attachments.md) |
| 2026-10-20 | **C13 部署产物 + P3 安全加固文档**：`deploy/` systemd/Docker/compose/runbook；admin loopback + bearer、worker credential、限速、审计；纠偏 P3a 已落地、推送/真机 4G 未做 | 未提交（docs + deploy） | ✅ 文档与部署产物；公网实装 / 真机 4G / 推送 ⏳ | 按 runbook 装 8443；真机 4G；Mi Push 仍未做 | [../deploy/README.md](../deploy/README.md) · [2026-10-20-p3-gateway-impl.md](./2026-10-20-p3-gateway-impl.md) |
| 2026-10-20 | **插件打包化 + DSH Web 配置页 + 设备管理页 + admin token**：`dsh plugin add` 自动识别、Plugins 内配置页、`/admin/bindings` 设备管理、token 鉴权 | 未提交（工作区改动） | ✅ 单测 61/61、admin 35/35、真实浏览器 + 重启验证；未提交 ⏳ | 提交拆分；P3 Gateway；真机验收 | [2026-10-20-bundle-and-web-config.md](./2026-10-20-bundle-and-web-config.md) |
| 2026-10-20 | **P3 实现**：工作区分类/筛选/默认工作区 + 审批中心分组 + 外部作答结果回填 | 未提交（工作区改动） | ✅ 真实 DSH r9 10/10；单测 47+195 全绿 | 模拟器/真机 UI 实测 | [2026-10-20-p3-workspace-impl.md](./2026-10-20-p3-workspace-impl.md) |
| 2026-10-19 | 会话按工作区分类/筛选 + 新会话默认工作区：需求冻结 + 协议定稿（无代码） | 未提交（docs 改动） | ✅ 协议与事实定稿；实现 ✅ 已被 2026-10-20 接续 | （已完成） | [2026-10-19-workspace-selection.md](./2026-10-19-workspace-selection.md) |
| 2026-10-19 | 新 UI「是否必须真机才能看」验证 + 黑底隐形文字修复（4 处 `text()` 缺色） | 未提交（工作区改动） | ✅ 模拟器真实渲染验证；真机 ⏳ | 给 `text()` 加默认色或 lint 规则；P3 | [2026-10-19-ui-preview-vs-device.md](./2026-10-19-ui-preview-vs-device.md) |
| 2026-10-18 | P2 Android App LAN MVP（Expo/RN、S29 reducer、原生 pinned TLS/Ed25519、模拟器验收） | `f2a9842`（代码/工具）+ docs 提交 | ✅ 模拟器验收；真机 ⏳ | 真机 R1–R7（Doze/卸载/相机/Wi-Fi）、release/R8；或 P3 | [2026-10-18-p2-lan-mvp.md](./2026-10-18-p2-lan-mvp.md) |
| 2026-10-18 | P1 文档准确性修复（过期标记/过度声称/报告数字）+ 测试补强（26 单测、13 probe 场景、配对压测） | `8ee0c3d`（测试/探针）+ docs 提交 | ✅ 文档有条件通过项已修；实现验收已通过 | P2：Expo/RN App LAN MVP（reducer、真机 R1–R5/R7） | [2026-10-18-p1-doc-accuracy.md](./2026-10-18-p1-doc-accuracy.md) |
| 2026-10-18 | P1 第二轮独立验收修复（提问结算/并发配对/吊销闭环 + probe 断言/单测） | `b3bc278`（代码+测试）+ docs 提交 | ✅ 3 blocking 全修复；probe 11/11、单测 19/19 通过 | P2：Expo/RN App LAN MVP（reducer、真机 R1–R5/R7、App 侧吊销清理） | [2026-10-18-p1-acceptance-fixes.md](./2026-10-18-p1-acceptance-fixes.md) |
| 2026-10-18 | P1 Host bridge 原型 + LAN 鉴权 + bridge-probe 验收（R1–R6 LAN 全 PASS） | `13766a4`（+`f7625d4` fix） | ✅ P1 原型完成；R7/R8 未做 | P2：Expo/RN App LAN MVP（扫码配对、reducer、真机 R1–R5/R7）；P3：Gateway/多电脑/小米推送 | [2026-10-18-p1-bridge-probe.md](./2026-10-18-p1-bridge-probe.md) |
| 2026-10-18 | 设计/协议/事实文档冻结（P0 之前） | `f73f66c`（另有 `05ca390`、`46a1a74`） | ✅ 文档基线（无代码） | 被 P1 里程碑接续 | [../changelog.md](../changelog.md) 历史条目 |

## 约定

- 文件名：`YYYY-MM-DD-p<阶段>-<topic>.md`；内容至少覆盖 10 节（元信息/完成度/变更/决策/源码核实/证据/运行手册/风险/起手步骤/未完成与进程状态）。
- 结束会话前：终止临时 dsh/bridge-probe/wrangler 等进程，确认端口释放，并在此文件写清理结果。
- 交接文档随里程碑一起 commit；若无法提交，至少在最终回复给出路径与摘要。
