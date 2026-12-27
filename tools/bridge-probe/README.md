# Bridge 验证工具

## RC1 安装与环境预检

当前目标为 `@deepseek-ai/dsh@0.4.0-rc.1`，随附 `@deepseek-ai/cordis@4.3.0` 和 `@deepseek-ai/dsh-session-persistence-jsonl@0.4.0-rc.1`。[安装检查](runtime.mjs)核对包名、精确版本和真实路径。三份包声明以及 Cordis、JSONL 的入口文件必须位于同一 DSH 安装根内。缺失或错配时停止，切勿从另一套安装拼装依赖或授予版本豁免。

从已构建 Bridge 与 protocol 的隔离源码根运行以下回归。测试仅使用临时目录和模拟网络。

```powershell
node --test tools/release/bridge-runtime.test.mjs tools/bridge-probe/m1-field.test.mjs
```

在已获授权的目标环境中，将 `$profileDir` 设为待检查的 profile 目录。以下命令会读取其中的 `cordis.patch.yml`、扫描历史目录并访问配置平台的 `/api/v1/trust/keys`。

```powershell
node tools/bridge-platform-preflight.mjs --profile "$profileDir"
```

[预检](../bridge-platform-preflight.mjs)接受 `--profile 路径` 和 `--profile=路径`。省略时先查 `DSH_PROFILE_DIR`，再用环境变量 `HOME` 下的 `.dsh/profiles/web`。脚本按单引号格式提取平台地址、ID、`runtimeRoot` 与 `platformHistoryRoot`，并比对源码与已编译 Bridge 的版本要求。退出码 `2` 表示未找到补丁或未识别平台配置，`1` 表示存在阻断，`0` 时仍须核查警告和实际准入状态。

