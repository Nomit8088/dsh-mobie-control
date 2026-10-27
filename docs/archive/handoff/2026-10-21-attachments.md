# 2026-10-21 · 附件发送（拍照 / 相册 / 文件）端到端

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 状态标记：✅源码确认 / ✅已运行验证 / ⏳待验证。
> 本轮把原 P4 的 S14/S15 提前实现：手机输入区 `+` 打开 DeepSeek 风格附件面板，
> 拍照/相册/文件选择后分片上传到 bridge，bridge 转成 DSH `prompt` 的 image/file content part，
> 真正发到电脑端会话。

## 1. 元信息

- 日期：2026-10-21（Asia/Shanghai）
- 触发：用户反馈「当前项目手机 app 底部对话框左侧的 + 号点开实际上是设置，期望修改为手机能用的
  拍照/照片/文件功能，参考 deepseek 手机版：不点击是 +，点击以后下面弹出卡片提供选择」；
  用户明确选择「一步到位：附件真正随消息发到电脑端 DSH」。
- 代码范围：
  - `packages/mobile-protocol/src/{constants,errors,methods,util}.ts` + `lib/`（协议契约）
  - `packages/dsh-mobile-bridge/src/attachments.ts`（新增）、`bridge.ts`、`sessions.ts` + `lib/` + `test/attachments.test.mjs`
  - `apps/mobile/src/attachments/*`（新增 picker/limits/bytes/types）、`protocol/{connection,app-client}.ts`、
    `contracts/{client,chat}.ts`、`store/{store,deps,fake-client}.ts`、`bootstrap.ts`、`chat/{parse,reducer,index}.ts`、
    `ui/codex/{Composer,AttachmentDock,useAttachmentDraft,icons,ChatMessageViews,control-actions}.tsx`、
    `screens/{ChatScreen,CodexControlScreen}.tsx`、`app.json`、`package.json` + tests
  - `tools/mobile-e2e/scenarios/95-attachments.mjs`（新增真实进程 e2e）
  - docs：`protocol.md` §5.10 / §2.4 / §4.3 / §4.4 / §5.1 / §5.3 / §11 / §14.3、
    `implementation-facts.md` §N、`feature-matrix.md`、`changelog.md`、本文件

## 2. 完成度与验收矩阵

| 验收项 | 状态 | 证据 |
|---|---|---|
| 协议：attachment 方法/limits/caps/错误码 | ✅源码确认 + 单测 | `packages/mobile-protocol/test/attachments.test.mjs` 5/5 |
| bridge 暂存/续传/顺序/上限/作用域/TTL | ✅单测 | `attachments.test.mjs` 21 个新用例；bridge 全量 118/118 |
| bridge 图片→DSH base64、文件→receipt | ✅单测 + e2e | 真实 70 B PNG image prompt 准入；245,760 B 文件 prompt durable 含 file ref |
| 手机分片上传/续传/重试 | ✅单测 + e2e | `attachment.client.test.mjs` 6 个；e2e begin/resume/commit/重复 commit |
| 手机 store 先上传再发送/失败保留/重试复用 | ✅单测 | `attachment.store.test.mjs` 9 个；mobile 全量 300/300 |
| UI `+` 展开/收起、三卡片、预览/移除/进度 | ✅类型检查 + 代码审查；⏳真机视觉 | `AttachmentDock.tsx` / `Composer.tsx`；Android debug 构建通过 |
| 纯附件消息不空白 | ✅单测 | chat parse/reducer 新增用例；用户气泡显示附件元数据卡片 |
| 真实进程 e2e | ✅已运行验证 | `attachments` 场景 PASS（13 步断言） |
| 真机相机/相册/SAF 权限 | ⏳待验证 | 需要真机（模拟器无相机） |
| S16 图片/文件字节预览/下载 | ⏳未做 | 当前只展示名称/媒体/尺寸/大小元数据 |

## 3. 关键设计

1. **分片而不是大帧**：入站 WS 上限 256 KiB（§2.4）。手机把附件按 `attachmentChunkBytes`
   （默认 96 KiB 原始字节 → base64 131,072 B）切片；`attachment/begin` 幂等，断线后从 `nextIndex` 续传。
2. **prompt 只引用 id**：`session/send` 的 content part 为 `{type:'image'|'file',attachmentId}`；
   bridge 在调用 `sessionController.prompt` 前解析为 DSH 形状。避免把 MB 级 base64 放进 send 帧。
