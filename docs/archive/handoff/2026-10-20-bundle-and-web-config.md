# 2026-10-20 · 插件打包化 + DSH Web 配置页 + 设备管理页 + admin token

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

## 1. 元信息

| 项 | 值 |
|---|---|
| 日期 | 2026-10-20（Asia/Shanghai） |
| 代码提交 | 未提交（工作区改动，含上一里程碑遗留的未提交内容） |
| DSH 版本 | `0.2.1-rc.2`（本机全局安装） |
| Node / pnpm | v24.18.0 / 11.7.0 |
| 触发 | 用户：「当前 web 是不是还没有配套的设置页面?」→「都做」 |
| 状态 | ✅ 全部实现并真实验证；本机用户 profile 未被触碰 |

## 2. 完成度

| 交付 | 状态 | 证据 |
|---|---|---|
| bridge 可被 `dsh plugin add` 自动识别 | ✅ | 隔离 `DSH_HOME`：无 warning、bundles 自动含 `@dsh-mobile/bridge`、`--dump-config` 出现独立层 |
| protocol 构建产物（`lib/*.js` + `.d.ts`） | ✅ | `tsc -p tsconfig.build.json` exit 0；`lib/index.js` 17 处 `.js`、0 处 `.ts` 残留 |
| DSH Web 配置页 | ✅ | Edge headless + CDP：Plugins → `@dsh-mobile/bridge` 详情内渲染，0 console error |
| 配置页保存生效 | ✅ | 页面改 port 3799 → 保存 → profile `cordis.patch.yml` 写入 → 重启后监听 3799（LAN IP） |
| 设备管理页（列表/解绑/整机吊销/二次确认） | ✅ | `admin-api-check.mjs` 35/35；真实浏览器截图；CDP 验证二次确认门控 |
| admin token 鉴权 | ✅ | 无 token 401 / 错 token 401 / Bearer 200 / query 200 / loopback 优先 403 |
| probe + e2e 适配 token | ✅ | `bridge-probe.mjs`、`mobile-e2e/lib/admin.mjs` 均从 `<dataDir>/admin.token` 懒读取并重试 |
| 文档同步 | ✅ | protocol §14.2、security §13/§17.2、implementation-facts §M、README、changelog |

## 3. 变更

### Host 侧

- `packages/dsh-mobile-bridge/package.json`：去 `private`；加 `engines.dsh`、`dsh.bundle.patch`、
  `dsh.client.platform`、`main/types → lib/`、`exports["./client"]`、`files`、`schemastery` 运行时依赖。
- `packages/dsh-mobile-bridge/src/index.ts`：**改为纯命名导出**（关键，见 §4.1）。
- 新增 `src/config.ts`：schemastery `Config`，7 个可编辑字段标 `.volatile()`，5 个基础设施字段不标。
- 新增 `cordis.patch.yml`：entry `id: mobile-bridge`、`name: '@dsh-mobile/bridge'`，默认 port/admin。
- `src/types.ts`：新增 `readConfigField()` / `plainBridgeConfig()` 解包 volatile 访问器。
- `src/bridge.ts`：构造时快照解包后的配置。
- `src/admin.ts` / `src/admin-html.ts`：token 鉴权、`renderBindingsHtml()`、`renderUnauthorizedHtml()`、
  二次确认层、服务端可选 `confirm` 校验。
- 新增 `src/admin-token.ts`：`<dataDir>/admin.token` 原子写入 + 0600。

### 浏览器半边

- 新增 `packages/dsh-mobile-bridge/client/index.js`：手写 `window.__ModuleLoader__.load({id, factory})`
  CJS 包装（仓库无打包器），注册 `plugins.bundle.config`（key = 包名），内嵌 zh/en 词典。

### 工具与构建

- `packages/mobile-protocol/tsconfig.build.json` + `packages/dsh-mobile-bridge/tsconfig.build.json`。
- `tools/bridge-probe/admin-api-check.mjs`（35 项真实 HTTP 检查）、`admin-page-render.mjs`、
  `admin-page-visual-diff.mjs`。
- 测试：`test/client-bundle.test.mjs`（8）、`test/plugin-entry.test.mjs`（5）。

## 4. 决策（含踩坑）

### 4.1 纯命名导出（不写 `export default`）

`cordis-plugin-loader` 的 `unwrapExports()` = `module.default ?? module`。首版写了
`export default { name, inject, apply }`，于是 `Config` 永远不可见 → `dsh-settings` 无 namespace →
浏览器半边的 `whileServed()` 从不触发 → **配置页静默消失**（无报错、无日志）。官方插件全部纯命名导出。

### 4.2 volatile 字段必须先解包

schemastery `.volatile()` 的字段在运行时是 `{ get() }` 访问器（不是值）。直接 `config.port ?? 3780`
得到对象 → `server.listen(object)` 失败 → 端口不监听，且错误被 `apply` 的 catch 吞进 logger。
官方写法是 `config.x.get()`；本项目在构造时一次性 `plainBridgeConfig()` 快照（改配置需重启，页面已说明）。

