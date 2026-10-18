# tools/tls-lab — P1 LAN TLS + SPKI pinning lab

真实运行验证 P1 bridge 的 LAN TLS 前置条件：selfsigned 证书生成、SPKI SHA-256
base64url 指纹、HTTPS + WSS 服务器、ws 客户端 SPKI pin（正确/错误）、TLS 1.2+
以及证书轮换。结论与可复用代码见 `.tmp/research/tls.md`。

## 文件

| 文件 | 作用 |
|---|---|
| `lib.mjs` | 证书计划/生成/持久化、SPKI 指纹、pin 客户端工厂、错误序列化 |
| `gen-cert.mjs` | 只生成/检查证书，写 `.tmp/tls-lab/server.{crt,key,meta.json}` |
| `lab.mjs` | 端到端验证（23 项检查），写 `.tmp/tls-lab/lab-report.json` |

## 运行（仓库根目录，不要 pnpm install）

~~~powershell
node tools/tls-lab/gen-cert.mjs --force     # 生成/轮换证书
node tools/tls-lab/lab.mjs                  # 23/23 检查，退出码 0 = PASS
~~~

- 端口：`3996`（lab 固定，便于人工验收；运行结束脚本自动关闭并复核端口释放）。
- 证书/私钥仅用于 lab，写在 `.tmp/tls-lab/`（git-ignored），**不要提交、不要用于生产**。
- 依赖：仅仓库根已安装的 `selfsigned@5.5.0` 与 `ws@8.22.0`；不安装任何新依赖。

## 预期输出（摘要）

~~~text
[PASS] cert.generate / fp.hostSide / server.start / https.health
[PASS] pin.correct / pin.crosscheck / pin.wrong / tls.defaultVerify
[PASS] ca.correct / ca.hostname / ca.wrongCert / lan.connect
[PASS] tls.version.default / tls.version.forced12 / tls.version.legacy
[PASS] tls.checkServerIdentity / transport.plaintext
[PASS] rotation.regenerate / rotation.oldPin / rotation.oldCa
[PASS] rotation.newPin / rotation.crosscheck / qr.fpFormat / cleanup.portFree
=== SUMMARY === "verdict": "PASS", "pass": 23, "fail": 0
~~~
