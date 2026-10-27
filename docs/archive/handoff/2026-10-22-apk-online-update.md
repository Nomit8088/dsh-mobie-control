# 2026-10-22 · App 在线更新（APK 层）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 标记：✅源码确认 / ✅已运行验证 / ⏳待验证。
> 需求：用户「帮我实现 app 在线更新功能」。本轮范围经确认 = **只做 APK 层**，复用现有自建 gateway，
> 签名 key 由本会话生成、交用户确认保管。

## 1. 结论

APK 在线更新已端到端落地并用**真实 release APK（88.9 MB）**验证通过。
核心立场：**更新通道 = 远程代码执行通道**，所以清单用**离线 Ed25519 签名**、公钥**编译进 App**；
网关只分发、不参与信任判定 —— 被攻破的网关只能"不下发/重放"，不能伪造更新。

## 2. 四层实现

| 层 | 文件 | 职责 |
|---|---|---|
| 协议/信任 | `packages/mobile-protocol/src/update.ts` | 清单格式、canonical 序列化、签名、验签（签名→时间窗→严格更高 versionCode） |
| 分发 | `packages/gateway/src/updates.ts` + `server.ts` | 匿名只读 `/v1/updates/apk/*`；字节直出、单段文件名、`lstat`、限速 |
| 发布 | `tools/release/publish.mjs` | aapt2 读真实 versionCode、流式 sha256、签名、写盘后自验 |
| App | `contracts/update.ts` / `update/logic.ts` / store / 设置页 / `ApkUpdater.kt` | 决策（纯）+ 流式下载 + 原生校验 + FileProvider 安装 |

## 3. 安全性质（必须保持）

- 清单私钥**只存在于发布机**（仓库外 `D:\dev\agent_dev\dsh-mobile-secrets\`），服务器上没有任何私钥；
- 签名先于任何字段被读取；`fileUrl` 必须是**路径**（绝对 URL 会指向未经 pin 的主机）；
- 安装包由**原生**边下边算 SHA-256，与清单不符即删 `.part` 并拒绝；
- App 只 pin 网关这一个源：清单与 APK 都必须来自同一个 `gatewayUrl` + `gatewayPin`。

## 4. 被自己的验证抓到的两个真 bug（重要经验）

1. **debug/release 签名倒置**（已修 + 插件内断言）
   - 模板里 debug 与 release **都**是 `signingConfigs.debug`；我最初的正则先命中 debug 块，
     导致 debug 改用 release key、release 仍用 debug key。
   - 现象：`assembleRelease` 成功，但 `apksigner` 显示 `CN=Android Debug` —— 打出的"release"是 debug 签名。
   - 后果若漏掉：换正式 key 后老版本无法覆盖安装（正是本次迁移最怕的故障）。
   - 修复：按**块**重写 + 重写后断言 `debug→debug / release→release`，不满足直接抛错。
   - 实测：重打后 `CN=DSH Mobile, OU=release`，`SHA-256 8b57bfda…`。
2. **符号链接逃逸**（已修 + 回归）
   - 路由原用 `stat()`（跟随软链）+ `isFile()`，publish 目录里指向外部的软链会被当作合法 artifact。
   - 测试先真实复现读到 `OUTSIDE-PAYLOAD`，改 `lstat()` 后转 404。

## 5. 端到端实测（✅已运行验证）

```
真实 release APK 88.9 MB（V2, CN=DSH Mobile）
  → publish.mjs（aapt2 读出 versionCode=1，sha256 18c66d33…）
  → manifest 落盘 + 自验 OK
  → 用【编进 App 的公钥】verifyApkUpdate：
       versionCode 0 的手机 → { ok: true }
       versionCode 1 的手机 → { ok: false, reason: 'not-newer' }   // UI = 已是最新
       篡改 fileUrl        → { ok: false, reason: 'signature' }
```

## 6. 验证命令与结果

```powershell
pnpm typecheck                       # 0 error（packages/tools）
pnpm typecheck:mobile                # 0 error（apps/mobile，含 noUncheckedIndexedAccess）
node --test apps/mobile/test/*.test.mjs          # 406/406（新增 21）
node --test packages/mobile-protocol/test/*.test.mjs  # 15/15（新增 10）
node --test packages/gateway/test/*.test.mjs     # 15/15（新增 10）
node --test tools/release/publish.test.mjs       # 13/13
node --test packages/dsh-mobile-bridge/test/*.test.mjs # 190/190（无回归）
```

Android：
```
:dsh-mobile-native:compileDebugKotlin   BUILD SUCCESSFUL
:app:assembleRelease                    BUILD SUCCESSFUL → app-release.apk 88.9 MB
apksigner verify --print-certs          CN=DSH Mobile, OU=release / 8b57bfda…
```

prebuild 产物核对：`REQUEST_INSTALL_PACKAGES`、`FileProvider(dev.dshmobile.app.updatefiles)`、
`res/xml/dsh_update_paths.xml`、release 签名配置 —— 四项均存在。

## 7. 迁移须知（必须告诉用户）

- 历史安装包是 **debug key** 签的。切换到本次的 release key 后：**必须卸载重装一次**
  （卸载会清掉 Keystore 包装的设备密钥 ⇒ 需**重新扫码配对**）。此后原地升级永久可行。
- 密钥在**仓库外**：`D:\dev\agent_dev\dsh-mobile-secrets\`
  （`dsh-mobile-release.keystore` / `passwords.json` / `update-sign-private.b64url.txt` / `update-sign-public.txt`）。
  `apps/mobile/keystore.properties` 指向它且已 `.gitignore`。**丢失 keystore = 今后只能卸载重装。**
- `UPDATE_SIGNING_PUBLIC_KEY` 已编进 App；轮换它同样需要先发一版新 APK。

## 8. 起手 / 下一步

1. **部署 gateway 新代码**（`updates.ts` 是新增路由，不部署则该端点不存在）；按 `deploy/README.md`
   「App 在线更新的服务器侧」建目录并上传。
2. 真机走一遍：设置 → 应用更新 → 检查 → 下载 → **系统安装器弹窗确认** → 覆盖安装。
3. 可选优化：APK 88.9 MB 为全量，后续可考虑 ABI 拆分/资源裁剪。
4. JS 热更（expo-updates）**未做**，留待单独决策（需要正式域名证书，自签+IP 与 expo-updates 不契合）。

## 9. 未完成

- ⏳ 真机安装流程未跑（需一台已卸载旧 debug 包的手机）；
- ⏳ gateway 尚未部署该路由；
- 未做 JS 热更。
