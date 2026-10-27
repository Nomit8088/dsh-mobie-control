# 2026-10-27 · 开屏尺寸、眨眼图层与深浅主题

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

用户目标：移除右下角多余图案，将开屏人物缩到参考应用类似比例，并跟随 App 内深浅色设置。

## 元信息

日期为 Asia/Shanghai 的 2026-10-27；分支 master，随本轮开屏修复提交。

## 完成度

源码、专项回归和离线视觉检查已完成；原生构建与模拟器结果见验证节。

## 决策

保留原有人物和动画节奏；只缩小图标、修正真实图层尺寸，并将原生与 JS 外观接入同一 App 设置。

## 源码核实

原始开眼图 256px、闭眼图 1024px，布局没有覆盖 Image 的固有尺寸。原生 splash 的普通/夜间资源和 JS 背景此前均固定黑色；ThemeProvider 此前在开屏覆盖层之外。

## 修改

- 右下角图案是闭眼帧按 1024px 原始尺寸溢出：原显示图为 256px，闭眼图为 1024px，Image 仅绝对定位而未覆盖原图尺寸。现两帧同用 1024px 设计母版，并给每个 Image 和动画容器指定相同的宽高与左上原点。
- JS 人物按屏幕短边 18% 显示，上限 88dp；原生启动图从 180dp 调为 72dp。保留原有淡入、呼吸、眨眼、歌词和减少动态效果路径。气泡宽度独立于人物尺寸，最多 156dp，窄屏按右侧可用空间收敛。
- ThemeProvider 在稳定根节点提前读取已有 SecureStore appearance。启动覆盖层等待 settingsLoaded 后再隐藏原生窗口、开始可见播放计时；背景、歌词、边框及状态栏跟随同一 resolvedScheme。
- 原生桥接 syncSplashTheme 保存 light/dark/system 启动缓存，在 Android 31+ 调用 UiModeManager.setApplicationNightMode，在旧版使用 AppCompatDelegate。system 保留跟随系统语义；不把当前系统色固化为显式偏好。
- Expo config plugin 在 MainApplication 的 React 初始化前恢复缓存，干净/重复 prebuild 均可重建启动逻辑。
- 离线预览支持 theme=light|dark 参数与主题切换，并生成两个主题的分镜图。

## 验证

- 手机 TypeScript 检查通过。
- 开屏生命周期、图层、曲线、资源与原生插件测试 57/57 通过（含 8 项执行真实组件的不同屏幕/主题尺寸检查）。
- 浏览器离线预览 122/122 检查通过，覆盖双主题、全部歌词、不同视口、动态效果与固定分镜重复截图。
- 全量手机测试 910/912 通过；两项既存失败在此前交接和变更记录中已有记录：聊天折叠组件测试的 React Native mock 缺 Animated；compact stats 的预期缺 sourceSeq。未改动这些实现或测试。
- Android Release `:app:assembleRelease` 构建成功；为 API < 31 的 AppCompat 调用补了显式编译依赖。
- API 36 模拟器验证通过：App 深色/系统浅色为黑底、App 浅色/系统深色为白底；App 跟随系统时，系统深浅切换后冷启动分别为黑/白。每次均 force-stop 后启动并捕获原生启动窗口、JS 动画和落地画面。图标居中，未再见右下角大图溢出。
- 模拟器原安装使用 debug 签名，因此对本次 Release APK 另做了仅供模拟器验证的 debug 重签副本后覆盖安装，原 Release 产物保持其正式签名。测试后恢复原 App 浅色与系统浅色，保留原应用数据。

## 运行手册

```powershell
pnpm --filter @dsh-mobile/mobile typecheck
node --test apps/mobile/test/ui.splash-animation.test.mjs apps/mobile/test/ui.splash-layout.test.mjs apps/mobile/test/ui.splash-lyrics.test.mjs apps/mobile/test/native.splash-plugin.test.mjs
node tools/ui-preview/verify-splash.mjs
pwsh -File tools/android-env/build-android.ps1 -Release
```

## 起手步骤

在目标真机覆盖安装后，从设置页依次选择深色、浅色、跟随系统；每次划掉/强停进程后启动，核对原生窗口、动画、落地页与状态栏颜色。

## 未完成与进程状态

真机和 API < 31 尚未验收。未启动新的 Metro 或 Web 服务；构建和截图任务均已结束，沿用会话原有模拟器。

## 边界

- 版本仍为 0.5.2 / versionCode 7；本轮是源码修复与本地验证，没有发布在线更新通道。
- 老用户第一次升级时尚无原生主题缓存，最早系统窗口会使用系统资源；JS 设置读完后按已有 App 偏好显示，随后启动使用缓存。
- Android 31 以前，进程创建前的系统 starting window 无法读取 App 私有缓存；进程内 AppCompat/Expo 启动窗口会恢复缓存外观。旧 Android 与真机需另补验证。
