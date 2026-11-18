# 原 profile 的磁盘组合与写者接口核查

2026-11-18，Windows，Node `v24.14.1`，仓库基线 `204466767990acf14572593b5760ae3c6285d4bd`。安装的 DSH 为 `0.2.2-rc.1`。**W3 全域写者围栏和 W5 实际运行组合均待验，模式准入为 blocked。**

## 已执行

在仓库根以只读 Node 进程调用安装包的 `loadProfileDirectory`、`readProfilePatches` 和 `composeEntries`，输入来自原 home 的 web、headless 与 home 补丁。探针输出固定包名对应的计数及产物 SHA-256，省略补丁内容和宿主诊断正文。正向计数与脱敏测试 1/1 通过。[探针](phase-c-original-composition.mjs) · [测试](phase-c-original-composition.test.mjs)

```powershell
node --permission '--allow-fs-read=*' tools/bridge-probe/phase-c-original-composition.mjs "$env:APPDATA\npm\node_modules\@deepseek-ai\dsh" "$env:DSH_HOME"
node --test --test-isolation=none tools/bridge-probe/phase-c-original-composition.test.mjs
```

| 原 profile | base bundle | 已读 / 跳过 bundle | 组合行数 / 告警数 | 启用 stock JSONL / controller / workspace / projection / scheduler 行数 |
| --- | --- | --- | --- | --- |
| web | 有 | 14 / 0 | 222 / 2 | 1 / 1 / 1 / 1 / 1 |
| headless | 有 | 3 / 0 | 101 / 4 | 1 / 0 / 0 / 1 / 0 |

告警取自公开 `composeEntries` 回调。该结果截至 launcher overlay 之前。CLI 的安装入口接受 profile 与额外 overlay，web 中的 scheduler 也是配置行。本轮没有启动 CLI、桌面或后台任务，运行中进程的实际服务 identity、后置 overlay、未知参与者、后台恢复/flush 均待验。

| 安装产物（相对 `@deepseek-ai` 包目录） | SHA-256 |
| --- | --- |
| `dsh-app-boot/lib/index.js` | `346f832224737cd9ab1b5e37d111ae232fdd78b5ab892fa3179c112baf6f0a22` |
| `dsh-session-persistence/lib/types/index.d.ts` | `f6f0551508e34828930f9372618c1260d19558628220cdcc3afdc4799e2184e5` |
| `dsh-session-persistence-jsonl/lib/index.js` | `69efef5f84dddf947032bc1425067878fa610416c8885acde2ded9b01230c9b7` |
| `dsh-api-session-controller/lib/index.js` | `4cf6c66e65cce865d270fa89405b96d048ffa62e493e4ffbd1a826be2207a4cd` |

## 写者接口与运行差距

- 安装产物 `dsh/lib/profile-boot-e2mS45fC.js:217–246` 的正常启动在原 profile 写入根配置。安装包 `dsh-app-boot/lib/index.js:1739–1745,1795–1799` 的目录读取也可能回写含退役 bundle 的 manifest。探针只允许 Node 文件读取，两份原 profile 均完成解析。本轮没有接触真实历史内容、启动新宿主或创建替代历史根。
- 安装包 `dsh-session-persistence/lib/types/index.d.ts:108–166` 的 `identity` 是进程内 symbol，`open(write)` 以会话为独占单位，`flush()` 排空本 service 活跃写句柄，`list()` 覆盖本进程可见库存。此公开接口没有提供同一物理根上的跨进程写者注册、撤销旧句柄、原子冻结或全域水位。本轮仅对该版本、该接口作此判断。
- 协作写者的注册与排空可单独验证。注册名单仍缺少全域强制执行的证据。原 profile 均有启用的 stock 行，应维持阻断。后续正式验收须核对原域的运行时 provider、启动代次、真实参与者及未知或失联时的持久阻断，在同一围栏下验证排空到权威提交全程。[A05-01、05、09、12 条件](../../docs/gateway/plans/unified-platform-user-permissions/phase-a-route-review.md#5-a-05-逐项关闭清单)
- 既有跨进程与共享根反例沿用历史记录，本轮没有运行或新增规避门控的复现。[阶段 C 历史证据](../../docs/gateway/plans/unified-platform-user-permissions/phase-c-evidence.md#a-05-宿主反例与剩余接口)
