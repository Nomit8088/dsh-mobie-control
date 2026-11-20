# 交接：统一平台用户权限验收（C20 真实独享闭环）现状与续做指引

> 供新会话继续执行验收。生成时间 2026-11-19。仓库 `D:\dev\agent_dev\dsh-mobie-control`，分支 `master`。
> 配套：`remaining-acceptance-checklist.md`（A–E 逐项未验收项与条件）、`phase-a-a04-device-evidence.md`、`phase-c-evidence.md`、`phase-e-review.md`。

## 1. 环境与关键坐标

- Mac（目标主机，ssh 别名 `macmini`，key 认证，tailnet IP `100.102.47.126`）
  - macOS 26.6.2 arm64；node `/opt/homebrew/bin/node`；dsh `0.2.2-rc.4`，安装根 `/opt/homebrew/lib/node_modules/@deepseek-ai/dsh`
  - Tailscale v1.104.7，MagicDNS FQDN `ymingmac-mini.tail80d7b0.ts.net`，Serve 已启用 HTTPS
- 平台控制面（持久目录）`/Users/chan/dsh-platform`：`authority/`、`witness.db`、`signing-key.pem`、`gateway/`(扁平 bundle)、`init.json`、`bootstrap.json`
  - issuer `platform_Fv7Pcri-iXbDZvOHl9pi3w`
  - 账号 `lab-admin` / accountId `acc_fi5z6guVati7C0LlHHcjxA`（admin, active）。**口令见会话消息，勿写入文档。**
  - platform-start 启动命令（cwd `/Users/chan/dsh-platform/gateway`）：
    `node lib/cli.js platform-start --data-dir /Users/chan/dsh-platform/authority --witness /Users/chan/dsh-platform/witness.db --origin https://ymingmac-mini.tail80d7b0.ts.net --signing-key-file /Users/chan/dsh-platform/signing-key.pem --port 18444`
  - Serve：`tailscale serve --bg 18444`（`https://ymingmac-mini.tail80d7b0.ts.net/` → `http://127.0.0.1:18444`，仅 tailnet）
- bridge 已正式安装进真实 profile `/Users/chan/.dsh/profiles/web`（`node_modules/@dsh-mobile/bridge`，version 0.2.0）
- APK：`apps/mobile/android/app/build/outputs/apk/release/app-release-a04-arm64-vc18.apk`（arm64-v8a+x86_64，versionCode 18 / 0.6.5，已接线 `EXPO_PUBLIC_PLATFORM_ORIGIN=https://ymingmac-mini.tail80d7b0.ts.net`、`EXPO_PUBLIC_PLATFORM_ID=platform_Fv7Pcri-iXbDZvOHl9pi3w`），SHA-256 `F39A0C1F00FBDCF9D29345E03FAE3062EF0C3FC5C8E8E6474C477B6147D4CAC9`
- 实例：hostId `h_6a14fc66e6dd3ea4fbbf7b934cc9b4eb`；`approval=approved`、`mode=exclusive`、`appliedRevision=2`、`desiredRevision=2`、exclusiveOwner=`acc_fi5z6guVati7C0LlHHcjxA`
- 固定域 domainId（provider root `/Users/chan/.dsh/platform-sessions`）：`1e5f703af752a509b6174e7b4832bfadb3e858b9e0707b0994f870e5a0050eab`
- bridge 业务端点：`wss://100.102.47.126:3780/mobile/v3`（`/admin/info` wsUrl 已正确）

## 2. 当前运行态（2026-11-19 收尾）

- `dsh web`：pid 26751，监听 `127.0.0.1:3080`(web) / `100.102.47.126:3780`(bridge TLS) / `127.0.0.1:3781`(bridge admin)
- `platform-start`：pid 26814，监听 `127.0.0.1:18444`
- 实例 owner 已初始化：`POST http://127.0.0.1:3781/admin/account/initialize`（Bearer admin token，token 见 `/Users/chan/.dsh/mobile-bridge/admin.token` 或启动日志）body `{hostId, accountId:acc_fi5z6guVati7C0LlHHcjxA, displayName:'lab-admin', confirm:true}` → `initialized:true`
- 平台 DB 现状：`platform_control_phones` / `platform_control_grants` / `platform_control_members` 均空（手机尚未登记）；`platform_users` 仅 lab-admin

## 3. 已完成 / 已验证

- A-04（真实 Mac Serve + 真机）：正向（DNS/SNI/主机名/系统 CA/登记提交业务 API）+ 真机负向（3xx 不跟随/跨 origin 零凭据、错误信任证书拒绝）均通过 → 见 `phase-a-a04-device-evidence.md`
- A-05 业务准入门（provider 接管持久化）：代码层已打通
  - provider 版本/摘要改为**动态适配**（不再硬编码 0.2.2-rc.1），真实 rc.4 上 `APPLY_OK`/`BIND_OK`
  - 修复真实端点上报“自举死锁”（endpoint↔advertise↔businessAvailable 循环），并修复 `wsUrl` 空导致端点不上报
  - 组合装配：stock `session-persistence-jsonl` 置 `disabled:true`；新增 `mobile-platform-provider`（`disabled:false`，root=`/Users/chan/.dsh/platform-sessions`）；`mobile-bridge` 开启 `platformProviderEnabled:true`
  - 管理端 `instance.approval.set`→200 `applied`；`fixed-owner.claim`→202 `pending_sync`；bridge 侧 `businessAvailable=true`（policy/claim/checkpoint/domain floor==gen 全部满足）
