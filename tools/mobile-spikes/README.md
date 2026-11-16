# tools/mobile-spikes — P2 技术 spike 证据（Node 侧 + 真实 Hermes）

P2 spike（docs/archive/reports/p2-spikes.md 的证据目录）。**历史证据/独立实验脚本，不参与 App 构建**，不进 bundle、不新增仓库依赖。

当前脚本已迁移到 `mobile/v2` 与 V2 签名上下文。TLS 实验要求系统 Tailscale 已登录，并通过 `--tailnet-host <本机Tailscale IP>` 或 `CETUS_TAILNET_HOST` 指定本机业务监听地址；不会回退 loopback/LAN，证书 SAN 只包含该地址。实验会真实监听/发包，必须在获准的联调环境运行。`out/*.json` 与下方 2026-10 结论保留为原版本历史证据，本轮未重跑，不表示 tailnet/mobile-v2 已验收。

| 路径 | 作用 | 运行命令（仓库根目录） |
|---|---|---|
| `tls/pin-lab.mjs` | 自签证书 HTTPS + WSS 的 SPKI pin 正/误对照：正确 pin 通过；错误 pin 在 TLS 层中止，服务端 0 个 HTTP 请求 / 0 个 WS upgrade / 0 个帧；另证 `rejectUnauthorized:false` 单独使用是伪校验 | `node tools/mobile-spikes/tls/pin-lab.mjs` |
| `static/check-rn-and-build-facts.mjs` | 静态证据：RN 0.88 `fetch`/`WebSocket` 不能从 JS 自定义 trust store；RN/Expo 58 无 `crypto.getRandomValues`/`crypto.subtle`；Expo SDK 58 Android 构建版本矩阵；local Expo Module `./modules` 约定；可选检查 ssl-pinning / secure-store tarball | `node tools/mobile-spikes/static/check-rn-and-build-facts.mjs` |
| `hermes/hermes-ed25519-entry.mjs` | 在真实 Hermes 引擎里运行的 Ed25519 证据源码（无 Node/Web API）：RFC 8032 向量、deviceId/hostId 派生、§3.3.4 四个签名上下文、Node/OpenSSL 双向互验 | 由 `hermes/run-hermes-spike.mjs` 打包执行 |
| `hermes/run-hermes-spike.mjs` | 生成 fixture（Node/OpenSSL Ed25519）→ esbuild 打包→ `hermes.exe` 执行 → 用 RN 0.88/Expo 58 的 `hermesc` 编译 → 交叉校验 | `node tools/mobile-spikes/hermes/run-hermes-spike.mjs` |
| `out/*.json` | 最近一次运行的机器可读输出（证据摘要，随仓库保留） | — |

## 依赖与临时工作区

- `tls/pin-lab.mjs` 使用仓库根已有的 `selfsigned@5.5.0` + `ws@8.22.0`（与 `tools/tls-lab` 相同），不安装任何东西。
- `static/*` 只读 `apps/mobile/node_modules` 里已安装的包，不安装任何东西。
- `hermes/*` 需要 git-ignored 的 `.tmp/mobile-spikes` 临时 npm 项目 + 两个预编译 Hermes 二进制（**不写入仓库 package.json / lockfile**）：

```powershell
cd .tmp/mobile-spikes
npm install @noble/ed25519@3 @noble/hashes@2 esbuild@0.25
node node_modules/esbuild/install.js

mkdir hermes
# 官方 facebook/hermes Windows CLI（v0.13.0 release 资产；实测引擎自报 0.12.0）
curl.exe -L -o hermes/hermes-cli-windows.tar.gz https://github.com/facebook/hermes/releases/download/v0.13.0/hermes-cli-windows.tar.gz
tar -xzf hermes/hermes-cli-windows.tar.gz -C hermes

# RN 0.88 / Expo SDK 58 实际使用的 Hermes 编译器
npm pack hermes-compiler@260318099.0.4
mkdir hermes-compiler-extract
tar -xzf hermes-compiler-260318099.0.4.tgz -C hermes-compiler-extract
# 结束后回到仓库根目录运行：
cd ../..
node tools/mobile-spikes/hermes/run-hermes-spike.mjs
```

可选（`static` 脚本的深层检查需要这些解包产物）：

```powershell
cd .tmp/mobile-spikes
npm pack expo-secure-store@58.0.2 && mkdir secure-store-extract && tar -xzf expo-secure-store-58.0.2.tgz -C secure-store-extract
npm pack react-native-ssl-pinning@1.6.0 && mkdir ssl-pinning-extract && tar -xzf react-native-ssl-pinning-1.6.0.tgz -C ssl-pinning-extract
```

## 最近一次结果（2026-10-18，Windows，Node v24.18.0）

- `tls/pin-lab.mjs`：**PASS 9/9**（`out/pin-lab-report.json`）
- `static/check-rn-and-build-facts.mjs`：**PASS 18/18**（`out/static-evidence-report.json`）
- `hermes/run-hermes-spike.mjs`：**PASS 9/9**（`out/hermes-ed25519-report.json`）；Hermes 运行时 `0.12.0/HBC 96`，RN 0.88 `hermesc` 编译成功（HBC 99，71520 B）

**未验证（⏳，见 docs/archive/reports/p2-spikes.md §7）**：真机 ROM/Doze/后台冻结、卸载清除、release/R8、GCM 篡改/卸载自检、签名性能。详见 [docs/archive/reports/p2-spikes.md](../../docs/archive/reports/p2-spikes.md)。

## 模拟器验收回填（2026-10-19，由 Lead 执行，证据在 git-ignored `.tmp`）

- 设备：AVD `dsh_p2` **API 36 x86_64**；真实 APK `dev.dshmobile.app`；真实 bridge。
- 证据目录：`.tmp/android-env/acceptance-{basic,reconnect,dual-host,revoke,pin-negative}/`（每组含 `result.json`、
  `acceptance.log`、`logcat.txt`、`final-screen.png`）；构建/安装日志 `.tmp/android-env/{build*.log,install.log,app-debug.apk}`。
- 结论（已回填 docs/archive/reports/p2-spikes.md §1.5.1/§2.2.1/§2.4/§2.5/§3.3/§7）：
  - TLS pin 正向：5 个独立 bridge 进程 pinned HTTPS+WSS 全 PASS（`tls.pin PASS`、`hello_ok … tls-pinned`）；
  - TLS pin 负向：`fp` 翻转 → TLS 层中止，`result.json` `{pinRejected:true,bindingCount:0,claimReachedBridge:false,ok:true}`
    （首轮曾出现 `pinRejected=False` 的脚本 flaky，重跑通过，已如实记录）；
  - 原生身份：BouncyCastle 1.78.1 签名 + Keystore AES-GCM 包装 seed，`claimProof`/`hello` 被 bridge 验签通过；
  - Hermes v1 设备运行时执行 selftest/reducer 全 PASS（basic/reconnect/dual-host/revoke）。
- 仍 ⏳：真机 ROM/Doze/后台冻结、卸载清除、release/R8、GCM 篡改/卸载自检。

