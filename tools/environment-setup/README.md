# P8 初始化预览演示

```bash
node tools/environment-setup/preview-demo.mjs
```

Node 24 直接运行 `.ts` 源码（默认剥离类型），无需额外参数；更早的 Node 22 需加 `--experimental-strip-types`。脚本读取已构建的 protocol `lib`，修改 protocol 源码后先执行 `pnpm --filter @dsh-mobile/protocol build`。

脚本在系统临时目录合成 Mac（`uv-python311-darwin`）与 Windows（`uv-python311-win32`，以 posix 路径模拟）两份样本：合成工具、解释器和根目录映射，生成具名配方并调用 Bridge 的 `previewSetup`，以表格打印每步来源、版本、资源、磁盘影响、前提、人工步骤、回退边界和风险，再演示非空目标目录被阻断。它比对预览前后的文件树快照，结束时删除临时目录；不执行进程、不访问网络、不读取个人目录。

演示使用未签名的投递对象。生产路径由 Gateway 签名，Bridge 先用 `verifyEnvironmentSetupDelivery` 校验再预览。实现见 [environment-setup-preview.ts](../../packages/dsh-mobile-bridge/src/environment-setup-preview.ts)，回归测试见 [environment-setup-preview.test.mjs](../../packages/dsh-mobile-bridge/test/environment-setup-preview.test.mjs)。
