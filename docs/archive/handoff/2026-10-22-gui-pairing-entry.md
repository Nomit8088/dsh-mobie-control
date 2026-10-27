# 2026-10-22 · GUI 内扫码入口 + 启动可见提示

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

## 1. 元信息

| 项 | 值 |
|---|---|
| 日期 | 2026-10-22（Asia/Shanghai） |
| 代码提交 | 未提交（工作区改动，与既有未提交内容同工作区） |
| DSH 版本 | `0.2.1-rc.2`（本机全局安装） |
| Node / pnpm | v24.18.0 / 11.7.0 |
| 触发 | 用户：「当前项目的插件是不是没有设置里可以打开的页面？启用了插件都不知道怎么扫码」→ 选 A+B |
| 状态 | ✅ 实现并真实验证（隔离 `DSH_HOME`，用户 `~/.dsh` 与 3080 未触碰） |

## 2. 症状与真实根因（4 层，逐层都能单独致哑）

1. **入口只存在于另一个服务上**：配对/设备页只在 loopback `127.0.0.1:<adminPort>/admin/*`，
   而 GUI 里没有任何链接指向它。`src/*.ts` 对 `webServer.register` 的调用数是 **0**。
2. **配置页里那行"入口"是假的**：`client/index.js` 把它渲染成 `<span>`（不是 `<a>`），
   且 token 位置是字面量 `…` —— 复制出来也用不了。
3. **启动提示从不存在**：`ctx.logger.info` 在 `dsh web` 里无可见出口（facts M13），
   所以"启动日志打印一次带 token 的 URL"这句注释描述的行为，用户从未见过。
4. **用户本机压根没装**：`~/.dsh/profiles/web/package.json` 的 `dsh.profile.bundles` 无该包，
   `node_modules/@dsh-mobile` 不存在，`~/.dsh` 下无 `admin.token`；
   正在占用 3780/3781/3999 的是 2026-10-21 一次 bridge-probe 的残留进程（`cleanup.skipped: true`）。

## 3. 方案（用户选 A+B）

- **B（主入口）**：`src/web-pages.ts` 把两个页面注册到 DSH Web 自己的 origin 的 `/mobile-bridge` 前缀下，
  鉴权改用 DSH 浏览器会话 cookie。页面里不渲染任何 token，URL 里也不带 token。
- **A（兜底可见）**：启动时用 `console.log` 打印两行（admin 地址 + GUI 扫码页地址），
  配置页顶部加真实 `<a>` 链接，loopback 提示降级为文字兜底并补上 token 文件路径。

### 3.1 路由表

| 路由 | 行为 |
|---|---|
| `GET /mobile-bridge` | 302 → `/mobile-bridge/pair` |
| `GET\|POST /mobile-bridge/pair`、`/pair/new` | HTML 配对页；`?format=json` 返回与 `/admin/pair/new` 同形 JSON；`?ip=` 覆写广播地址 |
| `GET /mobile-bridge/bindings` | HTML 设备页；`?format=json` 同 `/admin/bindings` |
| `POST /mobile-bridge/revoke` | 同 `/admin/revoke`，保留 `confirm` 服务端校验 |
| `GET /mobile-bridge/info` | 同 `/admin/info` |

### 3.2 鉴权顺序（`admit()`）

1. `connection.isAuthenticated(req, secure)` → 通过则直接服务（GUI 内点击链接的常规路径）。
2. 否则调 `connection.authorizeIndex(req, res, secure)` → 通过则服务。
3. 两者都没放行：**不假设守卫写过响应**（真实 DSH 会写 401，但假守卫可能什么都不写，会挂住 socket）。
   - `headersSent` → 直接返回；
   - HTML 导航 → 303 到 `/?next=<目标>`，让浏览器在根路径完成 cookie 铸造（M15：子路径换不到 cookie）；
   - 其它 → 自己写 401（文案与 DSH 一致）。

## 4. 变更清单（行为口径）

### Host 侧

- **新增 `src/web-pages.ts`**：路由注册、鉴权门、链接表 `webLinks()`。
- **新增 `src/admin-shared.ts`**：`reply/replyHtml/readBody/wantsHtml/projectBindings/assertRevokeConfirmation`
  从 `admin.ts` 抽出，两个面共用（防止 `confirm` 规则在两处漂移）。
- **`src/admin-html.ts`**：新增 `AdminPageLinks` + `loopbackLinks(token)`；`adminToken` 变可选；
  链接表注入替代硬编码 `/admin/...`；`authHeaders()` 在无 token 时退化为 cookie 鉴权；
  `refreshPairing` 用 `withParam()` 安全拼 `ip`。**`loopbackLinks()` 让旧 URL 逐字节不变**。
