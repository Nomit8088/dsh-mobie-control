# tools/tls-lab — mobile/v2 tailnet TLS + SPKI pinning lab

阶段 A 的独立平台 CA 通道与业务 pin 实验分开：平台的 [Node 反例及设备步骤](phase-a-platform-evidence.md)、[OkHttp + 生产 TailnetSocketFactory JVM 原型](phase-a-platform-native-evidence.md)均有可复现入口与证据级别，后者不等于真实 Android/Serve 验证。以下是现有业务 TLS 实验。

独立 TLS 实验脚本，验证证书生成、SPKI SHA-256 base64url 指纹、HTTPS/WSS、正确/错误 pin、TLS 1.2+ 与证书轮换。此目录源自 P1 LAN 实验，当前脚本已切换为显式本机 tailnetIP 和 `/mobile/v2`；旧报告只代表其记录的历史版本，不能作为当前 tailnet 验收结果。

| 文件 | 作用 |
|---|---|
| `lib.mjs` | 证书生成与持久化、SPKI 指纹、pin 客户端工厂、错误序列化 |
| `gen-cert.mjs` | 只生成/检查证书，写 `.tmp/tls-lab/server.{crt,key,meta.json}` |
| `lab.mjs` | 真实 TLS/WS 实验，写 `.tmp/tls-lab/lab-report.json` |

宿主必须已登录系统 Tailscale；`--tailnet-host` 或 `CETUS_TAILNET_HOST` 必须指定本机已分配的 tailnetIP。证书 SAN 和 listener 仅使用此 IP，没有 loopback/LAN 回退。旧证书元数据不匹配时会重新生成。

```powershell
$env:CETUS_TAILNET_HOST = '<本机Tailscale IP>'
node tools/tls-lab/gen-cert.mjs --force
node tools/tls-lab/lab.mjs --port 3996
# 两者也可传 --tailnet-host <IP>
```

`lab.mjs` 会创建真实 HTTPS/WSS listener 并发包，不属于无网络单元测试；只有获得真实联调授权后运行。端口默认 `3996`，结束时关闭并复核释放。证书/私钥仅用于 lab，写入 gitignored 临时目录，不用于生产。依赖使用仓库现有 `selfsigned` 和 `ws`，无需新增依赖。
