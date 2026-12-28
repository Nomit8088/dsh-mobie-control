# CET-078 独立个人 Bot 本机联调

从仓库根目录执行。依赖仓库已安装的 Bot Runtime、共享协议和 App 相机解码包。先构建 Bot Runtime，再在允许短时绑定本机私网端口的测试电脑上运行。缺少开关时单测跳过，直接执行探针会在创建临时目录前停止。

```powershell
pnpm --filter @dsh-mobile/bot-runtime build
$prior = $env:CETUS_TEST_LAN_INTERFACE
try {
  $env:CETUS_TEST_LAN_INTERFACE = '0'
  node --test --test-isolation=none tools/bridge-probe/personal-bot.test.mjs
  node tools/bridge-probe/personal-bot/run.mjs
} finally {
  $env:CETUS_TEST_LAN_INTERFACE = $prior
}
```

两个命令分别独立完成一轮双进程联调。单测给出通过或失败，直接运行输出匿名计数。每轮使用临时目录和独立密钥，结束后由父进程删除。首次进程创建独立 Bot，使用 CLI 配置流程连接本机回环 Chat Completions 测试服务。恢复进程没有模型服务，任何额外模型请求都会使检查失败。

`0` 表示选择 `personalInterfaces()` 返回的第一个本机私网 IPv4 地址，要求该地址唯一。首次使用随机端口，重启只允许恢复原端口。WSS 的源和目标均为该地址，其他来源在 TLS 握手前丢弃。测试检查 Node TCP 连接和 `fetch` 目标，检查范围限于当前测试进程。

本次联调使用实际 CLI 的个人节点、授权服务和终端二维码渲染函数。ZXing WASM 在内存中解码终端半块字符生成的图案。App 运行个人配对、连接、话题和账本的 TypeScript 实现，测试壳用本机临时密钥和 WSS 代替 Android 原生边界。节点签发普通聊天邀请，配对时核对双方六位数并分别确认。首轮仅发送一次，校验回复增量，刻意在 App 话题组件结算前截留已收到的结束帧。

## Windows 实测

2026-12-27，Node 26.15.1，本轮未提交源码和对应 Bot Runtime、协议构建产物。一次完整运行约 6.3 秒。

| 检查 | 观察结果 |
|---|---|
| 终端扫码与身份 | 真实邀请解码成功，错误证书指纹遭拒，双端同意后建立绑定 |
| 消息与工具 | Mastra 请求回环模型 1 次，携带工具 0 个。收到完整文本增量，截留结束帧后手机保留待查记录 1 条 |
| 双端重启 | 恢复原监听、设备绑定和话题。自动按原操作号查回合 1 次，另查通用回执。操作号、回合号及回复消息标识一致，读回用户和助手消息各 1 条 |
| 撤销与清理 | 旧连接关闭，界面状态清空，再次认证遭拒。恢复阶段写请求和模型调用均为 0，额外网络尝试及监听残留均为 0，临时目录清理完成 |

每个阶段中 App 和 Bot 运行在同一个临时 Node 进程，经真实内核 WSS 通信。此实验使用临时身份和受控模型，未覆盖 Android 真机相机、系统密钥库、跨设备网络、真实模型提供方或人工终端操作。
