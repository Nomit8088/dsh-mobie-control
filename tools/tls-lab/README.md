# TLS 验证工具

平台 TLS 和业务 SPKI 用不同的信任路径。以下两条分别验证 Node 对照和 Android 模块的独立 JVM 用例：

```powershell
node --test tools/tls-lab/phase-a-platform.test.mjs
pwsh -File tools/tls-lab/phase-a-platform-native.ps1
```

JVM 入口使用本地 JDK 和 Gradle 依赖缓存，结果保存在忽略的 `phase-a-platform-native-runs/`。Android 与目标反代的验收要求见[公网平台契约](../../docs/shared/platform.md#生产准入与验收)。

## 独立 Bridge 业务 TLS

独立实验验证证书生成与轮换、SPKI SHA-256 base64url 指纹、正确与错误 pin、HTTPS/WSS 及 TLS 1.2+。指定本机 Tailnet IP，当前工作台业务路径为 `/mobile/v3`。该实验只验证传输层，不代表完整 `/mobile/v3` 业务握手。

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
