# 2026-10-26 · App 登录与审批回答修复

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

## 1. 元信息

- 用户报告：本机助手 DeepSeek 登录不可用；审批/提问回答第一次提交报 `cannot get required service "webServer" in inactive context`，第二次表面成功但 DSH 收不到。
- 源码工作区：`D:\dev\agentPrograms\dsh_mobie`；本轮修复与验证记录随 bugfix 提交归档，提交号见 Git 历史。
- App 修复版本：Cetus 0.5.2 / Android versionCode 7；需要与更新后的 bridge 配套。

## 2. 完成度

- 登录初始化的 Android 故障已在真实 Expo/Hermes 模拟器复现并验证修正。
- 官方浏览器登录页已打开，实见手机号、短信验证码和密码登录入口。
- 审批的插件生命周期与失败重试已修复；真实 DSH 首次提交和多端仲裁通过。
- 手机号验证码发送、账号登录、令牌兑换后的实际推理及微信跳转尚未用真人账号验收。

## 3. 登录根因与变更

Expo SDK 58 默认以 `expo/fetch` 替换全局 fetch。Android 直接创建 OkHttp 请求，没有提供 App User-Agent，最终使用默认 `okhttp/4.9.2`。生产授权边缘会对 OkHttp 默认标识返回 HTTP 429 HTML `Error - Request Blocked`。旧账户代码在检查 HTTP 状态时直接转为 `account: network`，尚未打开系统浏览器，更未进入手机号或微信登录。

账户请求现在显式标识真实客户端 `Cetus/<version> (Android; DeepSeek Harness)`，声明接收 JSON。保留 PKCE、state 校验、固定 issuer、请求/整体期限、响应上限、取消与安全存储。新增 blocked/rate-limited/service/browser 错误分类，避免一律提示检查网络。

界面明确「前往 DeepSeek 官网登录」，说明在官方页面选择其提供的手机号验证码、微信等方式；显示连接服务、打开浏览器、等待授权、兑换与保存阶段。不在 App 收集手机号、验证码或微信凭据。

## 4. 审批与提问根因

当前已安装 Cordis 的 `ctx.on("dispose")` 是普通事件监听，不是插件卸载 hook。旧入口 fire-and-forget 启动，返回时没有 disposer，重载后旧 Bridge 的 socket、定时器仍运行，而上下文服务已经失效。旧 owner 回调动态读取 `this.ctx.webServer` 因而抛出 inactive context。

另一个独立缺陷：pending 在上游确认前就写入 answer/submitted。上游抛异常时没有回滚；第二次同答命中 duplicate 分支，根本没有再次提交。

## 5. 审批修复语义

- 插件 await 启动并返回 Cordis 管理的异步 disposer；启动失败也清理部分资源。
- 激活时捕获 owner 使用的服务；停止时取消 owner HTTP、在途连接、WebSocket、会话 follows、内部观察与 pending 定时器。
- 发送异常恢复可重试状态；同答并发共享真实上游结果，异答冲突；撤销和卸载在等待前后都重新校验。
- 已有 durable settlement 优先，不因迟到失败回滚已经结算的回答。

## 6. 已运行证据

- 真实 Android 模拟器：默认请求连续返回 429 HTML；添加透明 Cetus 标识后 auth_init=200 JSON、auth_cancel=200 JSON。最终账户工厂使用真实原生 callback listener、系统浏览器和生产 fetch，日志出现 `opening-browser`、`OFFICIAL_BROWSER_OPENED`、`waiting-browser`。临时探针已移除。
- 主机匿名交错对照：Node 默认 UA → OkHttp UA → Node 默认 UA = 200 → 429 → 200；真实产品 UA 也返回 200。成功授权初始化均立即取消，没有输出或存储凭据。
- 账户回归：95/95 通过；桥接全量：302/302 通过；bridge 构建、根与 mobile TypeScript 均通过。
- 真实 installed Cordis 重载测试：1/1 通过，旧 Bridge 完成 teardown 后新激活首次回答到达 owner HTTP 并按证据结算。
- 真实 DSH r3：断线重连后的第一次手机审批回答被 DSH 持久化为 allowed-once，pending 清除。
- 真实 DSH r4：桌面先答、手机先答、同答幂等、异答冲突与 durable audit 均通过。
- DSH 启动地址解析回归：4/4 通过。async apply 改变输出顺序后，原 harness 误将先出现的 admin URL 当 web URL；现在只接受对应端口完整的 `dsh web:` 启动行，并等待换行防止截断 token。

