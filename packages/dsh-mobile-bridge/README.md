# DSH Mobile Bridge

安装在电脑 DSH 中的 Cordis 插件，将 Android App 的 `mobile/v2` 请求适配到宿主会话、工作区、审批和工具服务。独立电脑使用 host-local 配对。平台模式向统一公网 HTTPS origin 登记，业务经内嵌 Tailnet 直连 `/mobile/v3`。省略 `host`，保留 `dataDir`，IP 更换后重启并重新上报地址。

当前源码版本为 **0.2.0**，对应模块 tag 命名 `bridge/v0.2.0`。这是源码版本与 tag 命名约定，不表示该 tag 已创建或该版本已发布。

## 环境与兼容性

- 推荐 Node.js 24、仓库锁定的 pnpm 版本。
- 包声明的 DSH 范围为 **`>=0.2.1-rc.2 <0.3.0`**；历史实现事实基准为 `0.2.1-rc.2`。版本范围是安装约束，不代表范围内每个版本均已验证。
- 依赖工作区包 `@dsh-mobile/protocol`，先构建协议包，再构建 bridge。

## 构建、检查与安装

以下命令在仓库根目录执行：

```powershell
pnpm install
pnpm --filter @dsh-mobile/protocol build
pnpm --filter @dsh-mobile/bridge build
pnpm typecheck:bridge
pnpm test:bridge
pnpm test:protocol
```

构建生成本模块 `lib/*.js` 与 `lib/*.d.ts`；插件包入口是 [lib/index.js](lib/index.js)。修改 [src](src) 后需要重新构建，避免 DSH 继续加载旧产物。

```powershell
dsh plugin --profile web add ./packages/dsh-mobile-bridge
```

安装后重启对应 DSH profile，在「插件 → @dsh-mobile/bridge」打开配置及扫码入口。登录 DSH Web 后可直接访问同源路径 `/mobile-bridge/pair`；设备管理页为 `/mobile-bridge/bindings`。默认手机连接端口为 **3780（TLS/WSS）**，本机管理端口为 **3781**。

## 当前能力

- 固定 TLS SPKI 指纹、Ed25519 设备配对与挑战认证、绑定吊销。
- 会话列表与工作区分页、搜索、新建、重命名、分叉、归档、置顶、排序；历史、持久事件和 assistant 流转发。历史按最终 JSON 帧预算裁剪，超限裁剪保留紧邻翻页边界的最新连续记录，支持继续向前补齐。列表与工作区计数统一隐藏明确的空白会话，保留未知状态及无标题的非空会话；创建后按返回 ID 仍可直接打开。
- `queue` / `steer` 发送、发送请求幂等、停止与待发送队列更新。
- 会话目标读取、暂停/恢复、内容及轮数上限编辑和清除；按宿主 `goals` 服务协商读写能力，写入使用目标 ID/revision 防止多端覆盖。
- 可选已有计划读取、历史、完整规则 CAS 编辑及暂停/恢复/运行/删除；历史与 accepted 表示投递而非模型完成，unknown 不重投。真正暂停/恢复、立即运行及 CAS 删除依赖[仅适用 DSH 0.2.1-rc.2 的 Host 扩展](../../tools/host-extensions/schedule-v1/README.md)，当前只应用受控副本、运行中宿主未安装；旧宿主保留实际可用读/历史/active 编辑，缺能力明确降级。
- 可选 `plugin/interactions/v1`：提供 `mobileInteractions` 供可信 provider 注册原会话卡片与 handler，支持闭合表单、60 秒单次租约和 3 秒 handler 时限；与只读工具 metadata 分开，不执行下发 URL/命令/JavaScript，不自动发送模型消息。接线与边界见[开发指南](../../docs/bridge/development.md#可信插件交互-provider)。
- 审批及提问转发、结果仲裁与恢复；子代理历史和后台任务活动。
- 可选 `notification/subscribe` 主会话回合结束事件：不依赖手机打开会话，排除子代理与历史恢复；显式订阅后按启动代次/游标恢复，补偿事件只静默对账。本轮结束不等于自动继续目标完成，类型与兼容语义见[协议 §5.15](../../docs/shared/protocol.md)。
- 分片附件上传、会话 `present` 已声明的宿主交付物列表和读取、会话配置及命令/技能目录。已有会话可通过 DSH 官方 `/permission` 命令在运行中切换权限；模型、预设与混合配置更新仍要求空闲，需新版 App 配合。
- 可选交付物 `file/resource` 受限关联资源读取与 `file/preview` Office 转 PDF 分片；仍从声明坐标授权，资源不得越出源文件目录，转换按连接和源版本隔离，旧客户端不受影响。范围和限额见[文件协议](../../docs/shared/protocol.md#511-交付物文件读取s16主机手机字节通道)。
- 可选 `session/attachment` 历史图片窗口读取：由宿主证明会话引用，限制大小、像素及出站帧；仅在实际方法可用时声明。与上传及交付物能力独立，契约和降级见[协议 §5.10.5](../../docs/shared/protocol.md#5105-历史消息图片读取可选-sessionattachment)。
- 新 schema 清除旧设备/绑定/配对码，要求重扫；不导入旧授权，保留 DSH 会话和项目。
- 手机设备工具及 `device-control/v2`：任务来源绑定、等待授权与续接、图片分片和操作结果接线。

配套 App 0.6.5 / vc18 已发布到更新通道；本次 bridge 源码尚未构建发布，也未重载真实宿主。具体能力由宿主服务与手机握手共同决定；以实际协商到的 capability 为准。手机控制仍由手机端权限服务及 Android 原生模块决定执行范围。

## 文档

- [模块文档入口](../../docs/bridge/README.md)
- [开发与配置](../../docs/bridge/development.md)
- [变更记录](CHANGELOG.md)
- [共享协议](../../docs/shared/protocol.md)、[安全与凭据分工](../../docs/shared/security.md)
- [宿主实现事实](../../docs/shared/implementation-facts.md)

当前文档描述源码实现。历史探针、模拟器或单元测试记录各自有明确覆盖范围；手机控制 v2 的真实 Android/模型全链路、目标 ROM 与生产部署验收应单独记录，详见[历史验证记录](../../docs/archive/handoff/2026-10-27-phone-control-v2.md)。
