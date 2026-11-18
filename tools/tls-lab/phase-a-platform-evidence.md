# 阶段 A：平台 HTTPS 网络证据

状态：待设备验收。归属：跨模块网络实验；对应[阶段 A 契约 §8](../../docs/gateway/plans/unified-platform-user-permissions/phase-a-contracts.md#8-平台独立网络边界)。2026-11-17，基线 `3a16f2bb9864f167e3c2c1290d1e0b460d39f616` 加未提交工作区；本任务仅增加本目录 `phase-a-platform*`。结论：Node 独立反例通过，Mac Serve / Android 平台原生通道尚未验收；禁止据此宣布平台可用。

## 本次实际执行

工作目录为仓库根；已有依赖，不安装、不更新依赖。Windows x64 / Node `v24.14.1` / OpenSSL `3.5.5`。

```sh
node --test tools/tls-lab/phase-a-platform.test.mjs
```

[独立探针](phase-a-platform.test.mjs)结果：15 pass / 0 fail（1 个父测试、14 个子测试）。EC P-256 / SHA-256 自生成两个实验 CA 和四个 leaf，仅驻内存；服务端只绑定 `127.0.0.1:0`；保留逻辑 DNS hostname，lookup 只映射两个保留 `.invalid` 名到 loopback，无外部 DNS/网络。`rejectUnauthorized: true`，使用 Node 默认 hostname verifier，TLS 最低 1.2；发现 `NODE_TLS_REJECT_UNAUTHORIZED=0` 直接拒绝运行。不导入现有 pin 实验 helper，不写证书或私钥、不使用真实凭据。

| 输入 | 实际观察 | 能证明的范围 |
| --- | --- | --- |
| 实验 CA 签发、SAN=`platform.phase-a.invalid` | 200；服务端 SNI 等于原 DNS 名；HTTP Host 含原端口 | 此 Node TLS 栈在自定义 loopback lookup 后保留 SNI/hostname |
| 另一未知 CA 签发、SAN 正确 | `UNABLE_TO_VERIFY_LEAF_SIGNATURE`；1 次 TCP、0 次 HTTP | 坏链在 HTTP 凭据写入前失败 |
| 受信实验 CA 签发、leaf 已过期 | `CERT_HAS_EXPIRED`；1 次 TCP、0 次 HTTP | 证书有效期仍受校验 |
| 受信实验 CA 签发、SAN=`other.phase-a.invalid` | `ERR_TLS_CERT_ALTNAME_INVALID`；1 次 TCP、0 次 HTTP | 错 hostname 未因路由替换被放过 |
| 同域不同端口、不同域名、HTTP、userinfo、fragment、业务路径/路径逃逸 | 全部在 I/O 前拒绝 | 实验 client 的 origin / scheme / 路径边界 |
| 301/302/303/307/308 指向另一端口；另测换域名、HTTPS→HTTP、同 origin | `LAB_REDIRECT_FORBIDDEN`；每次仅原 origin 收到假 Bearer/Cookie/refresh body | 禁止所有 redirect，不向 Location 重发凭据 |

redirect 接收端先完成一次无凭据正向控制以确认可达，之后 TCP 连接数不增加；最终只见这一条无 Authorization / Cookie / body 的控制请求。假凭据固定为 `phase-a-fake-access`、`FAKE_NOT_A_SESSION`、`phase-a-fake-refresh`。不把“接收端根本没启动”当作防泄漏证据。

实验 client 只演示策略，使用随机端口、内存实验 CA、保留域名；它不实现平台冻结配置的 `.ts.net:443` 校验，也不证明 Android 系统 CA、内嵌路由或业务通道隔离。产品平台通道仍须另行实现并验收。

补充检查：`node --check tools/tls-lab/phase-a-platform.test.mjs`、`git diff --check` 通过；使用仓库文档检查器 `checkDocuments` 单独检查本文，13 个本地链接 / 0 errors；两个新增文件均无行尾空格且保留末尾换行。当前 PATH 无 `pnpm`，全仓通过等价入口 `node tools/docs/check-links.mjs` 检查时，11 处错误均指向 lead 正在编写而尚未出现的阶段 A 总证据文件，已通知 lead，整合后须重跑。

## 当前源码核对

| 关注点 | 源码位置与实际行为 | 平台适配含义 |
| --- | --- | --- |
| DNS / 可达目标 | [socks.go:17–41](../../apps/mobile/modules/cetus-tailnet-go/socks.go#L17-L41) 只允许 Tailnet IP / 合法 `.ts.net`；[tailnet.go:419–469](../../apps/mobile/modules/cetus-tailnet-go/tailnet.go#L419-L469) 要求 Running、精确匹配当前 SDK map 的 Self/Peer DNSName，选 Tailnet IP，再调 `NetstackDialTCP` | 不查询系统/公网 DNS；须确认 Serve 所在 Mac 的真实 FQDN 出现在 Android 节点 map，而非私自添加 alias |
| SOCKS 路由 | [TailnetSocketFactory.kt:50–91](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/TailnetSocketFactory.kt#L50-L91) 连认证 loopback SOCKS，原 hostname 作为 SOCKS domain 发给 Go；[PinnedTls.kt:113–121](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PinnedTls.kt#L113-L121) `Proxy.NO_PROXY`、synthetic DNS 保留 hostname | 这是 TCP 载体，不能据此推断平台默认 CA/SNI 已接线 |
| CA / hostname | [PinnedTls.kt:57–71](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PinnedTls.kt#L57-L71) 仅校验 bridge SPKI；[PinnedTls.kt:98–108](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PinnedTls.kt#L98-L108) 自定义 trust manager、`hostnameVerifier { _, _ -> true }`、禁 redirect | 现有业务身份设计；平台必须独立系统可信 CA + 默认 hostname verifier，不能复用该 trust manager/放宽业务 pin |
| redirect / 凭据 | [PinnedTransport.kt:113–135](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PinnedTransport.kt#L113-L135) 过滤后组装请求头，3xx 抛 `ERR_REDIRECT`；不能由此证明尚不存在的平台凭据隔离 | 平台 Bearer/Cookie/refresh 只能交给平台 origin，禁止所有重定向，包括同源 |
| generation | [CetusTailnet.kt:208–224](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusTailnet.kt#L208-L224) pause/not-ready 拒绝，route 捕获 node/generation/retirement；[PinnedTls.kt:149–168](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PinnedTls.kt#L149-L168) 按 pin/generation 分池、退役销毁 | 平台独立 client 也须取消旧 generation 请求/连接池 |
| 原生 SNI 证据缺口 | 当前 OkHttp 拿到原 URL hostname，但未见平台 client；[既有 JVM 测试](../../apps/mobile/modules/dsh-mobile-native/android/src/test/java/dev/dshmobile/nativemod/TailnetPinnedTlsTest.kt#L28-L39) 是离线 pin/SOCKS 夹具 | 本次未执行 JVM 检查；源码推导不等于 Android TLS ClientHello/SNI 或系统 CA 实测 |

在 App 源码搜索 `PlatformApiTransport|platformFetch|platformRequest` 无结果。此为当前检索证据，未来接线后需重新核对；普通 fetch、WebView、更新通道和系统 Tailscale 均不能替代内嵌节点平台通道的证明。

## Serve 前提与 Mac 复现输入

依据 [Serve 官方说明](https://tailscale.com/docs/features/tailscale-serve.md)和 [HTTPS 官方说明](https://tailscale.com/docs/how-to/set-up-https-certificates.md)（本次读取）：必须已有获准的 MagicDNS、HTTPS Certificates 和节点完整 `device.tailnet.ts.net` 名称；证书会将 FQDN 写入 CT 公共日志；访问控制仍作用于 Serve。Serve 自动提供 HTTPS 证书，短名/IP 不是证书替代。Serve 只对 Tailnet，Funnel 对公网；须查实际端口配置，不能仅因 HTTPS 就宣称私有。Mac 文件/目录代理存在客户端 variant 限制，规划使用 loopback HTTP 端口代理，不以文件服务替代。Serve 不提供平台账号授权。

本次只检查 Windows 已安装 CLI 的 `tailscale serve --help`，未调用 status、cert、serve 配置或任何真实平台。下列命令给设备操作者在**已配置好的独立实验环境**复现；不新增 Serve/Tailnet 配置，前提缺失则记录未执行。不要运行 `tailscale cert`、Serve 配置/reset、Funnel 配置或安装 CA 来补齐本次验收。

1. Mac 仓库根执行上述 Node 命令；记录 `node --version`。这是 Mac Node 复现，不是 Serve 验收。
2. Mac 只读检查版本、运行状态、已有 Serve 和 Funnel 配置。`status --json` 含节点身份资料，仅保存脱敏后的 FQDN/IP/Running/端口/ACL 检查结论，不提交原始 map。

```sh
tailscale version
tailscale status --json
tailscale serve status --json
tailscale funnel status --json
```

3. 由环境所有者给出**已有专用无认证只读实验路由**，填写以下三个输入。`LAB_IP` 必须与 map 中该 FQDN 对应的 Tailnet 地址一致；`LAB_READONLY_PATH` 不是假设已实现的产品 API。没有实验路由就停止，不探测生产 API。

```sh
LAB_FQDN='REPLACE_WITH_EXISTING_LAB_FQDN.ts.net'
LAB_IP='REPLACE_WITH_100_64_TO_127_IP'
LAB_READONLY_PATH='/REPLACE_WITH_EXISTING_READONLY_LAB_ROUTE'
curl --noproxy '*' --proto '=https' --max-time 10 --max-redirs 0 --silent --show-error --dump-header - "https://${LAB_FQDN}${LAB_READONLY_PATH}"
curl --noproxy '*' --proto '=https' --max-time 10 --max-redirs 0 --resolve "${LAB_FQDN}:443:${LAB_IP}" --silent --show-error --dump-header - "https://${LAB_FQDN}${LAB_READONLY_PATH}"
```

不传 Authorization/Cookie、不使用 `-k`、`-L` 或实验根 CA。第一条经过 Mac 正常 DNS；第二条保留 URL/SNI/hostname，仅固定 TCP 地址，帮助区分 DNS 与证书问题。记录证书校验退出码、状态码、Location 的 origin（脱敏）；二者通过只证明 Mac 系统网络。Serve 上游/日志需确认仅 loopback、同端口未开放 Funnel；未获日志访问则保留缺口。curl 默认不跟随 3xx，单靠 curl 不能证明 App 拒绝策略。

## Android 设备输入与未执行项

首次实施仅检查 PATH、环境变量与常规用户目录，未找到 adb；该结论不能外推为本机没有 SDK。2026-11-17 16:29 整改时继续按[Android 工具指南](../android-env/README.md)检查，发现 `D:\dev\android-sdk\platform-tools\adb.exe` 与 `D:\dev\jdk-17\bin\java.exe` 已存在。PATH 无 adb/java，`ANDROID_HOME` / `ANDROID_SDK_ROOT` 仍未设置。实际 adb 为 `1.0.41 / 37.0.1-15733141`；执行 `D:\dev\android-sdk\platform-tools\adb.exe devices -l`，得到 **0 台设备、0 台模拟器、0 unauthorized、0 offline**，exit 0。adb 为只读枚举自动启动本机 daemon；没有连接、安装或启动 App，没有改设备或 DSH 服务。Windows Tailscale CLI 为 `1.104.7`（仅执行 version，未修改配置）。尚无 Mac mini/已配置专用 Serve origin 与 Android 平台入口，因此系统版本、APK 安装版本、内嵌节点 map/CA 及真实链路均未验证。

操作者若已有 adb/已授权设备，可只读采集：

```sh
adb version
adb devices -l
adb -s REPLACE_WITH_SERIAL shell getprop ro.build.version.release
adb -s REPLACE_WITH_SERIAL shell getprop ro.build.version.sdk
adb -s REPLACE_WITH_SERIAL shell dumpsys package dev.dshmobile.app
```

包名依据 [App 配置](../../apps/mobile/app.json#L14-L16)。记录 Android API/版本、App versionName/versionCode；只读查看 App 设置页的内嵌网络状态，不登录/登出、暂停、安装、改 VPN、改 Serve 或改 Tailnet。不读取 secure store、token、Cookie、SOCKS 密码。adb inventory 不等于网络验收。

平台通道尚无可执行 Android 入口，不能编造 `adb` 网络命令使其“通过”。后续有经授权的实验构建/入口后，按下面精确输入复现；目前均**未执行**，不能用系统 curl/浏览器或业务 pin 入口替代：

| 实验输入 | 必须保存的观察 | 当前缺口 |
| --- | --- | --- |
| `origin=https://<已有 Mac map 的 FQDN>:443`，相对路径为所有者提供的 `/api/v1/*` 专用实验路由；方法 POST；只用上述假 Bearer/Cookie/body | 内嵌节点 Running，SOCKS 目标为 FQDN:443，Serve 侧 TLS SNI 为同 FQDN、Android 默认 CA/hostname 成功、无系统网络 fallback | 无 Mac/Android 原生入口、抓取或 Serve 设备结果 |
| 专用实验错误链/过期证书端点；SAN 匹配 | TLS handshake 失败，HTTP 头/body 到达数为 0；正常证书正向控制通过 | 正常 Serve 自动签有效证书，不应改真实 Serve 造错；须另备专用 TLS 夹具，实验信任根仅 test client 内存注入 |
| 实验 root 可信、leaf SAN 与 URL FQDN 不同 | 默认 hostname verifier 拒绝、0 HTTP；URL FQDN/route 不因底层 IP 而被替换 | 内存实验 CA 并非 Android 系统 CA 验收，二者分别记证据；不安装 CA、不关闭 TLS |
| 原允许 origin 回 301/302/303/307/308，Location 分别为其他 FQDN、其他端口、HTTP、同 origin | 原端只见假凭据；可达接收端连接/HTTP 增量均为 0；App 显式 redirect 错误 | Node 已覆盖；Android 独立 client、测试入口与接收端证据未有 |
| 错配置 origin / 非 `/api/v1/*` 路径、业务 `/mobile/v2` | 在组装/发送平台凭据前失败；业务 pin/path 原样保持 | Node guard 示例已覆盖部分；产品冻结配置和原生隔离待实现 |
| pause/logout/generation 退役、节点不在 map/ACL 不准入 | 失败/取消旧请求与池，凭据无迟到重发、无系统 DNS/公网回退 | 会改变设备会话；本任务不执行，需独立设备验收授权及证据 |

最终门槛：默认系统 CA + hostname + SNI + 内嵌 Tailnet + Serve 真链路及凭据隔离均有独立设备证据后，才可标记 Android 平台网络已验收。任何失败保留失败；不借修改业务 pin、放宽路径、安装 CA 或关闭 TLS 来绕过。
