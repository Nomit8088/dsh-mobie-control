# CET-078 隔离宿主探针

从仓库根目录运行。`DSH_INSTALL_DIR` 必须指向已安装的 npm 版 DSH `0.4.0-rc.1` CLI 根目录。探针优先使用 `DSH_NODE_EXECUTABLE`，缺省使用当前 Node。单测在未提供安装目录时标记跳过，直接执行会明确报错。需已构建仓库共享协议。

```powershell
node --test --test-isolation=none tools/bridge-probe/personal-rc1.test.mjs
node tools/bridge-probe/personal-rc1/run.mjs
node --test --test-isolation=none tools/bridge-probe/personal-access.test.mjs
node tools/bridge-probe/personal-rc1/run.mjs --personal
```

入口为每次运行新建空的临时主目录、DSH_HOME、profile、工作目录与凭据。两个独立子进程先后读写同一组测试数据，结束后删除这一组目录。只给子进程传必要的运行环境。默认只在本机回环随机端口启动受控模型和管理接口。Node TCP 检查只允许连接本进程创建的监听，用于发现意外拨号，无法替代操作系统网络沙箱。

`app-boot` 按白名单加载实装的 Cordis、SessionController、Agent、工作区、沙箱、审批和 JSONL 服务。测试驱动提供 profileContext、空网卡列表、仅返回固定文本的本机模型适配器。直接调用 Bridge 源码类，管理服务使用临时端口。默认场景传入单会话的测试授权范围，未安装 Web 插件，未启动 Web、外部模型、工具或平台任务。

`--personal` 加载 App 的个人接入、套接字、工作台和操作账本 TypeScript 源码，使用已编译的个人协议、SQLite 双库和 Bridge 工作台。测试壳用独立临时 Ed25519 密钥替代手机 Keystore，通过进程内传帧在受理回执交付前切断连接，冷启动时核查原操作。测试回执只提供受理证据，实际完成需另核对 RC1 的回合事件和 App 的聊天投影。

## 显式启用本机私网 WSS

仅在测试电脑允许临时监听时运行。以下示例限当次 PowerShell 进程，结束时还原环境。缺少开关时单测跳过，直接执行 `--lan` 会拒绝启动。需要项目现有的 `expo-camera` 和 `barcode-detector` 依赖。

```powershell
$prior = $env:CETUS_TEST_LAN_INTERFACE
try {
  $env:CETUS_TEST_LAN_INTERFACE = '0'
  node --test --test-isolation=none tools/bridge-probe/personal-lan.test.mjs
  node tools/bridge-probe/personal-rc1/run.mjs --lan
} finally {
  $env:CETUS_TEST_LAN_INTERFACE = $prior
}
```

只有该场景接收开关。选择 `personalInterfaces()` 返回的第一个本机私网 IPv4 地址，要求该地址唯一。首次绑定随机 HTTPS 端口，冷恢复只允许原端口。客户端强制以该地址为源和目标，服务端在 TLS 握手前丢弃其他来源。两端在同一个临时 Node 进程中通过实际 WSS 通信。重启会换一个进程。

通过 `Bridge.start()` 装配的 `PersonalService.execute()` 生成真实邀请。在内存中栅格化 SVG，用随项目安装的 ZXing WASM 离线解码。Node TLS 客户端信任本次测试监听器的公开自签证书，并在传输配对材料前核对二维码中的 SPKI 指纹。测试不保存二维码或输出地址、密钥、会话标识和聊天正文。管理动作直接调用本机服务。Web 所有者页面、Android 相机和系统密钥库、真实手机与跨机网络需分别验收。

[文件探针](../personal-lan/files.mjs)通过 RC1 注册临时工作区，在其中创建两个会话，只给一个会话授权 `file.read`。用会话 API 写入合成的 `deliverables/presented` 声明并刷盘。只指定 `cwd` 的未分组会话不能取得这项授权。App 业务层经 WSS 列出文件、预览文字、保存二进制内容。每次越权拒绝后先检查原连接和文件引用失效，再重新认证。冷启动后模拟用户选择目录期间源文件被替换，检查不会创建对外副本。暂存和目标使用临时 Node 文件句柄，未调用真实 `present` 工具或 Android 系统选择器。

## Windows 实测记录

2026-12-27，仓库基线 `a43f9da9` 加本轮未提交修改，Node `26.15.1`，DSH 与 JSONL `0.4.0-rc.1`，Cordis `4.3.0`。默认用例通过，独立复跑耗时约 6.1 秒。

| 检查 | 观察值 |
|---|---|
| M0.01 冷启动 | 初始历史 0，两次启动管理接口无凭据 401、临时凭据 200，托管记录 0，未更换历史后端 |
| M0.04 合成会话 | 同目录 2 条。创建后立即可见的 JSONL 路径 0，完成两个基线回合并显式刷盘后 2。限定目录仅 1 条 |
| M0.04 目标消息 | 受理后阻塞模型时已核对入队、输入和原请求号，此时尚无回复。释放后收到文本增量，模型调用 1 次 |
| M0.05 进程重启 | 两条会话的物理身份、历史域与工作目录身份保持一致。交叉替换会话身份遭拒。冷读目标新增输入与完成回复各 1，模型新增调用 0，另一会话事件摘要不变 |
| P01、P02、P04、X02 进程内传帧 | 并发申请、旧码重放、跨会话读写均遭拒。回执丢失后手机保留待查 1 条，原号查询 1 次确认受理。业务、RC1 控制器与模型各调用 1 次，恢复阶段均为 0。在线及离线撤权后重连被拒。约 10.4 秒 |
| A01 本机私网 WSS | 真实邀请 SVG 解码成功，错指纹在握手阶段被拒。可见会话 1/2，受控回复增量与聊天正文一致。冷启动在原端口恢复，原号受理与回复各核实 1 条，另一会话未变，撤权断开 |
| A04 同一 WSS 探针 | 三份声明可见两份，跨会话列表和工作区外坐标分别拒绝。文字预览一个窗口，二进制保存两个窗口共 262161 字节，逐字节一致。冷启动重新读取声明，选择期间换源后拒绝保存 |
| 关闭 | 旧归属检查失效，额外 TCP 尝试 0，监听残留 0，临时目录已清理 |

其他测试可调用 `runRc1Probe(new URL(...))`，模块需提供 `exercise(host)` 和 `recover(host, state)`。首轮返回的 JSON 只在隔离目录中暂存。首轮明确返回 `createdSessionId` 时，额外核验该目录下新增第三个会话的物理身份，其他场景仍须恰好两个会话。`host.withBridge(async (deps, bridge) => ...)` 管理启停并提供 `personalDependencies()`。`host.model.hold()` 返回 `started` 和 `release()`，用于在回复前插入故障。模块只可向 `evidence` 导出匿名布尔值和整数计数。上述实测只覆盖对应组件和断点。
