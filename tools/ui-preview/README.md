# App 浏览器预览

## 页面与导航

使用 Node.js 24+，从仓库根目录运行 `node tools/ui-preview/app-flow.mjs`，在浏览器打开生成的 `tools/ui-preview/out/app-flow-preview.html`。单个 HTML 文件内含 App 的品牌图、调色板、版本和 Markdown 解析器。演示数据在 [app-flow-fixture.json](app-flow-fixture.json)。

- 「工作区与会话」顶部可横向滑动切换电脑，整行工作区卡片可切换筛选，并显示工作区与会话数量。电脑列表末尾的「…」可查看各电脑任务概览。会话标题栏中的「定时计划」打开当前电脑的计划列表。
- 「会话窗口」按日期分隔历史，消息时间显示在正文下方。工具调用在原位置折叠，可展开查看参数和输出。右上角「会话详情」提供工作区、连接状态、交付与会话操作；Kafka 样例还展示执行、用量和上下文占用统计。发送支持排队与介入，演示控制可模拟确认超时或被主机拒绝。
- 「离线演示」可从登录页进入，输入示例消息，查看实时思考、处理审批并保存示例报告。

登录、手机接入、电脑连接、消息和 Gateway 更新使用浏览器内置样例。可通过演示控制模拟单台或多台电脑、未分配、授权不足等场景。

`out/bot-ux-prototype.html` 是 Bot 交互原型页，直接双击即可查看。页面已对齐 App 当前逻辑：创建与个人 Bot 设置按要求参考 Grok Bot：大形象、胶囊名称输入和两组纯图标单选，默认 Cetus 且无配件，头像与选项均不铺底色；配件为短围巾、黑框眼镜、黑白领结、迷你礼帽、星星发夹和小斗篷；系统 Bot 可从长按菜单或会话详情的「更换形象」修改，并标注仅在本机显示。首次打开创建或编辑形象页时，默认形象先点头问好；选中角色或配件会让大预览和选中的角色小图播放一次庆祝弹跳。首页 Bots 区只让第一个可见的在线 Bot 头像待机轻浮和眨眼，优先置顶大图标，空状态的大头像同样会呼吸，其余保持静止。该文件位于忽略的 `out/` 目录，属于本地预览产物，不参与 App 构建。

## 开屏动效

从仓库根目录运行，使用 Node.js 24+：

```powershell
node tools/ui-preview/splash.mjs
node tools/ui-preview/verify-splash.mjs
```

[生成器](splash.mjs)复用 App 开屏时间线和品牌素材，将可交互页面 `splash-preview.html` 写入忽略的 `out/` 目录。[验证器](verify-splash.mjs)使用本机 Edge 或 Chrome，检查播放、暂停、时间轴、深浅主题及减少动态效果，输出分镜图 `splash-storyboard*.png`。Android 开屏与原生动画交接按[当前 App 开发指南](../../docs/app/development.md)验证。
