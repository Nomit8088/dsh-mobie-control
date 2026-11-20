# Android App / Cetus

状态：当前维护。源码包 `@dsh-mobile/mobile`，当前源码版本 0.6.5，Android versionCode 18。模块独立 tag 使用 `app/vX.Y.Z`；构建与分发结果见[CHANGELOG](CHANGELOG.md)。当前版本起业务仅经内嵌 Tailscale 使用 `mobile/v2`，升级清除旧绑定并要求重新配对：[0.6.5 / versionCode 18 APK](https://114.132.184.78:8443/v1/updates/apk/dsh-mobile-18.apk)、[更新清单](https://114.132.184.78:8443/v1/updates/apk/manifest)。上一版：[0.6.4 / versionCode 17 APK](https://114.132.184.78:8443/v1/updates/apk/dsh-mobile-17.apk)；旧 APK 与新版 bridge 不互通。

- 平台模式使用系统网络登录公网控制面，审核通过后按次加入 Tailnet，业务直连使用 `/mobile/v3`；配置与真机验收见[开发指南](../../docs/app/development.md)。
- [使用说明](../../docs/app/usage.md)：配对、电脑/工作区、会话、附件、交付物和更新；队列消息卡提供编辑、取消排队与立即发送；任务卡保留状态清单，全部完成后默认收起，活动与队列共用紧凑入口；输入区最右侧常驻发送箭头，无内容时置灰，空输入时停止/命令保持独立。
- [电脑管理](../../docs/app/usage.md#电脑管理)：长按手柄排序、控制快捷列表显示、点击行查看详情；首页与侧边栏同步顺序，隐藏保留配对和当前连接，偏好仅保存在本机。
- [会话排序](../../docs/app/usage.md)：按住左侧六点手柄后上下拖动、松手保存；普通排序限同工作区非置顶会话，支持边缘自动滚动，保存后保持已加载范围并阻止旧缓存覆盖。
- [本地新会话草稿](../../docs/app/usage.md)：新建后首次发送才创建电脑端会话；文字按电脑/绑定/工作区/会话加密保存，返回或重启可恢复，附件重启需重选；创建保护跨重启阻止重复创建。历史空白列表过滤需配合新版 bridge。
- [阅读恢复与内容复用](../../docs/app/usage.md#工作区与会话)：按会话恢复消息锚点和工具组展开，阅读历史时提示新消息；同一进程内先显示有界历史缓存再后台同步，连续窗口保留已读旧页；用户/助手正文可引用到输入框，或完整预览后保存 Markdown。导出只含已加载正文，上限 1000 条/512 KiB，系统保存需新 APK，真机流程待验收。
- [聊天顶栏与语音输入](../../docs/app/usage.md#系统语音输入)：顶栏保留标题和紧凑占用菜单，导出/插件/重命名与完整指标收进菜单；模型/权限行右侧麦克风展开语音面板，先披露后启动，结果仅填草稿。修复首次权限弹窗导致识别被取消的问题，需要新 APK，真实语音服务与 ROM 行为待验收。
- [运行中权限切换](../../docs/app/usage.md#审批提问和会话信息)：已有会话可在生成或工具运行时更改权限，完全权限仍需确认；模型与新建草稿仍遵守原忙碌限制，需要同时更新电脑 bridge。
- 命令与技能分为两个带数量的页签，搜索只筛选当前分类；命令直接执行已有会话，技能插入输入框后发送调用。新建会话的第一条消息可以先插入技能，命令要等会话创建后才能执行。
- 会话目标独立于任务清单，支持按宿主能力暂停/恢复、编辑内容及轮数上限、确认清除；旧宿主只读，管理使用目标 ID/revision 防止多端覆盖。
- [定时计划](../../docs/app/usage.md#定时计划)：已有计划搜索/筛选、详情、投递历史、完整规则编辑及确认暂停/恢复/运行/删除，不新建计划；完整记录/状态 CAS，unknown 不重投。功能按能力开放，真正调度管理还需[锁定 DSH 0.2.1-rc.2 的 Host 扩展](../../tools/host-extensions/schedule-v1/README.md)，当前运行中宿主未安装。
- [聊天插件交互](../../docs/app/usage.md#聊天插件交互)：可信 provider 注册的文字、单/多选和必填确认表单，单次租约及原始点击期限；与只读工具 metadata 分开，返回不自动发送，后台/切换/草稿修订隔离迟到效果。原生复制需新 APK，真实设备行为待验收。
- [消息与后台连接](../../docs/app/usage.md)：按电脑独立开启系统消息提醒和后台运行，默认关闭；通知支持主回合结果、审批/提问及手机授权，点击准确导航、简单请求快捷处理，查看/操作手机有持续提示和本地停止。首期依赖 App 进程存活，主会话完成提醒需电脑端 `notification/subscribe` 能力，不含超级岛和 MiPush，小米 15 后台/锁屏表现待真机验收。后台设置向导优先小米/HyperOS 并保留其他品牌文字路径，厂商开关保持手动核对。
- [本地诊断包](../../docs/app/usage.md#本地诊断包)：设置页生成白名单元数据摘要后由系统选择保存位置，导出 JSON；不含电脑名称、标识、地址、凭据、聊天、屏幕、输入或原始日志，不上传。旧 APK 缺原生导出能力时提示更新。
- 屏幕观察在共同原生出口同步脱敏：密码/验证码控件及校验有效的身份证、银行卡文字和截图像素处理，覆盖动作后新观察；内部回读与指纹仍用真实节点，扫描不完整时保守遮罩/无图。规则不含 OCR 或完整 DLP 保证，需新 APK 真机验收。
- [消息附件](../../docs/app/usage.md#附件与交付物)：已发送图片显示缩略图并可点击放大、失败重试；文件按类型显示专属图标、名称和大小。历史图片需要新版 bridge 的可选 `session/attachment` 能力，旧端保留附件信息。
- [交付物预览](../../docs/app/usage.md)：HTML 静态/隔离交互、Markdown、代码、图片/SVG、PDF 与只读表格；Word/PPT 通过电脑可选转换服务显示为 PDF。查看器离线打包，资源与转换按能力协商，需新 APK，真实 WebView/Office 链路待验收。
- [开发与构建](../../docs/app/development.md)：Expo、Android、测试及 APK 发布。
- [手机控制与本地助手](../../docs/app/device-control.md)：按来源进入可搜索的资源列表，在详情配置权限；系统权限与来源授权分开展示。UI 动作后有界核验输入/目标应用与界面静稳，可返回授权内的新无图观察；核验与业务完成分别表达，需新 APK 和真机验收。
- [客户端资源预算](../../docs/app/development.md#聊天流式发布与-rpc-预算)：远端聊天逐帧校验、约 32 ms 合并界面发布；RPC 限制本地等待队列，总时限覆盖排队到响应，支持本地取消并保留派发未知语义。
- [CHANGELOG](CHANGELOG.md)：App 独立维护的变更记录。
- [视觉规范](../../docs/app/ui-style.md)及[文档入口](../../docs/app/README.md)。

当前开发业务链路仅为内嵌 Tailscale → pinned bridge `/mobile/v2`；旧 LAN/relay、Gateway 准入与帧加密代码已移除。旧电脑/绑定/路径偏好和远端来源权限首次升级清理后需重扫，旧草稿/阅读位置/交付物缓存清理，本地助手及本地来源任务、资源、模型账户保留。APK 更新独立于业务连接；0.6.5 / vc18 已上传并激活到更新通道，但未安装到手机、未替换运行中 bridge，也未完成真实设备连通验收。

## 代码结构

| 目录 / 入口 | 职责 |
| --- | --- |
| [App.tsx](App.tsx) / [bootstrap](src/bootstrap.ts) | 启动、主题、依赖组装、身份与原生能力接线 |
| [screens](src/screens) / [ui](src/ui) | 页面、交互组件与品牌资源 |
| [store](src/store) | Zustand 状态与自建导航栈，电脑/工作区隔离 |
| [contracts](src/contracts) | UI 与协议、存储、原生层之间的契约 |
| [protocol](src/protocol) / [chat](src/chat) | 连接恢复、RPC 与聊天事件投影 |
| [agent](src/agent) / [device](src/device) | 本地助手、统一权限、任务和操作记录 |
| [attachments](src/attachments) / [preview](src/preview) / [update](src/update) | 上传、交付物读取缓存、在线更新 |
| [dsh-mobile-native](modules/dsh-mobile-native) | Kotlin Expo 原生传输、密钥、SAF、无障碍与安装 |

## 从根目录运行

```powershell
pnpm build:app
pnpm typecheck:app
pnpm test:app
```

`build:app` 调用 Windows 构建脚本生成 Release APK。仅导出 Android JS bundle 时运行 `pnpm --filter @dsh-mobile/mobile export:android`；也可直接使用原生构建脚本：

```powershell
pwsh -File tools/android-env/build-android.ps1 -Release
```

推荐 Node.js 24、pnpm 11.7.0，原生部分使用 JDK 17 与 Android SDK。完整说明见[开发指南](../../docs/app/development.md)。
