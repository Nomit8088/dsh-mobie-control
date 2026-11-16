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

- [Tailscale 多设备、账号隔离与 OpenFilm 扩展](bridge/plans/tailscale-multi-device-isolation.md)：规划；独立节点接入、多手机、实例与工作区授权、远程 NAS，以及按实例启用的资料库扩展预留。由 bridge 主责、App / protocol 协作；S1 tailnet-only 改造已有开发源码、待真实设备验收，S2 账号隔离及后续扩展尚未实施。

## 仓库治理

- [项目 Agent 工作约定](../AGENTS.md)：模块边界、实现、验证和独立发布纪律。
- [文档 Agent 工作约定](AGENTS.md)：编辑 docs 时的归属、状态、同步和归档动作。
- [版本与独立发布](releases.md)：`bridge/v*`、`app/v*`、`gateway/v*`。
- [文档维护约定](documentation.md)：文档状态、归档、变更记录与检查方法。
- [历史归档](archive/README.md)：按原记录时点查阅方案、调研与验收；不作为当前待办列表。

原顶层文档的位置记录在[迁移清单](archive/catalog.json)。新功能先更新所属模块当前说明和 CHANGELOG；跨模块接口同时更新共享协议与兼容说明。
