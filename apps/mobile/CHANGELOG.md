# App 变更记录

本文件仅记录 Android App / Cetus。Tag 使用 `app/vX.Y.Z`，流程见[独立发布规范](../../docs/releases.md)。历史跨模块流水见[归档变更记录](../../docs/archive/changelog.md)。

## Unreleased

- 建立 App 独立 README、开发/使用/手机控制文档和版本管理命令。
- 将包版本对齐实际配置的 0.5.2 / versionCode 7；本次整理不增加产品版本或 Android 构建号。
- 版本更新同时处理 package.json、Expo 配置与 fallback；生成 Android 工程版本另行检查。

### 整理时的源码基线

以下为已有功能摘要，不据此补造历史发布 tag：

- LAN / Gateway 配对与连接、电脑/工作区切换、会话分页、聊天流式、审批和提问。
- 会话归档/置顶/排序、模型与预设、活动与后台任务、繁忙发送及队列交互。
- 附件发送、交付物文件读取与预览、APK 签名更新流程和安装入口。
- 本地助手、来源隔离的手机控制 v2、SAF 文件资源与无障碍控制。
- 当前黑白灰主题、品牌开屏与减少动态效果。

已实现与待设备验收的边界见[现状表](../../docs/shared/feature-matrix.md)；手机控制原实现证据见[v2 记录](../../docs/archive/handoff/2026-10-27-phone-control-v2.md)。

## 发布记录

当前尚无本仓库的 App 发布 tag。首次按本规范发布时，将本次实际变化从 Unreleased 移入带日期的版本节，并记录 commit、versionCode、APK 摘要、兼容要求和验证范围。不要把上面的源码基线描述当作一次新版本发布。
