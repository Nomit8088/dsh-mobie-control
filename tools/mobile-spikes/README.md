# Android 运行时独立探针

脚本覆盖 Bridge `/mobile/v3` TLS pin 和已安装 RN/Expo 的静态能力。TLS 实验需要宿主已登录系统 Tailscale，并通过 `--tailnet-host` 或 `CETUS_TAILNET_HOST` 指定本机 Tailnet IP。App 当前托管网络的验证入口见[App 开发指南](../../docs/app/development.md)。

| 路径 | 作用 | 运行命令（仓库根目录） |
|---|---|---|
| `tls/pin-lab.mjs` | 自签证书 HTTPS + WSS 的 SPKI pin 正/误对照：正确 pin 通过；错误 pin 在 TLS 层中止，服务端 0 个 HTTP 请求 / 0 个 WS upgrade / 0 个帧；另证 `rejectUnauthorized:false` 单独使用是伪校验 | `node tools/mobile-spikes/tls/pin-lab.mjs` |
| `static/check-rn-and-build-facts.mjs` | 静态证据：RN 0.88 `fetch`/`WebSocket` 不能从 JS 自定义 trust store；RN/Expo 58 无 `crypto.getRandomValues`/`crypto.subtle`；Expo SDK 58 Android 构建版本矩阵；local Expo Module `./modules` 约定；可选检查 ssl-pinning / secure-store tarball | `node tools/mobile-spikes/static/check-rn-and-build-facts.mjs` |
| `out/*.json` | 最近一次运行的机器可读输出（生成文件，Git 忽略） | — |

## 依赖与临时工作区

- `tls/pin-lab.mjs` 使用仓库根已有的 `selfsigned@5.5.0` + `ws@8.22.0`（与 `tools/tls-lab` 相同），不安装任何东西。
- `static/*` 只读 `apps/mobile/node_modules` 里已安装的包，不安装任何东西。
可选（`static` 脚本的深层检查需要这些解包产物）：

```powershell
cd .tmp/mobile-spikes
npm pack expo-secure-store@58.0.2 && mkdir secure-store-extract && tar -xzf expo-secure-store-58.0.2.tgz -C secure-store-extract
npm pack react-native-ssl-pinning@1.6.0 && mkdir ssl-pinning-extract && tar -xzf react-native-ssl-pinning-1.6.0.tgz -C ssl-pinning-extract
```