- **`src/admin.ts`**：改用共享模块，行为不变（`browserUrl` 仍走 `/admin/bindings?...`）。
- **`src/bridge.ts`**：
  - `BridgeContext` 增可选 `webServer.register` / `webServer.protocol` / `connection.isAuthenticated`；
  - `registerGuiPages()`：传**真实 service 对象**（M17），`secure` 取自 `getOrigin()` 的协议；
  - admin 监听失败改为局部 try/catch（M18），GUI 路由照常注册；
  - 新增 `announce()`（`console.log` + 日志环），`stop()` 释放路由（`shutdownDisposers`）。

### 浏览器半边

- **`client/index.js`**：顶部新增「扫码配对」区块（`pairBox` + 真实 `<a href="/mobile-bridge/pair" target="_blank">`），
  `adminHint` 降级为兜底并新增 `adminTokenHint`；zh/en 词典同步；
  测试内省 `BUNDLE`/`NS` 与 `formatFingerprint` 的契约（`__test.FIELDS`）不受影响。

## 5. 验证

| 项 | 结果 |
|---|---|
| bridge 全量单测 | **186/186**（新增 `web-pages.test.mjs` 17 例、`client-bundle` 增 2 例） |
| `tsc -p tsconfig.build.json` | exit 0，`lib/` 重建后 0 处 `.ts` 残留 |
| `tools/bridge-probe/admin-api-check.mjs` | **35/35**（loopback 面无回归） |
| 隔离环境真实安装 | `dsh plugin --profile web add <repo>/packages/dsh-mobile-bridge` → bundles 自动含该包 |
| 真实 `dsh web` 启动输出 | 见下方 §6 |
| `/mobile-bridge/pair`（launch token 换 cookie 后） | 200，32 453 B；一次性码、二维码库内联、IP 选择器全在；无 token 泄漏 |
| `/mobile-bridge/bindings` | 200，13 268 B；空态 + 二次确认 DOM 齐全 |
| `?format=json` | 200，`{hostId, items:[]}` |
| 无 cookie 访问 | 401（与 DSH 文案一致） |
| headless Edge（CDP） | 二维码真实生成 `220x220` canvas；倒计时走动；IP「192.168.1.6 (推荐)」 |
| GUI 内同源 fetch | `/mobile-bridge/pair` 与 `/bindings` 均 **200**（侧边栏「插件」里的链接可直接跳） |

## 6. 启动输出（实测）

```
[mobile-bridge] mobile-bridge admin (loopback only): http://127.0.0.1:3781/admin/bindings?format=html&token=1XEE…
[mobile-bridge] pairing QR in the DSH Web UI: http://127.0.0.1:3931/mobile-bridge/pair
dsh web: http://127.0.0.1:3931/?token=…
```

## 7. 踩坑（都已写成 facts）

- **M13** `ctx.logger.info` 无可见出口 → 必须 `console.log`。
- **M15** `authorizeIndex` 只在 `/` 上铸造 cookie → 子路径只能校验。
- **M17** service 方法是原型方法，取出裸调用会丢 `this`（`reading 'has'`）。
- **M18** 可选监听失败不能让 `start()` 整体抛出，否则 GUI 路由与配对码一起消失。
- 测试层面：鸭子类型的 `{ register }` 桩**抓不到** `this` 丢失，必须用真正依赖 `this` 的假类。

## 8. 运行手册

```powershell
# 构建
node node_modules/typescript/lib/tsc.js -p packages/mobile-protocol/tsconfig.build.json
node node_modules/typescript/lib/tsc.js -p packages/dsh-mobile-bridge/tsconfig.build.json

# 单测 / 既有验收
node packages/dsh-mobile-bridge/test/web-pages.test.mjs
node --test packages/dsh-mobile-bridge/test/*.test.mjs   # 需可写 .tmp；沙箱下会被拒
node tools/bridge-probe/admin-api-check.mjs

# 真实安装 + GUI 验收（隔离 DSH_HOME，不要用 ~/.dsh）
$accept = Join-Path $env:TEMP 'mb-gui-accept'
$env:DSH_HOME = Join-Path $accept 'home\.dsh'
dsh plugin --profile web add <repo>/packages/dsh-mobile-bridge
dsh --profile web --port 3931 --no-open    # 记下 stdout 的两行 [mobile-bridge] 与 dsh web URL
```

## 9. 风险与未完成

1. **配置改动仍需重启 DSH**（bridge 启动期快照配置）；页面已明示。
2. **`/mobile-bridge` 前缀是独占的**：同一 DSH 里装两个 bridge 实例会因重复路由在启动期抛错
   （已 catch + warn，不会崩，但第二个实例没有 GUI 页）。
3. **未做热重载**：路由随 bridge `stop()` 释放，但配置里的 `adminPort` 仍要重启才能换。
4. **真机扫码仍未验收**：二维码页面与手机端 `expo-camera` 都只是逻辑/模拟器级；
   本轮只证明"电脑侧有可点、可扫的页面"。
5. **DSH 升级需复核**：`authorizeIndex` 的 pathname 限制、logger exporter 行为、service 原型方法
   这三条都绑定 `0.2.1-rc.2`，升级后先跑 §8 的单测与真实验收。
