# 三模块独立版本与发布

状态：当前规范。monorepo 内分别发布 DSH 插件、Android App 和 Gateway；根包及共享 protocol 不形成第四个产品发布。

## 版本与 tag

| 产品 | 包 | 当前源码版本 | Tag |
| --- | --- | --- | --- |
| DSH 插件 | `@dsh-mobile/bridge` | 0.2.0 | `bridge/v0.2.0` |
| Android App | `@dsh-mobile/mobile` | 0.7.11 / versionCode 37 | `app/v0.7.11` |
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
pnpm release:version bridge 0.2.1
pnpm release:version bridge 0.2.1 --write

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

- **bridge**：当前 bundle 元数据、client 和 `lib`；保留 `workspace:*` 依赖构建/打包要求，实际分发前核对依赖与 DSH `engines`。安装与真实宿主验证见[插件指南](bridge/development.md)。
- **App**：已签名 APK、版本和构建号、摘要、离线签名更新清单。使用 [release:app](../tools/release/app-release.mjs) 在本地产生并自验清单，通过独立 App 发布密钥自动完成 APK 暂存、清单上传、校验和发布。Gateway 验证更新清单签名、APK 实际 `android:versionCode`、Android 包签名和预期证书。按[网关运维](gateway/operations.md#会话自动发布-app)配置 `CETUS_APP_RELEASE_KEY_FILE`、`apksigner` 与公钥信任。校验后记录操作 ID 并提交发布，立即走匿名更新检查和下载，比对签名与实际字节。没有自动发布密钥时可回退到 `/console/releases` 手动流程。撤回使用管理员 Web 会话和新操作 ID。响应丢失按原 ID 对账。
- **Gateway**：当前编译产物与 protocol 依赖、运行配置与部署资产。数据库迁移/备份、在线连接和凭据处理见[网关运维](gateway/operations.md)。

相关文件：[发布工具](../tools/release/module-release.mjs)、[版本检查测试](../tools/release/module-release.test.mjs)、[兼容规则](shared/compatibility.md)。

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
- Bridge 改用 `product: "bridge"`、`target: "npm"` 和 `compatibility: {"protocol":"mobile/v3","dsh":"0.3.0-rc.4"}`，可附 `capabilities`。引用只接受 `@dsh-mobile/bridge@<version>` 或 `https://github.com/Nomit8088/dsh-mobie-control/releases/download/bridge%2Fv<version>/<文件名>.tgz`（也接受 `.tar.gz`）。填入实际压缩包的 `sha256` 与必填的 `sizeBytes`。签发和离线验签都检查同一份包的字节数、摘要及包内 `package/package.json` 的 `name`、`version`、`engines.dsh`。使用普通 npm tar 条目，压缩大小最多 64 MiB，解压最多 256 MiB，拒绝链接和扩展头。Gateway 按当前目标 DSH 精确校验 `dsh`。

从仓库根目录运行[离线工具](../tools/release/release-manifest.mjs)。以下变量分别指向已核对的公钥、私钥和本地制品。Bot 的 `--bot-repository` 应来自独立可信配置。Bridge 将两条命令中的 `--bot-repository ghcr.io/nomit8088/cetus-bot` 均替换为 `--bridge-package $tarball`。

```powershell
node tools/release/release-manifest.mjs sign --input body.json --public-key-file $publicKeyFile --private-key-file $privateKeyFile --bot-repository ghcr.io/nomit8088/cetus-bot --out signed.json
node tools/release/release-manifest.mjs verify --input signed.json --public-key-file $publicKeyFile --bot-repository ghcr.io/nomit8088/cetus-bot
```

[共享协议](../packages/mobile-protocol/src/release-manifest.ts)使用 UTF-8 编码的 `DSHMOBILE-RELEASE-MANIFEST-V1`、一个 LF 和 `platformCanonicalJson` 规范化正文作为签名输入。签发后追加 `sig: {"alg":"Ed25519","sig":"<64 字节签名的无填充 base64url>"}`，用独立公钥自验通过才写入新文件，拒绝覆盖。命令失败返回非零。登记时将签名 JSON 对象原样放入对应制品的 `manifest`，保持版本、目标、引用、摘要、大小及兼容约束一致，Bridge 使用 `kind: "package"`，Bot 使用 `kind: "image"`。参见[网关运维](gateway/operations.md#管理台发布与撤回)。
