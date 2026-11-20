# 阶段 A：A-04 真实设备网络通道验收证据（2026-11-19）

状态：新增验收证据（真机正向通道条件通过；负向/拒错与 generation 失效语义待插桩包或 adb 补测）。所属模块：`packages/gateway`（平台控制面）、`apps/mobile`（平台原生客户端）。基线 HEAD `f2c5a359ae0665a886783945f9082e446d25796d`。对应[主设计工作项 3](../unified-platform-user-permissions.md#工作项拆分)、[独立验收第 9 节](phase-a-review.md)与[实施证据第 4 节设备缺口](phase-a-evidence.md)（历史记录保持原样，本文件为后续真实设备补测）。

## 1. 环境与组件

| 项 | 值 |
| --- | --- |
| Mac 主机 | macOS 26.6.2 (25G83) arm64，`/opt/homebrew/bin/node` v26.13.1，dsh 0.2.2-rc.4 |
| Tailscale | `/Applications/Tailscale.app/Contents/MacOS/Tailscale` v1.104.7（GUI 安装） |
| 平台 origin | `https://ymingmac-mini.tail80d7b0.ts.net`（仅 Tailnet，MagicDNS FQDN） |
| Serve | `tailscale serve --bg 18444` → `https://<FQDN>/` proxy `http://127.0.0.1:18444`；`tailscale cert` 签发成功 |
| 平台控制面 | 可移植扁平 bundle，`platform-start --data-dir /tmp/a04-platform/authority --witness /tmp/a04-platform/witness --origin https://<FQDN> --signing-key-file /tmp/a04-platform/signing-key.pem --port 18444`（pid 22894） |
| 平台标识 | issuer `platform_jpJq90_kicZgGVNevSqJ1g`，schema4 / generation5 |
| 管理员 | `lab-admin`（admin, active；一次性实验室口令，验收后应轮换，不写入仓库） |
| 真机 | 小米 15 / HyperOS（Android 版本未确认，预计 Android 15）；Tailnet 节点 `cetus-android-1` `100.64.98.63`，在线 |
| APK | `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`，versionCode 18 / versionName 0.6.5，ABI arm64-v8a + x86_64，SHA-256 `D856C94F55BAA4E1028A2122C9F481CA6B8191243F1424E9333CAF4786B88462`；构建时注入 `EXPO_PUBLIC_PLATFORM_ORIGIN` 与 `EXPO_PUBLIC_PLATFORM_ID`（`apps/mobile/src/bootstrap.ts:80-81,200`） |
| 对照节点 | Windows `daisy` `100.108.51.18`（同 Tailnet，用于跨节点 TLS 反例） |

## 2. 真机正向通道结果（以平台审计为证）

在真机上通过 App“平台账号”卡片登录 `lab-admin` 并登记本机后，`/api/v1/admin/audit` 记录到：

| id | 时间 (UTC) | 事件 | 主体 |
| --- | --- | --- | --- |
| 8 | 2026-11-19T11:26:50.521Z | `login.app.open` | `ls_jlcUtdmp-ZHD_H3m-s7yZg` |
| 9 | 2026-11-19T11:27:02.792Z | `registration.create` | `reg_IwS0hr0ksGpWlNeOQl48uA`（deviceId `d_dbe0460b36555560dc1bddda6c542815`） |
| 11 | 2026-11-19T11:28:14.801Z | `control.submit`（管理端批准） | — |

管理端经 `/api/v1/admin/control-operations`（`type=registration.approval.set`）批准后，登记变为 `approval=approved status=enabled registrationEpoch=2 revision=1`。

结论：`login.app.open` 与 `registration.create` 是**设备通过真实 Serve HTTPS origin 完成 TLS 握手并提交业务 API** 的结果，故真机侧 **MagicDNS 解析、正确 SNI/主机名、系统 CA 信任、真实 Serve HTTPS 通道**全部成立；错误信任或主机名不匹配时握手不会成功，不会产生上述记录。

冷启动（App 从后台划掉重开）与网络切换（Wi-Fi/数据关开一次）后，App 仍显示“手机登记已批准”，会话持久恢复。期间无新增 `login.app.open` 事件，符合“用 refresh 令牌恢复、而非重新登录”的预期。

## 3. 跨节点 TLS 反例（Windows 客户端，非设备）

同 Tailnet 的 `daisy` 经 MagicDNS 直连平台 origin：

- 正确 FQDN：根 `303`（`ssl_verify=0` 系统信任通过）→ `/login` `200`，安全头与 `Secure; HttpOnly; SameSite=Strict` Cookie 正常。
- 错误主机名（`--resolve evil.tail80d7b0.ts.net`→同 IP）：握手失败 `schannel SEC_E_INTERNAL_ERROR`，HTTP 000。
- 纯 IP `https://100.102.47.126/`：同样失败。

→ hostname/SNI 绑定、禁 IP origin；错误主机名与错误信任材料在 TLS 层被拒（此为 Windows TLS 栈，**不等同**真机证据，见下）。

## 4. 真机负向用例（3xx 零泄漏 / 错误证书拒绝）

在真机上验证两个安全负向项（Mac 侧临时替换 Serve 后端，不改 APK；测试后恢复）。

### 4.1 3xx 不跟随、跨 origin 零凭据（通过）

- 临时把 Serve 指向一个“对任意请求返回 `302`，`Location` 指向第二个 origin（`http://100.102.47.126:18556/leak`，跨端口且降级为 http）”的测试服务，并在第二个 origin 起独立监听记录任何到达请求。
- 真机点击“检查登记和实例”后：第二 origin 监听**零请求**（sink.log 仅有启动行）；原 origin 收到设备带 `Authorization` 的 `POST /api/v1/auth/challenges`（`2026-11-19T11:38:00~11:38:03` 共 10 次）——设备收到 302 但**不跟随**，只在同 origin 重试。
- 结论：任一 3xx 不跟随、第二 origin 零凭据泄漏。**通过（真机）**。

### 4.2 错误信任材料必须被拒绝（通过）

- `tailscale serve --https=443 off` 后，在 443 用自签名证书（CN/SAN=给定 FQDN 正确、CA 不受信任）起 sudo 测试服务。
- 真机点击后日志连续出现 `tlsClientError` code `ERR_SSL_TLS_ALERT_CERTIFICATE_UNKNOWN`（TLS alert 46；`2026-11-19T11:40:28~11:40:31` 六条），**无任何 HTTP 请求**到达服务端。
- 结论：设备在证书校验阶段即中断握手，域名正确也不会放行不可信证书、不发送业务数据。**通过（真机）**。

（临时服务于 `/tmp/a04-platform` 下创建，测试后已销毁；Serve 已恢复为 `--bg 18444`，平台 origin 根 `303` 正常。）

## 5. A-04 子项状态矩阵

| A-04 子项 | 证据 | 状态 |
| --- | --- | --- |
| MagicDNS 解析 / 正确 SNI / 系统 CA / 真实 Serve HTTPS | 真机 `login.app.open`+`registration.create` 审计 | 通过（真机） |
| App 平台登录 + 手机登记 + 管理端批准闭环 | 审计 id8/9/11 | 通过（真机） |
| 冷启动恢复 | 用户确认登记仍批准，会话持久 | 通过（真机） |
| 网络切换后恢复 | 用户确认登记仍批准 | 通过（真机） |
| 错误主机名 / 纯 IP 拒绝 | Windows 客户端 TLS 反例 | 部分（设备侧未做） |
| 错误信任材料（错误 CA）拒绝 | 真机：自签名证书 → `ERR_SSL_TLS_ALERT_CERTIFICATE_UNKNOWN`，无 HTTP 到达 | 通过（真机） |
| 3xx 不跟随、跨 origin 零凭据 | 真机：302→第二 origin 零请求、仅同 origin 重试 | 通过（真机） |
| generation 失效语义（切网后旧代次请求必失败） | 仅观察到切换后恢复，未取证旧代次必失败 | 未取证 |
| 取消 / 超时分类 | 未做 | 未做 |
| v3 pin 错误 / 精确路径 | 未做 | 未做 |

## 6. 结论与待办

- **A-04 正向网络通道：真机条件通过**（登录/登记/批准/冷启动/切网恢复，均以服务端审计与用户确认为证）。
- **A-04 安全负向项：部分真机通过**——3xx 不跟随/跨 origin 零凭据、错误信任材料（错误 CA）拒绝，均已在真机取证通过。
- **A-04 尚未整体关闭**：剩余未取证项为错误主机名（设备侧）、generation 失效语义（切网后旧代次请求必失败）、取消/超时分类、v3 pin 精确路径；需真机接 adb 出 logcat，或使用可注入错误主机名/旧代次的插桩 dev 包才能取证。本轮选择不插线，故这些项记为待补。
- **C20 真实独享闭环**仍依赖真实 Bridge 宿主接入，未在本轮完成（另属阶段 C）。

## 7. 复现与注意

- 所有写请求必须带 `Origin: https://<FQDN>`、`x-csrf-token`，JSON body 为**规范化 JSON**（键按字典序、无空白）；会话/CSRF Cookie 为 `Secure`，必须走 https。
- `platform-recover` 与 `platform-start` 不能同时打开同一 sqlite（会 `disk I/O error`），需先停服。
- 不保存真实口令、私钥或会话内容；控制面数据目录与 witness 均在 `/tmp` 临时目录，验收后清理。