切换持久层须[冷启动并核验](../../docs/bridge/development.md#切换到-v3-与部署前置检查)。`--admin` 额外读取 `HOME` 下的 `.dsh/mobile-bridge/admin.token`，访问固定的 `127.0.0.1:3781/admin/debug`。只有目标实例确实使用这组路径和端口时才加此参数，`--profile` 不会改变它们。

[M1 现场核对](m1-field.mjs)用 `--template` 查看输入，用 `--read-only expected.json observed.json` 比对本地文件和采集证据。`consistent-for-review` 仅供复核，输出始终为 `authorized: false`。[移动端联调入口](../mobile-e2e/lib/dsh.mjs)在写补丁和启动前复核安装。指定 `DSH_BIN` 时须指向该安装的 `lib/bin.js`，失效后不会改用另一套 CLI。

## P3 宿主切换探针

以下为 RC1 的验证入口，尚未在 Linux 重跑。此前记录的[安装、切换与恢复结果](../../docs/shared/implementation-facts.md#p3-宿主切换与恢复)仅适用于 DSH `0.3.0-rc.4`。探针会在隔离进程中主动制造崩溃，仅在一次性 Linux 副本中运行，不能指向在用 profile。它未加入 `pnpm test`，结果不授予升级权限。

准备一个干净的同基线副本，使用 Linux 本地文件系统。用 Node.js 24.22.3 和 pnpm 11.7.0，在独立目录安装上述 RC1 官方包及生产依赖，禁用安装脚本。`$LAB/cli` 为含 `lib/profile-boot.js` 的 DSH 包根，须含同版插件管理器和 `dsh-app-boot`。使用单独的 HOME，`node` 与 `pnpm` 在同一工具目录。系统需有 GNU tar、iproute2、util-linux、`/proc` 和非特权用户命名空间支持。缺少隔离能力时停止，不在本机网络降级运行。

```bash
# 在一次性副本根目录，LAB 指向含 home、node/bin 和 cli 的独立绝对路径
env -i HOME="$LAB/home" PATH="$LAB/node/bin:/usr/bin:/bin" pnpm install --frozen-lockfile
env -i HOME="$LAB/home" PATH="$LAB/node/bin:/usr/bin:/bin" bash tools/bridge-probe/p3-namespace.sh "$LAB/cli"
```

- [入口](p3-namespace.sh)新建用户、挂载、网络、PID 命名空间，私有挂载测试域名映射，只有回环和 `100.80.1.9` 虚拟网卡，无默认路由。子进程完全退出后命名空间销毁。该网卡只验证本地 TLS 与路由条件，未入网 Tailscale。
- [包源](p3-registry.mjs)只在回环提供固定包。基线取仓库构建，内部协议的工作区引用在临时清单中改为具体版本。候选从临时 TS 源码编译，修改版本和健康响应标记。[测试版本](p3-versions.mjs)按基线补丁号递增，依次模拟正常升级、导入失败、激活失败、下载失败和启动中断。临时包仅供隔离测试，不使用正式发布签名。
- [主探针](p3-host.mjs)启动[真实 HTTPS 测试平台](p3-gateway-fixture.mjs)和三套独立 HOME，分开验证带热更新、无热更新和版本目录。每个[子进程](p3-profile.mjs)用 RC1 的 `runProfile` 启动，核对 `profileContext.installAnchor`。提供方就绪时检查 JSONL 原生删除能力和 `reserveDeletion` 接口。网络拦截、记录加载来源及改名后自终止都只用于测试进程。用 `fixture.interrupted` 分别验证数据目录只读、收到新策略时的启动中断。空会话由探针直接调用控制器或独立的 JSONL 后端创建，不提交提示词，不调用模型。
- 终端首行给出随机的 `.tmp/p3-host.*`。核查 `events.jsonl` 的序号、单调耗时、`complete` 和进程退出码，失败运行也保留已记录的步骤。只导出复核过的事件和摘要。**整个目录含临时身份、管理员令牌及数据库**，不要打包、上传或复用。实验结束后按临时数据处理。

### P3-A 市场安装和升级

在上述一次性副本和私有网络内另跑以下命令。还需 Git、`git http-backend`、RC1 的插件市场及索引解析包。不要指定开发工作区、在用 CLI 或真实链接目标。

```bash
env -i HOME="$LAB/home" PATH="$LAB/node/bin:/usr/bin:/bin" bash tools/bridge-probe/p3-namespace.sh "$LAB/cli" market
```

[市场夹具](p3-market.mjs)调用[产品构建](../release/bridge-stage.mjs)生成三个测试版本，只在临时仓库创建提交。用临时密钥签名目标清单并离线复核，由 DSH 正式解析器核对原始 GitHub 安装规格。传输测试把仓库 URL 换成回环服务，保留提交、目录和版本，重新序列化的测试索引未签名。两个主机场景各用独立测试平台，测试 Git 分支索引、直接 HTTPS 索引、子目录安装、同源更新和热更新关闭后的重启。夹具另造不兼容、浮动分支、错误目录和激活异常，不修改用户配置或正式版本。宿主进程调用插件管理器模拟本机确认，未操作图形界面。

核查 `git-ready` 中的身份、业务握手、配置和会话摘要，核对 `signed-install` 中两次静态目录比对，以及 `link-target` 的原目录依赖。停机 `remove` 后单独核验并移走残留软链接，`add` 显式指定测试依赖源。`market` 模式退出时从新建的实验目录移除临时 Git、密钥和测试 profile，只留事件记录。异常中断仍需检查残留。[此前市场实测](../../docs/shared/implementation-facts.md#p3-a-原生市场)只说明旧宿主行为。正式发行、签名与本机确认另按[市场发行规范](../../docs/releases.md#bridge-原生市场发行)核验。

## 隔离宿主与托管链路

固定所有者和共享模式用例通过[同一套宿主夹具](platform-app-rpc-fixture.mjs)模拟 RC1 的空会话、环境和 `sessionController.events`。App 刷新最新历史时，Bridge 向宿主传入会话地址并省略 `throughSeq`。共享模式另检查撤权后请求无法进入宿主，独立分叉仍可读取。生产启用按[准入与验收](../../docs/shared/platform.md#生产准入与验收)核对实际部署及宿主能力。

固定 owner 探针由 `pnpm test` 和 `pnpm verify` 执行，也可用 `pnpm test:bridge:probe` 单独运行。使用仓库的 Node.js 工具链和已安装的工作区依赖，Gateway 在随机 loopback 端口启动，Bridge 使用临时历史目录和 provider 夹具。探针验证整域认领、签名策略、手机绑定和租约、`mobile/v3` 握手、Bridge 重启恢复以及 provider 丢失后的拒绝，全程无需安装 DSH 或连接真实 Tailnet。[固定 owner 探针](phase-c-fixed-owner-integration.test.mjs)

```powershell
node --test tools/bridge-probe/phase-c-fixed-owner-integration.test.mjs
node --test packages/dsh-mobile-bridge/test/phase-d-gateway-integration.test.mjs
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

## 多端调度基线

**历史复现。** `phase-a-*` 与 `managed-skills.mjs` 保留原宿主接口和断言，仅供对照[原基线](../../docs/shared/implementation-facts.md#mac-上的宿主与消息受理)。这些脚本不用于判定 RC1 兼容性。复现时使用对应提交、配套的 Bridge 与 protocol 产物及独立的旧版宿主副本。`$runtime` 指向该副本的包根，须含原版本实际使用的 `node_modules/@deepseek-ai`。从对应仓库根目录用 Node.js 24 执行，切勿指向在用实例。

```powershell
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

原独立探针 `bridge-probe.mjs` 已移除，旧记录中的 `timeout: 1` 和下列产物仅供历史查证。当前[移动端联调](../mobile-e2e/lib/dsh.mjs)仅在显式启用 `timedAskUser` 时，为临时实例生成 `tool-ask-user` 的 `mode: timed`、`timeout: 30` 补丁。使用前核实隔离的 `DSH_HOME`、身份与端口。启动代码会继承调用进程的 `DSH_HOME`，不会自动隔离凭据。

## 产物

- `.tmp/bridge-probe/progress.log`：逐步进度
- `.tmp/bridge-probe/evidence.log`：关键帧/响应证据（token 已脱敏）
- `.tmp/bridge-probe/result.json`：机器可读的场景矩阵与清理结果
