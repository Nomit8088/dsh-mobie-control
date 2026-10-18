# dsh-mobile

用**原生 Android App** 远程控制跑在自己电脑上的 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness)，
支持多台电脑之间切换、审批推送；不是浏览器方案（区别于 `dsh-pocket`）。

## 架构（方案 C）

```
Android App ⇄(WSS/局域网直连)⇄ Gateway ⇄(outbound WSS)⇄ 电脑端 Worker ⇄ DSH Host 插件 ⇄ ctx.sessions/approval/...
   Expo/RN                  Cloudflare Workers           dsh 插件内 uplink        mobile/v1 协议
```

- **手机 App**：Expo / React Native（Android 先行），Neumorphism 视觉风格。
- **电脑端**：DSH Host 插件（Cordis）+ uplink；无需公网 IP、不开端口。
- **Gateway**：Cloudflare Workers + Durable Objects + D1/KV（本地用 `wrangler dev`）。
- **认证**：无账号；电脑生成一次性配对码 → 手机扫码/手填 → 设备凭据（短 JWT + refresh，可吊销）。
- **推送**：小米 Mi Push 为主，预留其它厂商 provider。
- **多设备**：多台电脑（worker）各自一条绑定，App 内切换。

## 文档

- 架构与方案：[docs/native-mobile-remote-design.md](docs/native-mobile-remote-design.md)
- 功能取舍表：[docs/feature-matrix.md](docs/feature-matrix.md)
- 视觉规范（Neumorphism）：[docs/mobile-ui-style.md](docs/mobile-ui-style.md)
- 阶段 0 协议验证报告：[docs/p0-probe-report.md](docs/p0-probe-report.md)
- 协议（mobile/v1）：docs/protocol.md（待写）

## 当前进度

- [x] 方案设计、功能取舍表、视觉规范
- [x] 仓库骨架（pnpm workspace）
- [x] **阶段 0：协议验证** —— `tools/protocol-probe` 已在本机 DSH `0.2.1-rc.2` 跑通
  （v1 cookie → `/api/session/list` 44 条会话 → `/api/remote.mux` `$events` ready →
  `session/follow` snapshot cursor=2086/records=735 → `session/control` baseline）
- [ ] 阶段 1：`mobile-protocol` + Host 插件 + Expo MVP（局域网）
- [ ] 阶段 2：Cloudflare Gateway + 配对 + presence + 小米推送 + 多设备
- [ ] 阶段 3：增强/上架

## 快速验证（阶段 0）

需要本机安装 DSH（`npm i -g @deepseek-ai/dsh`）。

```powershell
pnpm install
# 另开一个 dsh web（不要占用正在用的 3080），并拿到带 token 的 URL：
dsh --profile web --port 3999 --no-open
# 终端会打印: dsh web: http://127.0.0.1:3999/?token=...
node tools/protocol-probe/probe.mjs "http://127.0.0.1:3999/?token=..."
```

探针会验证：v1 cookie 交换 → `POST /api/session/list` → `/api/remote.mux` 的 `$events` ready →
`session/follow` 快照/事件 → `session/control` baseline。

## 目录

```
packages/   mobile-protocol / dsh-mobile-bridge / mobile-push-xiaomi / e2e
apps/       gateway（Cloudflare Worker）/ mobile（Expo App）
tools/      protocol-probe（阶段 0）
docs/       方案/功能/视觉文档
```

> 说明：DSH 正在快速迭代（本机验证版本 `0.2.1-rc.2`）。插件只依赖稳定缝，协议走 `mobile/v1` 隔离。
