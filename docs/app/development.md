# App 开发、构建与交付

## 通用包预设与隔离测试

[个人工作台的任务入口](../../apps/mobile/src/personal/PersonalTaskHome.tsx)只使用[当前直连](../../apps/mobile/src/personal/workbench.ts)的授权会话。首次复用会话目录，按需读取一次 `pending/list`，没有获授权的审批或提问就跳过。每条按会话、动作、有效期与本地操作记录过滤。任务摘要不持有提交凭据，进入原卡后重读并匹配请求。退后台、换会话、换连接或到期时清除过期项。只有运行标记时不推算比例。见[直连回归](../../apps/mobile/test/personal-sensitive.test.mjs)。

[工作台输入框](../../apps/mobile/src/personal/WorkbenchView.tsx)按订阅和草稿逐次核对，重新编辑同样的文字也使旧发送和替换确认失效。新建会话只接受当前列表快照。[独立 Bot](../../apps/mobile/src/personal/bot/PersonalBotView.tsx)切页后旧操作失效，切换模型另核对当前模型目录。话题标题仅在组件内关联原操作号，查证未投递且未另行编辑时才恢复。用 `node --test --test-isolation=none apps/mobile/test/personal-workbench.test.mjs apps/mobile/test/personal-bot-view.test.mjs apps/mobile/test/personal-bot.test.mjs apps/mobile/test/personal-sensitive.test.mjs apps/mobile/test/personal-bot-connect.test.mjs` 验证。

Windows 和 macOS/Linux 的 Android 构建入口共用[预设校验](../../tools/android-env/check-platform-bundle.mjs)。默认 `CETUS_PLATFORM_PRESET=managed`，保留 `EXPO_PUBLIC_PLATFORM_ORIGIN` 和 `EXPO_PUBLIC_PLATFORM_ID` 或原配置文件。只有显式 `CETUS_PLATFORM_PRESET=none` 才生成空预设，此时两个变量及 `CETUS_PLATFORM_ENV_FILE` 必须完全不存在，空字符串也拒绝。两种包都应能选择个人或已有平台入口。预设不覆盖合法的旧来源。

原生启动读取 `assets/cetus-platform.json` 的 `schema=1` 记录。`managed` 持有 `origin` 和 `issuer`，`none` 只保留版本和类型。组装后逐字节比对资源，同时检查 JS 读取器和旧变量残留。可从仓库根单独运行以下检查。

```powershell
node --test --test-isolation=none tools/release/android-platform.test.mjs tools/release/personal-debug.test.mjs
node tools/android-env/personal-debug/prepare.mjs --autolink
node tools/android-env/personal-debug/prepare.mjs --link .tmp/cet078-aar-local/cetus-tailnet.aar
node --test --test-isolation=none apps/mobile/test/access*.test.mjs apps/mobile/test/personal-*.test.mjs apps/mobile/test/private-backup.test.mjs apps/mobile/test/ui.codex-text-color.test.mjs apps/mobile/test/platform-bootstrap.test.mjs apps/mobile/test/private-notifications.test.mjs
node --test --test-isolation=none apps/mobile/test/platform-account.test.mjs apps/mobile/test/update.*.test.mjs
node --test --test-isolation=none apps/mobile/test/platform-connection-recovery.test.mjs apps/mobile/test/platform-stage3a1.test.mjs
```

[旧安装探测](../../apps/mobile/src/agent/install-inspection.ts)只接受可还原的紧凑记录，拒绝重复字段。只有旧登录能证明来源时，[启动流程](../../apps/mobile/src/access/startup.ts)先用原设备公钥复核，再把来源与设备标识写入未激活的索引。初始化成功后才激活。登录自然过期前先登记退出，重启从原退役标记继续。用[故障注入](../../apps/mobile/test/access.test.mjs)检查标记写入、作用域删除、登录删除与标记清除后的中断。

[个人更新入口](../../apps/mobile/src/access/PersonalReleaseButton.tsx)在用户点击后向 Android 查询本机包名、版本和构建号。用户确认后仅打开固定页面，不能从二维码、目标或平台参数拼接地址。[界面测试](../../apps/mobile/test/access-release.test.mjs)使用模拟原生模块和浏览器。现场仍需核对跳转、同签名覆盖、拒绝降级及旧身份连续性。

[扫码入口](../../apps/mobile/src/personal/PersonalScreen.tsx)每次切页都使旧回调失效。配对和局域网换址分别核对当前页面、连接尝试和相机请求。离开前台后，已经返回的扫码结果和仍在等待的相机请求都不能用于下一次申请。运行 `node --test --test-isolation=none apps/mobile/test/personal-access.test.mjs apps/mobile/test/personal-bot-connect.test.mjs`，复核两次邀请间的旧确认、权限结果交错、过期与换址取消。[双路径回归](../../apps/mobile/test/personal-bot-connect.test.mjs)使用实际目标协议和临时双库。系统相机、前后台事件、原生传输与手机存储由夹具模拟。

从仓库根运行 `node --test --test-isolation=none apps/mobile/test/personal-workbench.test.mjs apps/mobile/test/personal-sensitive.test.mjs apps/mobile/test/personal-cache.test.mjs apps/mobile/test/personal-access.test.mjs`，复核回执与离线草稿。[工作台操作账本](../../apps/mobile/src/personal/operations.ts)在串行区内核对未决记录，写入并读回成功后才向界面公布操作号并允许投递。单份账本上限 1 MiB，新登记预留 4 KiB 供回执增长，容量不足拒绝新增，保留原记录。消息按会话限制，新建按绑定限制，审批与提问按原待办与交互标识核验。界面用原订阅和本次编辑区分草稿，不能按文字相同推断消息已送达。

工作台和独立 Bot 在各自的串行区调用[账本写入与确认](../../apps/mobile/src/personal/journal-write.ts)。原生写入或读回抛错时，在原连接内再读一次，核对完整序列化记录。若当次新登记尚未交给投递层且复核一致，保留操作号，写入并读回 `not_dispatched` 后返回，不发送业务请求。若正在保存投递后的回执，只在复核一致时采用该回执，不改写结果。读回内容不符、断连、改权或持续存储故障时中止，重启后不得据此推断未发送。

[个人待办面板](../../apps/mobile/src/personal/sensitive/SessionActions.tsx)在关闭、离开前台或卡片到期时立即使当前决定失效。[待办列表](../../apps/mobile/src/personal/sensitive/pending.ts)在交给界面前再次检查读取期间是否失效。[共享提问卡](../../apps/mobile/src/ui/codex/QuestionRequestCard.tsx)按可答状态和当次草稿核对提交，保留有效回答的首尾空白。运行 `node --test --test-isolation=none apps/mobile/test/approval-risk.test.mjs apps/mobile/test/personal-sensitive.test.mjs apps/mobile/test/personal-workbench.test.mjs apps/mobile/test/cet029-queue.test.mjs apps/mobile/test/p4b-pending-settlement.test.mjs` 验证个人与托管路径。测试使用真实卡片代码，模拟组件生命周期、系统事件、存储和宿主答复。

从仓库根运行 `node --test --test-isolation=none apps/mobile/test/personal-access.test.mjs apps/mobile/test/personal-workbench.test.mjs apps/mobile/test/personal-sensitive.test.mjs apps/mobile/test/personal-bot.test.mjs apps/mobile/test/personal-bot-view.test.mjs`。存储故障由测试替身注入。移除设备使用独立的撤权记录，不经过上述七类业务操作的登记流程。

[离线存储](../../apps/mobile/src/personal/cache.ts)按绑定分别维护本次读写资格。每次完整授权同步、隔离或关闭离线文字都会使旧编辑对象失效。重新开启时，即使会话和修订号与旧副本相同，也必须重新读取。离线文字与草稿共用单独的 1 MiB 上限，优先淘汰较早的消息，不淘汰草稿。每个会话只取最近至多 200 条、合计至多 256 KiB 的已记录消息文字。[界面测试](../../apps/mobile/test/personal-cache.test.mjs)控制前后台事件、时间和原生存储，覆盖授权到期、迟到读取、迟到确认和重复编辑。测试时长不能作为实际手机的首次文字可读时间。

[个人入口](../../apps/mobile/src/personal/PersonalScreen.tsx)只对局域网的 `ERR_PERSONAL_NETWORK` 安排自动重连。每次等待 1、3、8 秒中的对应间隔。离开前台或打开离线页会停止计时，恢复后从该间隔开头计时。成功加载授权内容后重置次数。更换目标、移除设备或扫码更新地址会取消旧重试。原生关闭完成前不能接续拨号。[个人套接字](../../apps/mobile/src/personal/socket.ts)在准备路径前后都检查自动重试是否仍在前台。系统 VPN 失败、路径失效、身份、协议和权限错误均不触发自动换路。

从仓库根运行 `node --test --test-isolation=none apps/mobile/test/personal-access.test.mjs apps/mobile/test/personal-bot-connect.test.mjs apps/mobile/test/personal-cache.test.mjs apps/mobile/test/personal-routes.test.mjs apps/mobile/test/personal-removal.test.mjs`。[重连测试](../../apps/mobile/test/personal-bot-connect.test.mjs)使用实际握手、临时双库及 App 业务代码，模拟系统事件、原生传输、服务答复和重试时钟。真实网络恢复到重新可交互的时间仍按现场记录统计。

N02 的[已有系统 VPN 设置](../../apps/mobile/src/personal/RouteSettings.tsx)只接受当前前台页面的一次操作。打开菜单、保存和在线切换时分别调用 `personal/routes/get`。[地址核验](../../apps/mobile/src/personal/routes.ts)检查原连接下的签名内容及修订，再读手机选择，避免使用验签前的旧值。保存后读回一致才显示已保存。若结果不明，重新打开页面核实。离线页无法先获取签名清单，仍在拨号前核对本地选择并在握手中核实原绑定。[页面测试](../../apps/mobile/test/personal-routes.test.mjs)模拟权限环境和本机存储。工作台和独立 Bot 的协议测试使用临时签名身份和模拟 VPN 网络，未验证真实路由或内嵌入网。

[提醒设置](../../apps/mobile/src/personal/AlertSettings.tsx)只接受当前前台页面及当前状态下的操作。[个人提醒](../../apps/mobile/src/personal/alerts.ts)按连接核对配置次序。取消或退役会结束本地等待。关闭沿用 `DEFAULT_LIMITS.reqTimeoutMs`，当前为 15 秒。只有收到原生 `off` 才确认关闭，超时不自动重试。系统服务可能仍在运行，手机权限弹窗也可能继续显示。

运行 `node --test --test-isolation=none apps/mobile/test/personal-alerts.test.mjs apps/mobile/test/personal-sensitive.test.mjs apps/mobile/test/personal-bot.test.mjs apps/mobile/test/personal-bot-connect.test.mjs`。覆盖旧按钮、权限与关闭回执迟到、发布故障、当前订阅和切换连接。测试替身模拟原生通知、权限与前后台，不计入锁屏、送达及耗电验收。

[移除确认](../../apps/mobile/src/personal/RemovalView.tsx)只接受当前前台页面的一次确认。离线页取消重试并等待原连接关闭，等待前后都核对连接尝试。[移除流程](../../apps/mobile/src/personal/removal.ts)按绑定使正在读取的旧标记和未完成的握手失效。连接时总要读取 `unbind`，与原生存储删除接口是否可用无关。隔离探针也读取独立的测试标记。双路径测试分别覆盖正常回执后立即断开、回执丢失后本机删除失败和再次清理。系统弹窗、前后台切换与手机存储使用测试替身。

从仓库根运行 `node --test --test-isolation=none apps/mobile/test/personal-bot*.test.mjs`。[独立 Bot 账本](../../apps/mobile/src/personal/bot/journal.ts)在同一 JS 进程内串行读取、核对冲突和登记。消息按话题限制，新建话题和选模各按当前绑定与授权范围限制。未决选模同时阻止发送。发现冲突后重新读取原记录。[话题页面](../../apps/mobile/src/personal/bot/PersonalBotView.tsx)每次打开话题都使用新的订阅标识。登记写入并读回后、投递前，把原操作号与当前这次编辑关联，正文只在页面内存中暂存。查明确未投递且没有另行编辑时才恢复原草稿。回归用原生控件、存储和节点答复的测试替身，不能证明多个进程之间互斥。

