# 移动端交互预览

这里是按 App 共用配色与品牌资源重画的独立 HTML，所有数据与操作均为模拟。不会连接电脑、访问真实相机/相册/文件、上传附件或执行后台任务；不能替代 Android 原生或真实链路验收。

## 生成与打开

在仓库根目录执行：

```powershell
node tools/ui-preview/render.mjs connected dark
```

生成 `out/` 下的十四张页面，无需启动服务器，直接用浏览器打开即可。`out/` 是忽略的生成目录；修改源模块后需要重新运行生成器。

| 页面 | 初始展示 |
|---|---|
| [总预览](./out/preview.html) | 深浅色控制页，可切换在线/离线/首次配对 |
| [会话](./out/preview-chat.html) | 会话详情、指标、活动入口、左侧＋附件菜单 |
| [附件选择](./out/preview-attachments.html) | 深浅色会话，附件菜单展开，已选示例图片与 PDF |
| [会话活动](./out/preview-activity.html) | 深浅色会话活动面板直接展开 |
| [设置](./out/preview-settings.html) | 原有设置与新会话预设偏好 |

另外生成 `control-{connected,offline,empty}-{dark,light}.html` 六张单主题页面，保留 `control-{connected,offline,empty}.html` 三个原始链接作为深色别名。

## 可以操作的场景

- 左侧＋展开「拍照 / 相册 / 文件」，选中时添加示例附件（文案与当前 App 一致）。
- 附件缩略图/文件卡、移除、最多六项、收起后保留已选项；展开顺序与 App 相同：输入胶囊 → 已选附件 → 三个选择入口。
- 无文字也能发送附件；发送后在模拟消息里展示附件名称与元数据。首页发送会创建新模拟会话。切换会话/电脑会清理草稿。
- 会话活动：子代理运行/空闲/未知状态、嵌套/外部代理、只读消息、加载更早消息、工具详情展开。
- 后台任务列表、输出、失败/完成状态与二次确认停止。确认后显示「停止中」，点击刷新才演示「已停止」。
- 深浅主题分别持有独立状态，现有工作区、模型/权限、设置预设和审批交互继续可用。

## 验证与截图

```powershell
node tools/ui-preview/verify.mjs
```

使用本机 Edge/Chrome 的临时无头实例，通过真实 DOM 点击检查附件与活动交互。默认自动寻找浏览器，其他路径可用环境变量 `UI_PREVIEW_BROWSER` 指定。检查结束关闭自己的浏览器实例，不修改现有 GUI 服务。

验证器检查所有生成页面的脚本语法，并生成：

- `out/verification.json`：逐项验证结果。
- `out/preview-attachments.png`：附件初始场景深浅色对照。
- `out/preview-activity.png`：会话活动深浅色对照。

## 源码职责

- `render.mjs`：页面生成、整体会话/控制/设置布局与事件代理。
- `attachments.mjs`：附件输入区及独立模拟草稿状态。
- `activity.mjs`：会话活动列表、详情和模拟状态转换。
- `verify.mjs`：生成页面的脚本和真实浏览器交互检查。

两个运行时 factory 均会以 `toString()` 嵌入生成 HTML，所有依赖必须在函数内部定义或显式传入，不能捕获模块级变量。