## 7. 运行手册

```powershell
node --test apps/mobile/test/agent.account.test.mjs
node --test packages/dsh-mobile-bridge/test/*.test.mjs
node node_modules/typescript/bin/tsc -p packages/dsh-mobile-bridge/tsconfig.build.json
node --test tools/mobile-e2e/approval-lifecycle.test.mjs tools/mobile-e2e/dsh-url.test.mjs
node tools/mobile-e2e/run.mjs --only r3,r4 --port 3998 --bridge-port 3788 --admin-port 3789
node tools/bridge-probe/bridge-probe.mjs --only q1-open,q1-continued --port 3999 --bridge-port 3790 --admin-port 3791
```

升级时同时替换实际宿主加载的 bridge 包并重启对应 DSH，手机覆盖安装新 APK。只升级手机不能清除旧宿主进程中遗留的 Bridge。

## 8. 边界与风险

这是现有 DSH 账号授权协议的兼容接入；官方移动端专用第三方 OAuth 契约仍未确认。官方网页根据环境提供登录方式；模拟器所见是手机号短信与密码，未证实同屏微信授权。正常网络/官方限流仍可能失败，现在以准确类别提示。

## 9. 复核起点

查看 `apps/mobile/src/agent/account.ts`、`LocalAssistantScreen.tsx` 与 bridge `index.ts`、`owner-client.ts`、`pending.ts`。生产逻辑回归与真实 HTTP/DSH 验证分别保留，不能将 mock token exchange 解释为真人账号登录成功。

## 10. 产物与进程状态

本次生成本地签名 APK 和重建 bridge lib，不自动发布到公网更新通道，也不替换当前 3080 会话宿主。所有临时 DSH 测试实例按 harness 清理；Metro 已结束，专用模拟器已请求停止。

## 补充回归边界

- 完整 mobile suite 发现版本兜底未随 app.json 递增，已将 `src/version.ts` 同步 0.5.2，版本专项 4/4 通过。
- 其余两个失败与此前交接一致：`ui.chat-collapse-content.test.mjs` 的 React Native stub 未导出 Animated；`ui.chat-collapse.test.mjs` 的旧断言未包含生产返回的 sourceSeq。相关生产与测试文件本轮均未修改，未把全量 mobile 声称为全绿。
- 旧 bridge-probe 同样误取了 admin URL，已复用精确 DSH 启动行解析器。q1-open/q1-continued 重跑未通过：等待提问阶段旧 fake-phone WebSocket 已关闭（该客户端没有 heartbeat），未获得实际提问作答结果；不能将 r3/r4 审批测试解释成真人提问全链路验收。真实 Cordis fixture 覆盖的正是重载后首次 question/respond → owner HTTP → durable question settlement，问答重试另有单测覆盖。
- 匿名验证推理端点对默认 OkHttp 和 Cetus 标识均返回预期未认证 401，没有复现授权站的 UA 拦截；未使用账号凭据或发起收费推理。

## 最终产物

- 最终 release 构建成功，版本兜底同步后已再次构建；产物：`dist/app-bugfix-0.5.2/cetus-0.5.2-vc7.apk`。
- `aapt2 dump badging` 实测：`dev.dshmobile.app`、versionCode 7、versionName 0.5.2、minSdk 24。
- `apksigner verify --print-certs` 通过，证书 DN `CN=DSH Mobile, OU=release, O=dshmobile, L=local, ST=local, C=CN`；证书 SHA-256 `8b57bfdadcca3036b7d380b4f8acc4e01e0d50f65af0c2aba072eca80d68ac26`。
- APK SHA-256：`a4eaaa21d26cb1c7308175a2c12b3b867ba9807e972025a5b499c488ee9f6ec6`。
- 最终账户与版本专项测试再次通过；未进行真人手机短信/微信登录或生产更新发布。
- 等待期间工作区出现其他并行的工作区管理变更，已保留，未纳入本轮修复结论；最终 APK 以其已完成构建的快照为准。