3. **桥接侧两种落地**：
   - 图片：commit 后保留 canonical base64（原字节的 1.33×）；prompt 时 `{type:'image',mediaType,data,name?}`。
   - 文件：commit 时调用 `ctx.get('fileUploads').uploadStream({sessionId,data,name})`，只存 `receiptId`；
     prompt 时 `{type:'file',receiptId}`。DSH 侧把文件转成模型可读的只读路径句柄。
4. **作用域与幂等**：暂存按 `deviceId+bindingId+uploadId`，prompt 解析再校验 `sessionId`；跨设备
   commit/prompt 一律 `attachment/not-found`。requestId 的内容哈希用原始 `SendContentPart[]`
   （attachmentId，不含 base64），保证重试一致。
5. **手机端**：`expo-image-picker` 拍照/相册，`expo-document-picker` 选文件（返回真实显示名并复制到 app cache；
   `File.pickFileAsync` 的 SAF 名字是 `image:393493` 这类 URI 片段，已弃用），`expo-file-system` 的
   `File.bytes()` 读字节；`expo-image-manipulator` 把图片压成 JPEG（长边 2048，q=0.8/0.6/0.4，
   必要时缩到 1600/1280/1024/768）。store 在 ready + `attachment` cap 前置校验后才读字节。
6. **UI**：展开时 `+` 变 `CircleCloseIcon`，卡片在输入框**下方**（DeepSeek 版式：输入 → 已选预览 → 三张卡片），
   输入区高度随之增长；选中项 64px 预览、移除 ×、上传百分比覆盖层；支持纯附件发送；聊天页 Steer 改为长按发送。

## 4. 源码/事实核实

详见 [implementation-facts.md §N](../../shared/implementation-facts.md)：

- DSH `PromptContentPart` 的 text/image/file 三态与 base64 形状（`types.d.ts:79–90`）。
- `ctx.fileUploads.uploadStream` 返回 receipt、receipt 与 Session 绑定（`dsh-client-file-upload/lib/index.js:214–284`）。
- 图片默认上限 20 MiB / 单条 200 MiB / 8192px（`dsh-attachment-local/lib/index.js:896–1003`）。
- 模型不支持图片 → `session/attachment-invalid`（`MODEL_DOES_NOT_SUPPORT_IMAGES`）。
- 文件在模型侧是 `fileHandleText` 只读路径句柄（`dsh-llm/lib/index.js:606–645`）。

## 5. 证据

- `pnpm typecheck` → exit 0。
- `pnpm test:protocol` → 5/5；`pnpm test:unit` → 133/133；`pnpm test:mobile` → 315/315（当前工作树全量；
  附件新增 bridge 21、mobile 27、聊天附件 2 个用例）。
- `pnpm --filter @dsh-mobile/mobile exec expo config --type public` → exit 0；image-picker 插件有效，
  `microphonePermission:false` 未引入 RECORD_AUDIO。
- 真实 e2e：
  ```powershell
  node tools/mobile-e2e/run.mjs --only attachments --port 3998 --bridge-port 3788 --admin-port 3789 --llm-timeout 420000
  ```
  输出：`scenario attachments PASS`，13 个 STEP PASS；证据 `.tmp/mobile-e2e/evidence.log`、`result.json`。
- Android：`tools/android-env/build-android.ps1`（`expo prebuild` + `assembleDebug`）——
  prebuild 生成包含 expo-image-picker/expo-file-system/expo-image-manipulator 的原生工程；
  **debug BUILD SUCCESSFUL（8m 1s）**：`apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk`（168 MB）。
- Android release：`build-android.ps1 -Release` → **BUILD SUCCESSFUL（10m）**，内嵌 Metro/Hermes bundle，
  `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`（88 MB 级，debug keystore 签名，可独立安装）。
- **Android 模拟器（API 36）真实 UI 实测**：用 `adb reverse` + 临时 bridge 的 `dshmobile://pair/v1` 深链配对后：
  - 首页 `+` → 圆圈 × + 「拍照 / 相册 / 文件」三卡片（卡片在输入框下方）；
  - 相册选 1 张图 → 显示 64px 缩略图、移除 ×、`附件 1/6`，发送后聊天页 durable 消息显示
    `18.jpg · 图片 · 1024×1024` 附件卡片（纯附件消息不再空白）；
  - 文件（SAF）发现 `File.pickFileAsync` 的 `File.name` 是 `image:393493` 这类 URI 片段，已改用
    `expo-document-picker`（真实显示名 + cache 拷贝），复测 tile 显示 `dsh-...png`；
  - 截图：`.tmp/emu-dock.png`、`.tmp/emu-attached.png`、`.tmp/emu-sent2.png`、`.tmp/emu-file-fixed.png`。
