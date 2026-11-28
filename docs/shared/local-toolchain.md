# 本机 macOS 工具链

状态：本机开发环境记录（2026-11-28 核对）。适用于当前仓库在本机的构建、测试与本地联调，不改变产品运行契约。外置盘完整清单见 `/Volumes/EXT-1TB/README.md`。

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
| 敏感文件 | `keys/official/`、`platform.env`；不要复制或提交 |

构建前设置：

```bash
export JAVA_HOME=/Volumes/EXT-1TB/android-toolchain/jdk-17
export ANDROID_HOME=/Volumes/EXT-1TB/android-toolchain/android-sdk
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export GRADLE_USER_HOME=/Volumes/EXT-1TB/android-toolchain/gradle-home
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
```

Release APK 继续使用 [build-android.sh](../../tools/android-env/build-android.sh)；该脚本默认读取 `CETUS_TOOLCHAIN=/Volumes/EXT-1TB/android-toolchain`，不要和通用工具链的 `TOOLCHAIN_ROOT` 混用。`sdkmanager` 单独运行前必须先设置 `JAVA_HOME`。

## AI 运行环境（可选）

`/Volumes/EXT-1TB/ai` 下有本机 AI 服务环境：Python 3.12.16/uv 0.13.9（`openwebui/venv/`）和约 22 GB 的 Ollama 模型（`qwen3:8b`、`qwen3:14b`、`huihui_ai/qwen3-abliterated:14b`）。这些不是仓库构建依赖；模型文件不要复制进项目目录。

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

- 外置盘未加密且挂载为 `noowners`：不要存放生产密钥、模型 API Key、Bot 节点私钥、用户聊天/记忆数据或长期运行数据库。
- `android-toolchain/keys/official/` 与 `platform.env` 是现有敏感文件，应放在加密卷或离线备份中；不要复制到共享工具链。
- USB 外置盘可能断连或休眠，不适合 7×24 生产运行；生产 Bot 节点/数据库应使用内盘或服务器。
- Colima 的 Unix socket 路径有 104 字符上限；`runtime/` 目录需保持在短路径下。
