# A04：独立 OkHttp / TailnetSocketFactory JVM 原型

状态：原型；Android / 真实 Serve 待验收。归属：阶段 A 平台网络实验。日期：2026-11-17，基线 `3a16f2bb9864f167e3c2c1290d1e0b460d39f616` 加未提交工作区。仅新增本目录 `phase-a-platform-native*`；不修改 App、业务 pin、Serve、Tailnet 或运行中服务，不安装 APK，不重复查询设备。总体门槛仍见[网络证据](phase-a-platform-evidence.md)与[阶段 A 契约](../../docs/gateway/plans/unified-platform-user-permissions/phase-a-contracts.md)。

## 可复现入口与边界

仓库根执行，使用已有 JDK 与 Gradle 缓存，不调用 Gradle、不解析或下载依赖：

```powershell
pwsh -NoProfile -File tools/tls-lab/phase-a-platform-native.ps1
# 仅路径覆盖；缺少文件直接 BLOCKED，不会安装：
pwsh -NoProfile -File tools/tls-lab/phase-a-platform-native.ps1 -JdkRoot 'D:\dev\jdk-17' -GradleCache "$env:USERPROFILE\.gradle\caches"
```

[脚本](phase-a-platform-native.ps1)每次在专属忽略目录生成全新 classes、依赖及源码 SHA-256 manifest、Java 版本、编译日志与 JSONL 测试结果，不使用历史 classes。实验 CA、leaf 与私钥仅驻 JVM 内存；磁盘日志不含证书/私钥、真实 token、Cookie、SOCKS 密码或设备 map。所有监听和转发仅到 `127.0.0.1` 随机端口；两个测试 `.ts.net` 名称从不交给外部 DNS。没有真实平台地址输入，JVM main 拒绝所有参数。

[测试及原型](phase-a-platform-native-test.kt)直接重新编译生产 [TailnetSocketFactory.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/TailnetSocketFactory.kt)，不复制其 SOCKS 实现，也不导入 `PinnedTls` / `PinnedTransport`。新 client 的 `Proxy.NO_PROXY` 排除系统代理；synthetic DNS 用 `InetAddress.getByAddress(originalName, ...)` 保留逻辑域名，由实际 socket factory 发送认证 SOCKS5 domain。TCP 底层改为 loopback 不改变 HTTPS URL、HTTP Host、TLS hostname 校验或 SNI。

原型默认分支不设置 `sslSocketFactory`，采用 OkHttp/JDK 默认信任链；测试根仅注入单个 client 的内存 `KeyStore`，交给默认 `TrustManagerFactory` 的 PKIX manager。两种分支均保留 OkHttp 默认 hostname verifier，运行时核对 verifier 实例，certificate pinner 为空；没有 trust-all、`hostnameVerifier true`、私有 pin 或系统 truststore 改写。**JDK 默认信任根不等于 Android 系统 CA**；正常 Serve 证书的系统 CA 正向控制当前没有执行。

原型用冻结 origin 与 `/api/v1/*` 路径 guard，在组装假 Bearer / Cookie / refresh body 前拒绝 scheme、host、port、userinfo、fragment、业务路径及编码/明文路径逃逸。正式参数要求 443；只有显式 test 参数允许本机随机端口。`followRedirects(false)`、`followSslRedirects(false)` 加响应层拒绝 `300..399`，禁用失败自动重试和共享 CookieJar。每个 client/connection pool 固定一个网络 generation，retire 不可逆，取消已登记 Call 并淘汰 pool；请求派发前与响应发布前再次检查 current。该类为本文件私有原型，**没有产品配置、Expo/native bridge、App bootstrap 或真实 node resolver 接线**。

## 本次环境、命令与实际结果

环境：Windows x64；Temurin OpenJDK `17.0.20.1+1`（`2026-08-18`）。缓存依赖：Kotlin compiler / stdlib / script-runtime `2.2.10`，compiler reflect `1.6.10`，coroutines `1.8.0`，annotations `13.0`；OkHttp `4.12.0`，Okio JVM `3.6.0`；Bouncy Castle bcpkix / bcprov / bcutil jdk18on 均 `1.79`。Bouncy Castle 仅生成测试证书，不加入 client 信任实现。

