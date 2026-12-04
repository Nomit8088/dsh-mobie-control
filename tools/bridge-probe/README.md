# Bridge 验证工具

## 隔离宿主与托管链路

```powershell
node tools/bridge-probe/phase-a-host.mjs --runtime-root <DSH-安装目录>
node --test tools/bridge-probe/phase-*.test.mjs
```

宿主探针检查已安装 DSH 的 controller 行为，测试夹具覆盖库存、控制协调、原操作和恢复。生成证据留在忽略的运行目录。生产启用按[准入与验收](../../docs/shared/platform.md#生产准入与验收)核对实际部署及宿主能力。

固定 owner 探针由 `pnpm test` 和 `pnpm verify` 执行，也可用 `pnpm test:bridge:probe` 单独运行。使用仓库的 Node.js 工具链和已安装的工作区依赖，Gateway 在随机 loopback 端口启动，Bridge 使用临时历史目录和 provider 夹具。探针验证整域认领、签名策略、手机绑定和租约、`mobile/v3` 握手、Bridge 重启恢复以及 provider 丢失后的拒绝，全程无需安装 DSH 或连接真实 Tailnet。[固定 owner 探针](phase-c-fixed-owner-integration.test.mjs)

```powershell
node --test tools/bridge-probe/phase-c-fixed-owner-integration.test.mjs
```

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