### 4.3 `plugins.bundle.config` 不注入 `form`

只有 row/item 详情页由 `formFor()` 注入 `form`；bundle 级配置页必须自己
`ctx.configForms.get("<entry id>")`。且 settings namespace **就是 entry id**，两边必须完全一致。

### 4.4 主题 token 必须用真实名称

首版用了 `--dsw-alias-fill-l1` / `--dsw-alias-state-business-primary`（不存在）。`var(..., fallback)`
静默回退 → 深色主题下白底 + 近白文字，输入内容不可见。真实 token 见 facts §M11；
`test/client-bundle.test.mjs` 里有一条「token 必须在已验证名单内」的守卫。

### 4.5 浏览器 bundle 不引入打包器

仓库没有 tsdown/rollup。官方 `lib/client.js` 的形态就是 CJS 包一层 `__ModuleLoader__.load`，
手写即可；只允许 `require` 平台白名单模块。代价是没有类型检查，因此用契约测试兜（格式/id/key/
namespace/白名单模块）。

## 5. 源码核实

见 `docs/shared/implementation-facts.md` §M（12 条，逐条标注 ✅源码确认 / ✅已运行验证），关键文件行号：

- `dsh-plugin-manager/lib/index.js:322-350`（reconcile 自动加 bundle）
- `cordis-plugin-loader/lib/index.js:666-672`（unwrapExports）
- `dsh-settings/lib/index.js`（`schema(entry)`、`describe()` ns=entry.options.id、`volatileForm`）
- `dsh-client-ui-plugin-manager/lib/client.js:2964`（bundle.config 无 form）
- `dsh-subagent/lib/index.js:3002,3026`（`config.x.get()` 官方写法）
- `dsh-client-modules/lib/index.js`（`exports["./client"]`、`/plugins/??…` 组合 URL）

## 6. 证据

| 证据 | 位置 |
|---|---|
| 单测 61/61 | `node --test packages/dsh-mobile-bridge/test/*.test.mjs` |
| admin API 35/35 | `node tools/bridge-probe/admin-api-check.mjs` → `.tmp/admin-api-check/` |
| 设备管理页截图 | `.tmp/admin-api-check/bindings.html` + 本会话截图 |
| 配置页截图 | 本会话（Plugins → @dsh-mobile/bridge） |
| 安装/自动识别 | 隔离 `DSH_HOME`（`%TEMP%\webcfg-accept2`），已清理 |
| 配置生效 | profile `cordis.patch.yml` 写入 `port: 3799`；重启后 `Get-NetTCPConnection -LocalPort 3799` 监听在 LAN IP |

## 7. 运行手册

```powershell
# 构建
node node_modules/typescript/lib/tsc.js -p packages/mobile-protocol/tsconfig.build.json
node node_modules/typescript/lib/tsc.js -p packages/dsh-mobile-bridge/tsconfig.build.json

# 单测 / 契约
node --test packages/dsh-mobile-bridge/test/*.test.mjs
node tools/bridge-probe/admin-api-check.mjs

# 隔离环境里的真实安装 + Web 验收（不要用 ~/.dsh）
$s = Join-Path $env:TEMP 'accept'; $env:DSH_HOME = Join-Path $s 'home\.dsh'
dsh plugin --profile web add <abs path to packages/dsh-mobile-bridge>
dsh --profile web --port 391x --no-open     # 打开打印的 token URL
# 侧边栏「插件」→ @dsh-mobile/bridge → 配置页
```

## 8. 风险与未完成

1. **配置改动需重启 DSH**：bridge 在启动时快照配置（TLS 监听、host 身份、窗口大小都是启动期参数）。
   页面已明确说明；未做热重载。
2. **host 级配置不可在页面编辑**：`host` / `adminHost` / `dataDir` / `dshVersion` / `pairTtlMs`
   故意保持 config-file-only（改错会让主机从 LAN 消失）。
3. **admin token 挡不住同用户进程**：同机同用户可读 `<dataDir>/admin.token`，与可读 `bridge-state.json`
   属同一信任级。见 security.md §17.2。
4. **DSH 升级需复核**：facts §M 的 12 条都绑定 `0.2.1-rc.2`；升级后先跑契约测试与本文 §7。
5. **未提交**：本轮改动与上一里程碑遗留改动混在同一工作区，提交时需分开。

## 9. 起手步骤（下个会话）

1. 读本文件 + `implementation-facts.md §M`。
2. `node --test packages/dsh-mobile-bridge/test/*.test.mjs` 确认基线 61/61。
3. 若要继续：P3 Gateway（`docs/archive/design/p3-selfhost-gateway.md`）或真机验收（`docs/archive/reports/p2-report.md §6`）。
4. 顺手可做：把 `start-emulator`/`dev-ui` 之外的验收命令合并成一个 `pnpm accept` 脚本。

## 10. 未完成与进程状态

- 本会话内启动的临时 `dsh` 进程、Edge headless 实例、临时 `DSH_HOME` 均已清理（见 §6）。
- 用户自己的 `~/.dsh/profiles/web` 与 3080 端口的 Web GUI **未被修改**。
