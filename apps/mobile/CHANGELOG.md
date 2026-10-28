# App 变更记录

本文件仅记录 Android App / Cetus。Tag 使用 `app/vX.Y.Z`，流程见[独立发布规范](../../docs/releases.md)。历史跨模块流水见[归档变更记录](../../docs/archive/changelog.md)。

## Unreleased

- 任务进度卡改为列表图标、状态数量、状态圆点和展开箭头的截图样式；默认展开，支持长文本换行与卡片内滚动，适配深浅主题并在切换会话时重置展开状态。

- 待发送队列改为紧凑消息卡，常驻「取消排队 / 立即发送」操作，删除标题与底部的冗余说明；缺少宿主队列能力时保留禁用按钮并给出更新提示。
- 队列忙态包含工具调用；取消与插话分别显示处理状态和错误，阻止重复提交，并隔离切换会话、电脑及重连后的旧操作结果。

- 手机授权改为总览、来源、分类资源列表与独立详情；列表支持搜索，现有长期范围准确回填，保存和撤销在详情完成。
- 相册、日历区分系统权限与来源授权，已授权、部分授权或无法再次申请时提供系统设置入口；从设置返回刷新实际状态，单项操作不再禁用整页。
- 屏幕能力不可用时区分系统版本与用户资料限制，避免统一显示“版本不支持”。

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

### 2026-10-27 · 0.5.2 / versionCode 7 更新通道发布（历史记录，无 tag）

旧在线更新流程下的实际发布记录，早于本规范；未创建 `app/v0.5.2` tag，也未形成仓库 commit，保留为历史证据。

- 版本：`0.5.2` / **versionCode 7**（上一版 `0.5.1` / vc6）。清单按「**严格更高** versionCode」判定，必须递增。
- 内容：vc6 之后累计的三条本地改动一并发布——
  - 输入框多行自适应：1 行长到 6 行上限（不超过视口 28%）后框内滚动，回车为换行、发送只用按钮；
  - 修复会话中无法返回首页：栈顶含子路由时静默 no-op、硬件返回键消费按键、跨会话在途
    `sending`/`controlsSaving` 残留、非字符串标签致 `ChatScreen` 渲染抛错（四条独立根因）；
  - 繁忙时排队发送与消息队列：`session/queue/update`（`edit|remove|steer`）+ 能力位
    `session/queue` + `inbox` 三态判别，老宿主自动隐藏改写入口；
  - 开屏尺寸/眨眼图层修复与 App 深浅主题；跨工作区显示「运行中 / 待审批」。
- 构建：`expo prebuild --platform android` 从 `app.json`（`0.5.2` / vc7）重新生成 `android/`，
  再 `:app:assembleRelease` **BUILD SUCCESSFUL（10m38s）** → **89.9 MB**（94,235,603 B）。
  `apksigner` 实测 `CN=DSH Mobile, OU=release`，SHA-256 `8b57bfda…68ac26` 与 release keystore 一致；
  沿用同一把 key，可原地覆盖升级，无需卸载重装、不需重新配对。
- 发布：`tools/release/publish.mjs`（`aapt2` 读真实 versionCode + sha256 + 离线 Ed25519 签名，
  自验 OK，产物 `dsh-mobile-7.apk` / sha256 `b6ec280b9cee2194…a845aa57f`）→ 网关 loopback 管理面
  `stage` → `activate`（`previousVersionCode: 6`）。网关上的 `manifest` 与本地签名原文**逐字节一致**
  （`92c7623eb4bb4295…`），公网 `/v1/updates/apk/manifest` 已返回 vc7 / 0.5.2，
  产物可下载（`content-length` 与清单一致，`application/vnd.android.package-archive`），
  网关 `/health` 为 `uplinks:3`。
- 手机操作：设置 → 应用更新 → 检查更新 → 下载 → 系统安装器确认 → 覆盖安装。

当前源码版本仍为 `0.5.2` / vc7；后续正式发布与 tag 按[独立发布规范](../../docs/releases.md)执行。