- E 阶段 E-01~E-08 独立复核（代码+回归）全部关闭 → 见 `phase-e-review.md §7.3`
- 相关测试：gateway 145/141 通过/4 跳过/0 失败；release 34/34；bridge 全量 587/586/0/1（顺序跑 0 fail）；docs check-links 126 文件/1987 链接/0 错误；`git diff --check` 干净

## 4. C20 未闭合：仅剩真机接入（下一步）

平台专属（exclusive）模式**没有二维码/配对码**：legacy 二维码配对只接受 `/mobile/v2`（`packages/mobile-protocol/src/tailnet.ts:23-25`），平台模式强制 `/mobile/v3` 并拒绝 v2（`/admin/pair/new` 会 400 `business endpoint must be a tailnet wss:// host at /mobile/v2`）。

正确 C20 路径（App 的 `PlatformAccountCard`，见 `apps/mobile/src/ui/codex/PlatformAccountCard.tsx`）：
1. App 登录平台（lab-admin）
2. 点“登记此手机” → `client.registerPhone()`，产生 pending registration（deviceId 由手机生成）
3. 平台批准登记：`POST /api/v1/admin/control-operations` type `registration.approval.set` payload `{hostId?, registrationId, approved:true}`（如需再补手机授权 `instance.phone-grant.set`）
4. App 点“检查登记和实例/连接” → `business.connect({hostId, registrationId})` 走 `wss://100.102.47.126:3780/mobile/v3`
5. 验证：独享会话读写；**逐登录撤销时同机另一登录保持正常**（C20 验收条件）
6. 结论回写 `phase-c-evidence.md` / `remaining-acceptance-checklist.md`

> 管理端写接口通用约束：必须走 https + `Origin: https://<FQDN>` + `x-csrf-token`（先 `GET /api/v1/auth/web-csrf`）；body 为**规范化 JSON**（键字典序、无空白）；`operationId` 必须 `op_` + base64url(≥16 字节)，否则 400 `request/invalid`。登录限流触发 `429 rate/limited` 时可停服后 `DELETE FROM platform_rate`。
> 管理端脚本模板：`/tmp/a05-flow.mjs`、`/tmp/a05-ctl.mjs`（Mac 上 `/opt/homebrew/bin/node` 跑，`NODE_TLS_REJECT_UNAUTHORIZED=0`）。

## 5. 验收后清理（重要）

### 5.1 必须清理 Gateway（平台控制面）
- 停 `platform-start`（kill pid 26814）
- `tailscale serve --https=443 off`
- 删除 `/Users/chan/dsh-platform`（含 authority/witness.db/signing-key.pem/gateway/init.json/bootstrap.json）
- 清理 `/tmp/a05-*`、`/tmp/a04-*` 临时文件与脚本

### 5.2 Bridge 保留（用户明确不清理 bridge）
bridge 插件本身保留在 `/Users/chan/.dsh/profiles/web`。**但当前 profile 处于 A-05 专用组合（stock 持久化被禁用、真实 DSH 会话落到 `/Users/chan/.dsh/platform-sessions`）**，若不想改变本机 DSH 正常行为，验收后应把 profile 还原为正常持久化：
- 备份：`/Users/chan/.dsh/profiles/web/cordis.patch.yml.bak-a04`（A-05 前）、`.bak-a05`、`.bak-freshroot`；`package.json.bak-a04`
- 还原要点：`session-persistence-jsonl` 去掉 `disabled:true`（恢复用 `/Users/chan/.dsh/sessions` 真实历史）；`mobile-platform-provider` 置 `disabled:true`；`mobile-bridge` 的 `platformProviderEnabled` 置 `false`
- 删除测试用的 `/Users/chan/.dsh/platform-sessions` 目录（不影响真实历史 `/Users/chan/.dsh/sessions`）
- 重启 `dsh web`

## 6. 本轮代码改动（未提交，工作树内）
`packages/dsh-mobile-bridge/`：`src/platform-provider.ts`（动态适配 + export serviceName）、`src/bridge.ts`（startPlatformPlane 等 provider 的 5s 等待 + 端点 fallback + wsUrl 回填）、`cordis.patch.yml`（新增 disabled 的 mobile-platform-provider 行）、`lib/*` 编译产物、`test/platform-provider.test.mjs`、`CHANGELOG.md`
文档：`phase-c-evidence.md`、`phase-e-review.md`、`remaining-acceptance-checklist.md`、`phase-a-a04-device-evidence.md`
