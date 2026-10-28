# Android App / Cetus

状态：当前维护。源码包 `@dsh-mobile/mobile`，当前产品版本 0.5.2，Android versionCode 7。模块独立 tag 使用 `app/vX.Y.Z`；版本号不代表已发布记录。

- [使用说明](../../docs/app/usage.md)：配对、电脑/工作区、会话、附件、交付物和更新；队列消息卡提供编辑、取消排队与立即发送；任务卡保留状态清单，全部完成后默认收起，活动与队列共用紧凑入口。
- 会话目标独立于任务清单，支持按宿主能力暂停/恢复、编辑内容及轮数上限、确认清除；旧宿主只读，管理使用目标 ID/revision 防止多端覆盖。
- [开发与构建](../../docs/app/development.md)：Expo、Android、测试及 APK 发布。
- [手机控制与本地助手](../../docs/app/device-control.md)：按来源进入可搜索的资源列表，在详情配置权限；系统权限与来源授权分开展示。
- [CHANGELOG](CHANGELOG.md)：App 独立维护的变更记录。
- [视觉规范](../../docs/app/ui-style.md)及[文档入口](../../docs/app/README.md)。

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