| 实际命令/操作（均在仓库根） | 结果 |
| --- | --- |
| `Get-Location`、`git status --short`、`git rev-parse HEAD` | 工作目录及上述基线确认；已有多处用户/其他 agent 改动保留 |
| `D:\dev\jdk-17\bin\java.exe -version` | exit 0；上述 JDK 版本 |
| `Get-ChildItem` 枚举 Gradle 缓存的 okhttp / Kotlin / BC 各版本目录 | exit 0；所需 jar 全部已有，不安装 |
| 首次 `pwsh -NoProfile -File tools/tls-lab/phase-a-platform-native.ps1` | exit 1；`interface 'interface Dns : Any' does not have constructors.`；修正为 `object : Dns` |
| 第二次同入口（原输出在系统 TEMP） | exit 1；`error while writing ...\classes\dev\dshmobile\nativemod\TailnetRoute.class (Permission denied)`；未执行测试 |
| 只读 `Get-Item` / `Get-Acl` 核对该 TEMP classes 目录 | exit 0；目录存在，当前用户 FullControl；**根因未证实**，不推断为 SDK 缺失、sandbox 模式或 Windows 权限错误；未改 ACL/owner，也未提权 |
| 第三次同入口（脚本已改为专属 workspace 忽略目录） | exit 0；31 pass / 0 fail；DNS override 参数名有 compiler warning，随后修正 |
| 第四次同入口（最终源码：增加过期/链错误 cause 断言、负例计数与正例 SNI 输出，等待改为有界 queue） | exit 0；version / compile / tests 均 0，无 compiler warning；31 pass / 0 fail |
| `pwsh -NoProfile -File tools/tls-lab/phase-a-platform-native.ps1 -GradleCache (Join-Path $PWD 'tools\tls-lab\phase-a-platform-native-runs\missing-cache')` | 预期 exit 1；`BLOCKED missing cached dependency: org.jetbrains.kotlin/kotlin-compiler-embeddable/2.2.10 (no install attempted)`；未开始编译/下载 |
| `Get-FileHash` 记录最终脚本/测试 SHA-256、`Get-Date -Format o`、限定范围 `git status --short` | exit 0；本地时间 `2026-11-17T16:45:36+08:00`；仅本次前缀新增文件 |
| `Copy-Item` 保存最终 manifest 与 JSONL 至本目录同前缀快照 | exit 0；保存可移植证据，不依赖忽略目录长期留存 |
| PowerShell 读取 JSONL / manifest，对比测试源码 hash、31 个 case、summary 与 version/compile/tests 退出码 | exit 0；hash 匹配，31 个 case 全 pass，summary 31/0，三个命令均 0，Android/Serve 两项均 not-run |
| `pnpm docs:check` | exit 1；109 Markdown / 1208 本地链接 / 1 error：并行新增 `tools/bridge-probe/README.md:3` 引用的 `phase-a-host-coordination-evidence.md` 尚不存在；已告知 lead，不越权修改宿主文件 |
| `git diff --check` | exit 0；仅其他既有 lib / README 的 LF→CRLF 提示，无 whitespace error；该命令不覆盖 untracked，另单独检查本次 6 个新文件 |
| 调用仓库 `checkDocuments` 单独检查本 md 的链接、PowerShell 检查本次 6 个新文件尾随空白 | exit 0；1 文档 / 8 本地链接 / 0 error；6 个新文件无尾随空白；未运行外部 URL / 标题 anchor 检查 |

TEMP 问题只作为失败历史保留，未重试同一拒绝路径。输出收窄到本次专属 workspace 目录，启动时校验绝对目标，未修改原生生产目录或其他 agent 的产物。[专属忽略规则](phase-a-platform-native-runs/.gitignore)只忽略该目录自己的运行输出。首次失败时读取了 `diagnose-windows-sandbox-acl` 技能；其修复需审批，本会话禁用审批，因此没有运行修复脚本。

