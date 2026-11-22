# Android 运行时独立探针

脚本覆盖 Bridge `mobile/v2` TLS pin、已安装 RN/Expo 的静态能力和独立 Hermes 的 Ed25519 编码。TLS 实验需要宿主已登录系统 Tailscale，并通过 `--tailnet-host` 或 `CETUS_TAILNET_HOST` 指定本机 Tailnet IP。App 当前托管网络的验证入口见[App 开发指南](../../docs/app/development.md)。

| 路径 | 作用 | 运行命令（仓库根目录） |
|---|---|---|
| `tls/pin-lab.mjs` | 自签证书 HTTPS + WSS 的 SPKI pin 正/误对照：正确 pin 通过；错误 pin 在 TLS 层中止，服务端 0 个 HTTP 请求 / 0 个 WS upgrade / 0 个帧；另证 `rejectUnauthorized:false` 单独使用是伪校验 | `node tools/mobile-spikes/tls/pin-lab.mjs` |
| `static/check-rn-and-build-facts.mjs` | 静态证据：RN 0.88 `fetch`/`WebSocket` 不能从 JS 自定义 trust store；RN/Expo 58 无 `crypto.getRandomValues`/`crypto.subtle`；Expo SDK 58 Android 构建版本矩阵；local Expo Module `./modules` 约定；可选检查 ssl-pinning / secure-store tarball | `node tools/mobile-spikes/static/check-rn-and-build-facts.mjs` |
| `hermes/hermes-ed25519-entry.mjs` | 在真实 Hermes 引擎里运行的 Ed25519 证据源码（无 Node/Web API）：RFC 8032 向量、deviceId/hostId 派生、§3.3.4 四个签名上下文、Node/OpenSSL 双向互验 | 由 `hermes/run-hermes-spike.mjs` 打包执行 |
| `hermes/run-hermes-spike.mjs` | 生成 fixture（Node/OpenSSL Ed25519）→ esbuild 打包→ `hermes.exe` 执行 → 用 RN 0.88/Expo 58 的 `hermesc` 编译 → 交叉校验 | `node tools/mobile-spikes/hermes/run-hermes-spike.mjs` |
| `out/*.json` | 最近一次运行的机器可读输出（生成文件，Git 忽略） | — |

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
