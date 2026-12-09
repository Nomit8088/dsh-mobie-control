# App 浏览器预览

## 页面与导航

使用 Node.js 24+，从仓库根目录运行 `node tools/ui-preview/app-flow.mjs`，在浏览器打开生成的 `tools/ui-preview/out/app-flow-preview.html`。单个 HTML 文件内含 App 的品牌图、调色板、版本和 Markdown 解析器。演示数据在 [app-flow-fixture.json](app-flow-fixture.json)。

- 「工作区与会话」顶部可横向滑动切换电脑，整行工作区卡片可切换筛选，并显示工作区与会话数量。电脑列表末尾的「…」可查看各电脑任务概览。会话标题栏中的「定时计划」打开当前电脑的计划列表。
- 「会话窗口」按日期分隔历史，消息时间显示在正文下方。工具调用在原位置折叠，可展开查看参数和输出。右上角「会话详情」提供工作区、连接状态、交付与会话操作；Kafka 样例还展示执行、用量和上下文占用统计。发送支持排队与介入，演示控制可模拟确认超时或被主机拒绝。
- 「离线演示」可从登录页进入，输入示例消息，查看实时思考、处理审批并保存示例报告。

登录、手机接入、电脑连接、消息和 Gateway 更新使用浏览器内置样例。可通过演示控制模拟单台或多台电脑、未分配、授权不足等场景。

`out/bot-ux-prototype.html` 是 Bot 交互原型页，直接双击即可查看。页面已对齐 App 当前逻辑：创建与个人 Bot 设置按要求参考 Grok Bot：大形象、胶囊名称输入和两组纯图标单选，默认 Cetus 且无配件，头像与选项均不铺底色；配件为短围巾、黑框眼镜、黑白领结、迷你礼帽、星星发夹和小斗篷；系统 Bot 可从长按菜单或会话详情的「更换形象」修改，并标注仅在本机显示。首次打开创建或编辑形象页时，默认形象先点头问好；选中角色或配件会让大预览和选中的角色小图播放一次庆祝弹跳。首页 Bots 区只让第一个可见的在线 Bot 头像待机轻浮和眨眼，优先置顶大图标，空状态的大头像同样会呼吸，其余保持静止。该文件位于忽略的 `out/` 目录，属于本地预览产物，不参与 App 构建。

## Bot 四期演进交互预览与改动对照

从仓库根目录运行，使用 Node.js 24+：

```powershell
node tools/ui-preview/bot-evolution.mjs
```

生成单个离线 HTML 文件 `out/bot-evolution-preview.html`（位于忽略的 `out/` 目录，不参与 App 构建）。[生成器](bot-evolution.mjs)把当前调色板、角色立绘、配件和连接器图标（含 GitLab、CTeam）内联进[模板](bot-evolution.html)，页面逻辑在 [bot-evolution-runtime.js](bot-evolution-runtime.js)。四台手机按 `apps/mobile` 当前源码还原 Phase 1（多话题、人格预设、L1/L2 记忆、Skills、定时例程）、Phase 2（GitLab / CTeam / Obsidian 与写入确认）、Phase 3（DSH 开发主机与派发回执）及 Phase 4a/4b（个人群与多人协作群对话、设置、邀请与共享记忆），其中包括本轮改动：设置菜单的真实预设副标题、紧凑预设单选与「记忆设置」子页、首次对话的回复风格引导、抽屉「我的记忆与 Skills」及按节点管理页、群聊工具进度、参考来源、记忆胶囊与附件、协作群清空聊天记录与创建时的回复方式、连接器工具中文文案、例程话题标签与只读说明、CodexSwitch 和新连接器图标。

页面可切换账号角色（全权开发者 / 普通用户 / 无 Bot 协作群成员，新入口同样按角色显隐）、深浅主题、字号和改动标注。标注在画面内用绿色说明已修复项的实现与源码位置，用琥珀色标出暂缓项与已知限制。底部的核查清单按「已修复 / 暂缓 / 已齐备」筛选，每条可跳转到对应画面。暂缓项为 Obsidian 同步时间、导入 Skill 数与官方图标，GitLab / CTeam / Obsidian 进入参考来源，以及群聊图片附件按锚点 Bot 判断格式的限制。

## 横屏布局

从仓库根目录运行，使用 Node.js 24+：

```powershell
node tools/ui-preview/landscape.mjs
```

生成的 `out/landscape-preview.html` 用当前调色板、立绘和版本号，按已经落地的横屏界面重画，供对照，不参与 App 构建。可切换工作台、Bots、会话、键盘、设置、创建 Bot、登录，以及「竖屏只被拉宽」的对照；也可切换手机 / 宽屏和深浅色。地址栏哈希会记住当前画面。标注只标出栏宽，关掉后即是界面本身。

横屏把原来占高度的电脑栏和置顶 Bot 挪到左栏；会话卡片保持单列；消息和输入框最宽 640；会话详情改为右侧 300 宽面板；只有宽屏才在会话页留下会话列表；登录维持现有 420 居中。

## 开屏动效

从仓库根目录运行，使用 Node.js 24+：

```powershell
node tools/ui-preview/splash.mjs
node tools/ui-preview/verify-splash.mjs
```

[生成器](splash.mjs)复用 App 开屏时间线和品牌素材，将可交互页面 `splash-preview.html` 写入忽略的 `out/` 目录。[验证器](verify-splash.mjs)使用本机 Edge 或 Chrome，检查播放、暂停、时间轴、深浅主题及减少动态效果，输出分镜图 `splash-storyboard*.png`。Android 开屏与原生动画交接按[当前 App 开发指南](../../docs/app/development.md)验证。