最终实际结果为 **31 pass / 0 fail**，其中一个测试项内部逐个跑其余 95 种 3xx；合计覆盖 `300..399` 全部 100 个状态码、115 个重定向组合。最终运行起点 `2026-11-17T08:44:03.7100143Z`；[完整脱敏 JSONL](phase-a-platform-native-results.jsonl)与[依赖/源码 hash、命令及退出码 manifest](phase-a-platform-native-manifest.json)为该次快照。生产 socket source SHA-256 `b6f84c592571455c6021872873f1a98c1ea9718cd027936b3cdb129b59580fbf`；测试 SHA-256 `d1206df04347f51c11edb83bb9133e2c54b95e0e1076511aa4c47e721cf36815`；入口脚本 SHA-256 `545672fce634d447d69050a93e5aba7135313328f0194fb75ed431000df9721b`。脚本复跑会创建新的 run，不覆盖该快照。

下列断言全部由最终运行通过：

| 场景 | 检查内容 |
| --- | --- |
| 默认 JDK 信任根 + 实验 CA | 必须握手失败；真实 SOCKS / TLS TCP 各 1 次、HTTP/application bytes 为 0 |
| 内存实验根 + 正确 SAN / 有效 leaf | 200；真实 SOCKS domain 为原 hostname；HTTP Host 为原 hostname:port；服务端 SNI 为原 hostname；仅允许源收到假凭据 |
| 错 CA、受信根签发的错 SAN、受信根签发的过期 leaf | 分别拒绝；HTTP/application bytes 为 0，不靠“服务端没启动”通过 |
| 错 SOCKS 凭据 | 认证失败，未发送 SOCKS CONNECT，TLS TCP 为 0 |
| 目的地 guard | 在本地拒绝；SOCKS/TLS 连接均 0；未将业务 `/mobile/v2` 放入平台通道 |
| 301/302/303/307/308 × 同源/换 host/换 port/HTTP | 原端恰好 1 次带假凭据 POST；接收端先证明可达且无凭据；其后 TCP/HTTP 增量 0；SOCKS 目标数恰为源请求与控制请求 2 次 |
| 其余 95 种 3xx | 逐个拒绝；各自同源 Location 不回放 |
| Call.cancel / generation retire 的在途请求 | 服务端已收 POST、仍扣留响应时客户端结束；Call canceled、pool connection count 0；不接受迟到成功，不自动重发；已派发操作仍是 unknown |
| 已 prepare 的旧 generation → retire → 新 generation | 旧请求无 I/O 且不可复活；新 client/pool 不同，只新代次正向请求能成功 |

## 何时必须转入真实 Android

本原型只能补齐“实际 OkHttp 默认 TLS 经现有 socket factory”的离线实现可行性；不能证明 Android Provider、系统 CA、内嵌 Go 网络图/拨号、Mac Serve、ACL、切网或生命周期。还缺以下前提时，A04 必须保留 blocked/not-run：

1. 已有且获准使用的 Mac 专用实验 origin：`https://<当前 map 中的 FQDN>.ts.net:443`，已有 Serve 路由及 HTTPS 证书；须只读证实无 Funnel。不能为了本轮改 Serve/Tailnet、生成证书或重启服务。
2. 可用并获准运行实验的 Android 设备/构建，已暴露**独立平台原生测试入口**；入口从内嵌节点获取 `TailnetRoute`，系统 CA 分支不注入内存根且不调用现有业务 pin client。本次没有这个入口，不提供虚假的 adb 网络命令。
3. 环境所有者提供的专用无认证、只读 `/api/v1/*` 实验路由及配套计数端点/日志。只有这类路由才可接收固定假 Bearer、Cookie 与 refresh body；禁止真实账号凭据或生产 API。
4. 需要测试负例时另备受控 TLS/SOCKS 夹具，实验根只注入该测试 client；不能安装 CA 或改真实 Serve 造坏证书。该结果必须单独标记 `memory-fixture`，不计作系统 CA 正向验收。
5. cancel 可在实验调用内触发；pause/logout/真实 generation 退役会改变设备网络会话，须另有明确设备验收授权。本任务没有执行。

### 未来原生入口的精确输入契约（尚未实现）

以下是要交给未来专用 native test 入口的私有运行参数 schema，不是当前存在的 CLI。闭合对象，`additionalProperties=false`；除标明可空者外全部必填。禁止从 JS 传入 SOCKS 凭据、证书或任意 header/body。

