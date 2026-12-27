# 三模块独立版本与发布

状态：当前规范。monorepo 内分别发布 DSH 插件、Android App 和 Gateway；根包及共享 protocol 不形成第四个产品发布。

## 版本与 tag

| 产品 | 包 | 当前源码版本 | Tag |
| --- | --- | --- | --- |
| DSH 插件 | `@dsh-mobile/bridge` | 2.1.0 | `bridge/v2.1.0` |
| Android App | `@dsh-mobile/mobile` | 0.7.16 / versionCode 42 | `app/v0.7.16` |
| Gateway | `@dsh-mobile/gateway` | 0.2.0 | `gateway/v0.2.0` |

上表记录当前源码版本及对应 tag 命名，不表示已经创建 tag 或完成发布。实际创建 tag 要指向包含版本、构建产物与变更记录的已验证 commit；提交、Git 推送、tag、APK 上传和服务部署分别记录授权与结果。

产品变更及该版本的验证范围见 [Bridge CHANGELOG](../packages/dsh-mobile-bridge/CHANGELOG.md)、[App CHANGELOG](../apps/mobile/CHANGELOG.md)及 [Gateway CHANGELOG](../packages/gateway/CHANGELOG.md)。

三个产品分别按稳定 `X.Y.Z` 管理，不强制同步版本。独立发布命令目前只接受稳定版本；预发布标记需后续扩展工具。Android versionCode 单调递增；同一 versionName 的内部重建仍需更高构建号，正式发布 tag 不复用、不覆盖，已占用时升新的产品版本。

## 模块命令

从根目录执行：

```powershell
pnpm release:list
pnpm release:check
pnpm release:check app --json
```

检查包版本与运行时常量；App 另外检查 Expo 配置、构建号和现有生成 Android 工程；bridge/Gateway 已有 `lib/types.js` 时检查其中的编译版本。检查不会执行构建或证明旧 APK 的版本。

| 模块 | 构建 | 类型检查 | 测试 |
| --- | --- | --- | --- |
| bridge | `pnpm build:bridge` | `pnpm typecheck:bridge` | `pnpm test:bridge` |
| App | `pnpm build:app` | `pnpm typecheck:app` | `pnpm test:app` |
| Gateway | `pnpm build:gateway` | `pnpm typecheck:gateway` | `pnpm test:gateway` |

模块 build 会先构建 protocol。App build 调用 Windows PowerShell 生成 Release APK，需要 Android 工具链与签名；仅导出 JS 用 `pnpm --filter @dsh-mobile/mobile export:android`。共享协议改动需额外跑 `pnpm test:protocol` 和全部消费者测试。发布工具自测 `pnpm test:release`，文档检查 `pnpm docs:check`。

## 更新版本

版本命令默认只预览，显式 `--write` 才修改版本源：

```powershell
pnpm release:version bridge 2.0.1
pnpm release:version bridge 2.0.1 --write

pnpm release:version app 0.6.6 --android-version-code 20
pnpm release:version app 0.6.6 --android-version-code 20 --write
pnpm --filter @dsh-mobile/mobile prebuild

pnpm release:version gateway 0.1.0
```

这些是下一版本的示例，不表示需要同时发布。App 同步 package.json、app.json 和版本 fallback；bridge/Gateway 同步 package.json 与版本常量。更新后重建并检查跟踪的 `lib`，不直接修改生成 Android 工程或旧 APK。

运行时版本对齐仅修正元数据来源，不自动重启已安装插件/网关，也不覆盖手机安装包。

## 发布顺序

1. 只选择本次要发布的模块，更新其 CHANGELOG 和文档；列清共享协议、宿主及其他模块的兼容要求。
2. 更新版本元数据，按上述顺序构建、类型检查、测试。Android 另做 APK 版本/签名检查和对应真机验收；Gateway/bridge 做需要的宿主、连接或部署验证。
3. 记录测试环境、commit 基线、产物摘要、失败/跳过和剩余限制。构建产物与版本变更一起评审并提交。
4. 在已提交的干净工作区运行准备命令：

   ```powershell
   pnpm release:prepare bridge
   pnpm release:prepare app --json
   pnpm release:prepare gateway --ref HEAD
   ```

   每次只需为实际发布的模块执行。prepare 校验目标为当前 HEAD、工作区干净、commit 内版本一致以及 tag 尚未存在；输出精确 commit 与人工 tag 命令，不自动执行 Git 变更，也不自动运行测试。
