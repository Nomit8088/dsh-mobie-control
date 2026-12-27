# Android App / Cetus

工作台配套 DSH `0.4.0-rc.1` 与对应 Bridge，继续使用 `/mobile/v3`。升级时请核对[兼容规则](../../docs/shared/compatibility.md#工作台宿主版本与升级)，并验证[空会话首发、历史与受限检索](../../docs/app/development.md#工作台历史与检索回归)。

个人 Bot 的[知识库](../../docs/app/usage.md#知识库)可独立接入 Obsidian 和 Notion。接入、授权、查阅及确认保存的界面回归见[开发指南](../../docs/app/development.md#知识库与私聊)。

工作台快速切换、锁屏恢复、Bot 重连和 Tailscale 路径测量见[连接恢复与路径诊断](../../docs/app/usage.md#连接恢复与路径诊断)。更新 Android 原生模块前需重新构建配套的 Tailnet AAR。[开发说明](../../docs/app/development.md#会话切换和路径探测)

「设置 → Bot 私聊」可管理默认开启的[新版私聊](../../docs/app/usage.md#新版私聊)、回复快捷操作和派发前配置，修改后重启 App 生效。[验证与回退](../../docs/app/development.md#新版私聊开关)按界面、节点与通知三项分别核对。

普通派发确认和电脑任务进度可在[原话题](../../docs/app/usage.md#在原话题跟进电脑任务)查看。打开或重试[交付文件](../../docs/app/usage.md#dsh-开发主机)会重新核验原电脑授权。通知只负责导航，工作台审批保留原入口。

启用[长期任务话题](../../docs/app/usage.md#长期任务话题)后，可从关联卡、话题列表或任务中心查看同一份进度。归档只收起任务话题。

状态：当前维护。源码包 `@dsh-mobile/mobile` 当前版本为 `0.7.17`，Android `versionCode` 为 `43`。首次完成平台登录和手机接入后进入首页，可切换账号获授权的电脑并打开独立会话窗口。曾连接电脑的有效登录可直接进入首页，等待连接期间可按工作区浏览该电脑的缓存会话，恢复连接后沿用所选工作区。实时业务经内嵌 Tailnet 直连 `/mobile/v3`。本地助手和手机控制在通过平台门禁后可用。

个人 Bot 的[任务中心](../../docs/app/usage.md#bot-任务中心)按协商能力展示任务、原文和回执。首派与节点暂存续发须本人分步确认，仅供隔离验证。

在支持[本条委托选目标](../../docs/app/usage.md#本条委托选目标)的节点上，私聊可按电脑、工作区和会话尾号区分同名目标。改选后须核对新预览。旧节点仍可通过文字指定。

首页侧栏提供账号、本机助手、电脑管理和设置。账号管理支持 App 内修改显示名称和密码。连接支持 NAS 的实例后可从侧栏打开共享文件。电脑管理支持本机显示名与图标；设置提供 Android 通知状态和系统入口、手机授权、外观、本地诊断及应用更新。外观支持分别设置「减少动画」和「触觉反馈」。工作台与个人 Bot 的记录转轮可临时标记轮次。外观中的「会话页面」可控制计划与时间线、发送队列及子代理与后台任务的入口位置。工作台支持[时间线与会话活动](../../docs/app/usage.md#任务进度和会话活动)，按授权查看分层报告、切换 Agent Team、进入独立子代理会话或查看后台任务输出。点入输入框后可从底栏切换模型。会话输入区通过 `/` 打开命令和技能，通过 `@` 打开可用的宿主引用。压缩摘要默认折叠，支持工作区快照的独占实例可查看每轮文件差异。应用更新使用构建配置指定的 Gateway。构建、分发和真机结果以实际产物及 [CHANGELOG](CHANGELOG.md) 为准。

顶栏鲸鱼在工作台和 Bots 之间切换。工作台点整行选择工作区，长按会话管理。Bots 支持 Bot 与群聊混合置顶，长按单个 Bot 可添加到工作台或进入设置。右上角「＋」统一提供个人创建、原请求续查和群聊入口。个人 Bot 可选 13 款头像和 6 种装饰或无装饰，头像由平台同步，装饰和分组只保存在这部手机的当前账号下。选填性格提示在原 Bot 就绪后单独保存。[界面入口与回归](../../docs/app/ui-regression.md) · [Bot 使用说明](../../docs/app/usage.md#bots-与独立-bot-会话) · [分组](../../docs/app/usage.md#bot-分组) · [外观设置](../../docs/app/usage.md#设置与本机助手)

个人与托管 Bot 支持公开网页读取、节点配置后的联网搜索，以及所选模型可处理的图片和文档。Bot 设置显示联网状态，附件入口按节点确认的格式开放。打开 Bot 模型选择器时，App 可向支持该能力的节点刷新模型选项、图片能力和思考档位。聊天支持按原消息核对断线状态、翻阅历史和查看工具来源。再次打开曾读过的 Bot 会话时，App 先显示当前登录的本机加密文字缓存，再连接节点更新历史。[联网和附件](../../docs/app/usage.md#联网和附件)

个人 Bot 和群聊的 Markdown 回复沿可用消息列宽排版。只有来源、记忆或交付物的回复直接显示附属卡片。群聊分别显示连接和回复状态。消息已经保存时，回复失败会在聊天底部单独提示。[Bot 群聊](../../docs/app/usage.md#bot-群聊)

开发态默认预览[私聊回复组与阅读定位](../../docs/app/development.md#私聊回复与阅读定位)，历史与流式正文共用短泡、宽块和自适应表格。正式构建默认保留原气泡。实际换行、读屏和 Release 性能待真机验证。

管理员为账号开启 `connectors` 后，可从 Bot 设置或「账号管理」打开[连接应用](../../docs/app/usage.md#连接应用)。GitHub 由 Bot 节点的 `gh` CLI 提供，支持设备码或个人访问令牌登录。

在配置 Google OAuth 的节点上，从 Gmail、Google Drive 或 Google Calendar 任一入口授权。新授权申请三项服务的读写权限，默认供该账号在此节点的全部 Bot 使用。断开 Google 账号会影响这些 Bot。旧授权的可用操作取决于已有权限。[服务与授权范围](../../docs/app/usage.md#googlegmail--google-drive--google-calendar)

已获 Mac 控制权限的 Bot 可从聊天顶部电脑图标打开 P2P 实时画面。直连节点支持时，点「专属 Chrome」查看此 Bot 的独立浏览器，点「桌面」返回副屏。点击浏览器任务卡会优先请求 Chrome 画面。旧节点只显示桌面。切换等待服务端确认，新画面显示前暂停键鼠输入。

观看时可查看标签页、最近下载和浏览器设置。接管后从「标签」打开网址、新建、切换或关闭页面。遇到登录页，在专属 Chrome 内完成验证后点「交还 Bot」。在「设置」可调整自动下载与空闲关闭时间、重启或清除登录数据和标签页。下载文件保留在 Mac，标签和下载列表仅在当前直连期间显示。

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