[独立 Bot 回合](../../apps/mobile/src/personal/bot/bot.ts)在保存开始回执和等待订阅答复时最多暂存 257 帧，可容纳节点完整的 256 帧回放和紧随其后的终帧。已有流与暂存文字合计上限为 1,048,576 个 UTF-16 码元，单帧仍按协商的字节上限验证。显示前核对原话题、回合、序号及终帧请求号。超量或序号有缺口时丢弃暂存内容，直接查询原回合并回读历史。正在核对其他操作时，实时缺口会触发一次延后的原号查询。切换话题时旧缓存失效。

[隔离构建工具](../../tools/android-env/personal-debug/README.md)区分测试资源包、真正的调试构建和正式签名验收。执行 `node tools/android-env/personal-debug/prepare.mjs --bundle`，在同一临时工程内依次生成带预设和空预设的资源，比较 Metro JS 与 Hermes 字节码并检查旧值残留。预构建、JVM 用例或单独导出 JS 均不等于安装成功。验收前核对 AAR、包名、同签名覆盖条件和版本来源。用[记录工具](../../tools/mobile-e2e/cet078/README.md)分开跟踪断外网、切换、手机密存、权限、锁屏和恢复。

Windows 的 `--link` 示例需将最后一个参数换成已在仓库临时目录独立构建的 AAR。它核对调试版链接后的清单、应用及库 DEX，再复用同一份 Gradle 缓存验证空预设、托管测试预设、再次清空的合并结果。该检查不生成 APK。调试模板允许开发用明文流量，正式包仍需单独核对网络安全配置。

Windows 上 Ninja 在编译器探测时停滞，可将 `--link` 换为 `--assemble-make`，用 NDK 内置 Make 调度 CMake，再交给 Gradle 打包。核对方式和工具链见[隔离构建说明](../../tools/android-env/personal-debug/README.md)。该调试包依赖 Metro，使用本轮一次性证书，不安装到持有正式身份的设备。

[备份规则插件](../../apps/mobile/plugins/withPrivateBackup.js)统一生成 `allowBackup=false` 和旧备份、云备份、设备迁移的排除规则。为避免身份和节点副本随换机恢复，九个数据域均排除，普通偏好也不随系统备份迁移。原地升级保留原存储路径。仍须检查正式包清单、同签名覆盖和设备厂商的实际迁移行为。

使用工作区的 TypeScript 解析器从账号模块提取退役记录的固定键名。预构建只把键名的 SHA-256 写入应用清单的 `dev.dshmobile.nativemod.RETIREMENT_INDEX`，不读取任何设备数据。每次改动都须重新预构建。[冷推送准入](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/InstallInspection.kt)从同一份快照检查该键是否存在并核对原登录。缺少清单项或有待处理的退役记录时，通知不放行。

[个人交付文件](../../apps/mobile/src/personal/sensitive/files.ts)限定单次保存，选目录和写入期间均计入当前连接的待处理数量。个人方式单独使用临时目录授权。通过 [Expo 句柄](../../apps/mobile/src/personal/sensitive/android-save.ts)打开私有空文件，先移除目录项，再逐片暂存。预览仍只在内存中处理。保存前核对全部窗口、总长度和源版本，保存后再次向原工作台核实。单次输出最多 256 KiB。覆盖[最大 64 MiB 合成文件和中断](../../apps/mobile/test/personal-sensitive.test.mjs)及[目录与句柄失败](../../apps/mobile/test/personal-android-save.test.mjs)。真机还需检查系统选择器返回、匿名句柄、低空间、云盘提供方、强杀和原托管目录权限是否保持。

## 知识库与私聊

[知识库页面](../../apps/mobile/src/screens/BotKnowledgeScreen.tsx)按账号、节点、Bot 和空间修订装配。[状态管理](../../apps/mobile/src/store/bot-knowledge.ts)负责能力判断、响应校验、清理过期引用和核对操作回执。[回复操作](../../apps/mobile/src/screens/KnowledgeChat.tsx)只允许明确归属主空间的消息进入预览，正文不会写入回执存储。回到前台重新核对 OAuth 和节点状态。

构建共享协议后，从根目录运行 `node --test apps/mobile/test/cet046-*.test.mjs` 复核界面交互和 WebSocket 状态，再运行 `pnpm typecheck:app`、`pnpm test:app` 与 `pnpm --filter @dsh-mobile/mobile export:android`。实际浏览器回跳、切后台、重连和真机验收范围见[现状表](../shared/feature-matrix.md)。

## 新版私聊开关