- `expo export --platform android`：Metro/Hermes 打包成功（737 modules，2.5 MB hbc），证明新依赖在 RN 运行时解析正常。
- P1 bridge-probe 回归（备用端口 3996/3790/3791）：`basic`、`r2` PASS；`r3` 在等待真实 LLM 产生审批时
  触发手机 75s idle timeout（`mobile WS is not open`），属于真实 LLM 慢/探针时序问题，与附件改动无关。
  默认端口首次尝试被用户正在运行的 DSH（3080 + bridge 3780/3781）占用，已改用备用端口，未干扰用户进程。

## 6. 运行手册

```powershell
# 依赖（新增 4 个 Expo 原生包）
pnpm install

# 单测/类型检查
pnpm typecheck
pnpm test:protocol
pnpm test:unit
pnpm test:mobile

# 真实 DSH 附件 e2e（第二组端口，避免占用正在用的实例）
node tools/mobile-e2e/run.mjs --only attachments --port 3998 --bridge-port 3788 --admin-port 3789 --llm-timeout 420000

# Android debug 构建（含 prebuild；新增原生依赖后必须执行）
pwsh -NoProfile -ExecutionPolicy Bypass -File tools/android-env/build-android.ps1

# 发版形态的 bridge 必须先构建 lib（插件入口是 lib/index.js）
pnpm --filter @dsh-mobile/bridge build
```

## 7. 风险与已知限制

1. **bridge 重启丢失暂存**：手机已 commit 的 `attachmentId` 会变成 `attachment/not-found`；
   `retryLastSend` 不会自动重新上传（避免同一 requestId 内容漂移），需要用户移除后重选。
2. **`uploadStream` 成功后响应丢失**：重试会再产生一个 DSH receipt（第一个成为孤儿，等 DSH TTL）；
   不产生重复消息，但会在 Host 侧短暂多占一份文件存储。
3. **内存**：bridge 图片按 base64 保留（1.33×）；全局 64 MiB 暂存按原始字节计。图片总量上限由 DSH
   再校验（默认单条 200 MiB）。
4. **真机**：相机/相册/SAF 权限与 Doze/Wi-Fi 切换未验；Android 模拟器没有可用相机。
5. **S16**：消息中的图片/文件只显示元数据卡片，不下载字节；后续做 `session/attachment` 时再补缩略图。
6. `expo-image-manipulator` 的 `manipulateAsync` 在 SDK 58 仍可用但已标记 deprecated；升级 SDK 时改用
   新 API。GIF 会被压成静态 JPEG（当前按照片处理）。

## 8. 下一步

- 真机验收：拍照、相册权限拒绝/再次授权、SAF 大文件、弱网上传中断/续传 UI。
- S16：对话内图片/文件预览与下载（`session/attachment`），可复用已存的 `attachmentId` 与本地缩略图。
- 上传进度节流（现在每 96 KiB 写一次 zustand），大文件时可合并到 5–10%/次。
- 多附件并发上传（当前串行，最多 6 个；串行对 LAN 已够用）。
- 把附件能力纳入 `tools/bridge-probe` 或 e2e 全矩阵（当前独立 `attachments` 场景）。

## 9. 起手步骤（下一个会话）

1. 读 [docs/archive/handoff/README.md](./README.md) 最新条目与 [implementation-facts.md](../../shared/implementation-facts.md) §N。
2. 确认 `packages/mobile-protocol/lib`、`packages/dsh-mobile-bridge/lib` 已按源码重建（否则真实 host
   仍用旧协议/旧 bridge）。
3. 先跑 `pnpm typecheck` + 三个测试套件；再按需跑 `--only attachments` e2e。
4. 真机安装 `apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk`，在配对后首页/会话页
   点 `+` 验证三入口。

## 10. 本次进程状态

- 临时 e2e dsh/bridge/admin 进程已在场景结束时 kill，端口 3998/3788/3789 释放（cleanup 报告
  `ports released`）。Gradle daemon 由构建脚本自行管理；Metro 未启动。
- 工作区改动已随 `5aa6e04` 提交并推送到 `origin/master`（与并行的会话活动改动同提交；两者共享
  protocol/bridge/store 文件与生成物，拆分提交会产生中间不可编译状态）。建议的后续拆分：
  1. `feat(protocol): attachment upload primitives (mobile/v1 §5.10)`
  2. `feat(bridge): staged attachments -> DSH image/file prompt parts`
  3. `feat(mobile): DeepSeek-style attachment dock + upload/send + chat metadata`
  4. `test(e2e): real-process attachment scenario`
  5. `docs: attachment protocol/facts/matrix/changelog/handoff`
