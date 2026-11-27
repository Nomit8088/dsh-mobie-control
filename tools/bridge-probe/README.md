# Bridge 验证工具

## 隔离宿主与托管链路

```powershell
node tools/bridge-probe/phase-a-host.mjs --runtime-root <DSH-安装目录>
node --test tools/bridge-probe/phase-*.test.mjs
```

宿主探针检查已安装 DSH 的 controller 行为，测试夹具覆盖库存、控制协调、原操作、恢复与固定 owner 链路。生成证据留在忽略的运行目录。生产启用按[准入与验收](../../docs/shared/platform.md#生产准入与验收)核对实际部署及宿主能力。

> 已移除随 `mobile/v2` 废弃的独立探针脚本（原 `bridge-probe.mjs`、`admin-api-check.mjs`、`admin-page-render.mjs`、`pairing-fixture.mjs`）。
> 下文 `## 测试实例说明` 中若有提及，均只针对当前宿主夹具规则。

## 测试实例说明

probe 会在临时 dsh 的 profile patch 中把 shipped `standard` agent preset 的 `tool-ask-user` 覆盖为
`mode: timed`（其余 preset 配置原样复制），以便用真实 DSH 触发 `timeout: 1` 的 timed 提问，验证
open→continued 迁移与 `userQuestions.answer` 路径。该覆盖只作用于 probe 拉起的临时实例，不改用户 profile。

## 产物

- `.tmp/bridge-probe/progress.log`：逐步进度
- `.tmp/bridge-probe/evidence.log`：关键帧/响应证据（token 已脱敏）
- `.tmp/bridge-probe/result.json`：机器可读的场景矩阵与清理结果