5. 按输出为已验证 commit 创建对应模块的 annotated tag。推送、发布包、上传 APK 和部署是独立显式动作。

prepare 的 `checks: not-run` 表示仅做版本/Git 预检，不是测试通过证明。未跟踪文件也会使发布准备失败；应先判断并整理文件，不能为通过预检自动删除用户文件。任意构建更新了产物都需提交后重新 prepare。

## 产品交付内容

- **bridge** 开发工作区保留 `workspace:*`。原生市场使用下述独立目录，安装与真实宿主验证见[插件指南](bridge/development.md#原生市场安装与升级)。
- **App**：已签名 APK、版本和构建号、摘要、离线签名更新清单。使用 [release:app](../tools/release/app-release.mjs) 在本地产生并自验清单，通过独立 App 发布密钥自动完成 APK 暂存、清单上传、校验和发布。Gateway 验证更新清单签名、APK 实际 `android:versionCode`、Android 包签名和预期证书。按[网关运维](gateway/operations.md#会话自动发布-app)配置 `CETUS_APP_RELEASE_KEY_FILE`、`apksigner` 与公钥信任。校验后记录操作 ID 并提交发布，立即走匿名更新检查和下载，比对签名与实际字节。没有自动发布密钥时可回退到 `/console/releases` 手动流程。撤回使用管理员 Web 会话和新操作 ID。响应丢失按原 ID 对账。
- **Gateway**：当前编译产物与 protocol 依赖、运行配置与部署资产。数据库迁移/备份、在线连接和凭据处理见[网关运维](gateway/operations.md)。

相关文件：[发布工具](../tools/release/module-release.mjs)、[版本检查测试](../tools/release/module-release.test.mjs)、[兼容规则](shared/compatibility.md)。

## Bridge 原生市场发行

**Bridge 2.1.0** 和现行工具仅接受 DSH `0.4.0-rc.1`。协议仍为 `mobile/v3`。旧制品不得重签、覆盖或通过版本豁免安装。上线前先按[网关运维](gateway/operations.md#升级中心和离线登记)核清旧候选和在途操作。

2026-12-27 已发布 [Bridge 2.1.0](https://github.com/Nomit8088/dsh-mobie-control/releases/tag/bridge/v2.1.0)。`bridge/v2.1.0` 指向[源码提交](https://github.com/Nomit8088/dsh-mobie-control/commit/bea6a3c18147a4b60844f5718fbb82a48d196632)。[市场索引](https://github.com/Nomit8088/dsh-mobie-control/blob/3eef289eb981328d662c5c7548ca2600f66bf1af/index.json)固定到 [Git 分发目录](https://github.com/Nomit8088/dsh-mobie-control/tree/9a3b3401dda74a5f87987e5633ddfd70dc4ca6d7/bridge)。安装前通过独立可信渠道核对发行公钥。清单有效期至 `2027-01-26T08:56:31.831Z`。

| 核对对象 | SHA-256 |
| --- | --- |
| 发行包，834,150 字节 | `8dfedce9b85f377f5d2b5e2c7fff45aed709e6c639017c1689942bbd89c262a5` |
| 签名清单 | `4d44ad0d1cae4309e700aefdd128e17e7aab27089973e92eaf728f21357a5859` |
| 市场索引原始字节 | `cfb73e5cf9bea20d162bd26d0978782f1310cdafdd19981139badedc0b370b8d` |
| 运行时安装树，算法见[版本观测](bridge/development.md#升级中心只读观测) | `fe71033e2672044903d4ddd73c8c5a6b3d23e77c6fb3e0767280b6b9d17a44ce` |

Windows 与 macOS 的独立编译结果一致。匿名下载后重新验签，核对压缩包、索引和提交，RC1 原生市场解析器确认安装规格。[生产 Gateway 兼容补丁](https://github.com/Nomit8088/dsh-mobie-control/commit/d0add23466988dcb4f0c71643857834cebba2e63) 在原有 `d19dd450` 基线上只更新 5 个运行文件。断网副本演练和停写备份完成后，正式登记签名通过，Bridge 分发源修订号为 2，发布操作已对账。App 仍为 0.7.17（43），切换前后匿名下载的完整 APK 摘要相同。目标主机结果见[正式切换记录](shared/implementation-facts.md#bridge-210-正式切换)。

**历史查证。** [Bridge 2.0.0 正式发行](https://github.com/Nomit8088/dsh-mobie-control/releases/tag/bridge/v2.0.0)面向 DSH `0.3.0-rc.4`。`bridge/v2.0.0` 标记[源码](https://github.com/Nomit8088/dsh-mobie-control/commit/2c78a6e5688190217de9b2a95eac9cb20745d6d5)。当时的 [cetus-market 索引](https://github.com/Nomit8088/dsh-mobie-control/blob/4bcbd610ff26934c7e9b5ff499ae9ec3a69a12ab/index.json)指向 `cetus-bridge` 分支中[独立编译的分发目录](https://github.com/Nomit8088/dsh-mobie-control/tree/41e55011397c893d80ae6266f53c046edca7fa0d/bridge)。该清单有效期至 `2027-01-25T06:08:17.082Z`，即使尚未过期也不适用于 RC1。保留的 `0.2.0` 分发提交 `6475dca4` 仅对应源码 `06d19458`，当时未签发或上架该版。

市场地址和本机操作见[安装与迁移指南](bridge/development.md#原生市场安装与升级)。已有开发链接时，先核实旧源码提交、链接实际指向和恢复材料。直接覆盖或移除后未检查残留链接就安装，可能破坏原工作区的依赖。先用一次性副本演练迁移，保留原目录及依赖。

发布者从核过版本、构建、类型与测试的干净源码开始，按冻结锁文件安装依赖。准备独立的发行工作目录 `$repo`，其父级不能混入工作区配置。在同一 GitHub 仓库的独立发行分支保留固定的 `bridge/`，提交中只放发行文件，勿混入源码根、安装钩子、软链或密钥。源码 tag 规则不变，另记源码与发行提交的对应关系。下列命令从源码根运行，均不会提交或上传。

```powershell
node tools/release/bridge-stage.mjs --out-dir "$repo/bridge"
if ($LASTEXITCODE) { throw 'Bridge build failed' }
```

[构建工具](../tools/release/bridge-stage.mjs)要求输出目录尚不存在。编译前检查 `engines.dsh`，再用项目的 TypeScript 配置重新编译协议和 Bridge。包内 `#protocol` 指向 `lib/protocol`，保留 DSH 的补丁、浏览器入口、导出与兼容条件，去掉安装脚本并固定直接生产依赖。输出失败请重新创建干净目录。

发布者审阅发行树并另行获准提交后，把发行提交的完整 40 位小写提交号赋给 `$commit`。用全新目录 `$out` 和[离线密钥](#bridge-与-bot-runtime-离线清单)，`$expires` 指定将来的 Unix 毫秒值。

```powershell
$issued = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$r = node tools/release/bridge-market.mjs prepare --repo $repo --commit $commit --issued-at $issued --expires-at $expires --out-dir $out | ConvertFrom-Json
if ($LASTEXITCODE) { throw 'Prepare failed' }
$tgz = Join-Path $out $r.filename
node tools/release/release-manifest.mjs sign --input "$out/body.json" --public-key-file $publicKeyFile --private-key-file $privateKeyFile --bridge-package $tgz --out "$out/signed.json"
if ($LASTEXITCODE) { throw 'Sign failed' }
node tools/release/bridge-market.mjs verify --repo $repo --commit $commit --input "$out/signed.json" --public-key-file $publicKeyFile --bridge-package $tgz --index "$out/index.json"
if ($LASTEXITCODE) { throw 'Verify failed' }
```

[市场工具](../tools/release/bridge-market.mjs)只读指定提交的 Git 对象。它核对包声明与编译后的 `lib/host-version.js`，`engines.dsh` 和 `supportedDsh` 均须为 `0.4.0-rc.1`。若只改包声明或混入旧编译产物，停止发行并从核实过的源码重建。

`prepare` 生成 `package/` 前缀的压缩包、单版本格式 1 的 `index.json` 和清单正文。v1 清单签名覆盖压缩包摘要和引用，引用的文件名为 `bridge-<发行提交>-<索引原始字节的 SHA-256>.tgz`。`verify` 用公钥检查有效期和签名，从提交重建索引，逐字节比较索引和解压后的完整归档。只认退出成功且 `verified: true` 的组合。严禁只凭文件名或索引信任新版本。

发布时先保证插件提交可拉取并保留旧提交，再按签名引用提供压缩包、独立分发签名清单并在 Gateway 登记。最后才把**原样**的索引放入 `cetus-market` 分支根，避免换行转换。索引与发行提交分开，索引引用固定提交，下一版本沿用同仓同路径。撤回时同步处理 Gateway 目录和市场索引，核查本地缓存与已安装实例。任何一个渠道的撤回都不会自动卸载插件。

本机确认前用独立可信公钥、可信本地 Git 对象和实际取得的三份材料重复 `verify`，不需要私钥。对照 `commit`、`version`、`reference` 和市场安装规格。安装后可附加 `--installed-dir $physicalDir`，显式传入静止的插件物理根，要求 `installedVerified: true`。拒绝路径软链、额外项、缺失或变化的文件。pnpm 普通硬链接按内容校验。`externalDependenciesVerified: false` 表示外部依赖仍须按宿主策略检查。此过程不自动接管 DSH 安装验签，不证明运行态或回退安全。

## Bridge 与 Bot Runtime 离线清单

登记制品引用和签名清单不会上传压缩包或镜像，也不会触发节点升级。Bot Runtime 清单独立于上面的版本和 tag 命令。发布后由管理员另行发起[单节点升级](gateway/operations.md#bot-单节点升级)。Bridge 仅供登记和观测。App 继续使用原有 APK 清单。

在隔离发布机上准备专用 Ed25519 密钥对。私钥文件存 PKCS#8 DER，公钥文件存原始 32 字节，均编码为单行、无填充的 base64url 文本。私钥文件仅发布者可读，放在仓库、Gateway 和节点运行环境之外。

1. 首次分发时由发布者计算**解码后 32 字节公钥**的 SHA-256 指纹，通过独立可信渠道交给管理员。经受控配置渠道向 Gateway 与各宿主机分发公钥，在两端独立重算并逐位比对。禁止从升级意图、清单或首次拉取响应自动采信发布公钥。以下命令读取待核对的公钥文件，指纹不含文本换行或编码字符。

   ```sh
   node -e "const s=require('node:fs').readFileSync(process.argv[1],'utf8').replace(/\r?\n$/, ''), b=Buffer.from(s,'base64url'); if(b.length!==32||b.toString('base64url')!==s)throw Error('invalid key'); console.log(require('node:crypto').createHash('sha256').update(b).digest('hex'))" /etc/cetus-upgrade-agent/release-public.key
   ```

2. Gateway 配置 `CETUS_RELEASE_PUBLIC_KEY` 为核对后的公钥文本，生产固定 `CETUS_BOT_REPOSITORIES=ghcr.io/nomit8088/cetus-bot`。代理在宿主机独立读取 `/etc/cetus-upgrade-agent/release-public.key`，使用不可被组或其他用户写入的普通文件。私有 GHCR 只给执行宿主机所需的包读取权限，发布者的推送凭据单独保管，Gateway 和运行容器均不接收 Registry 凭据。
3. 发布公钥由人工轮换。先暂停新操作，核清在途及未知操作，记录旧指纹和受影响的 Bridge、Bot 清单。离线生成新密钥并重复独立核验，协调更换 Gateway 配置与各代理公钥文件，重启相关进程。两端各固定一把发布公钥，旧签名不会自动续用。用新钥签发并自验新候选，按目录版本规则登记、发布，检查两端均认可后再开放升级。记录轮换时间、操作者和新旧指纹。平台 leaf 自动轮换不替代此步骤。

每个目标准备一份 UTF-8 JSON 正文，最多 64 KiB，不含 `sig` 或额外字段。下面是 Bot 示例，签发前按实际制品替换版本、目标、摘要、兼容约束和时间。

```json
{
  "v": "dshmobile/release-manifest/v1",
  "product": "bot-runtime",
  "version": "1.2.3",
  "target": "linux-amd64",
  "reference": "ghcr.io/nomit8088/cetus-bot@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "compatibility": { "protocol": "bot/v1", "capabilities": [], "minDatabaseVersion": 1 },
  "issuedAt": 1797811200000,
  "expiresAt": 1800403200000
}
```

- 版本为 `X.Y.Z`。时间为正整数 Unix 毫秒，要求 `issuedAt <= now < expiresAt`。`sha256` 为 64 位小写十六进制。
- Bot 版本以镜像内 [Bot Runtime 包元数据](../packages/bot-runtime/package.json)为准，`target` 匹配宿主机配置的 `releaseTarget`。从可信推送记录取得 GHCR 的 OCI digest，核对拉取后 `RepoDigests` 中的完整引用，`sha256` 填其摘要部分。镜像本地 ID、节点 JS 构建摘要都不能用作该值。精确匹配仓库，禁止 tag、通配符和路径前缀匹配。`sizeBytes` 可选，若提供须为正整数。`capabilities` 列出必要能力，无要求时显式传 `[]`。`minDatabaseVersion` 为最低数据库兼容版本正整数。离线工具不访问 Registry，也不验证运行中的镜像。
- Bridge 改用 `product: "bridge"`、`target: "npm"` 和 `compatibility: {"protocol":"mobile/v3","dsh":"0.4.0-rc.1"}`，可附 `capabilities`。引用只接受 `@dsh-mobile/bridge@<version>` 或 `https://github.com/Nomit8088/dsh-mobie-control/releases/download/bridge%2Fv<version>/<文件名>.tgz`（也接受 `.tar.gz`）。填入实际压缩包的 `sha256` 与必填的 `sizeBytes`。签发和离线验签都检查同一份包的字节数、摘要及包内 `package/package.json` 的 `name`、`version`、`engines.dsh`。使用普通 npm tar 条目，压缩大小最多 64 MiB，解压最多 256 MiB，拒绝链接和扩展头。包与清单即使声称同一旧版本，也无法通过[独立的目标版本校验](../packages/mobile-protocol/src/release-manifest.ts)。Gateway 使用同一精确目标验签。

从仓库根目录运行[离线工具](../tools/release/release-manifest.mjs)。以下变量分别指向已核对的公钥、私钥和本地制品。Bot 的 `--bot-repository` 应来自独立可信配置。Bridge 将两条命令中的 `--bot-repository ghcr.io/nomit8088/cetus-bot` 均替换为 `--bridge-package $tarball`。

```powershell
node tools/release/release-manifest.mjs sign --input body.json --public-key-file $publicKeyFile --private-key-file $privateKeyFile --bot-repository ghcr.io/nomit8088/cetus-bot --out signed.json
node tools/release/release-manifest.mjs verify --input signed.json --public-key-file $publicKeyFile --bot-repository ghcr.io/nomit8088/cetus-bot
```

[共享协议](../packages/mobile-protocol/src/release-manifest.ts)使用 UTF-8 编码的 `DSHMOBILE-RELEASE-MANIFEST-V1`、一个 LF 和 `platformCanonicalJson` 规范化正文作为签名输入。签发后追加 `sig: {"alg":"Ed25519","sig":"<64 字节签名的无填充 base64url>"}`，用独立公钥自验通过才写入新文件，拒绝覆盖。命令失败返回非零。登记时将签名 JSON 对象原样放入对应制品的 `manifest`，保持版本、目标、引用、摘要、大小及兼容约束一致，Bridge 使用 `kind: "package"`，Bot 使用 `kind: "image"`。参见[网关运维](gateway/operations.md#管理台发布与撤回)。
