# Bridge 验证工具

## 隔离宿主与托管链路

```powershell
node tools/bridge-probe/phase-a-host.mjs --runtime-root <DSH-安装目录>
node --test tools/bridge-probe/phase-*.test.mjs
```

宿主探针检查已安装 DSH 的 controller 行为，测试夹具覆盖库存、控制协调、原操作和恢复。生成证据留在忽略的运行目录。生产启用按[准入与验收](../../docs/shared/platform.md#生产准入与验收)核对实际部署及宿主能力。

固定 owner 探针由 `pnpm test` 和 `pnpm verify` 执行，也可用 `pnpm test:bridge:probe` 单独运行。使用仓库的 Node.js 工具链和已安装的工作区依赖，Gateway 在随机 loopback 端口启动，Bridge 使用临时历史目录和 provider 夹具。探针验证整域认领、签名策略、手机绑定和租约、`mobile/v3` 握手、Bridge 重启恢复以及 provider 丢失后的拒绝，全程无需安装 DSH 或连接真实 Tailnet。[固定 owner 探针](phase-c-fixed-owner-integration.test.mjs)

```powershell
node --test tools/bridge-probe/phase-c-fixed-owner-integration.test.mjs
```

### 端侧技能安装

[安装联调](p1e-skill-install.test.mjs)同样由 `pnpm test:bridge:probe` 执行，需要先构建 Bot Runtime 的 `lib`（`pnpm verify` 已包含）。Gateway 使用临时 SQLite、密钥、自签证书和随机端口的 HTTPS。两台虚构主机走 Bridge 的资源通道和 `startHostSkills`，一个虚构节点走 Bot Runtime 的投影与授权。DSH 注册表和 Agent 列表是内存夹具，本地策略直接注入。合成技能名只是测试数据，不读取本机同名技能。覆盖多块下载、重复块、断点、篡改、错误密钥、过期许可、忙碌与未知忙闲、重新发现失败、回报丢失、重启恢复、各阶段撤权、例行策略续期、精确依赖和未协商 `resources/v1` 的旧端。

### 双向更新与撤销

[生命周期联调](p1f-skill-lifecycle.test.mjs)由同一命令执行，与上节共用 [探针夹具](skill-probe-fixture.mjs)。在临时受控根上运行 Bridge 编辑区，macOS 用真实文件监听，另用无事件的监听器验证扫描补漏。覆盖编辑器式保存合并为一次上传、发布后回装不再上传、重启补扫、受控根拔出与替换、不可读目录、敏感文件、链接、越界和超限的脱敏原因，两台主机同基线并改及三方确认，个人副本跟踪上游、忽略一次更新和撤权，回退中断续传，本机卸载回报丢失后重启补报、旧回报和缓存许可不能复活、恢复，全局下架时忙碌主机延后清理、重启不复活和恢复上架，Bot 回退与移除后不回落同名公共技能，上传响应丢失经原操作对账，以及回退下载中和移除执行前撤权、恢复授权后完成。另从 P1-E 提交 `14b9a6d` 的已跟踪构建加载旧消费端，验证其按安装处理回退、跳过移除且停止提供。

### 验收与回退

[验收联调](p1g-acceptance.test.mjs)由同一命令执行，复用上述夹具。[探针夹具](skill-probe-fixture.mjs)的 `legacyBuild` 用 `git archive` 取出 P1-E（`14b9a6d`）和 P1-F（`7562605`）提交的已跟踪 protocol、Gateway、Bridge、Bot Runtime 构建，以及按需的 App 源文件，放入临时目录。进程内解析钩子让其中的 `@dsh-mobile/protocol` 指向同一提交，其余依赖按工作区包解析。[HTTPS 夹具](../../packages/gateway/test/skill-https-fixture.mjs)可换用旧 Gateway 程序，并用 `reopen` 在同一库文件上切换程序。覆盖范围：

- **旧端混用**：两版 Bridge、P1-E Bot Runtime、P1-F 与当前 App 解析器对接 v23 Gateway。
- **离线补齐**：离线期间多次发布、下架和恢复上架，上线后只下载并回报最终版本一次。
- **安装失败与回退**：安装失败保留上一版，与本人回退分开记录。
- **授权收回**：账号、成员、端点、授权代次和节点授权分别撤销后，在 Gateway 侧验证停用。
- **原入口恢复**：停用受管同步或本机卸载后，原入口和其他 Agent 入口恢复可用，原目录的字节、权限和 mtime 不变。
- **状态丢失补装**：只补装一次，不恢复已卸载或已下架的项。
- **回退演练**：v23 → v22 的回退前检查与成对备份恢复。

### 个人技能库模式

[库模式联调](p1h-library.test.mjs)由同一命令执行。Gateway 用临时 SQLite 和随机端口的 HTTPS，开启 `skillLibrary`。两个库模式 Bridge 各有临时用户根与私有根，其中一个用户根是软链，走真实的 `library` 通道和主机签名。节点用签名请求读取 `inventory`。审批由模拟的 DSH 工具流程放行一次。覆盖接管与备份、同名同内容认作已装、同名不同内容冲突且本地不被覆盖、修改自动发布且落地后不再上传、同基线并改先到先发布、选择 Gateway 版后两份都可取回、单目录删除待确认后经确认下架与恢复、拔盘暂停且不发请求、Gateway 停机时文件不变、修改种类不出新版本且 `inventory` 显示两机已装，以及库模式关闭的 Gateway 搭配库模式 Bridge 时显示不支持、P1 原路径 Bridge 对库模式 Gateway 照常拉取。

[E01 安装版演练](e01-installed-drill.mjs)不在 `pnpm verify` 中，须设置 `DSH_SKILL_RUNTIME_ROOT` 和经本人确认的空目录 `CETUS_E01_ROOT`，命令见 [Bridge 开发](../../docs/bridge/development.md#受管技能同步)。

> 已移除随 `mobile/v2` 废弃的独立探针脚本（原 `bridge-probe.mjs`、`admin-api-check.mjs`、`admin-page-render.mjs`、`pairing-fixture.mjs`）。
> 下文 `## 测试实例说明` 中若有提及，均只针对当前宿主夹具规则。

## 多端调度基线

从仓库根目录用 Node.js 24 执行。`$runtime` 指向受信任的 DSH 安装包根，须含该版本实际使用的 `node_modules/@deepseek-ai`。以下为 Windows npm 全局安装示例。使用现有工作区依赖和匹配的 Bridge、protocol 产物，无需启用或重启插件。

```powershell
$runtime = Join-Path $env:APPDATA 'npm/node_modules/@deepseek-ai/dsh'
node tools/bridge-probe/phase-a-host.mjs --runtime-root $runtime
node tools/bridge-probe/managed-skills.mjs --runtime-root $runtime
node --experimental-transform-types tools/bridge-probe/resource-baseline.mjs
```

- [宿主探针](managed-skills.mjs)加载实际 controller、Skill 注册表、工具插件及工具执行准备逻辑，使用仓库 Bridge 的 `lib`。从已鉴权后的派发函数开始，模拟 Agent、历史和权限回调。两个虚构 Skill 仅含固定文本。不读 profile、真实 Skill 或会话，不启动模型。输出包版本、入口 SHA-256 和断言结果。`managedExecution: unproven` 表示工具守卫覆盖范围有限，不能据此开放受管写入。
- [节点探针](resource-baseline.mjs)通过当前进程的模块解析钩子加载工作区协议和 Bot 源码。未使用的 GitLab、CTeam API 用调用即报错的替身隔离。权限、DNS 和 Vault 用内存夹具。`push` 表示现有手动同步请求了推送，未连接 Git 远端。两个脚本断言失败时退出非零。升级后若观察变化，先核对实际加载版本和行为，再调整基线。

协议、Bridge、App 和 Gateway 旧行为另用以下回归验证。服务使用临时目录和随机回环端口。

```powershell
node --test --test-isolation=none --test-reporter=spec `
  packages/mobile-protocol/test/bot-dsh.test.mjs packages/mobile-protocol/test/bot-app-connections.test.mjs packages/mobile-protocol/test/bot-phase1.test.mjs `
  packages/dsh-mobile-bridge/test/bot-dsh.test.mjs packages/dsh-mobile-bridge/test/command-catalog.test.mjs packages/dsh-mobile-bridge/test/pending.test.mjs `
  packages/dsh-mobile-bridge/test/pending-freshness.test.mjs packages/dsh-mobile-bridge/test/sessions.test.mjs `
  apps/mobile/test/bot-dsh-view.test.mjs apps/mobile/test/store.logic.test.mjs apps/mobile/test/bot-cache.test.mjs tools/bridge-probe/phase-c-fixed-owner-integration.test.mjs
node --test --test-isolation=none --test-name-pattern='Bot DSH grants' packages/gateway/test/platform-bots.test.mjs
```

可另跑 [Bot 传输夹具](../../packages/bot-runtime/test/dsh-transport.test.mjs)。需要 `openssl`、`ws` 和节点的 `lib`。以下只选回环测试，跳过含容器监听的用例。工作区依赖齐全时直接执行最后一行并去掉 `--import $url`。节点未链接共享协议时，临时映射仅在该 Node 进程内生效。

```powershell
$hook = 'import {registerHooks} from "node:module";import {pathToFileURL} from "node:url";registerHooks({resolve(id,ctx,next){return id==="@dsh-mobile/protocol"?{url:pathToFileURL("packages/mobile-protocol/lib/index.js").href,shortCircuit:true}:next(id,ctx)}})'
$url = 'data:text/javascript;base64,'+[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($hook))
node --import $url --test --test-isolation=none --test-reporter=spec --test-name-pattern='^(direct |relay (?!is an authenticated))' packages/bot-runtime/test/dsh-transport.test.mjs
```

## 测试实例说明

probe 会在临时 dsh 的 profile patch 中把 shipped `standard` agent preset 的 `tool-ask-user` 覆盖为
`mode: timed`（其余 preset 配置原样复制），以便用真实 DSH 触发 `timeout: 1` 的 timed 提问，验证
open→continued 迁移与 `userQuestions.answer` 路径。该覆盖只作用于 probe 拉起的临时实例，不改用户 profile。

## 产物

- `.tmp/bridge-probe/progress.log`：逐步进度
- `.tmp/bridge-probe/evidence.log`：关键帧/响应证据（token 已脱敏）
- `.tmp/bridge-probe/result.json`：机器可读的场景矩阵与清理结果
