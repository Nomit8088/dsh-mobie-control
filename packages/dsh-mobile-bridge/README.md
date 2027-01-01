# DSH Mobile Bridge

开发树为[普通派发观察](../../docs/bridge/development.md#普通派发只读观察)增加原回合进度证据。旧会话中的其他任务树不参与新委托的依赖判定。

开发树增加[首页进度和工作区管理](../../docs/bridge/development.md#首页进度和工作区管理)。标准 RC1 可在权限允许时读取已知工作区成员，缺少原子写保护时不提供新增管理写入。

开发树增加[个人扫码连接](../../docs/bridge/development.md#个人工作台的隔离验证)，仅供本人从电脑本机显式开启。请先核对[实测环境与未放行项](../../docs/shared/feature-matrix.md#cet-078-个人直连)。

`@dsh-mobile/bridge` 是加载到电脑 DSH 的 Cordis 插件。当前源码仅支持 DSH `0.4.0-rc.1` 和 Node.js `^24.22.3 || >=26.13.1`。原历史域提供方核验同一安装中的 Cordis `4.3.0` 与 JSONL `0.4.0-rc.1`。[接入与迁移](../../docs/bridge/development.md#rc1-接入与迁移) · [宿主实现事实](../../docs/shared/implementation-facts.md)

当前版本为 **2.1.0**。旧版市场包 `2.0.0` 面向 DSH `0.3.0-rc.4`，不能安装到 RC1。请核对[固定发行提交和签名](../../docs/releases.md#bridge-原生市场发行)，不要授予版本豁免。

可选的[知识库主机副本](../../docs/bridge/development.md#知识库主机副本)需要明确登记本地 Git 目录、远端和授权。拉取与确认写入分别启用，默认关闭。

[工作台会话协作](../../docs/bridge/development.md#工作台会话协作)按宿主能力向独占实例所有者开放时间线、Agent Team 设置和可接续子代理消息。首轮前可在已核验的本机空白主会话上读取与修改 Team。共享实例沿用原有活动权限。

[主机资源互斥](../../docs/bridge/development.md)提供独立验证入口，生产执行路径未启用。

[受管任务](../../docs/shared/protocol.md#受管任务协议)默认关闭。生产配置至多登记发现，不能开放受管写入或附件分片。旧写配置也可能触发宿主库恢复，升级前核对[兼容规则](../../docs/shared/compatibility.md)。

| 连接 | 身份与业务 |
| --- | --- |
| 托管 `/mobile/v3` | 托管 App 经内嵌 Tailnet 直连。平台授予 binding 与租约，Bridge 按有效平台授权和宿主会话域准入。固定 owner 独享要求完成原会话域认领。共享由隔离回归覆盖。 |

Bridge 适配会话、工作区、流式对话、审批与提问、附件及交付物。目标、插件交互、引用候选和回合文件差异按宿主及连接能力公布。RC1 上关闭[手机定时计划入口](../../docs/bridge/development.md#定时计划与-host-扩展)。[工作区和文件操作](../../docs/bridge/development.md#工作区和文件授权)须能核实本机单目录环境，基础历史按会话授权独立读取。

支持[首屏记录复用](../../docs/bridge/development.md#首屏记录复用)的 App 重开会话时可以减少重复下载。每次仍按当前授权打开新订阅，旧客户端沿用完整快照。

配置了只读挂载的托管 Bridge 还可为已获授权的 App 提供 NAS 浏览。 [NAS 挂载](../../docs/bridge/development.md#nas-共享只读挂载)

- [构建、安装、配置与排障](../../docs/bridge/development.md)
- [本机诊断](../../docs/bridge/development.md#安装与页面)使用目标实例的 `<dataDir>/admin.token`，启动日志不再打印带令牌的管理链接。
- [原生市场安装与升级](../../docs/bridge/development.md#原生市场安装与升级) · [独立发行目录与签名](../../docs/releases.md#bridge-原生市场发行)
- [源码地图](../../docs/bridge/README.md#源码地图)
- [安全与权限模型](../../docs/shared/security.md)
- [变更记录](CHANGELOG.md)
