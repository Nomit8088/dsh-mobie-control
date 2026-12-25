# 本机 macOS 工具链

状态：本机开发环境记录（2026-11-28 核对，2026-12-03 补充平台 root 密钥离线副本与 Bot 回源）。适用于当前仓库在本机的构建、测试与本地联调，不改变产品运行契约。外置盘完整清单见 `/Volumes/EXT-1TB/README.md`。

## 机器与目录

- 机器：macOS 26.6.2（Darwin 25.6.0），Apple M4，24 GB 内存。
- 仓库：`/Volumes/EXT-1TB/agentPrograms/dsh-mobie-control`，位于 APFS 外置 SSD。
- 通用共享工具链：`TOOLCHAIN_ROOT=/Volumes/EXT-1TB/toolchain`。
- Android 构建工具链：`CETUS_TOOLCHAIN=/Volumes/EXT-1TB/android-toolchain`（沿用 `tools/android-env/build-android.sh` 的既有变量名，见 [Android 构建说明](../../tools/android-env/README.md#macos-and-external-toolchains)）。
- 系统默认 Node 仍是 `/opt/homebrew/bin/node` v26.13.1；加载本机工具链后，当前 shell 会优先使用外置盘的 Node 24。

## 通用工具链

路径：`/Volumes/EXT-1TB/toolchain`。以下组件都通过 `TOOLCHAIN_ROOT` 共享，不应复制进仓库。

| 组件 | 版本 | 入口 |
| --- | --- | --- |
| Node.js | 24.22.3 | `bin/node` |
| npm | 11.19.1 | `bin/npm` |
| corepack | 0.36.0 | Node 自带 |
| pnpm | 11.7.0 | `bin/pnpm` |
| Docker CLI | 29.10.1 | `bin/docker` |
| Docker Compose | 5.8.1 | `bin/docker-compose` / `docker compose` |
| Colima | 0.10.3 | `bin/colima` |
| Lima | 2.3.0 | `bin/limactl` |
| Playwright 浏览器 | Chromium Headless Shell 159.0.8154.6、FFmpeg 1013 | `playwright-browsers/` |
| Docker Server | 29.5.2（Ubuntu 24.04.4 LTS arm64） | Colima VM |

初始化当前 shell：

```bash
source /Volumes/EXT-1TB/toolchain/env.sh
node -v        # v24.22.3
pnpm -v        # 11.7.0
docker version
```

Colima 是 macOS 上的 Linux VM 管理器，不是项目组件；Docker CLI 通过它提供的 socket 使用 Docker。常用命令：

```bash
colima status
colima start
docker run --rm hello-world
colima stop
```

Docker Hub 直连在当前网络下会超时，Colima 已配置 `docker.m.daocloud.io` 镜像；MCR（`mcr.microsoft.com`）可直接使用。生产镜像应固定 digest 并评估第三方镜像源风险。

## Android 构建工具链

路径：`/Volumes/EXT-1TB/android-toolchain`，详细版本与安装说明见 [Android 工具链 README](../../tools/android-env/README.md#macos-and-external-toolchains) 和 `/Volumes/EXT-1TB/README.md`。

| 组件 | 版本 / 内容 |
| --- | --- |
| JDK | Temurin 17.0.21.1+2（`jdk-17/`） |
| Android SDK | cmdline-tools 16111833、platform-tools 37.0.3、platforms android-36/android-37.0、build-tools 36.0.0/37.0.0、NDK 27.1.12297006、CMake 3.22.1 |
| Go | 1.27.4 |
| Gradle | 9.4.1（`gradle-home/`） |
| 敏感文件 | `keys/official/`（APK 签名与更新清单密钥）、`keys/platform-root/`（生产平台 root 密钥离线副本）、`platform.env`；不要复制或提交 |

构建前设置：

```bash
export JAVA_HOME=/Volumes/EXT-1TB/android-toolchain/jdk-17
export ANDROID_HOME=/Volumes/EXT-1TB/android-toolchain/android-sdk
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export GRADLE_USER_HOME=/Volumes/EXT-1TB/android-toolchain/gradle-home
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
```

### 平台 root 密钥离线副本

`/Volumes/EXT-1TB/android-toolchain/keys/platform-root/platform-ed25519.pem` 是生产 Gateway `CETUS_PLATFORM_SIGNING_KEY_FILE`（`tx_server:/etc/cetus/keys/platform-ed25519.pem`）的副本，2026-12-03 复制并逐字节核对。它是平台签名信任的 root（kid `dc25f2f0d74db0e85cea5f97c9a7d074606171f264cfc4b266a818e4837fec32`），只签 keyset 文档与 root 轮换声明，并派生加密 leaf 私钥的密钥。目录内 README 记录 kid、文件摘要和不打印私钥的核对命令。root 轮换（`platform-trust-root-rotate`）后同步替换本副本并更新 README。职责与恢复规则见[签名信任运维](../gateway/operations.md#签名信任运维)。

Release APK 继续使用 [build-android.sh](../../tools/android-env/build-android.sh)；该脚本默认读取 `CETUS_TOOLCHAIN=/Volumes/EXT-1TB/android-toolchain`，不要和通用工具链的 `TOOLCHAIN_ROOT` 混用。`sdkmanager` 单独运行前必须先设置 `JAVA_HOME`。

### 会话自动发布 App 密钥（本机内盘）

- 密钥文件：本机内盘 APFS `~/.cetus-release/app-release.key`（目录 `0700`、文件 `0600`，43 字符 base64url 32 字节独立发布密钥），与 `tx_server:/etc/cetus/keys/app-release.key`（`/etc/cetus/platform.env` 中 `CETUS_APP_RELEASE_KEY_FILE=/etc/cetus/keys/app-release.key`）一一对应；独立于 `CETUS_APK_UPLOAD_KEY_FILE`，且不存放在外置 `noowners` 盘上。
- 环境变量：`~/.zshrc` 与 `/Volumes/EXT-1TB/toolchain/env.sh` 已导出 `CETUS_PLATFORM_ORIGIN="https://www.timonstack.cloud"` 和 `CETUS_APP_RELEASE_KEY_FILE="$HOME/.cetus-release/app-release.key"`（仅记录路径与公网 origin，不包含密钥正文）。
- 发布命令：构建并核对签名 APK 后，直接运行：

```bash
pnpm release:app \
  --origin "$CETUS_PLATFORM_ORIGIN" \
  --apk /Volumes/EXT-1TB/android-toolchain/out/cetus-<ver>-vc<code>-release.apk \
  --secrets /Volumes/EXT-1TB/android-toolchain/keys/official \
  --aapt /Volumes/EXT-1TB/android-toolchain/android-sdk/build-tools/37.0.0/aapt2 \
  --notes "<更新说明>"
```

规则与门禁见[会话自动发布 App](../gateway/operations.md#会话自动发布-app)。

## AI 运行环境（可选）

`/Volumes/EXT-1TB/ai` 下有本机 AI 服务环境：Python 3.12.16/uv 0.13.9（`openwebui/venv/`）和约 22 GB 的 Ollama 模型（`qwen3:8b`、`qwen3:14b`、`huihui_ai/qwen3-abliterated:14b`）。这些不是仓库构建依赖；模型文件不要复制进项目目录。

## 本机外置盘 Bot 运行时容器（联调/验收用）

2026-12-01 已在本机 Colima（虚拟磁盘位于 `TOOLCHAIN_ROOT/runtime/lima/`）部署 `@dsh-mobile/bot-runtime` 本地验收节点，编排与配置位于 `/Volumes/EXT-1TB/docker/bot-runtime/`：

| 位置 / 对象 | 用途与说明 |
| --- | --- |
| 镜像 `cetus-bot-runtime:local` | 基于 [deploy/bot-runtime/Dockerfile](../../deploy/bot-runtime/Dockerfile) 构建的 `arm64` 镜像（非 root `10001:10001`、Playwright Chromium Headless Shell rev 1255，预装 `gh`、`lark-cli`、`wecom-cli`） |
| `/Volumes/EXT-1TB/docker/bot-runtime/docker-compose.yml` | 单写者容器编排（`read_only: true`、`cap_drop: [ALL]`、`no-new-privileges:true`），宿主机仅回环绑定 `127.0.0.1:8788`（`/bot/v1`，由本机 `tailscale serve` 暴露到 tailnet）与 `127.0.0.1:8789`（Admin 专属 `mac-computer-daemon` 反向桥接，**严禁加入 `tailscale serve`**）；通过宿主机 `env_file` 读取内盘 `~/.cetus-computer-daemon/bridge.env`（`0600`），外置盘零共享密钥落盘 |
| `/Volumes/EXT-1TB/docker/bot-runtime/config/` | `bots.json`（对接 `https://www.timonstack.cloud`，`publicEndpoint` 为 `wss://bot.timonstack.cloud/bot/v1`，启用 `computer` 唯一 admin 硬锁与 `allowContainerBind: true`，并在顶层 `models[]` 为 `magpie/codex/gpt-6.2-sol` / `gpt-6.2-astra` 声明 `inputModalities: ["text", "image"]`）与节点密钥 `node-ed25519.pem`（`noowners` VirtioFS 下 `0644` 供容器只读读取） |
| `~/.cetus-computer-daemon/`（内盘 APFS） | Mac mini 宿主机 `mac-computer-daemon` 独立运行目录（`0700`）：含 `auth.token`（`0600`）、`bridge.env`（`0600`）、`config.json`（`0600`）、`tls/` 自签 SPKI 证书、`audit.jsonl`、`logs/` 以及经 `pnpm deploy --prod` 部署的 `runtime/`（含稳定签名 `CetusComputerHelper.app`，避免 `launchd` 访问外置盘触发 Removable Volume TCC 阻断与 USB 休眠风险），由 `~/Library/LaunchAgents/dev.cetus.mac-computer-daemon.plist` 常驻托管并仅监听 Tailnet `100.102.47.126:18790` |
| `/Volumes/EXT-1TB/docker/bot-runtime/bot.env` | 模型供应商密钥占位符（当前留空；填入本地测试 Key 或启用本机 Ollama 后重启即可生效） |
| Docker 命名卷 `cetus_bot_runtime_data` | Colima Linux VM 内部 `ext4` 卷（物理存储仍在 `/Volumes/EXT-1TB`），保障 `ledger.sqlite` / `mastra.sqlite` 的 WAL 与 `10001:10001` 权限 |
| `/Volumes/EXT-1TB/docker/bot-runtime/backup.sh` | 调用容器内 `deploy/bot-runtime/backup-sqlite.mjs` 生成一致性双库快照并导出至 `backups/` |

该部署仅用于本机开发联调与验收，不作为 7×24 生产环境（遵循下方安全边界）。

真机经公网 `wss://bot.timonstack.cloud/bot/v1` 接入，回源走 Tailscale，不再使用 SSH 反向隧道：

| 环节 | 配置 |
| --- | --- |
| 公网入口 | `tx_server` 宿主机 Caddy 的 `bot.timonstack.cloud` 站点将 `GET /bot/v1` 转发到 `100.102.47.126:8788`，该路由的 `transport http` 设置 `dial_timeout 12s` |
| `tx_server` 入网 | Tailscale 节点 `tx-gateway`（100.73.54.92），`tailscale up --hostname=tx-gateway --accept-dns=false --accept-routes=false --shields-up`，不接受任何入站 tailnet 连接；需在 Tailscale 管理台关闭该节点的 key expiry |
| 本机暴露 | `tailscale serve --bg --tcp 8788 tcp://127.0.0.1:8788`，仅 tailnet 可达；`tailscale serve status` 查看，`tailscale serve --tcp=8788 off` 关闭 |

`tx_server` 的 `cetus-bot-tailnet-probe.timer` 在上次探测结束约 30 秒后再次请求私网 `http://100.102.47.126:8788/healthz`，减少长时间空闲后的中继建连等待。探测超时或失败写入 `journalctl -u cetus-bot-tailnet-probe.service`，公网健康路径仍返回 404。

Caddy 无法在拨号时限内连上 Mac mini 时返回 502。先检查本机 `tailscale serve status` 和 `curl http://127.0.0.1:8788/healthz`，再从 `tx_server` 检查私网探测结果。探测失败时，对照 Caddy 与 `tailscaled` 同时段日志定位中继和拨号耗时。

2026-12-08 核对 Google 连接器时，容器健康检查为 200，生效环境缺少 `BOT_GOOGLE_CLIENT_ID` 和 `BOT_GOOGLE_CLIENT_SECRET_FILE`，启动日志的 `connectors=` 未列出 `google`。回环和公网的 `/oauth/google/callback` 都返回运行时的 JSON 404。容器能解析 Google 域名，但 HTTPS 直连 `accounts.google.com`、`oauth2.googleapis.com` 和 `www.googleapis.com` 均超时。同批请求 Gateway 信任健康端点返回 200。

运行容器未配置代理。给单次容器探针设置 `NODE_USE_ENV_PROXY=1` 和 `HTTPS_PROXY=http://host.docker.internal:<macOS 系统 HTTPS 代理端口>` 后，OpenID 配置和 Drive API 发现文档返回 200，Gmail、Calendar 与用户信息端点返回 401，无参数的令牌端点 GET 返回 404。探针验证了节点可经现有宿主代理访问 Google。启用连接器仍需配置客户端凭据、为常驻进程配置可用出站并完成真实 OAuth 验收。[Google 节点部署与验收](../../deploy/bot-runtime/README.md#google-workspaceoauth-读写)

2026-12-10 排查群聊回复失败时，macOS 查询平台、目标网页及搜索域名用时 16–217 毫秒。容器系统解析两项用时约 4 秒，另一项超过 6 秒。Docker DNS 将外部查询交给 Colima 配置的 `1.1.1.1` 和 `8.8.8.8`。从同一容器分别直查，前者三次超时，后者均在 100 毫秒内返回。Colima 当前禁用了 Lima 的宿主解析器转发。修复时可先在维护窗口移除不可达的静态解析器，或改用宿主解析器转发，再从容器验证这三个域名、平台健康入口以及真实流式模型请求。本次检查未切换现网 DNS。[群聊模型故障排查](../../deploy/bot-runtime/README.md#群聊模型故障排查)

## 仓库外参考源码（只读）

- Mastra 参考仓：`/Volumes/EXT-1TB/agentPrograms/mastra`（浅克隆 + 稀疏检出 `packages/core`、`packages/memory`、`packages/mcp`、`stores/libsql`）。
- 当前已检出并核对的 release tag：`@mastra/core@1.86.0`（对应包版本：`@mastra/core@1.86.0`、`@mastra/memory@1.41.3`、`@mastra/mcp@2.11.0`、`@mastra/libsql@1.32.0`）。
- 仅作只读源码与测试查阅，不纳入本仓库 `pnpm-workspace.yaml`；后续升级 `packages/bot-runtime` 锁定的 Mastra 版本时，参考仓同步切到对应 release tag。

## 依赖与联调注意事项

- Playwright 复用：`packages/bot-runtime` 接入浏览器控制时优先安装 `playwright-core` 并锁定与 `playwright-browsers/`（Chromium Headless Shell 159.0.8154.6 / rev 1255）匹配的 `1.65.1`，避免重复下载浏览器。
- 构建脚本白名单：根 [pnpm-workspace.yaml](../../pnpm-workspace.yaml) 启用了 `allowBuilds` 守卫；后续引入 `@mastra/libsql` 等含原生绑定或 postinstall 的包时，须先审阅包名再显式放行。
- pnpm store 收口：进入新模块开发前在加载 `env.sh` 的 shell 中运行 `pnpm install --frozen-lockfile`，统一使用 `toolchain/pnpm-home` 下的 store，避免与外置盘历史 `.pnpm-store` 混用。

## 验证记录

2026-11-28 使用外置盘 Node 24 与对应工具链核对：

| 检查 | 结果 |
| --- | --- |
| `node -v` / `pnpm -v` | v24.22.3 / 11.7.0 |
| `docker run --rm hello-world` | 通过 |
| Playwright 1.65.1 打开 `https://example.com` | 通过 |
| `pnpm` 依赖与仓库现有 `node_modules` | 现有依赖可用；如遇 pnpm store 不一致，按仓库 `pnpm install --frozen-lockfile` 统一重新链接 |
| `node --test packages/mobile-protocol/test/*.test.mjs` | 139 pass / 0 fail |
| `node --test packages/gateway/test/*.test.mjs` | 168 pass / 2 skipped |
| `node --test packages/dsh-mobile-bridge/test/*.test.mjs` | 601 pass / 5 skipped |
| `node --test apps/mobile/test/*.test.mjs` | 1082 pass / 1 skipped |

Android 工具链的 JDK/SDK/Go/Gradle 版本按现有工具链记录核对；本轮未重新执行 Release APK 构建或真机安装，相关验证仍按 `tools/android-env/README.md` 与 App 开发文档执行。

## 安全边界

- 外置盘未加密且挂载为 `noowners`（`0600` 权限不生效）：不要存放模型 API Key、Bot 节点私钥、用户聊天/记忆数据或长期运行数据库。生产密钥仅保留经确认的离线副本（`keys/official/`、`keys/platform-root/`），并另存一份异地离线介质。
- `android-toolchain/keys/official/` 与 `platform.env` 是现有敏感文件，应放在加密卷或离线备份中；不要复制到共享工具链。
- USB 外置盘可能断连或休眠，不适合 7×24 生产运行；生产 Bot 节点/数据库应使用内盘或服务器。
- Colima 的 Unix socket 路径有 104 字符上限；`runtime/` 目录需保持在短路径下。