| 字段 | 类型与约束 |
| --- | --- |
| `schema` | literal `1` |
| `caseId` | `system-ca-positive` / `wrong-ca` / `wrong-san` / `expired-leaf` / `redirect` / `origin-reject` / `cancel` / `retire-generation` |
| `origin` | string；冻结 HTTPS FQDN origin，必须 `.ts.net:443`、在当前内嵌 map，无 userinfo/path/query/fragment；私有输入不导出 |
| `relativePath` | string；所有者提供的已存在 `/api/v1/*` 只读实验路由，无编码分隔符/点段；origin-reject 负例须在 local guard 阶段失败 |
| `method` | `GET` / `POST`；POST 仅用于获准接收固定假 body 的专用只读实验路由 |
| `credentials` | `none` / `fixed-fake-v1`；后者对应本原型常量，不接受自由 token/Cookie/body |
| `trustMode` | `system-default` / `memory-fixture`；系统 CA 正向必须为前者；fixture 根来自测试 harness 内存，不由普通业务参数传入 |
| `redirectStatus` | integer `300..399` 或 null；仅 redirect case 非空 |
| `redirectTarget` | `same-origin` / `other-host` / `other-port` / `http` 或 null；接收端地址由受控 harness 私有绑定，不能自由传 URL |
| `timeoutMs` | integer `1000..10000`；覆盖 route、connect、handshake、response |
| `expectedGeneration` | positive integer；在 native 接收时捕获，出队、route 完成、发布前严格相等；不能由调用者替代 route 权威 |
| `peerEvidence` | `available` / `unavailable`；available 要求已授权读取专用夹具计数，缺失时相关结论为 null/未验证 |

### 脱敏输出 schema（未来设备输出）

同样为闭合对象，所有键必填，可空者用 null；禁止将缺失观察转换成 0 / false / pass。每个 case 输出一条 JSON，失败不回传原始异常 message/stack。

```json
{
  "schema": 1,
  "scope": "android-platform-lab",
  "caseId": "system-ca-positive",
  "result": "not-run",
  "prerequisiteMissing": ["native-entry", "android-device", "existing-serve-origin"],
  "runtime": { "androidApi": null, "appVersionName": null, "appVersionCode": null, "okhttpVersion": "4.12.0" },
  "route": { "backend": "unknown", "generationMatched": null, "originalHostnamePreserved": null, "systemNetworkFallbacks": null },
  "tls": { "trustMode": "system-default", "chainAccepted": null, "hostnameAccepted": null, "sniOriginalHostname": null, "failure": null },
  "http": { "status": null, "sourceRequests": null, "sinkControlRequests": null, "sinkAdditionalTcp": null, "sinkAdditionalHttp": null, "credentialsAtSourceOnly": null },
  "cancel": { "requested": false, "completedBeforePeerRelease": null, "lateSuccessSuppressed": null, "replayCount": null, "poolConnectionsAfterRetire": null },
  "dispatchState": "not_started"
}
```

约束：`result = pass|fail|blocked|not-run`；`prerequisiteMissing` 为上述设备、入口、origin 与 `fixture-peer-evidence|device-action-authorization` 枚举数组，成功/失败时为空。`runtime` 中 API 为 `1..100` 整数或 null、versionCode 为正整数或 null、versionName 为数字点分 string 或 null。`route.backend = embedded-tailnet|loopback-fixture|unknown`，fallbacks 及所有计数字段为非负整数或 null。`tls.trustMode` 同输入，`failure = untrusted-chain|hostname-mismatch|expired|handshake-other|timeout|route-unavailable|null`；不得以错误文本猜测 TLS 分类，不能确定就用 handshake-other。HTTP status 为 `100..599` 或 null；其余观察布尔为 boolean|null。`dispatchState = not_started|unknown|completed`；在途取消若已发送必须 unknown，即使本地 cancel 成功。真实设备 system-ca-positive 的 pass 至少要求 backend embedded-tailnet、系统根/默认 hostname、原 SNI、no fallback 均有对应证据；没有 peer SNI/计数访问时保留 null，不可宣告完整门槛通过。

输出只保存固定别名与比较结果，不包含 FQDN/IP、用户名、设备序列号、map、完整 URL/Location、证书、headers/body、SOCKS user/password、token、Cookie 或原始网络错误。JVM 的现有 JSONL 另标 `offline-jvm`，不能改写 scope 冒充设备输出。
