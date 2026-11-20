# 文档中心

状态：当前维护入口。整理基线：2026-10-27。文档按三个产品模块维护；共享接口只保留一份。

## 按模块进入

| 模块 | 当前说明 | 开发 / 运维 | 变更记录 |
| --- | --- | --- | --- |
| DSH 插件 | [bridge](bridge/README.md) | [插件开发](bridge/development.md) | [CHANGELOG](../packages/dsh-mobile-bridge/CHANGELOG.md) |
| Android App | [App](app/README.md) | [开发构建](app/development.md) · [使用说明](app/usage.md) · [手机控制](app/device-control.md) · [视觉规范](app/ui-style.md) | [CHANGELOG](../apps/mobile/CHANGELOG.md) |
| Gateway | [网关](gateway/README.md) | [运维](gateway/operations.md) | [CHANGELOG](../packages/gateway/CHANGELOG.md) |

## 共享资料

- [系统架构](shared/architecture.md)：模块职责、数据流和工具归属。
- [功能现状与待办](shared/feature-matrix.md)：代码已实现、环境待验收和待开发分别记录。
- [兼容与依赖](shared/compatibility.md)：共享协议、宿主版本和三模块升级范围。
- [协议规范](shared/protocol.md)：`mobile/v2` tailnet 业务与独立 APK 更新扩展的字段、恢复、交互语义。
- [安全与权限](shared/security.md)：当前身份、传输、手机授权和更新信任边界。
- [宿主实现事实](shared/implementation-facts.md)：DSH 0.2.1-rc.2 的带版本证据；升级后复核。

## 已确认需求的技术方案

- [统一管理平台：用户、设备、实例权限与会话共享](gateway/plans/unified-platform-user-permissions.md)：规划，开发前契约已确认；统一账号与审核、独享/共享、逐登录撤销和有限离线，App 单账号切换与 Web 发布；按新版本重新登记，不迁移旧身份。原「Mac mini / Tailnet 内平台、先入网再登录」由[公网控制面与平台代发 overlay](gateway/plans/public-control-plane.md)替代。阶段 A 已形成[工程契约](gateway/plans/unified-platform-user-permissions/phase-a-contracts.md)及[实施证据](gateway/plans/unified-platform-user-permissions/phase-a-evidence.md)，仅独立共享基础与探针；独立复核为条件通过，用户已授权按[阶段 B 隔离准入](gateway/plans/unified-platform-user-permissions/phase-b-entry.md)开始控制面研发，阶段 B 中心端已实现并有隔离集成证据。设备与全局宿主协调仍是实际能力启用门。见[阶段 B 证据](gateway/plans/unified-platform-user-permissions/phase-b-evidence.md)。
- [公网控制面与平台代发 overlay 入网](gateway/plans/public-control-plane.md)：已实现（2026-11-20 源码落地，公网与真机组合待现场验收）。公网 HTTPS、单次 tagged key 和独立业务网络的配置见[部署手册](../deploy/README.md)。
- [Tailscale 多设备、账号隔离与 OpenFilm 扩展](bridge/plans/tailscale-multi-device-isolation.md)：S1 tailnet-only 改造已有开发源码、待真实设备验收；单 APK、网络和 NAS/OpenFilm 后续规划继续有效。旧账号、工作区授权及一账号一 OS 实例边界以统一平台设计的替代说明为准。手机交互式 Tailscale 登录由公网控制面规划替代。

## 仓库治理

- [项目 Agent 工作约定](../AGENTS.md)：模块边界、实现、验证和独立发布纪律。
- [文档 Agent 工作约定](AGENTS.md)：编辑 docs 时的归属、状态、同步和归档动作。
- [版本与独立发布](releases.md)：`bridge/v*`、`app/v*`、`gateway/v*`。
- [文档维护约定](documentation.md)：文档状态、归档、变更记录与检查方法。
- [历史归档](archive/README.md)：按原记录时点查阅方案、调研与验收；不作为当前待办列表。

原顶层文档的位置记录在[迁移清单](archive/catalog.json)。新功能先更新所属模块当前说明和 CHANGELOG；跨模块接口同时更新共享协议与兼容说明。
