# Android App / Cetus

状态：当前维护。源码包 `@dsh-mobile/mobile`，当前源码版本 0.6.5，Android versionCode 18。模块独立 tag 使用 `app/vX.Y.Z`；构建与分发结果见[CHANGELOG](CHANGELOG.md)。当前版本起业务仅经内嵌 Tailscale 使用 `mobile/v2`，升级清除旧绑定并要求重新配对：[0.6.5 / versionCode 18 APK](https://114.132.184.78:8443/v1/updates/apk/dsh-mobile-18.apk)、[更新清单](https://114.132.184.78:8443/v1/updates/apk/manifest)。上一版：[0.6.4 / versionCode 17 APK](https://114.132.184.78:8443/v1/updates/apk/dsh-mobile-17.apk)；旧 APK 与新版 bridge 不互通。

- 平台模式使用系统网络登录公网控制面，审核通过后按次加入 Tailnet，业务直连经内嵌 Tailnet 的 WSS；配置与真机验收见[开发指南](../../docs/app/development.md)。
- [使用说明](../../docs/app/usage.md)：平台登录、手机接入、实例与会话面板、审批与文件、设置与 App 更新。
- 启动门禁：未登录不能进入任何页面；手机未审核通过时只显示“手机接入”，节点就绪后才显示首页与设置。
- [实例、会话与文件](../../docs/app/usage.md#实例会话与文件托管首页)：首页列出平台授权的实例；会话面板支持工作区筛选、会话列表、新建/分叉、发送消息、审批与提问、工作区文件预览与保存、共享账号和通知定位。
- [本地诊断包](../../docs/app/usage.md#本地诊断包)：设置页生成白名单元数据摘要后由系统选择保存位置，导出 JSON；含 App 版本、系统开关、原生网络读数与控制计数，不含标识、内容或原始日志，不上传。
- [手机控制与本地助手](../../docs/app/device-control.md)：按本机来源进入可搜索的资源列表，在详情配置权限；系统权限与来源授权分开展示。
- 屏幕观察在共同原生出口同步脱敏：密码/验证码控件及校验有效的身份证、银行卡文字和截图像素处理，覆盖动作后新观察；内部回读与指纹仍用真实节点，扫描不完整时保守遮罩/无图。规则不含 OCR 或完整 DLP 保证，需新 APK 真机验收。
- [App 更新](../../docs/app/usage.md#app-更新)：设置页填写公开 HTTPS origin 与 43 位 SPKI 后在线检查、下载并交系统安装；校验签名清单、版本与文件摘要。
- 旧版 App 的独立 bridge 配对、电脑管理、聊天页、消息提醒与后台连接、后台设置向导、定时计划、可信插件、语音输入、草稿与阅读恢复、正文导出、附件上传及对话排序界面已在源码删除（2026-11-20）；bridge / 协议 / Host 扩展保留，托管版 App 没有这些入口。
- [开发与构建](../../docs/app/development.md)：Expo、Android、测试及 APK 发布。
- [CHANGELOG](CHANGELOG.md)：App 独立维护的变更记录。
- [视觉规范](../../docs/app/ui-style.md)及[文档入口](../../docs/app/README.md)。

当前 APK 仍为 0.6.5 / vc18（独立 bridge 界面版本）；源码已切换为托管版并删除旧界面，需重新构建与真机验收后才能发布。APK 更新独立于业务连接。

## 代码结构

| 目录 / 入口 | 职责 |
| --- | --- |
| [App.tsx](App.tsx) / [bootstrap](src/bootstrap.ts) | 启动、主题、依赖组装、平台登录门禁与原生能力接线 |
| [screens](src/screens) / [ui](src/ui) | 登录页、手机接入、托管首页、设置、本地助手与设备控制 |
| [store](src/store) | Zustand 状态、导航栈与平台更新状态；平台业务状态在 `platform-business.ts` |
| [contracts](src/contracts) | UI 与平台客户端、存储、原生层之间的契约 |
| [protocol](src/protocol) / [chat](src/chat) | 平台客户端连接与聊天事件投影 |
| [agent](src/agent) / [device](src/device) | 平台账号与 overlay、本地助手、统一权限与操作记录 |
| [preview](src/preview) / [update](src/update) | 托管交付物预览、在线更新 |
| [dsh-mobile-native](modules/dsh-mobile-native) / [cetus-tailnet-go](modules/cetus-tailnet-go) | Kotlin Expo 原生传输、密钥、SAF、无障碍与安装；内嵌 Tailnet 节点 |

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
