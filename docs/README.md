# 文档中心

状态：当前维护。适用于 Cetus / DSH Mobile 的三个产品及其共享约定。

## 模块指南

使用 [Bridge 2.1.0](releases.md#bridge-原生市场发行) 接入 **DSH `0.4.0-rc.1`（RC1）** 前，请先看[迁移步骤](bridge/development.md#rc1-接入与迁移)和[实装验证范围](shared/feature-matrix.md#bridge-宿主适配-cet-076)。旧包 2.0.0 只用于 DSH `0.3.0-rc.4`。

| 模块 | 使用与维护 | 变更记录 |
| --- | --- | --- |
| DSH 插件 | [插件](bridge/README.md) · [开发](bridge/development.md) | [CHANGELOG](../packages/dsh-mobile-bridge/CHANGELOG.md) |
| Android App | [App](app/README.md) · [使用](app/usage.md) · [开发构建](app/development.md) · [手机控制](app/device-control.md) · [视觉规范](app/ui-style.md) · [界面回归](app/ui-regression.md) | [CHANGELOG](../apps/mobile/CHANGELOG.md) |
| Gateway | [网关](gateway/README.md) · [运维](gateway/operations.md) · [部署](../deploy/README.md) | [CHANGELOG](../packages/gateway/CHANGELOG.md) |

## 共享规范

- 受管任务可从[手机操作](app/usage.md#bot-任务中心)、[命令与回执](shared/protocol.md#受管任务协议)、[主机互斥](bridge/development.md#主机资源互斥)和[节点恢复](../deploy/bot-runtime/README.md#节点停写恢复点)分别查阅。
- Bot 节点升级参阅[离线清单](releases.md#bridge-与-bot-runtime-离线清单)、[宿主机代理](../deploy/bot-runtime/README.md#宿主机升级代理)、[管理台操作](gateway/operations.md#bot-单节点升级)与[未知结果核查](gateway/operations.md#unknown-人工核查与结案)。

- [系统架构](shared/architecture.md)覆盖模块职责、数据流和工具归属。
- [公网平台与 mobile/v3](shared/platform.md)覆盖登录、审核、overlay、权限、握手与生产准入。
- [Bridge 业务与 APK 更新协议](shared/protocol.md)覆盖共用业务方法及独立更新分发。
- [安全与权限](shared/security.md)覆盖身份、传输、手机能力、文件和更新的信任边界。
- [兼容与依赖](shared/compatibility.md)覆盖升级要求和可选能力。
- [宿主实现事实](shared/implementation-facts.md)覆盖 Bridge 依赖的带版本 DSH 行为。
- [Bot–Bridge–DSH 接入规范](shared/bot-bridge-extension.md)是新增 DSH 能力暴露给 Bot 的统一接入流程、权限、兼容和验收入口。
- [Bot 任务进度与 DSH Timeline 规范](shared/timeline-progress.md)定义时间线事实来源、进度口径、ETA、权限、新鲜度和统一只读摘要方向。
- [能力基线审计](shared/bot-bridge-baseline.md)记录当前协议、实现、授权、测试和生命周期语义。
- [冲突与过时项清单](shared/bot-bridge-conflicts.md)记录本轮扫描发现的历史残留、口径冲突和处理建议。
- [功能现状与环境依赖](shared/feature-matrix.md)记录当前实现与部署/环境前提。
- [A2A 实现与调度台账](shared/a2a-implementation-ledger.md)区分 root 直改、本地验证、worker 调度证据和真实环境验收状态。

## 本机开发环境

- [本机 macOS 工具链](shared/local-toolchain.md)记录本机外置盘上的 Node、Docker/Colima、Playwright 与 Android 构建工具链及使用入口。

## 设计规划

- [CET-085 移动工作台交互式终端](开发设计/CET-085%20【App+Bridge】移动工作台交互式终端.md)记录会话内 DSH 交互式终端、个人直连复用、Agent 终端观察/接管/归还与终端样式偏好方案；当前验证与待验项见[功能现状](shared/feature-matrix.md#cet-085-移动工作台交互式终端)。
- [CET-031 / CET-084 工作台首页、任务中心与工作区管理](开发设计/CET-031-CET-084%20【App】工作台首页、任务中心与工作区管理.md)保留第四版交互和独立验收清单。当前能力及宿主依赖见[功能现状](shared/feature-matrix.md#cet-031-和-cet-084)。
- [CET-079 托管 Bot 应用权限与写入确认](开发设计/CET-079%20【Bot】应用权限与写入确认.md)按账号选择服务和动作，现有及新建 Bot 统一共享。升级时旧单 Bot 关闭记录失效。迁移、工具目录与现场待验项见[功能现状](shared/feature-matrix.md#cet-079-应用权限与写入确认)。
- [CET-078 单用户免 Gateway 扫码直连](开发设计/CET-078单用户免Gateway扫码直连/00-总体架构与产品设计.md)覆盖通用 APK、个人工作台、独立 Bot 和托管零配置升级。开发中的[使用步骤](app/usage.md#扫码连接自己的电脑)、[30 秒离线演示](app/personal-demo.html)和[验证范围](shared/feature-matrix.md#cet-078-个人直连)与已发行产品分开记录，放行条件见[实施计划与验收](开发设计/CET-078单用户免Gateway扫码直连/07-实施计划与验收.md)。
- [CET-076 DSH 0.4.0 RC1 单版本适配与原生能力复用](开发设计/CET-076%20【Bridge】DSH%200.4.0%20RC1%20单版本适配与原生能力复用.md)保留设计依据与验收清单。结果见[原生能力对照与正式切换记录](shared/implementation-facts.md#rc1-实装与原生能力对照)和[Bridge 2.1.0 发行记录](releases.md#bridge-原生市场发行)。
- [CET-075 独立本地审核模型与增量部署](开发设计/CET-075%20【Bot】独立本地审核模型与增量部署.md)保留已确认方案与验收清单。当前实现见[宿主加装](../deploy/bot-runtime/README.md#独立本地审核模型)、[节点授权](gateway/operations.md#独立本地审核)、[手机设置](app/usage.md#在私聊中处理连续审批)与[验证范围](shared/feature-matrix.md#独立本地审核模型)。
- Cetus Bot 专属会话体验升级（CET-054、056、060、055）见[私聊记录与审批](shared/protocol.md#私聊记录与审批)、[快捷操作](shared/protocol.md#私聊快捷操作)和[派发前配置](gateway/operations.md#派发前配置与旧版兼容)。
- 多端消息通知与实时送达（CET-19 / CET-20）见[平台推送协议](shared/platform.md#独立推送)、[网关运维](gateway/operations.md#独立推送)和 [App 使用说明](app/usage.md)。
- [Gateway 升级中心管理 App、Bridge 与 Bot Runtime](开发设计/Gateway升级中心管理App-Bridge-BotRuntime.md)记录升级编排、双因子离线签名信任、宿主机独立升级代理、状态机、Gateway 存储治理及 P1～P3 分期实施计划（Gateway 自身不纳入自动升级）。
- [会话自动发布 App 到 Gateway](开发设计/会话自动发布%20App%20到%20Gateway.md)记录已实现的 App 会话自动发布流程、独立服务凭据、接口边界和验收条件。
 - [Cetus Bot 聊天体验升级与个人总协调者开发设计](开发设计/Cetus-Bot-聊天体验升级与个人总协调者.md)覆盖私聊排版、分层调度、任务跟进和话题生命周期，按 P1～P6 分期验收。本文描述目标设计。
 - [Cetus Bot–DSH A2A 闭环设计](开发设计/Cetus-Bot-DSH-A2A闭环设计.md)覆盖个人 Bot、DSH 调度、Timeline 观察、人工介入、证据结算和内部 A2A 闭环。本文不修改 DSH 源码，标准 A2A facade 作为后续阶段。
 - [Cetus 多端智能调度与资源管理体系](开发设计/Cetus多端智能调度与资源管理/00-总体架构与产品设计.md)涵盖 Gateway 技能与环境管理、Bot 调度 DSH、离线恢复、交付物和知识隔离。参阅[当前进度](开发设计/Cetus多端智能调度与资源管理/10-实施计划与验收方案.md#当前进度)和[现场验收清单](开发设计/Cetus多端智能调度与资源管理/10-实施计划与验收方案.md#验收check_list)。已实现范围见[现状表](shared/feature-matrix.md)。
- [独立 Bot 架构与权限设计](bot/architecture.md)记录独立 Bot 运行时（`packages/bot-runtime`）、三轨正交权限模型、P0 架构决策（ADR-1 至 ADR-8）、M0–M4 落地记录、M4.5 个人 Bot 自建和应用连接器设计。CET-078 开发中的[本机个人节点](../deploy/bot-runtime/README.md#仅供本人使用的节点)与托管容器分开启动。
- [Mac mini Admin 专属 Bot 电脑控制设计](bot/mac-computer.md)记录 M0 实测结论，以及面向 Admin 独占的 Mac mini 本机配置感知、审批制本机命令、虚拟副屏 Computer Use 与 Tailnet P2P 实时观看/接管架构（ADR-C1 至 ADR-C7 与 M1–M4 实施计划）。

## 仓库维护

- [项目工作约定](../AGENTS.md)与[文档工作约定](AGENTS.md)。
- [文档维护](documentation.md)、[独立发布](releases.md)与[本机工具链](shared/local-toolchain.md)。