新版普通私聊使用 V3 交互，保留原有构建开关。新增可选能力和回退条件见[私聊委托扩展](../shared/protocol.md#私聊委托扩展)。[原回复锚点](../../apps/mobile/src/chat/bot-task-anchors.ts)与[计划投影](../../apps/mobile/src/chat/dispatch-plan.ts)按来源和回合定位，同组缺权限时禁止将剩余成员重新编号。[查询顺序](../../apps/mobile/src/chat/work-order.ts)只由实际显示的快照建立，点选草稿随来源失效。[成果引用](../../apps/mobile/src/chat/dispatch-outcome.ts)在提交前重新检查文件版本。Android 系统目录选择返回后重新取得前台授权，原生分享与应用内预览分别核验。

从仓库根目录编译共享包和运行时后，执行 `node --test apps/mobile/test/v3-*.test.mjs apps/mobile/test/work-official.test.mjs apps/mobile/test/cet029-viewers.test.mjs`。需要真实 React 渲染器的可选项使用与 App 相同版本的 React 和 `react-test-renderer`，由本机 `NODE_PATH` 提供。原生控件和现场检查另见[联合验证](../shared/feature-matrix.md#私聊与多机委托联合验证)。

[聊天投影](../../apps/mobile/src/chat/bot-reply-records.ts)按话题、空间、上下文、回合和请求聚合审批，按卡号保留最新修订，分开已知的不同电脑。卡片、流式记录和历史步骤共用一个入口。顶栏定位仍以真实卡号为准。

[电脑操作审批](usage.md#在私聊中处理连续审批)沿用[浏览器审批协商](../shared/protocol.md#浏览器审批与任务信任)。[连接层](../../apps/mobile/src/transport/bot-connection.ts)在原审批能力上同时核对 `bot/v1/review-routing` 和 `context.reviewRouting`。协商成功后，电脑设置回执必须含 `localReviewState`，新写入的智能偏好必须指定方式。仅回显能力时保持 CET-057 请求形状。修改电脑开关或命令策略时不带审核偏好。

[设置面板](../../apps/mobile/src/ui/codex/AutoReviewSettings.tsx)只在确认后提交智能偏好，旧记录不自动迁移。[审批状态](../../apps/mobile/src/store/bot-auto-review.ts)单独读取普通模型授权与当前选择，不回写聊天状态。修订冲突或授权变化时，只重读一次并提示重新选择。回执缺失或方式不符时保留待核实提示。切换账号、连接、话题、回合或对话模型后丢弃迟到结果。[审批详情](../../apps/mobile/src/ui/codex/PrivateApproval.tsx)只对普通模型展示标识，历史方式取自原卡，缺少审核信息时不推断审批人。

从仓库根运行 `node --test apps/mobile/test/cet057-*.test.mjs apps/mobile/test/cet075-*.test.mjs apps/mobile/test/bot-cache.test.mjs`，用本地连接和组件夹具检查 19 条完成加 1 条待办、历史回看、首次选择、授权变更、混合版本、旧缓存与断线恢复。Android 真机另验窄屏、大字、深色、TalkBack、长列表选模、取消及重连后的确认流程。

Expo 构建变量 `EXPO_PUBLIC_CETUS_PRIVATE_CHAT_V2`、`EXPO_PUBLIC_CETUS_REPLY_ACTIONS`、`EXPO_PUBLIC_CETUS_DISPATCH_CONFIG` 依次控制[新版私聊](usage.md#新版私聊)、[回复快捷操作](usage.md#回复下的快捷操作)和派发前配置。未设置或设为 `1` 时默认开启，设为 `0` 或其他无效值后重建会禁用对应功能及其下游。本机开关不能覆盖构建限制。关闭新版私聊可回到原屏。

[启动流程](../../apps/mobile/src/bootstrap.ts)在创建连接前从安全存储载入[本机偏好](../../apps/mobile/src/chat/private-chat-variant.ts)，读取异常时本次关闭三项。保存后重新启动 App，界面、通知和能力协商共同使用新值。功能仍需节点[账号配置](../bot/architecture.md#私聊记录与人工审批)和实际权限。验证开关关闭、新端对旧节点、只读记录及完整协商。离线时不得保留可操作详情。页内草稿由 [PrivateDraft](../../apps/mobile/src/chat/private-draft.ts) 管理，步骤用[按回合订阅](../../apps/mobile/src/store/private-steps.ts)，查证表与普通历史分开。以下命令从仓库根目录导出只启用前两项的 Android JS（POSIX shell）。

```bash
EXPO_PUBLIC_CETUS_DISPATCH_CONFIG=0 pnpm --filter @dsh-mobile/mobile export:android
```

测试时分别省略快捷操作变量、设为 `0` 和设为 `1`，另验只开快捷操作、对端仅回显能力、缺记录或缺审批的[兼容组合](../shared/compatibility.md#私聊快捷操作的升级与回退)。在有引用、附件和半段草稿时点按，核对原题记录和输入状态。切题返回、断线重连或重启后只查原请求，不能用缓存按钮重发。

[按钮状态](../../apps/mobile/src/store/reply-actions.ts)仅驻留当前连接，展示时从剩余有效时间扣除请求往返，并取租约、策略与动作到期时间的最早值。发出前先保存原题和点击请求号。出现「快捷操作未发送」时检查本机存储，出现「快捷操作待核实」时只刷新原记录。

在仓库根运行 `pnpm typecheck:app`、`node --test apps/mobile/test/private-*.test.mjs apps/mobile/test/bot-reply-*.test.mjs` 和 `EXPO_PUBLIC_CETUS_PRIVATE_CHAT_V2=1 pnpm --filter @dsh-mobile/mobile export:android`。组件夹具模拟视口、测量与原生输入。Android 还要以实机检查中文输入法、长按选区、键盘和底部手势、旋转、深色与大字、TalkBack 焦点、冷暖唤起、弱网恢复及帧耗时。原型与 JS 导出均不能替代此项。

重连时清除可见步骤，重新获权后读回当前回合。用工具调用号合并进度，推送序号和账本修订各自比较。对同题、同空间与上下文、同回合的同一调用，已批准的卡和操作均证实执行中时，运行状态优先于迟到的等待帧。仅收到批准不能推断已执行，其他仍需确认的卡继续提示等待。同一登录、设备登记、节点与 Bot 授权范围内，按话题和回合保留手动展开状态。失权清空。历史重查在当前回合忙碌时禁用。电脑预览和目标选择器继续接收阶段变化。

[交互回归](../../apps/mobile/test/private-step-review.test.mjs)默认运行重连、按钮及业务控件测试。额外的渲染计数要求 Node 能解析匹配的 React 与 `react-test-renderer`。原生点击还需在已有 Android 工程和 SDK 的环境从仓库根执行 `apps/mobile/android/gradlew -p apps/mobile/android --offline :dsh-mobile-native:testDebugUnitTest`，并核对[后台通知和冷启动](../shared/platform.md#独立审批事件)。

新版私聊默认提议[技术详情](../shared/protocol.md#按需技术详情)，需原连接接受私聊记录和详情能力。`EXPO_PUBLIC_CETUS_TOOL_TRACE` 与 `EXPO_PUBLIC_CETUS_WORK_LOOKUP` 分别控制详情和[工作查证](#原话题与跨话题跟进)。未设置或设为 `1` 时提议，设为 `0` 或无效值时关闭对应能力，修改后需重新构建并连接。[回复菜单](../../apps/mobile/src/ui/codex/PrivateReplyMenu.tsx)通过已验证的回复与回合关联定位，普通操作记录沿用已有步骤。技术详情仅在点按后单独读取。离开、切题、清空、断线、换号、授权改变和到期后不再展示，旧请求不能覆盖新视图。运行 `node --test apps/mobile/test/cet090-tool-trace.test.mjs` 核对菜单、临时数据、旧端和晚到响应。

## 原话题与跨话题跟进

临时视图中的文件跳转需要原题唯一匹配的派发文件、可用预览处理器和仍获权的主机。协调记录沿用原入口，打开时重验。点名另一种文件时不自动打开上份预览。普通待办快捷查询只读取协调列表，空结果仅适用于该列表。主模型不可用时可从任务中心进入跨话题跟进，选择获权原任务查看进度。

手机通过原话题观察和原卡读取恢复，不重发指令。旧列表收到清除帧后立即丢弃旧序，已单独核权的详情按自身请求处理。清除当前卡同时使预览、旧点击、部分帧超时回调失效。没有逐项坐标的混合卡整卡撤下。当前 Bot 的电脑授权收缩不撤销单独获权的其他 Bot 连接。见[恢复回环](../../apps/mobile/test/work-recovery.test.mjs)。

两版私聊共用[跨 Bot 签名回环](../../apps/mobile/test/work-cross-runtime.test.mjs)。独立扫码入口仅提示原工作台，不借用托管授权。GitLab 项目范围的读写和变更通知须通过[实际协商](../shared/protocol.md#工作查证只读契约)。前台仅接受当前请求的 `read:` 正文，历史索引、预览、缓存和迟到终帧保留重查提示。用[项目回执](../../apps/mobile/test/project-receipts.test.mjs)和[多来源测试](../../apps/mobile/test/service-loop.test.mjs)复核第二连接撤权、换题和回放。

[装配入口](../../apps/mobile/src/bootstrap.ts)默认为两版托管私聊提供[工作查证](../shared/protocol.md#工作查证只读契约)临时接收器。仅协商到服务读取时，本题普通纯文本可附提问时区，不发电脑快查、原入口或跨题请求。两版输入框都在旧快捷查询和普通发送前分流。点名其他 Bot 只查本地可见目录，选定后独立取租约，仅传结构化条件。普通同题快查收到 `needs_context` 时，[控制器](../../apps/mobile/src/store/bot-work.ts)核对草稿编辑代次，由原发送流程用新号交接原文一次。回执未知只查原号。

只在终帧提供下一页。结构化查询沿用原条件与时区，原文回合由节点恢复筛选条件。点击后立即废弃旧按钮，新号只送查证。后台跟进、清空或撤权改变快照时停止续页。重新提问会重查第一页。[原号和翻页回环](../../apps/mobile/test/work-official.test.mjs)覆盖非静默跟进、三页去重、旧游标失效与主动重查。[同题文件](../../apps/mobile/test/work-file-loop.test.mjs)另验真实沙箱字节、同名冲突和撤权。

[原入口](../shared/protocol.md#本人待办和原入口)可用时，手机按完整问句分开请求本人审批、提问或普通派发。点击临时项后再读原卡，计划项须重读并比对实际展示的顺序和逐项修订，工作台重核主机。文件操作只随原话发送已展示的视图引用。切换来源、话题或连接时丢弃迟到回包。参见[手机回环](../../apps/mobile/test/work-pending-loop.test.mjs)。

计划列表刷新结束时按最新打开或关闭状态处理焦点。仅在同一绑定、同一目标与修订且刷新成功时保留原计划项。单项暂缓入口只核对状态，不提供取消或整组暂停。参见[在途刷新回归](../../apps/mobile/test/work-original.test.mjs)和[卡片交互](../../apps/mobile/test/p4-coord-ui.test.mjs)。

[临时卡](../../apps/mobile/src/ui/codex/WorkView.tsx)在聊天列表外渲染，实际布局后登记任务和文件位置。首答与后续事件按连接、原题、请求、视图和顺序验收。约 2.5 秒提示，5 秒先显示已有事实。收到部分帧后连续 15 秒没有更新时保留仍有权的部分，清除帧、切题、断开和失权会收起内容并使预览失效。原记录和文件仍由原入口复核。运行 `node --test apps/mobile/test/work-*.test.mjs apps/mobile/test/cet080-work.test.mjs`，覆盖[私聊回环](../../apps/mobile/test/work-integration.test.mjs)和[传输回退](../../apps/mobile/test/cet080-work.test.mjs)。真机时延、滚动及输入法另验。

[派发状态](../../apps/mobile/src/store/private-dispatch.ts)供[卡片与朗读](../../apps/mobile/src/ui/codex/TaskReceipt.tsx)和[首页](../../apps/mobile/src/store/bot-home-tasks.ts)共用。优先判断离线、过期及未知。普通派发单轮 `succeeded` 仍在首页待核实范围内，不能用旧节点返回的完成文案或清单勾选数覆盖。[结果通知](../../apps/mobile/src/store/notification-center.ts)在展示来源时使用「任务有新结果」，隐私隐藏和待处理提醒另行判断。会话停止步骤只表示提交请求，执行时作用于指定会话的当前回合。

[历史回执](../../apps/mobile/src/store/dispatch-receipt-text.ts)按助手角色和 `drec:<尝试号>:<里程碑>` 识别成功、结轮、待本人处理、失败、中断和取消。重连、分页和旧离线缓存缺少元数据时也只显示该里程碑，不按相同正文替换普通助手或用户消息。可操作的文件只从当前任务声明获取。解析结果须与原派发、尝试、主机、会话和声明匹配。等待回包时若换题、重连、更新任务或撤权，原查看器和旧重试失效。失权时同时收起相关文件及待确认配置，保留未决确认日志。核对[控制器回归](../../apps/mobile/test/dispatch-config.test.mjs)、[旧缓存](../../apps/mobile/test/bot-cache.test.mjs)及[首页投影](../../apps/mobile/test/cet031-bot-tasks.test.mjs)。

[跨话题跟进](../../apps/mobile/src/store/bot-coord-topics.ts)限显式协商后的当前授权连接。以原目标和事件序号读取时间线，单独保留内存视图。切换连接、话题和权限时丢弃迟到结果。任务行打开只读面板，后台摘要不得调用手动创建、切题、订阅或消息恢复。明确的进度问句走只读 RPC，结果不写聊天缓存。运行 `node --test apps/mobile/test/p5-*.test.mjs` 核对签名回环和组件操作，真机另测输入法、滚动锚点、流式增长及 TalkBack。

本机清空成功或收到[同话题失效通知](../shared/protocol.md#原话题异步跟进)时立即更换跟进绑定，丢弃旧预览、决定和迟到读取。首次认领响应只证明决定已被接收，补读后以原事项和事件为准。多卡不能按标题、会话或返回顺序配对。用 `node --test apps/mobile/test/p4-*.test.mjs` 覆盖签名回环、实际卡片、断线和多端交错。

[跟进状态](../../apps/mobile/src/store/bot-coord.ts)按登录、登记、节点、Bot 和话题隔离，每个目标在内存保留最近 100 条事件。提醒点击先解析再连业务，话题匹配后重读。原生编译后另运行 `dev.dshmobile.nativemod.CetusPushPolicyTest` 的 JVM main，核对唯一订阅、代次、去重和静默渠道。设备验证另测权限拒绝、强停、锁屏和账号切换。

状态：当前维护。适用 `apps/mobile`。源码分层见[模块说明](../../apps/mobile/README.md)，版本规则见[独立发布](../releases.md)。

绑定时按原意图保存请求、命令、会话和决定的指纹。新建任务的发送结果既可能属于绑定，也可能属于随后首条消息。无拒绝证明的 `unknown` 先保留请求指纹。待授权详情到达后，按绑定会话、有序的命令记录和请求身份区分绑定与首条消息。`revision` 是绑定版本，同一次绑定下的消息可以同版本。查证当前消息时同时匹配 `commandId` 和 `requestId`。节点仅投影最近 200 条命令，受保护的新建任务缺少原绑定或首条消息记录时保持待核实。消息回执丢失时保留已确认的绑定，只查证原消息。首次回复与后续视图冲突时冻结原文。手机漏收拒绝后，只有当前连接的原任务可取得本地查证资格，执行权限保持关闭。验证时先经过实际界面门禁，再核对原文列表和投递次数。

手机锁表上限为 8192 个键值对，派发前预留新记录空间。同一运行时串行比较旧值和写入，失败时保锁。旧端最多支持 4096 对，降级前必须停写并核对格式和数量。此机制不提供跨进程原子写。复核按[受管任务协议](../shared/protocol.md#受管任务协议)读取匹配的原命令，将结论和指纹存入本地锁表。

[派发面板](../../apps/mobile/src/ui/codex/BotTaskDispatchPanel.tsx)通过 [store](../../apps/mobile/src/store/bot-task-dispatch.ts)分开处理目标发现、原文修订、授权和发送。检查本人私聊主话题、连接上下文和[协商能力](../shared/protocol.md#受管任务协议)，切换后丢弃过期响应。已有任务走[节点暂存](../../apps/mobile/src/store/bot-task-queue.ts)，重连不触发提交。回环验证见[联合用例](../../tools/bridge-probe/m1-task-e2e.test.mjs)，另需签名 APK 和真机验证。

## 本人私聊连接引导

仅对本人可管理的实时私聊请求，在客户端按现有连接视图显示「去连接」「为此 Bot 启用」或通用设置入口。点击进入设置，授权和启用另行操作。旧节点保留原管理入口。群聊、引用、知识问答、受限空间和历史重放不生成个人引导，不向模型写入卡片或重发原请求。规则覆盖常见中文表达，无法可靠判断时不触发。DSH 专属操作核对发言 Bot 和具体主机。受限空间无匹配版本或可信主机视图时隐藏入口，不自动探测。更新后复跑 `pnpm typecheck:app`、`pnpm test:app`，在独立副本执行 `pnpm --filter @dsh-mobile/mobile export:android`。

## 工作台会话协作

工作台的[时间线页面](../../apps/mobile/src/ui/codex/TimelineModal.tsx)与[会话活动页面](../../apps/mobile/src/ui/codex/SessionActivityScreen.tsx)使用[业务状态](../../apps/mobile/src/store/platform-business.ts)和[协作协议](../shared/protocol.md#工作台会话协作)。`showSessionGoal` 控制时间线或原计划的顶部入口，Agent Team 读取当前主会话的宿主设置，新建会话草稿（`new-session-draft.ts`）另支持在首发前保存三态 Team 预设（`teamEnabled?: boolean`）并按「创建 → 应用并回读 → 发送」顺序执行。`PlatformBusinessRpcError` 保留 `details`，`loadCapabilities` 保存 `host.dshVersion` 供核查。回归时覆盖跨电脑与会话切换、连接代次变化、旧读取晚于更新返回、仅有读取能力、错误分类与回读一致、新建会话首发前 Team 预设应用与失败不重发、以及回执丢失。验证报告层级、变长周期、空档、缩放和未加载的子报告。子代理要分别测试空闲与运行中直发、单次只读、结果未知和返回主会话。真机与宿主验收状态见[现状表](../shared/feature-matrix.md)。

## 环境与入口

推荐 Node.js 24、pnpm 11.7.0。App 使用 Expo 58、React Native 0.88、React 19 和 Zustand 5，Kotlin 通过 Expo Modules 接入。运行原生能力需要 development build 或正式 APK。

以下命令在仓库根目录执行。

```powershell
pnpm install --frozen-lockfile
pnpm typecheck:app
pnpm test:app
pnpm build:app
```

`build:app` 先生成离线查看器、构建共享 protocol，再用 Windows PowerShell 脚本生成 Release APK，需要 JDK、Android SDK 和发布签名。`pnpm --filter @dsh-mobile/mobile export:android` 验证 JS 导出。根 `pnpm typecheck` 覆盖后端包和工具，App 使用独立入口。

## Android 开发与构建

[Android 环境工具](../../tools/android-env/README.md)管理 SDK/JDK、模拟器、Metro 与 Gradle。原生模块、Expo plugin、`app.json` 或版本变更后重新 prebuild，构建脚本会执行这一步。纯 TS/TSX 改动可通过 Metro 查看，Release APK 内嵌构建时的 JS。

应用内[矢量图标](../../apps/mobile/src/ui/codex/icons.tsx)使用 Expo 58 对应的 `react-native-svg`。首次切换到这套图标应先按锁文件安装并重建 Android 原生包。Android 桌面主题图层和普通通知共用[鲸形矢量](../../apps/mobile/modules/dsh-mobile-native/android/src/main/res/drawable/ic_cetus_notification.xml)。在仓库根运行 `node tools/brand-assets/build-icons.mjs --monochrome` 可单独生成[单色位图](../../apps/mobile/assets/android-icon-monochrome.png)。修改后重新预构建，检查标准和圆形两种桌面入口。原生更新测试还需要本地构建生成的模块资源索引和 Tailnet 类文件。

```powershell
pwsh -File tools/android-env/setup-android-sdk.ps1
pnpm --filter @dsh-mobile/mobile build:preview
pwsh -File tools/android-env/dev-ui.ps1
pwsh -File tools/android-env/build-android.ps1
pwsh -File tools/android-env/build-android.ps1 -Release
```

[横屏 Expo 插件](../../apps/mobile/plugins/withLandscapeFullscreen.js)在 prebuild 时接入 [Android 系统栏控制](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusSystemBars.kt)。普通手机全窗口横屏时，控制器隐藏 Activity 和 React Native 弹窗的顶部状态栏，并允许画布延伸至显示切口边缘。系统通过[安全区钩子](../../apps/mobile/src/ui/hooks/useScreenInsets.ts)提供导航栏与切口边距，并单独给出切口所在的垂直范围。工作台会话横屏只保留导航栏边距，不把显示切口加到顶栏或消息列上。横屏状态栏和切口范围变化需要重建包含该插件的 APK。

直接调用原生构建脚本或启动 Metro 前，先重建修改过的查看器资源。调试 APK 使用 `-Install` 显式安装。产物通常位于 `apps/mobile/android/app/build/outputs/apk/{debug,release}/`。构建脚本将 Git 短提交号和 UTC 构建时间注入 `EXPO_PUBLIC_CETUS_BUILD`，在“关于”和本地诊断预览中可核对。Android 更新仍按 `versionCode` 判定。

Windows 的 `-Release` 或 `assembleRelease` 与 macOS 使用[同一套托管配置检查](../../tools/android-env/check-platform-bundle.mjs)。构建前提供 `EXPO_PUBLIC_PLATFORM_ORIGIN` 和 `EXPO_PUBLIC_PLATFORM_ID`，也可用 `CETUS_PLATFORM_ENV_FILE` 指向每行一个 `名称=值` 的文件。构建后从 APK 读取 `assets/index.android.bundle` 确认两项值已嵌入，Windows 需要 `tar.exe`，macOS 需要 `unzip`。此检查不验证签名或平台是否在线。

### macOS 与外置磁盘工具链

Windows 之外可用 [`build-android.sh`](../../tools/android-env/build-android.sh) 在 macOS 构建 Release APK。JDK、Android SDK、NDK、Go 与 Gradle 缓存都放在仓库外的一个目录，可整体置于外置 APFS 磁盘（默认 `CETUS_TOOLCHAIN=/Volumes/EXT-1TB/android-toolchain`，目录布局与一次性安装命令见[构建环境说明](../../tools/android-env/README.md#macos-and-external-toolchains)）。本机实际的工具链路径、版本和 `env.sh` 入口见[本机 macOS 工具链](../shared/local-toolchain.md)。

```sh
EXPO_PUBLIC_PLATFORM_ORIGIN=https://<公网 Gateway origin> \
EXPO_PUBLIC_PLATFORM_ID=<Gateway keyset issuer> \
CETUS_GRADLE_MIRROR=https://mirrors.cloud.tencent.com/gradle \
  tools/android-env/build-android.sh
```

macOS 默认还会读取 `$CETUS_TOOLCHAIN/platform.env`。`platformId` 是 Gateway 首次启动生成的 keyset issuer，可从部署机 `platform_meta.issuer` 或同 origin 的 `GET /api/v1/trust/keys` 读取。

脚本构建固定的 tailnet AAR、执行 `expo prebuild`、用 `apps/mobile/keystore.properties` 签名 `assembleRelease`，核对证书与 `versionCode` 后把 APK 和 SHA-256 写入 `$CETUS_TOOLCHAIN/out/`。签名密钥不入库：Android 只允许同一密钥覆盖升级，更换密钥必须先卸载（会清除 Keystore 包裹的设备身份并要求重新接入）。未配置密钥、缺少 SDK 组件或 `DSH_REQUIRE_RELEASE_SIGNING=1` 未满足时脚本直接失败。APK 构建通过不包含真机安装、相机或键盘验收。

## 平台登录、手机接入与托管连接

带平台预设时，构建参数 `EXPO_PUBLIC_PLATFORM_ORIGIN` 和 `EXPO_PUBLIC_PLATFORM_ID` 分别指定公网 HTTPS origin 和 Gateway 平台标识。显式空预设允许主动设置平台。已有安装优先恢复经核实的原来源。配置损坏或安全存储不可用时显示初始化错误。平台 HTTPS 走 Android 系统网络，执行系统 CA 与主机名校验并拒绝重定向。业务使用绑定中的地址与 SPKI 经内嵌 Tailnet 连接精确的 `/mobile/v3`。

[启动装配](../../apps/mobile/src/bootstrap.ts)区分安装包缺参数、平台地址非法和平台服务初始化失败。前两种需核对安装包，后一种先检查设备安全存储并重试。[托管连接](../../apps/mobile/src/store/platform-business/host-connector.ts)负责校时、握手与 503 退避，[账号客户端](../../apps/mobile/src/agent/platform-account.ts)负责合并请求及旧网关回退。仅在尚未发送握手且主体、代次和期限均有效时复用租约。连接池仍按电脑和登记隔离。

连接器详情页与列表共用 [BotStore](../../apps/mobile/src/store/bot-store.ts) 的会话、有效期和能力判断。RPC 发出和响应时均复核原连接，具体服务另查节点标记。任务文件在[聊天页](../../apps/mobile/src/screens/BotChatScreen.tsx)预览、重试和选择保存目录后继续校验原任务。撤权或切换任务使未完成的操作失效，已导出到用户目录的副本独立保留。

[App 入口](../../apps/mobile/App.tsx)负责启动的加载、就绪和失败状态。必需依赖初始化失败时，启动页会让出界面并提供重试。手机接入后，[可选 APK 更新初始化](../../apps/mobile/src/store/store.ts)在后台读取本机下载信息，监听或恢复异常不阻塞首页。App 回到前台时会重试缺失的监听，并重新读取下载状态。

[App 入口](../../apps/mobile/App.tsx)订阅平台会话，在回到前台及到期时复核登录绝对期限。[准入策略](../../apps/mobile/src/agent/platform-admission-policy.ts)与[手机接入](../../apps/mobile/src/ui/PlatformAdmission.tsx)将门控拆为两层。手机登记获批（`approved`）后挂载首页并结束 `BootSplash`。[工作台可用状态](../../apps/mobile/src/store/workbench-availability.ts)汇总可尝试连接的电脑、当前登录的工作台缓存及有效工作台 scope，由首页、Bot 详情和 [bootstrap](../../apps/mobile/src/bootstrap.ts) 共同订阅。没有可用工作台时，[overlay 状态机](../../apps/mobile/src/agent/platform-overlay.ts)仅核对手机登记。电脑管理仍读取完整目录，方便检查不可连接的电脑。确认登记丢失时卸载业务页面并退役缓存。

- **独立 Bot 公网通道与状态层（`/bot/v1`）**：Android 原生新增 [PublicWssPolicy.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PublicWssPolicy.kt)（纯 JVM 策略，覆盖公网 DNS `/bot/v1` URL 校验、禁重定向/受限头与 256 KiB 帧上限）与 [PublicWssTransport.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PublicWssTransport.kt)（复用 `createPlatformHttpsClient()` 系统 CA + SNI，共享 `PlatformGenerationGate` 代次围栏，绝不走 Tailscale SOCKS 且不向 `DeviceControlRuntime` 注册远端 socket），经 [NativePlatformHandlers.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/NativePlatformHandlers.kt) 与 [原生桥接](../../apps/mobile/src/native/index.ts)暴露给 JS（单测使用 [public-wss-node.ts](../../apps/mobile/src/transport/public-wss-node.ts)）；原生推送 [CetusPushPolicy.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusPushPolicy.kt) / `CetusPushStore.kt` / `CetusPushNotifications.kt` 扩展识别 `bpe_`/`bpd_`/`bps_` 载荷且与 DSH 前缀严格隔离。JS 侧由 [bot-connection.ts](../../apps/mobile/src/transport/bot-connection.ts) 实现 4 步双向 Ed25519 握手与心跳，[bot-cache.ts](../../apps/mobile/src/store/bot-cache.ts) 落实 11 元组 Keystore 隔离加密文本缓存，纯 TS [bot-store.ts](../../apps/mobile/src/store/bot-store.ts) 管理目录降级、流式投影、`afterSeq` 断线续传、`unknown` 回合防重放、确认卡片、白名单模型、定时任务 CRUD、分片附件上传与 SHA-256 校验交付物读取；UI 通过 [BotHomeSection.tsx](../../apps/mobile/src/ui/codex/BotHomeSection.tsx) 融入[首页](../../apps/mobile/src/screens/PlatformHomeScreen.tsx)，会话页 [BotChatScreen.tsx](../../apps/mobile/src/screens/BotChatScreen.tsx) 完全独立于 `PlatformChatScreen.tsx`，仅从 `src/ui/codex/` 复用原子组件。

- **受管技能**在[我的 Skills](../../apps/mobile/src/screens/BotSkillsScreen.tsx)与显式指定 Bot 的[连接应用](../../apps/mobile/src/screens/AppConnectionsScreen.tsx)复用[同一组件](../../apps/mobile/src/screens/BotManagedSkills.tsx)和 [BotStore](../../apps/mobile/src/store/bot-store.ts) 的连接内状态。通过已登记手机签名建立的个人 Bot 通道读取[受管摘要与开关](../../packages/mobile-protocol/src/bot-managed-skills.ts)。同时检查就绪状态、原 Skills 能力、新能力和握手空间，防止旧节点回显未知能力。按当前行的稳定 ID、空间与开关修订提交，成功、冲突或结果未知后重新读取列表。断线清除摘要，迟到响应按连接、登记、登录和平台代次丢弃。受管项不写入旧 `disabledSkillIds` 或离线缓存。参见[回环测试](../../apps/mobile/test/bot-phase1-store.test.mjs)和[界面测试](../../apps/mobile/test/ui.app-connections.test.mjs)。
- **平台技能**位于同一组件下方，读取 Gateway [Skill 资源接口](../shared/protocol.md#skill-资源契约)的 App 通道。[平台账号客户端](../../apps/mobile/src/agent/platform-account.ts)的 `skillResource()` 以 `app-register` 证明发出请求，挑战和业务请求都带 `x-cetus-resources: resources/v1`，并用[响应校验](../../apps/mobile/src/agent/skill-resources.ts)检查结果，列表与写入结果直接复用 protocol 的 `isSkillListResponse`、`isSkillWriteResult`。传输层暴露响应头时要求回显。Android 原生传输目前不返回响应头，真机上只凭 404/405/501、挑战 `400 request/invalid` 和严格校验判断旧 Gateway。JS 侧已做好准备：[原生适配](../../apps/mobile/src/native/index.ts)在原生结果带 `headers` 时，只按 `PLATFORM_EXPOSED_RESPONSE_HEADERS`（当前为 `x-cetus-resources`）保留小写名称和短字符串值，格式不对时视为已暴露但为空，回显检查因此失败关闭；不带该字段时行为不变。原生侧方案（未实施，需另行确认后改 Kotlin 并构建 APK）：`PlatformApiTransport.kt` 在读取正文前，按同一允许表取响应头，放入返回 Map 的 `headers`，其余响应头不出原生层；补 JVM 单测，覆盖大小写、重复头和缺失三种情况，再用真机分别对接新、旧 Gateway 核对 `skillResource()` 的支持判断。[状态层](../../apps/mobile/src/store/skill-resources.ts)由 BotStore 随登录和登记重置，同一时间只有一个请求。卸载、恢复、版本切换和上游跟踪先预览，再用新的 operationId、原 `expectedRevision` 和 `confirmationId` 提交。过期确认不发送，403 清空列表后重读，409 要求重新预览。结果未知时只保留原 method 与 operationId 供 `status` 核对。账号、登录、登记、Gateway origin、客户端代次或页面上下文变化后丢弃迟到结果。可见操作由[视图投影](../../apps/mobile/src/store/skill-resources-view.ts)按角色和本账号目标计算，不提供管理员下架。参见[状态测试](../../apps/mobile/test/skill-resources.store.test.mjs)。
- **Bot 会话缓存**在初始化阶段随当前登录读回。`BotStore.syncSession()` 将该登录直接交给 `BotCache`，保留同一登录的记录，并在登录变更时清理旧记录。进入会话时先投影本机文字历史，授权并连接 `/bot/v1` 后读取最新一页。手机登记或 Bot 授权代次变更时，页面丢弃旧预览。
- **Bot 聊天布局**在旧版私聊与群聊使用共用的[气泡组件](../../apps/mobile/src/ui/codex/ChatBubbles.tsx)处理。历史和流式 Markdown 都在确定的消息列宽下测量，避免嵌套列表等块在按内容收窄的容器中出现宽高不一致。时间线略过空正文且没有附属内容的 Bot 记录。有来源、记忆、交付物或调度回执时仍显示对应卡片。显示过滤在分页和消息合并之后执行。
- **私聊回复**的构建限制、本机开关、增量投影和对照步骤见[私聊回复与阅读定位](#私聊回复与阅读定位)。
- **私聊目标选择**由 [BotStore](../../apps/mobile/src/store/bot-store.ts) 在前台收到同轮工具进度后按本人消息读取。候选仅在内存中展示，断线、切话题、切身份、退后台、撤权或过期时清理。空间内不为候选探测账号的全部电脑，缺少空间主机依据时隐藏。核对[候选面板](../../apps/mobile/src/ui/codex/BotRouteChoicePanel.tsx)与原确认卡的联动可运行 `node --test apps/mobile/test/p3-*.test.mjs`。真机需另验小屏、大字号、读屏、切后台及弱网改选。见[选目标协议](../shared/protocol.md#私聊目标选择)。
- **P6 独立事项计划**由 [bot-connection.ts](../../apps/mobile/src/transport/bot-connection.ts) 声明可选 `bot/v1/coord-plan`，连接层同时核对 `context.coordPlan` 和 `coordView` 后才允许 `bot/coord/plan`、`bot/coord/cancel`。 [bot-coord.ts](../../apps/mobile/src/store/bot-coord.ts) 只保留当前连接内的计划读取和逐项取消调用，不写入聊天缓存，不切换草稿、附件或订阅。旧节点、撤权、目标变化、离线和未知结果均降级到 P5 只读跟进。专项回归为 `node --test packages/mobile-protocol/test/p6-plan.test.mjs packages/bot-runtime/test/p6-plan.test.mjs`。
- **首页与分组**　按[入口清单](ui-regression.md)分别测试双模式与单模式。已访问的两边保留列表，隐藏时关闭交互、无障碍后代和相应的前台读取。长按直达 Bot 设置时通知中心按非会话页面处理，真正打开聊天后才清读。[本机偏好](../../apps/mobile/src/store/bot-home-prefs.ts)按平台和账号串行保存，置顶与常用分开，群聊不能加入常用。每只 Bot 最多属于一个[分组](../../apps/mobile/src/store/bot-folders.ts)。撤销或删除时移除该项，分组名保留。

- **Bot 聊天能力**由节点在握手报告。会话页按可读 MIME 控制附件入口，按有效模型清单判断图片可用性。切换到图片模型发送只传单次 `modelOverride`。公开搜索和网页读取状态位于 Bot 设置，搜索失败详情通过现有工具进度帧显示。聊天状态层按原 `requestId` 查询回合结果。待核对 ID 和时间沿用加密缓存的完整隔离键。最新历史游标、状态查询和回复来源分别检查握手标记。附件上传沿用分片协议，聊天输入区逐个保留成功或失败状态。[协议](../bot/architecture.md#64-botv1-聊天能力协商)

- **个人 Bot 创建与设置**　[创建页](../../apps/mobile/src/screens/CreatePersonalBotScreen.tsx)沿用 [PlatformAccountClient](../../apps/mobile/src/agent/platform-account.ts) 的 `listPersonalBots` 与 `mutatePersonalBot`，设备证明绑定 `registrationId`。创建请求只传名称、头像和原操作标识，装饰留在本机。结果未知时从安全存储恢复同一 `operationId` 续查。名称、头像和删除仍按平台修订校验。
- **可选性格提示**　[BotStore](../../apps/mobile/src/store/bot-store.ts)只在内存中保留待保存正文，不写入创建记录、聊天或诊断。空白跳过。已受理时锁定原节点和 Bot，等目录就绪，在同一账号、登记、授权和前台路由下核对 `bot/v1/personal-settings`。先读 `bot/personal/settings/get`，内容一致直接完成，否则只按最新 `expectedRevision` 写 `instructions` 并核对回执。旧节点按能力限长。冲突、超时或断网后手动重试原目标，不自动写入，不提交人格或记忆默认值。明确失权、换号和登记失效时清理，旧结果不得回写。[设置页](../../apps/mobile/src/screens/PersonalBotSettings.tsx)仍可编辑说明。

[业务 store](../../apps/mobile/src/store/platform-business.ts)校验独立 binding，完成 `/mobile/v3` 握手与持久 scope 接线后才发布连接。同一 boot 内可复用有效的已验证时间锚，失效时重新同步签名时间。回到前台时检查已有连接是否仍获授权，距离上次有效响应达到 5 秒时探活，沿用两次心跳未响应才关闭的策略。电脑列表刷新与已知电脑的重连并行，重拨仍需当前手机登记和握手授权。账号页诊断区提供可信时间、绑定、租约、WSS、业务握手和前台探活的耗时。接口及错误见[共享协议](../shared/protocol.md)。

### 工作台历史与检索回归

按[宿主版本](../shared/compatibility.md#工作台宿主版本与升级)核对 `host/info`。在[业务状态](../../apps/mobile/src/store/platform-business.ts)中，先还原复用的记录，再校验订阅截点。空快照仅在 `records: []`、`hasMore: false` 时可用 `cursor: -1`。连续事件从 `0` 开始。检查[聊天状态](../../apps/mobile/src/chat/reducer.ts)、[只读历史和缓存](../../apps/mobile/src/chat/transcript.ts)保留空截点，[队列投影](../../apps/mobile/src/ui/codex/session-metrics.ts)的旧 `asOfSeq: -1` 不得覆盖首条事件。还要覆盖非负截点且首屏全部被裁剪的情形，翻页仍用最早事件的排他上界。

列表按 `session/list` 和 `workspace/list` 协调。顶栏[搜索](../../apps/mobile/src/ui/codex/PlatformBusinessPanel.tsx)单独协商 `session/search`，按[检索与续查规则](../shared/protocol.md#会话搜索与续查)原样传递游标。验证归档条件、换机或断线、分页失效、撤权后旧响应晚到和宿主检索失败。失败时不合并本页，不将错误当成零匹配。可从仓库根目录运行以下回归。

```powershell
node --test apps/mobile/test/platform-business*.test.mjs apps/mobile/test/platform-session-windows.test.mjs apps/mobile/test/platform-recent.test.mjs apps/mobile/test/chat.metrics.test.mjs apps/mobile/test/chat.queue-live.test.mjs apps/mobile/test/chat.transcript.test.mjs
node --test tools/bridge-probe/phase-c-fixed-owner-integration.test.mjs
```

第二条使用固定所有者本地回环夹具。实际宿主与 Android 真机还需分别验证首次发送、重新同步、上翻历史、共享授权变更和入口显隐，见[界面回归](ui-regression.md)及[现状表](../shared/feature-matrix.md)。

### 会话切换和路径探测

同一工作台连接的[最近会话](../../apps/mobile/src/store/platform-business/session-windows.ts)最多保留 3 份首屏记录及连续旧页，每份记录的 JSON 合计上限为 512 × 1024 个 UTF-16 代码单元。离开时保留最多 300 条、总长不超过 256 × 1024 个代码单元的用户和助手文字。切回时仅将文字交给 `previewChat`，真实 `history` 仍为空。列表的后台刷新和上一会话的订阅不会阻塞点按。迟到订阅只释放自己的 `subId`。收到新快照后，只有命中[首屏记录复用](../shared/protocol.md#572-首屏记录复用)且分页边界吻合才拼接已读旧页。重拨后重新获取完整首屏。

[阅读位置与草稿](../../apps/mobile/src/store/platform-recent.ts)按当前绑定和会话保留最近 5 份内存状态。原消息仍在时使用滚动偏移，新消息到达后尽量定位到原先可见的消息。断网编辑只修改正文，恢复时会和已保存的草稿对照。新旧正文冲突时保留已保存内容，另提供复制离线文字的入口。测试见[切换与迟到响应](../../apps/mobile/test/platform-session-windows.test.mjs)。

工作台未开启后台保活时，离开前台且连接空闲至少 5 秒会尝试发一次心跳，随后停止计时。回到前台或恢复联网时优先复用连接，恢复探测连续两次各等待最多 5 秒。正常心跳及 Bridge 的空闲上限保持不变。Bot 前台可恢复的网络失败按 1、3、8、15、30 秒有限重试。恢复需重新验证登录、登记、目标和授权，失效不重试，未确认写入不重放。

[Bot 选路](../../apps/mobile/src/transport/bot-route.ts)与[实际路径测量](../../apps/mobile/src/agent/platform-overlay.ts)独立。后者只接收当前连接的探测函数。原生层从已通过校验的活跃 socket 解析目标，Go 侧核对实际连接、对端身份，并用 Tailscale `PingDisco` 触发路径发现。每次最多等 3 秒，每个对端至少间隔 5 秒。初连及切网时异步执行，当前台或授权条件不再满足时丢弃迟到结果。修改 Go 接口后先运行 `pwsh -File tools/android-env/build-tailnet.ps1`，再编译原生模块。

### 电脑授权恢复

[默认网络观察器](../../apps/mobile/src/native/default-network.ts)复用 Android 默认网络回调。无载荷事件仅提示重新读取可用和阻止标志，不传网络标识。已知默认网络丢失或本应用被阻止时，暂停前台工作台、概览和后台的新拨号，不因此断开已建立的连接。恢复后前台仅提前唤醒普通网络失败的重试。授权拒绝、限流、503 和证书错误保留原处理结果。旧版原生模块或网络状态未知时沿用原重试路径。网络回调不会重发任何消息。

[原生 WSS](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PinnedTransport.kt)只在固定指纹的升级请求收到 HTTP 503 时读取单值 `Retry-After`（1 至 3 位十进制秒，限制在 1～300 秒）与 `X-Cetus-Error: authority/refreshing`。JS 只接收时间和布尔标记。旧端缺少提示或格式错误时默认 5 秒。前后台、手动重试和概览查询共享同一电脑当前主体的冷却期。普通网络失败沿用退避，指纹不符、404 和明确拒绝访问会停止自动重试。账号页诊断只记录阶段、耗时、错误码、重试提示、503 次数及未发送租约的复用情况。

仅当原生明确报告 503 且 WSS 尚未打开，[连接层](../../apps/mobile/src/transport/platform-business.ts)才能证明未发送 `platform/offer`。已验证的绑定和租约只在内存中复用，限同一主体和代次，自首次拨号开始最多 30 秒，不延长租约或绑定原期限。每次重试检查登录、手机登记代次、设备、电脑、可信时间和租约，重新生成连接随机数并在发送前验证签名。已经打开的连接、结果未知、撤权、账号或登记变更均不能复用。重连只恢复接入与历史读取，离线输入需手动加入待发再确认发送。回归见[连接恢复](../../apps/mobile/test/platform-connection-recovery.test.mjs)和[后台服务](../../apps/mobile/test/platform-background.test.mjs)，原生验证使用下文的 Tailnet TLS 用例。

- [首页](../../apps/mobile/src/screens/PlatformHomeScreen.tsx)承载电脑切换与[会话列表](../../apps/mobile/src/ui/codex/PlatformBusinessPanel.tsx)。[导航器](../../apps/mobile/src/screens/AppNavigator.tsx)根据业务选中的会话显示独立[会话窗口](../../apps/mobile/src/screens/PlatformChatScreen.tsx)。连接、会话和本地投影按登录及 scope 隔离。`assistantStream: true` 的快照及实时帧进入[聊天 reducer](../../apps/mobile/src/chat/index.ts)，订阅异常结束时按当前会话重新同步，缺少跟进能力时从已保存历史渲染消息和工具活动。
- [会话缓存](../../apps/mobile/src/store/platform-recent.ts)使用 Android Keystore 加密存储，归属当前平台、登录和设备，每台电脑的记录还校验手机登记代次及业务绑定。来源包括已认证的会话和工作区列表、最新历史窗口及已确认的订阅消息。目录、会话和全局容量均有限制。工作区选择随电脑记录保存，首页在初次同步完成时仅恢复仍在有效目录中的选择。重新取得授权列表后更新目录并清除不可见记录。[离线会话页](../../apps/mobile/src/screens/PlatformCachedChatScreen.tsx)读取本机文字缓存，实时业务 store 恢复授权并读取同一会话后，导航在当前位置切换到实时会话。
- [新建会话页](../../apps/mobile/src/screens/NewSessionScreen.tsx)独立于连接和会话列表组件。其草稿按登录、电脑绑定及工作区保存，断线期间保留正文、配置和已选择的本机附件。页内提供「工作区」选择行：从「全部工作区」进入时先要求选择具体工作区，未选择前不能创建，避免静默落未分组；切换工作区时把当前正文、模型和技能带入目标工作区的草稿。使用 `session/create` 回执中的 ID 操作空白会话。提交首条消息前复核技能冲突，读回模型设置并上传附件。已知会话 ID 用于继续失败的步骤。共享实例在结果未知时按原 ID 查询，始终由当前授权决定是否继续。收到 `accepted: true` 后刷新列表并尝试打开会话。已有会话的草稿先登记最新编辑，再异步写入本机。[草稿存储](../../apps/mobile/src/chat/new-session-draft.ts) · [首发流程](../../apps/mobile/src/store/platform-business.ts)
- [新建页布局测试](../../apps/mobile/test/new-session-layout.test.mjs)覆盖键盘可用区、独立滚动正文、固定底栏和单行附件。[首发串联测试](../../apps/mobile/test/platform-new-session-team-integration.test.mjs)使用实际 App store、Bridge 和模拟的 RC1 宿主。显式开关 Team 时先读，按需写入并回读成功后才上传附件和发消息。仅该步骤失败时提供只读核对，改回默认也不自动补发。
- 有权限的共享会话所有者按账号 ID 和 ACL 修订更新共享，接收者的共享配置是只读。创建、分叉及授权写入使用原 `operationId`。结果未知时刷新核对。单会话撤销退役对应待处理项、通知、预览和订阅。重新授权后经新的认证连接重读。共享生产准入边界见[Bridge 开发](../bridge/development.md#平台控制消费端)。
- [首页查询](../../apps/mobile/src/ui/hooks/useHomeTasks.ts)在托管首页首次可见、恢复前台、收到来源变化或手动刷新时按需读取。电脑概览最多并发读取两台，每台限时 15 秒，临时结果 90 秒清理。优先 `session/list/page`，缺能力才走 `session/list`。当前连接的待办、结算和最近回合与[轻量进度](../../apps/mobile/src/store/host-home-tasks.ts)按身份和修订核对。无协商不读时间线，打开详情才读目标树。
- [共享会话撤权](../../apps/mobile/test/cet031-home-reads.test.mjs)按电脑和会话 ID 同步清除首页、抽屉和电脑概览中的对应项，并取消详情读取。仅看归档或浏览其他电脑时仍处理撤权。正在刷新的概览在发布前再次排除本次请求期间撤权的会话，已知计数随之更新，未知计数保持未知。
- [Bot 来源](../../apps/mobile/src/store/bot-home-tasks.ts)按每个 Bot 的租约和获授权话题单独查询，临时连接不切换当前聊天。私聊记录、派发、受管任务和协调结果的范围不同。不能以话题内分页结束证明账号全量。首页、抽屉与计数使用[同一快照](../../apps/mobile/src/store/home-tasks.ts)。离开页面取消临时读，原卡仍走已有处理器，回到页面重新核权。
- [任务抽屉](../../apps/mobile/src/ui/codex/GlobalInboxSheet.tsx)按来源、分组和详情保存滚动锚点。浮动菜单开关不重建列表，菜单打开时屏蔽底层触摸和读屏。仅任务中心采用专用拖动阈值。手机离线时清除可操作摘要，[会话缓存](../../apps/mobile/src/store/platform-recent.ts)的 `listSyncedAt` 只在实际替换会话目录时更新，旧缓存没有时间就不显示。
- [工作区面板](../../apps/mobile/src/ui/codex/WorkspaceManagementSheet.tsx)采用全屏导航，从[管理器](../../apps/mobile/src/store/workspace-management.ts)取得可用操作。每次确认消耗当前预览，手机先保存原操作索引再调用 RPC。状态不明时只读原状态。部分失败后先核实原操作已经结算，再读取最新工作区重新预览，置顶选项恢复默认。测试见[串联回归](../../apps/mobile/test/workspace-management.test.mjs)，安全条件及宿主依赖见[Bridge 指南](../bridge/development.md#首页进度和工作区管理)。
- [会话时间线](../../apps/mobile/src/chat/transcript.ts)用消息时间戳按手机本地日期分组。恢复阅读位置和手动加载旧消息都以最早已加载的原始事件作为 `beforeSeq`，只合并紧邻当前窗口的页面。恢复遇到失败时保留已加载内容，可手动继续翻页。头像状态读取实时回合边界、流式消息、工具活动和待处理事项。右上角详情按授权读取宿主的 `sessionStats`、`tokenUsage` 和 `contextPressure`，缺失数据和迁移缓存不作为运行统计。
- 输入区模型面板经 `control/catalog`、`session/settings/get` 读取当前会话和可选模型，经 `session/settings/update` 读回设置后的实际值。光标附近的 `/` 和 `@` 按 DSH 的触发语法打开候选。命令通过 `command/list` 和 `command/execute` 读取和执行，`skill/list` 读取技能，草稿保存单个技能名，发送时在正文首行添加宿主识别的 `/名称`。`session/references/list` 返回宿主引用候选，按会话和连接代次校验，候选请求随草稿变化取消。`/compact` 有独立执行时限和会话内结果对账。回合 diff 按原生 `workspace/changes` 事件查询，单文件 patch 在展开时读取。手机附件按 `attachment` 能力启用，上传方法仍为 `attachment/*`。参见[会话控制协议](../shared/protocol.md#51-方法总表按实际能力协商的业务白名单)。
- [离线演示](../../apps/mobile/src/screens/ChatDemoScreen.tsx)从登录页进入，以本机合成事件驱动正式 reducer、聊天组件和交付查看器。它覆盖工具详情、Markdown、实时思考、模拟审批和示例文件预览。
- 平台通知随当前 scope 和连接代次校验，补收事件静默对账。收到的回合结算也用于当前电脑的近期结果，系统通知权限单独控制。通知提供打开 App 的入口，审批和提问在会话内结算。后台接线受当前登录与原生运行代次约束。Android 通知、锁屏及冷启动行为须用目标设备核对。[通知运行时](../../apps/mobile/src/native/platform-notification-runtime.ts) · [App 入口](../../apps/mobile/index.ts)
- 当前 RC1 连接不协商 `schedule/*`。首页仅在 `schedule/read` 可用时提供工作台定时计划入口。保留旧契约夹具，独立验证插件调用，结果为 `unknown` 时不自动重试。

## 设置、账号与电脑管理

- [导航器](../../apps/mobile/src/screens/AppNavigator.tsx)保留首页及其筛选和会话列表，在独立路由挂载[设置](../../apps/mobile/src/screens/SettingsScreen.tsx)、[账号管理](../../apps/mobile/src/screens/PlatformAccountScreen.tsx)和[电脑管理](../../apps/mobile/src/screens/PlatformComputersScreen.tsx)。管理页复用[管理页组件](../../apps/mobile/src/ui/codex/ManagementPage.tsx)，手机权限沿用[设备控制](../../apps/mobile/src/screens/DeviceControlScreen.tsx)。
- [电脑目录](../../apps/mobile/src/store/platform-computers.ts)在 [bootstrap](../../apps/mobile/src/bootstrap.ts)组装，供首页与电脑管理共享当前登录的实例读数。刷新失败可展示上次核实的列表。明确失权按当前登录与设备登记处理，实时连接仍走原授权流程。电脑显示名与图标经 Android 安全存储保存，键由平台标识、平台地址、账号 ID 和 `hostId` 派生。偏好记录带版本，写入按电脑串行。显示名去除首尾空白后最多 32 个 Unicode 码点。清空只恢复原名，选择图标即时保存，失败保留编辑。换号或重新登录后丢弃上一登录的草稿与迟到结果。旧记录中未知的图标值回退到默认电脑图标。
- [平台账号客户端](../../apps/mobile/src/agent/platform-account.ts)从登录、刷新和自助资料接口读取账号，经[会话契约](../../apps/mobile/src/contracts/platform-session.ts)验证后单独缓存，并与当前登录及设备身份核对。原生账号页可改名和改密。写入需要 `app-register` 设备证明，改密先写安全存储退役标记，返回后关闭原登录和业务作用域。接口见[自助资料和密码](../shared/platform.md#自助资料和密码)。
- Bot 设置、Bots 首页底栏与账号页共用统一的节点侧[连接器中心](../../apps/mobile/src/screens/AppConnectionsScreen.tsx)（彻底移除对 Gateway 连接器接口的依赖）。当无显式 Bot 目标时自动连接当前账号首个就绪 Bot 节点并支持切换。
- [连接器权限客户端](../../apps/mobile/src/store/bot-connector-access.ts)通过 [`bot/connector/access`](../../packages/mobile-protocol/src/bot-connector-access.ts) 与 `bot/connector/changed` 查询账号策略、预览并提交变更或撤权。统一权限层的认证启动绑定 `changeOperationId`。只有同时协商 `bot/v1/account-connectors` 并收到 `accountConnectors: true` 才展示账号共享，旧节点提示升级。
- [CLI 连接页](../../apps/mobile/src/screens/BotCliConnectionScreen.tsx)通过 [`bot/cli/connection`](../../packages/mobile-protocol/src/bot-cli-connectors.ts) 与统一权限层管理节点上的 GitHub（`gh` 设备码 / PAT）、飞书（授权链接 / 二维码）与企业微信（扫码），默认只读共享，断开前预览影响。
- [Google 页](../../apps/mobile/src/screens/BotGoogleConnectionScreen.tsx)通过 [`bot/connector/access`](../../packages/mobile-protocol/src/bot-connector-access.ts) 与 [`bot/google/connection`](../../packages/mobile-protocol/src/bot-google.ts) 管理最小权限 Google OAuth，首次连接默认仅勾选主日历只读，支持按服务和动作预览权限变更，断开影响整个账号。
- [QQ 邮箱页](../../apps/mobile/src/screens/BotMailConnectionScreen.tsx)通过 [`bot/connector/access`](../../packages/mobile-protocol/src/bot-connector-access.ts) 与 [`bot/mail/connection`](../../packages/mobile-protocol/src/bot-mail.ts) 在账号级验证并管理 QQ 邮箱 IMAP/SMTP 授权码及读写策略。
- [精选远程 MCP 预设页](../../apps/mobile/src/screens/BotMcpPresetScreen.tsx)与[自定义 MCP 页](../../apps/mobile/src/screens/BotMcpConnectionScreen.tsx)均通过 [`bot/connector/access`](../../packages/mobile-protocol/src/bot-connector-access.ts) 与 [`bot/mcp/connection`](../../packages/mobile-protocol/src/bot-mcp.ts) 管理官方托管预设（Notion / Atlassian / Linear / Vercel / Cloudflare / Sentry / Supabase / Context7 / DeepWiki）与任意远程 HTTPS MCP 服务（OAuth 2.1 浏览器登录 + 前台自动核对、Bearer Token、自定义请求头、无鉴权）。两页共用[工具目录](../../apps/mobile/src/screens/McpToolDirectory.tsx)，用虚拟列表按中文名与原名搜索。按[业务协议](../shared/protocol.md#cet-079-统一应用权限与授权变更)协商扩展名称列表，显示实际缺项数。聊天可用动作由[节点本地审核规则](../bot/architecture.md#113-自定义远程-mcpoauth-21--bearer--headers)、账号权限策略与当轮请求共同确定，已审核写动作须经私聊审批卡逐次确认。[节点配置](../../deploy/bot-runtime/README.md#节点侧应用连接器与自定义远程-mcp)
- [NAS 文件页](../../apps/mobile/src/screens/PlatformNasScreen.tsx)只在选定实例的 `host/info` 公布 `nas/read/v1` 时进入读取流程。目录及文件请求随原连接、账号和页面代次失效。文件按版本分片读取，复用离线查看器及 Android 保存入口。
- [通知设置适配器](../../apps/mobile/src/native/notification-settings.ts)复用已安装原生模块读取 Android 应用通知总开关、通道、后台服务和系统限制，页面进入及 App 回到前台时刷新。旧包缺少读数时保留未知，打开通知设置失败时由 React Native 尝试打开应用详情。支持本机试发，以及逐台持久化的后台连接和提醒偏好。[现状表](../shared/feature-matrix.md#当前实现)

- [连接协调器](../../apps/mobile/src/transport/platform-connections.ts)为当前登录、登记代次及电脑共用一个已通过 `mobile/v3` 握手的 socket。会话、概览和后台分别占用，最后一个占用释放后关闭。前台和已取得后台占用的连接使用同一份[应用层心跳](../../apps/mobile/src/protocol/platform-client.ts)，空闲时发 `ping`，回到前台时尽快探活。连续两次等不到匹配的 `pong`，期间也没有有效 RPC 响应，连接协调器只关闭该电脑的连接。
- 后台连接由 [App 协调器](../../apps/mobile/src/store/platform-background.ts)与 [Android 服务](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusBackgroundService.kt)共同管理，支持三种模式：`dsh`（既有电脑长连，单服务最多同时拨号两台）、`events`（纯 Bot / 无 GMS 轻量事件流保活，凭 `PlatformNotificationInbox.isVerifiedEventsLogin(loginKey)` 启动，**无需电脑 anchor 或内嵌 Tailscale**）与 `both`（合并常驻通知文案）。[Android 原生模块](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DshMobileNativeModule.kt)须将 `platformNotificationsSetLogin` 的布尔结果返回给 JS，并暴露 `showEventNotification` 供 [事件流客户端](../../apps/mobile/src/transport/app-event-stream.ts) 经 [通知中心](../../apps/mobile/src/store/notification-center.ts) 发布后台脱敏系统通知（受 `processEpoch`、`bootSignature`、`expiresAt`、605s 原子去重及锁屏 `VISIBILITY_PRIVATE` + 固定 `PublicVersion` 约束）。通知偏好（含 `backgroundEventsEnabled`、隐私两档、免打扰与静默时段、对象静音与未读计数）由 [notification-prefs.ts](../../apps/mobile/src/store/notification-prefs.ts) 按 `(platformOrigin, accountId)` 隔离持久化；点击通知由 [AppNavigator](../../apps/mobile/src/screens/AppNavigator.tsx) 统一路由至 [notification-navigation.ts](../../apps/mobile/src/store/notification-navigation.ts)。
- 专项回归入口：`node --test apps/mobile/test/{notification-prefs,notification-center,notification-navigation,notification-stage2,app-event-stream,background-events-stage4,platform-webhooks,ui.notification-banner}.test.mjs`；Kotlin 原生策略单测位于 `apps/mobile/modules/dsh-mobile-native/android/src/test/java/dev/dshmobile/nativemod/`（`CetusBackgroundPolicyTest`、`NotificationActionPolicyTest`、`CetusPushPolicyTest`、`PublicWssPolicyTest`）。
- 在线提醒按绑定及连接代次记录。`notification/subscribe` 的补收结果静默应用，`notification/pending` 仅通知当前仍可处理的实时事项。点击后读回获授权会话及待处理项，审批和回答在 Chat 内结算。[共享协议](../shared/protocol.md#515-主会话回合结束通知)

### 可选 FCM 构建

默认安装包只启用在线提醒。构建带 FCM 的安装包时，设置 `CETUS_FCM_ENABLED=1` 及 Firebase Android App 的四项客户端配置 `CETUS_FCM_APP_ID`、`CETUS_FCM_SENDER_ID`、`CETUS_FCM_API_KEY`、`CETUS_FCM_PROJECT_ID`。Android 应用 ID、签名限制及 Firebase 项目须与目标配置一致。服务账号专供 Gateway 运维，Android 构建只使用上述客户端配置。[Gradle 接线](../../apps/mobile/modules/dsh-mobile-native/android/cetus-push.gradle) · [Gateway 运维](../gateway/operations.md#独立推送)

[推送接收模块](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusPushNotifications.kt)独立于 RN 页面处理 data-only 消息。收到后核对本机登录、登记、通道代次、订阅、不透明 ID、期限及通知权限。切换登录或关闭逐台偏好时更新本机围栏，Gateway 再异步确认。通知状态区分已登记、待同步和系统权限，端到端到达需用目标设备实测。

## 应用内 Tailscale 与平台代发入网

平台审核通过后，App 短暂持有一次性 auth key，以 `startWithAuthKey` 启动 Android 内嵌节点。已有登记可用 `start()` 恢复原节点状态。App 每次安装使用一个进程级用户态节点，无需 Android 系统 VPN 授权。停用手机、登出或切换账号时停止节点并围栏在途工作。原生 `stop()` 保留节点状态，显式的原生 `logout()` 清理状态目录。[Android 节点](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusTailnet.kt)

受认证的 loopback SOCKS 承载 Tailnet TCP。目标范围是 Tailscale IP 或当前网络图里的精确 `.ts.net` 名称，DNS 在内嵌网络解析。OkHttp 仍核验 Bridge 证书 SPKI，连接池按 pin 和节点代次隔离。业务端点和旧代次请求失效时按失败处理，已派发且未知的业务不自动重放。平台 HTTPS、APK 更新、通用 `fetch` 和 WebView 各用自身传输。[权限模型](../shared/security.md)

[原生 Go 模块](../../apps/mobile/modules/cetus-tailnet-go/README.md)记录 Tailscale、Go、gomobile、NDK 和 ABI 的锁定版本。Android 构建先生成双 ABI AAR，离线回归后检查 ELF LOAD 段的 16 KiB 兼容性。节点状态与设备私钥和平台登录态分别保存，SDK 日志上传关闭，原生仍需可写的私有 `TS_LOGS_DIR` 和 `TMPDIR`。公开 Android 网络回调负责初始网络与切网更新。

```powershell
pwsh -File tools/android-env/build-tailnet.ps1
pwsh -File apps/mobile/modules/dsh-mobile-native/scripts/test-tailnet.ps1
pwsh -File apps/mobile/modules/dsh-mobile-native/scripts/test-tailnet-tls.ps1
```

这些命令分别构建原生库、验证 JVM 网络状态逻辑及实际 OkHttp HTTPS/WSS 的 pin 和取消行为。生成 Android 工程并准备 Tailnet AAR 后，也可以在 `apps/mobile/android` 运行 `./gradlew :dsh-mobile-native:testDebugUnitTest`，Windows 使用 `gradlew.bat`。Gradle 和离线脚本执行同一套 Tailnet TLS 用例，在本机回环使用 JDK 生成的临时证书。[原生测试入口](../../apps/mobile/modules/dsh-mobile-native/README.md#验证入口)

真实平台发 key、撤销、Wi-Fi/蜂窝切换、锁屏、进程恢复及目标设备上的其他 VPN 组合需要单独验收。[现状表](../shared/feature-matrix.md)

- [交付物](../../apps/mobile/src/ui/codex/DeliverablePreview.tsx)与离线查看器：见下文。
- 宿主机开发服务预览（`dev-preview/v1`）：仅在独占模式且 Bridge 声明能力时于会话详情开放「本地网页预览」（[DevPreviewSheet](../../apps/mobile/src/ui/codex/DevPreviewSheet.tsx) / [DevPreviewModal](../../apps/mobile/src/ui/codex/DevPreviewModal.tsx)）。因 Android `WebView` 不走内嵌 Tailnet SOCKS5 且不认自签名 SPKI，原生 [DevPreviewLocalProxy.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DevPreviewLocalProxy.kt) 为每次预览绑定一次性 `127.0.0.1:<ephemeralPort>` 本地转发桥（经单次 Bootstrap Nonce 换 `HttpOnly` Cookie，并复用 `PinnedClientCache` + `TailnetSocketFactory` 加密转发 HTTP 与 HMR WebSocket）；[withLoopbackCleartext.js](../../apps/mobile/plugins/withLoopbackCleartext.js) 仅对 `127.0.0.1` 放行回环明文以兼容 Release APK；一键「截屏发给 Agent」通过 [DevPreviewScreenshot.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DevPreviewScreenshot.kt)（API 26+ 优先 `PixelCopy`，回退 `WebView.draw`）写入 `Paths.cache` 并复用 `createScreenshotAttachment` 归一化加入当前草稿附件区，由用户补充说明后手动发送。

## 交付物与离线查看器

[交付物读取](../../apps/mobile/src/store/platform-business/files.ts)在共享电脑上检查 `file/stat.inWorkspace === true`。缺失或为 `false` 时预期本地 `file/workspace-unverified`，不发内容读取、转换或关联资源请求。另测跳过 `file/stat` 直接请求上述内容，越界时 Bridge 应返回 `permission/denied`。独享电脑仍可预览已声明的工作区外文件。[工作区边界](../shared/protocol.md#5114-威胁模型与安全规则) · [App 回归](../../apps/mobile/test/platform-business-store.test.mjs)

会话详情的 Markdown 导出渲染当前已加载的用户和助手消息，复用离线查看器预览。点击「保存 .md」会通过 App 保存助手打开 Android 目录选择器。选择位置后，App 重新核对当前会话再写入 Markdown。[App 保存助手](../../apps/mobile/src/preview/save-to-phone.ts)[会话页面](../../apps/mobile/src/screens/PlatformChatScreen.tsx)

当前托管面板以会话声明坐标读取可用交付物，按版本校验读取窗口。Markdown、HTML、代码、普通文本、图片和表格读取原文件后交给离线查看器；PDF 直接渲染，Word/PPT 仍走可选 `file/preview`。HTML 和 Markdown 的关联资源只在协商到 `file/resource` 后分片读取，失败或缺少该能力时正文仍可显示。视频、压缩包和其余二进制文件不进入查看器。完整下载暂存内存，经用户选择 Android 目录后写出副本。数据随会话或连接切换和撤销清理，已写出的副本由用户选择的目录管理。

[查看器源码](../../apps/mobile/src/preview/viewer)由[构建脚本](../../apps/mobile/tools/build-preview.mjs)打包 Markdown、DOMPurify、Prism、表格与 PDF Worker，以及字体、CMap 和解码数据。托管面板用离线 WebView 显示查看器已支持的模式。资源发现阶段只接收一次资源清单；拿到资源或确认失败后重新挂载文档，并移除原生消息桥。修改查看器源码或依赖后执行下列命令，生成的 [viewer.generated.ts](../../apps/mobile/src/preview/viewer/viewer.generated.ts)随源码交付。

```powershell
pnpm --filter @dsh-mobile/mobile build:preview
pnpm --filter @dsh-mobile/mobile test:preview:browser
pnpm --filter @dsh-mobile/mobile export:android
```

浏览器检查需要本机 Chrome，可通过 `CHROME_PATH` 指定。Android WebView 相容性、长文件内存、缩放和 Office 转换需按实际 APK、设备及宿主服务验证。

## 版本、签名与在线更新

App 版本源为包版本、Expo 版本及 `APP_VERSION_FALLBACK`。每次发布新 APK 递增 Android `versionCode`，更新后重新 prebuild。用[版本工具](../releases.md)预览和写入，APK 元数据与安装签名以实际产物为准。

1. 更新版本与 [CHANGELOG](../../apps/mobile/CHANGELOG.md)，依[签名配置示例](../../apps/mobile/keystore.properties.example)准备仓库外的发布签名。
2. 构建 Release APK，核对 `versionName`、`versionCode` 和 APK 签名。
3. 使用[离线发布工具](../../tools/release/publish.mjs)为实际 APK 生成签名清单与发布目录。APK 安装签名和清单签名各有独立信任边界。
4. 默认使用会话自动发布命令将原 APK 和签名清单提交到 Gateway，校验后发布并记录操作 ID。命令为 `pnpm release:app --origin <https origin> --apk <release.apk> --secrets <密钥目录>`。没有自动发布密钥时，仍可在 Gateway `/console/releases` 手动上传原 APK 与签名清单并发布。通过实际更新地址复核 APK 与清单，再用真机验证查询、下载校验与覆盖安装。[网关运维](../gateway/operations.md)

托管方式的[原生更新接线](../../apps/mobile/src/native/index.ts)使用启动时已核实的平台 HTTPS origin 获取 Gateway 已发布的签名清单和 APK。网络层核对系统 CA 与主机名，拒绝重定向。App 检查清单签名、有效期、构建号和 APK 字节。源码与当前更新产物的版本关系见[模块说明](../../apps/mobile/README.md)。

## 本地诊断

[诊断契约](../../apps/mobile/src/contracts/diagnostics.ts)与[运行时](../../apps/mobile/src/diagnostics/runtime.ts)使用固定枚举和标量白名单，事件环最多 200 条、JSON 最多 128 KiB。各来源独立超时，挂起来源只保留一个在途读取。[接线适配器](../../apps/mobile/src/native/diagnostics-integration.ts)投影版本与构建号、系统开关、原生网络读数、设备控制计数和生命周期事件。原生网络回调只记录实际布尔值，未知省略。

[原生导出](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DiagnosticExporter.kt)复核 schema 2，重新编码后直接写入 Android `ACTION_CREATE_DOCUMENT` 返回的 URI。缺少可选导出方法时仍可查看诊断摘要。

## Bot 角色资源

豆包少女、故障机器人和花生企鹅的头部原画保存在[角色资源目录](../../apps/mobile/assets/bot-avatars)。在 macOS 上运行 `node tools/brand-assets/build-bot-portraits.mjs` 可依据这三张原画重新生成 256 × 256 透明表情与配件图层。脚本使用系统 `sips`，通过角色各自的坐标对齐脸部、头饰和领口。

奶龙、Gemini、Grok 和呆猫使用定稿的 256 × 256 PNG，底图、表情与配件分别放在[角色资源目录](../../apps/mobile/assets/bot-avatars)、[表情目录](../../apps/mobile/assets/bot-avatar-expressions)与[配件目录](../../apps/mobile/assets/bot-avatar-accessories)。[头像组件](../../apps/mobile/src/ui/brand/AvatarPortrait.tsx)按同一坐标叠画底图、局部表情和配件，并对整组应用动作。替换素材时保留各层的透明留白和对齐关系。修改预设取值时同步检查[共用头像契约](../../packages/mobile-protocol/src/bot-contracts.ts)和[升级兼容](../shared/compatibility.md#宿主能力与可选扩展)。

## 聊天阅读与引用

[引用编解码](../../apps/mobile/src/chat/quote-cards.ts)按行转义引文，保留首行技能，发送前按编码后的总长度校验。只有格式能完整往返的用户消息才显示卡片。来源标签仅供阅读，不能作为身份、授权或命令依据。[工作台复制](../../apps/mobile/src/chat/answer-copy.ts)按用户消息、回合坐标和分叉点分组，只取落盘的助手正文。长按另取当时的正文快照。[选词弹层](../../apps/mobile/src/ui/codex/ParagraphActions.tsx)只接受本机文本的 UTF-16 选区位置。

[字号缩放](../../apps/mobile/src/ui/codex/ChatZoom.tsx)在消息列表内叠加外观字号，松手保存比例。主会话和个人 Bot 倒序列表以偏移零为最新，子代理正序列表以距底距离判断，均容许 1 个布局单位的误差。验收时在上翻、流式增量、回到底部及横屏切换时检查阅读位置。

[离线图表](../../apps/mobile/src/preview/viewer/diagram.ts)按需在隔离的 Worker 中运行 `beautiful-mermaid`，5 秒超时。源码最多 16000 个 UTF-16 单元，支持常见流程、时序、类、状态、实体关系及 XY 图语法。生成的 SVG 只作为图片加载。修改后运行 `pnpm --filter @dsh-mobile/mobile build:preview`，同步生成文件，并设置 `CHROME_PATH` 后运行 `pnpm --filter @dsh-mobile/mobile test:preview:browser`。

## 私聊回复与阅读定位

- **私聊回复计划**沿用[新版私聊开关](#新版私聊开关)。[聊天屏](../../apps/mobile/src/screens/BotChatScreen.tsx)在新版私聊中对历史助手和公开流式正文使用[回复组](../../apps/mobile/src/ui/codex/BotReplyGroup.tsx)，包括可读离线历史。用户、群聊、工作台与本机助手沿用原入口。
  - [解析器](../../apps/mobile/src/ui/codex/markdown.ts)的 `parseMarkdownWithPositions(text)` 在顶层节点外记录原文 UTF-16 半开区间，旧 `parseMarkdown(content, depth)` 和渲染器的 `source` 入口保持原行为。[planReply](../../apps/mobile/src/chat/bot-reply-plan.ts) 支持 `turnId`，由 [BotStore](../../apps/mobile/src/store/bot-store.ts) 通过终帧和消息对象的弱引用关联运行，缺少可信关联的历史只按 `messageId` 一条一组。仅传公开正文 `text`、原消息 ID、隔离键 `scope` 和修订 `sourceRevision`。流中修订用序号，历史用正文，等长替换也会更新。按平台、账号及其代次、节点、Bot、话题、消息或话题空间与连接状态隔离。连接代次和话题变化时失效，别名、行窗和锚点不写入缓存。
  - [MarkdownBlock](../../apps/mobile/src/ui/codex/MarkdownBlock.tsx) 直接渲染 `parts[].nodes`，按 `bubble`、`wide`、`outer` 分别排头像旁气泡、宽块和外侧短泡。计划在位置解析时启用 `{ literalMath: true }`，在原容器内逐字保留公式，单个美元符不跨块配对。连续标题与正文合排，标题后的表格和代码各自独立，标题与这些结构均用宽布局。空正文无片段，附件、来源、审批和工具仍走原事件。
  - 整组复制取原文，段复制取 `text.slice(start, end)`，代码按钮优先取代码节点的 `rawContent`，保留代码内的换行和空白。截断时注明仅复制已加载部分。离线禁外链。[剪贴板适配器](../../apps/mobile/src/plugins/clipboard.ts)通过 `available` 检查 `setPluginCopyOwner` 和 `copyPluginText` 是否均存在，不试写。旧实现可省略标记。无适配器或任一原生方法缺失时，新组隐藏整组和分段复制及对应读屏动作，仅在用户点「分享代码」时将代码正文交给系统分享。取消或分享失败不报告复制成功。具备复制能力时等待原生写入完成，保留原点击的 3 秒期限及所有者校验。拒绝、过期、撤权或所有者失效均不重试、不续期、不转分享。
  - [增量扫描](../../apps/mobile/src/chat/bot-reply-stream.ts)接收同一作用域的完整累计正文。纯追加调用 `planReply(source, previous, "append")`，保留末行和未闭容器。超过 4 KiB 的开放段暂显字面内容。终帧用 `frame.text ?? 同轮累计正文`，空串有效。`"final"` 从受影响块及前一歧义块重建。重复或倒退的序号不能覆盖已确定结果，未知结果仍走原请求核实。
  - 续写代码围栏时从累计源文本确定行尾长度。去缩进后，原来只有空格的末行会变空，相邻的 CR 与 LF 也可能来自两次换行。[分片测试](../../apps/mobile/test/bot-reply-stream.test.mjs)分别检查节点位置、`content` 和不可枚举的 `rawContent`。[组件测试](../../apps/mobile/test/bot-reply-table.test.mjs)核对流中与终帧的实际展示、复制和主动分享值。
  - 新旧视图共用审批和续接状态。重连优先采用连接上下文的活动回合。缺少该信息时，已关闭审批的重放、旧回合的结算不能替换活动回合的续接位置。无序号关闭仍按审批身份生效。用[本地连接测试](../../apps/mobile/test/bot-reply-identity.test.mjs)检查待审批列表及 `bot/turn/subscribe` 发出的 `turnId` 和 `afterSeq`。测试只使用合成事件。
  - [页面订阅](../../apps/mobile/src/chat/bot-reply-view.ts)只合并绘制。首批立即显示，后续同轮文字约 50ms 更新，停止、审批、失败及其他业务变化立即刷新。逆序列表在顶层节点间分窗，保留段复制范围和组尾的原业务卡。代码每次展开 100 行，表格每次展开 50 行。表格测量和字号见[界面规范](ui-style.md#主题与状态)。
  - [阅读定位](../../apps/mobile/src/ui/codex/BotReading.tsx)以索引 0 为最新。拖动及惯性中停止跟随，回到最新端恢复。按片段键、UTF-16 起点和屏内位置校正布局变化。新增公开正文置点，回放、推理和排版不置点。审批仍由顶栏定位，转轮按当前组查找。关闭新视图不迁移数据，仍保留终帧去重、隐藏内部推理、复制结果检查和文件授权复核。

### 本地回归与设备对照

从仓库根目录执行以下命令。最后一条各场景约 60 秒。压力夹具仅生成合成数据，Node 时钟统计不包含原生排版和绘制。

```sh
node --test apps/mobile/test/bot-reply-*.test.mjs apps/mobile/test/bot-reading.test.mjs apps/mobile/test/plugin.clipboard.test.mjs
node apps/mobile/test/fixtures/bot-reply-pressure.mjs --ten
node apps/mobile/test/fixtures/bot-reply-pressure.mjs history text code table --real
```

Android 补验在有授权的隔离测试设备和独立 Release 测试入口执行，分别关闭和开启「新版私聊」并重启 App，保持设备、系统、刷新率、主题、字号、窗口和构建参数一致。仅测试入口引入[压力数据](../../apps/mobile/src/chat/bot-reply-pressure.ts)，用 `makePressureCase(name, visit)` 初始化合成历史，`replayPressure(reply, emit, undefined, controller.signal)` 的回调更新同一助手行的公开正文，退出时取消。分别测千条历史、100 KiB 长文、2000 行代码和 500 行表格，每秒 30 次增量持续 60 秒，每场景重复进出 10 次。用实际测试包名设置 `PACKAGE`，每轮前运行 `adb shell dumpsys gfxinfo "$PACKAGE" reset`，前后运行 `adb shell dumpsys meminfo "$PACKAGE"`，结束采集 `adb shell dumpsys gfxinfo "$PACKAGE" framestats`。结合 Perfetto FrameTimeline 和测试入口首个可见增量的时间标记核对实际绘制、长帧分布及内存。用相同几何下片段前后位置差除以密度得到 dp。60Hz 建议帧间隔 P95 ≤32ms、首个可见增量到绘制 P95 ≤150ms、锚点误差 ≤4dp。

另核查 320/360/390/412dp、横屏和分屏、深浅色与 1/1.3/2 倍系统字号，检查长路径、表格和代码无裁切，键盘、分页、展开与旋转后仍可接续阅读。核对减少动画、TalkBack 的发送者、正文、业务卡和操作顺序，以及系统剪贴板失败、取消分享、文件目录选择后撤权与离线回退。

## 验证范围

[通用动效](../../apps/mobile/src/ui/codex/Motion.tsx)共用时长和触觉偏好。修改原生反馈后重建 Android 工程。Android 11 起，[键盘跟随](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/KeyboardMotion.kt)根据窗口内视口底边的实际位移补间，保留 `adjustResize` 与剩余遮挡测量。Android 14 起，[预测返回](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusInteraction.kt)在非首页跟随手势，取消时复位，提交交给原有返回处理。低版本继续使用常规返回和视口测量。

设备回归需覆盖横竖屏、连续开合输入法、上翻时收到流式消息、拖动面板与嵌套滚动、预测返回取消与提交、切换账号后菜单关闭、TalkBack、减少动画和系统触觉禁用。转轮与面板边界见[交互测试](../../apps/mobile/test/ui.interaction.test.mjs)。

`pnpm test:app` 覆盖平台接线、业务投影、聊天、设置、诊断和更新。[原生 JVM 测试](../../apps/mobile/modules/dsh-mobile-native/scripts/test-control.ps1)覆盖手机控制的原生逻辑，需要 JDK 与 Gradle 已缓存的 Kotlin 编译器。设备控制与任务续接的验证边界见[手机控制](device-control.md)。记录验证时注明源码基线、命令、构建及 APK、宿主和设备版本，分别列出本地检查和现场结果。
