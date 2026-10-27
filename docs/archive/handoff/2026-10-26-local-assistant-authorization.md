# 2026-10-26 本机助手与设备独立授权优化

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

## 用户可见变化

- 首页抽屉的「设置」旁新增「本机助手」，移除原先设置页底部的重复入口。
- 本机助手默认使用 DeepSeek 账号登录，常规界面不要求填写 API Key。登录在系统浏览器完成，授权令牌仅存本机 SecureStore。
- 模型设置保留 DeepSeek API 密钥方式，新增自定义 HTTPS 地址、模型 ID、OpenAI Chat / Anthropic Messages 协议。旧版本已保存的 DeepSeek API 密钥自动沿用。
- 四个设备工具分别授权与撤销。界面区分本机授权、Android 系统权限与当前电脑的有效授权；操作完成、恢复前台和切换电脑后刷新，不必退出设置重新进入。
- 离线可先管理本机授权；连接电脑后，未同步的项目提供「同步授权」。系统拒绝权限时不记录虚假的已授权状态；相册支持部分授权。

## 登录接入边界

这是基于当前安装 DSH 0.2.1-rc.2 实现的**实验性兼容接入**，界面已标注。未找到面向第三方 Android/iOS 的官方移动登录契约，尚未用真实账号在手机验证完整登录与推理；不能把本次实现解释为 DeepSeek 已承诺支持第三方移动客户端。

DSH 登录得到账号 grant token，并非读取账号已有 API Key：

1. Android 监听随机端口 `http://127.0.0.1:<port>/oauth/callback`。
2. 客户端生成独立随机 state/verifier，以 S256 PKCE 调用 `https://platform.deepseek.com/auth-api/v0/dsh/auth_init`，打开同源 `/dsh/authorize`。
3. 原生层验证请求方法、路径、Host、唯一 state/code 与 state 值后返回 code；兑换仅一次。
4. `auth_exchange` 成功后保存固定 issuer 与 token。账号推理固定发往 `https://api.deepseek.com/anthropic/v1/messages`，使用 `x-dsh-auth-token`。
5. 取消、超时与迟到响应不能恢复登录；退出先删除本地记录，再尽力撤销远端会话。401 仅清除本次请求所用且仍匹配的 token。

账号 token 不会发送给自定义模型服务。自定义密钥按服务地址隔离保存；更换地址必须重新输入密钥，配置写入失败也不会把新服务密钥放到旧地址。常规 UI 只接收 `signedIn/hasApiKey` 状态，不接收凭据。

协议来源：安装包 `@deepseek-ai/dsh-deepseek-account-platform` 的 README 与 `lib/index.js`（PKCE/init/exchange/cancel），以及 `@deepseek-ai/dsh-llm-deepseek-account`（账号认证与推理来源）；官方公开 API 文档：https://api-docs.deepseek.com/ 。官方 API 当前模型名为 `deepseek-flash` / `deepseek-v4-pro`；本机助手默认前者。

## 授权根因与修复

- 原先 UI 把系统权限作为有效授权，应用目录两项系统状态天然为 granted，不能代表用户已允许电脑调用。
- bridge 的范围匹配没有比较冒号前的工具命名空间，通配范围可跨工具匹配；按冒号 split 也会截断 SAF URI。现在逐 toolId 与完整目标匹配。
- Android 请求权限后原先立即返回 false；现在等待 Expo permissions manager 的真实回调后再读状态。
- 新增 phone-local `DeviceAuthorization`，持久化独立工具范围，并在实际执行时再检查。远程执行器和本机助手共享该约束，旧电脑授权不能绕过手机撤销。
- 应用目录的列表与读取授权同时补齐文件读取策略。SAF 读写仍按实得系统 flags 分离。
- `fs.list` 使用独立 `fs.list:<root>` scope，bridge 与手机应配套更新。旧 bridge 不支持该 scope 时应保持拒绝，不能回退扩大授权。

## 验证记录

- 手机完整回归：729 项通过（包含新增的模型配置保存失败/跨地址凭据隔离与远端无响应时立即取消/退出登录）。
- bridge 完整回归：248 项通过；bridge TypeScript 构建通过。
- 账号服务：86 项测试通过（包含取消竞态、存储回滚、请求/整体超时、URL 和响应校验、远端无响应下的本机立即取消与退出）。
- 原生回调：使用 JDK 17/Kotlin 2.2.21 编译并运行独立 JVM 网络回归，12 项全部通过。
- 手机与仓库 TypeScript 检查通过。
- 真实公开授权接口匿名探测：`auth_init` 返回 HTTP 200 / code 0 / biz_code 0，返回了授权地址、授权 ID 与 600 秒 TTL；随后 `auth_cancel` 返回 HTTP 200 / code 0 / biz_code 0。探测只创建并取消一次随机 PKCE 授权尝试，未打开浏览器、未读取现有凭据、未登录账号。这验证了初始化/取消协议在当前生产端点可用，仍不等于完整手机登录与推理已通过。
- 完整 Android 模块编译未通过环境准备阶段：默认全局 Gradle 缓存写权限失败。改用项目内独立缓存并复制可读取的已有依赖后，离线构建仍缺少 `kotlin-gradle-plugin:2.2.0` 的 `gradle813` 变体；在线依赖解析长时间无进展，已停止。未进入应用模块编译，不能报告 APK 构建或真机验收通过。独立 JVM 回调测试的 12 项通过不等于整个 Android 模块已经通过编译。

## 真机验收

1. 打开首页抽屉，在「设置」旁打开本机助手，返回能回到首页。
2. DeepSeek 登录：系统浏览器授权成功、取消、后台超时、返回 App 后的状态更新、重启恢复、退出后不复活。登录协议兼容性仍需真实账号确认。
3. 自定义服务：配置 HTTPS 地址、协议、模型和其专用密钥，检查文本响应与一次工具调用；换服务地址重新输入密钥。
4. 逐项授权/撤销四个工具，确认其余三项不变；留在设置页观察更新；分别验证系统拒绝和相册部分授权。
5. 离线授权、连接电脑后同步、切换到另一台电脑、电脑旧请求在手机撤销后被拒绝。

本次没有推送发布、替换现有 APK 或在手机安装；包含原生变更，需要重新构建 APK。bridge 已在本地构建，部署时还需要更新实际运行的插件并重启对应 DSH 实例。
