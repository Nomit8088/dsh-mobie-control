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
