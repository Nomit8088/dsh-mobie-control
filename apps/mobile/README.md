# Android App / Cetus

状态：当前维护。源码包 `@dsh-mobile/mobile` 当前版本为 `0.7.7`，Android `versionCode` 为 `33`。首次完成平台登录和手机接入后进入首页，可切换账号获授权的电脑并打开独立会话窗口。曾连接电脑的有效登录可直接进入首页，等待连接期间可按工作区浏览该电脑的缓存会话，恢复连接后沿用所选工作区。实时业务经内嵌 Tailnet 直连 `/mobile/v3`。本地助手和手机控制在通过平台门禁后可用。

首页侧栏提供账号、本机助手、电脑管理和设置。账号管理支持 App 内修改显示名称和密码。连接支持 NAS 的实例后可从侧栏打开共享文件。电脑管理支持本机显示名与图标；设置提供 Android 通知状态和系统入口、手机授权、外观、本地诊断及应用更新。外观支持分别设置「减少动画」和「触觉反馈」。工作台与个人 Bot 的记录转轮可临时标记轮次。外观中的「会话页面」可将计划、发送队列及子代理与后台任务各自放在主会话或会话详情。主会话顶部的计划或待办与活动共用卡片，活动点开后按行展开详情，后台任务停止需确认。模型入口固定在输入区底栏。会话输入区通过 `/` 打开命令和技能，通过 `@` 打开可用的宿主引用。压缩摘要默认折叠，支持工作区快照的独占实例可查看每轮文件差异。应用更新使用构建配置指定的 Gateway。构建、分发和真机结果以实际产物及 [CHANGELOG](CHANGELOG.md) 为准。

个人 Bot 和系统 Bot 使用带大预览的形象选择器，可选 13 款 Q 版角色和一件配件，新增角色为奶龙、Gemini 猫耳少女、Grok 蝠翼少女与呆猫。角色按每行最多五个居中排列，默认是 Cetus 鲸鱼娘与「无配件」。长按系统 Bot 或从会话右上角「⋯」可更换形象。系统 Bot 的选择和个人 Bot 的配件保存在本机，个人 Bot 的角色经平台同步。头像融入页面背景，配件和头像一起播放动作。「外观与显示 → 会话助手标识」也可选这些角色。Bots 首页还可以把 Bot 放进本机分组，分组只保存在这部手机的当前账号下。[Bot 使用说明](../../docs/app/usage.md#bots-与独立-bot-会话) · [分组](../../docs/app/usage.md#bot-分组) · [外观设置](../../docs/app/usage.md#设置与本机助手)

个人与托管 Bot 支持公开网页读取、节点配置后的联网搜索，以及所选模型可处理的图片和文档。Bot 设置显示联网状态，附件入口按节点确认的格式开放。打开 Bot 模型选择器时，App 可向支持该能力的节点刷新模型选项、图片能力和思考档位。聊天支持按原消息核对断线状态、翻阅历史和查看工具来源。再次打开曾读过的 Bot 会话时，App 先显示当前登录的本机加密文字缓存，再连接节点更新历史。[联网和附件](../../docs/app/usage.md#联网和附件)

个人 Bot 和群聊的 Markdown 回复沿可用消息列宽排版。只有来源、记忆或交付物的回复直接显示附属卡片。群聊分别显示连接和回复状态。消息已经保存时，回复失败会在聊天底部单独提示。[Bot 群聊](../../docs/app/usage.md#bot-群聊)

个人和托管 Bot 都可从「Bot 设置与详情 → GitHub」连接自己的 GitHub 账号并为当前 Bot 选择仓库，平台需已启用 GitHub 连接器。「更多连接器」可浏览其他应用。通过 Bots 首页或账号管理的「连接应用」可查看和断开账号级连接。[连接应用使用说明](../../docs/app/usage.md#连接应用)

在已配置 Google 的节点上，打开在线 Bot 的「Bot 设置与详情 → Google」，选择服务并在系统浏览器完成 Google 授权。回到 Cetus 后，单独为当前 Bot 保存已获批准的只读权限。Gmail 覆盖整个邮箱，Calendar 仅限主日历，Drive 可搜索账号可访问的文件并读取支持的文档和纯文本。每个 Cetus 账号在每个 Bot 节点可连接一个 Google 账号。撤销此 Bot 的访问只影响该 Bot，断开 Google 账号会撤销当前 Cetus 账号在该节点上的全部 Bot 的 Google 访问。更换 Google 账号前请先断开。

手机横屏隐藏顶部状态栏。DSH 首页的电脑侧栏可收起，聊天使用更大的阅读区，Bots 首页在列表上方显示置顶快捷项，设置首页按可用宽度排列入口。[手机横屏](../../docs/app/usage.md#手机横屏)

电脑设置可逐台开启后台长连接。当前登录与电脑连接通过原生授权校验后，App 会启动 Android 前台服务维持连接。[后台连接实现](../../docs/app/development.md#设置账号与电脑管理)

- [使用说明](../../docs/app/usage.md)
- [开发、构建与交付](../../docs/app/development.md)
- [手机控制与本地助手](../../docs/app/device-control.md)
- [视觉规范](../../docs/app/ui-style.md)
- [App 文档入口](../../docs/app/README.md)

## 代码结构

| 目录 / 入口 | 职责 |
| --- | --- |
| [App.tsx](App.tsx) / [bootstrap.ts](src/bootstrap.ts) | 启动、主题、平台门禁与依赖接线 |
| [screens](src/screens) / [ui](src/ui) | 平台登录、手机接入、托管首页、账号与电脑管理、设置、本地助手和设备控制 |
| [store](src/store) | 导航、更新、电脑目录与平台业务状态 |
| [contracts](src/contracts) | UI、平台客户端、存储及原生契约 |
| [transport](src/transport) / [protocol](src/protocol) / [chat](src/chat) | 平台连接、业务客户端与聊天投影 |
| [agent](src/agent) / [device](src/device) | 平台账号、可信连接、手机入网、本地助手与统一权限服务 |
| [preview](src/preview) / [update](src/update) | 交付物预览和 APK 更新 |
| [dsh-mobile-native](modules/dsh-mobile-native) / [cetus-tailnet-go](modules/cetus-tailnet-go) | Kotlin Expo 原生能力与内嵌 Tailnet 节点 |
