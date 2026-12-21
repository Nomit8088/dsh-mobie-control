# 会话自动发布 App 到 Gateway

状态：已确认并完成实现。本文记录已落地方案、接口边界和验收条件，不改变当前代码行为。

现有会话可读取的操作入口已经存在于以下文档中，本文只做统一索引：

- [Gateway 运维中的会话自动发布 App](../gateway/operations.md#会话自动发布-app)
- [App 开发中的版本、签名与在线更新](../app/development.md#版本签名与在线更新)
- [独立发布规范中的 App 交付内容](../releases.md#产品交付内容)

## 需求功能简述

本需求让用户在会话中明确发出“发布当前 App”指令后，由会话自动完成已签名 APK 到 Gateway 的暂存、manifest 上传、制品校验和 App feed 发布。用户不需要每次进入 `/console/releases` 手动上传文件和点击发布。

自动发布只处理当前本地构建产物。构建失败、Android 签名失败、版本号不递增、manifest 签名失败、APK 摘要不一致、Gateway 版本冲突、feed 冻结或操作结果未知时，流程停止并保留原操作坐标。自动化不会绕过 Gateway 门禁，也不会创建新的 operationId 代替未知操作。

本需求的范围包含会话发布命令、Gateway 受限服务凭据和发布 API。升级中心原型继续作为状态查看入口，不增加管理台内的 App 自动发布按钮、凭据管理或发布进度交互。[升级中心原型](../../prototypes/gateway-upgrade.html)

## 详细设计

### 方案与已确认决定

采用独立 App 发布凭据方案。现有 `CETUS_APK_UPLOAD_KEY_FILE` 保持 APK 暂存权限，新增 `CETUS_APP_RELEASE_KEY_FILE` 只允许 App 自动发布相关动作。两个密钥相同时 Gateway 在启动阶段拒绝。

会话执行 `pnpm release:app`，依次完成以下动作：

1. 读取本地 APK 和更新签名密钥，复用 `publish.mjs` 生成 manifest 并用公钥自验。
2. 使用 App 发布密钥将 APK 上传到 `/api/v1/releases/app/apk`。
3. 对比 Gateway receipt 与本地 manifest 的版本、`versionCode`、SHA-256 和文件大小。
4. 将原始 manifest 上传到对应草稿的 `/manifest` 路径。
5. 使用由 `releaseId` 和 APK SHA-256 确定性派生的 operationId 调用 publish API。
6. 只接受 `phase: "reconciled"` 作为成功。响应丢失或返回未知时，使用同一个 operationId 查询状态。

管理员 Web 管理台流程继续保留，作为没有 App 发布密钥时的人工回退入口。自动发布不覆盖撤回能力，撤回仍由管理员 Web 会话和新的操作 ID 处理。

### 关键模块的细节设计

| 模块 | 责任 | 当前入口 |
| --- | --- | --- |
| 会话发布命令 | 准备 manifest、上传 APK、校验 receipt、上传 manifest、发起发布和恢复原操作 | [`tools/release/app-release.mjs`](../../tools/release/app-release.mjs) |
| 离线 manifest 工具 | 读取 APK 元数据，生成并自验更新清单 | [`tools/release/publish.mjs`](../../tools/release/publish.mjs) |
| Gateway HTTP 路由 | 读取服务密钥，鉴权并接收 APK、manifest、publish 和状态查询请求 | [`packages/gateway/src/platform-server.ts`](../../packages/gateway/src/platform-server.ts) |
| Gateway 发布账本 | 校验 App manifest、执行 release/feed CAS、推进原操作并处理 unknown | [`packages/gateway/src/platform-release.ts`](../../packages/gateway/src/platform-release.ts) |
| Gateway 启动配置 | 读取 `CETUS_APP_RELEASE_KEY_FILE` 并传入平台服务 | [`packages/gateway/src/platform-cli.ts`](../../packages/gateway/src/platform-cli.ts) |
| 部署配置 | 提供受权限保护的独立密钥文件示例 | [`deploy/.env.example`](../../deploy/.env.example) |

### 模型设计

本需求不新增 SQLite 表、不修改 schema、不回填历史数据。自动发布复用已有发布账本：

```text
platform_releases
  ├── platform_release_artifacts
  ├── platform_release_apk_admission
  └── platform_release_operations

platform_release_feeds  ──当前 releaseId / digest──> platform_releases
```

自动发布使用的关键已有字段如下：

| 记录 | 关键字段 | 含义 |
| --- | --- | --- |
| release | `release_id`、`product`、`version`、`version_code`、`revision`、`status`、`validated_at`、`expires_at` | App 草稿、校验状态和修订号 |
| artifact | `release_id`、`target`、`kind`、`reference`、`sha256`、`size_bytes` | APK 和 manifest 的制品引用及摘要 |
| APK admission | `release_id`、APK 摘要、大小、`version_code`、证书摘要 | Android APK 签名准入证据 |
| operation | `operation_id`、`release_id`、`action`、期望修订、`phase`、`actor`、`error` | 发布操作意图、CAS 边界、恢复阶段和结果 |
| feed | `product`、`revision`、`release_id`、`digest`、`frozen` | 当前 App feed 和冻结状态 |

`operation_id` 使用现有格式 `op_` 加 16 字节 base64url 编码，`release_id` 使用现有 1 至 128 字符标识符规则。自动发布的 actor 固定为 `service:app-release-key`。

### 流程图/时序图

```mermaid
sequenceDiagram
    participant S as 会话
    participant C as release:app
    participant G as Gateway
    participant L as 发布账本
    participant F as App feed

    S->>C: 发布当前 App
    C->>C: 生成并自验 manifest
    C->>G: POST /api/v1/releases/app/apk
    G->>L: 创建或复用 App 草稿并登记 APK
    L-->>G: releaseId 与 APK receipt
    G-->>C: receipt
    C->>C: 校验版本、构建号、摘要和大小
    C->>G: POST /api/v1/releases/items/{releaseId}/manifest
    G->>L: 保存 manifest 制品
    C->>G: POST /api/v1/releases/app/publish
    G->>L: 校验 manifest、APK 准入和 release/feed CAS
    L->>F: 原子切换 live feed
    F-->>L: 对账并结算 operation
    L-->>G: reconciled 或 unknown
    G-->>C: 操作结果
    C->>G: unknown 或响应丢失时 GET 原 operationId
```

### 升级方案

- Gateway 配置新增 `CETUS_APP_RELEASE_KEY_FILE`，未配置时新自动发布端点关闭，已有 Web 发布流程和旧 APK 暂存流程继续工作。
- 密钥文件只保存一个无填充 base64url 编码的 32 字节值，生产部署使用只读挂载和 `0600` 或等效 ACL。轮换密钥需要替换文件并重启 Gateway。
- 不执行数据库迁移。旧草稿、旧操作和当前 feed 由既有发布账本继续管理。
- 回退时移除新环境变量并重启 Gateway。已存在的草稿和操作记录保留，管理员仍可通过 Web 流程继续核对。已进入 unknown 的操作只能按原 operationId 查证。
- App 客户端、APK 更新清单格式和匿名下载路径保持不变。已发布 App 的查询、下载校验和 Android 安装流程不变。

### 伪代码参考

```text
prepared = prepareManifest(apk, signingSecrets)
receipt = POST /releases/app/apk(apk, appReleaseKey)
assert receipt == prepared(version, versionCode, sha256, sizeBytes)

POST /releases/items/{receipt.releaseId}/manifest(prepared.manifest)
operationId = derive(receipt.releaseId, prepared.sha256)

try:
    operation = POST /releases/app/publish(receipt.releaseId, operationId)
catch requestError:
    operation = GET /releases/app/operations/{operationId}
    if operation is absent:
        stop with original error

if operation.phase != reconciled:
    stop and retain operationId
report success
```

### 接口改动

| 方法与路径 | 鉴权 | 请求 | 成功响应 | 主要错误 |
| --- | --- | --- | --- | --- |
| `POST /api/v1/releases/app/apk` | `CETUS_APK_UPLOAD_KEY_FILE` 或 `CETUS_APP_RELEASE_KEY_FILE` | 原始 APK。`Content-Type: application/vnd.android.package-archive`，以及 `Content-Length`、`X-Cetus-Version`、`X-Cetus-Version-Code`、`X-Cetus-Apk-Sha256` | `200`，返回 `stored`、`releaseId`、`version`、`versionCode`、`sha256`、`sizeBytes` | `401 auth/invalid`、`404 resource/not-found`、`409` 版本或制品冲突、`413` 超过 256 MiB |
| `POST /api/v1/releases/items/{releaseId}/manifest` | 仅 `CETUS_APP_RELEASE_KEY_FILE` | 原始 signed manifest。`Content-Type: application/octet-stream`，最大 64 KiB | `200 {"stored":true}` | `401 auth/invalid`、`404`、`409` 修订或制品冲突、manifest 校验错误 |
| `POST /api/v1/releases/app/publish` | 仅 `CETUS_APP_RELEASE_KEY_FILE` | `{"releaseId":"...","operationId":"op_..."}` | `200`，返回完整 `ReleaseOperation` | `401`、`409` CAS/版本/冻结/签名准入错误、`503 release/unknown` |
| `GET /api/v1/releases/app/operations/{operationId}` | 仅 `CETUS_APP_RELEASE_KEY_FILE` | 无请求体 | `200`，返回同一 App service actor 的 `ReleaseOperation` | `401`、`404` 不存在或不属于 App service actor |

发布 API 的 `releaseId` 必须满足 `[A-Za-z0-9_-]{1,128}`。`operationId` 必须满足 `op_` 加 22 个 base64url 字符。manifest 必须通过清单签名、版本、`versionCode`、APK 摘要、大小、Android APK 签名证书和有效期检查。Gateway 的 release/feed CAS、feed 冻结和 unknown 恢复语义保持原样。

### 其他

- App 发布密钥不写入日志、CLI 标准输出或成功响应。CLI 对 receipt 做凭据回显检测。
- CLI 只对传输层失败做有限重试。HTTP 业务错误会停止，并按原 operationId 查询状态，不会生成新操作。
- Gateway 的 HTTP 入口继续要求配置的公网 HTTPS origin，客户端拒绝跨 origin 重定向，并使用系统 TLS 校验。
- 自动发布不会执行 APK 构建、Android 安装或生产部署。它只接收已经构建并签名的 APK。
- 本地测试覆盖模拟 HTTPS、receipt 不一致、发布响应未知和原操作查询。真实 Android `apksigner`、真机覆盖安装和生产 Gateway 上传仍需独立环境验收。

## 验收check_list

- [x] Gateway 启动时校验 App 发布密钥格式，并拒绝它与 APK 暂存密钥相同。
- [x] App 发布密钥可暂存 App APK、上传 manifest、发布 App 和查询原操作。
- [x] APK 暂存密钥不能上传 manifest、发布 App 或查询 App service operation。
- [x] App 发布密钥不能访问管理台或操作 Bridge、Gateway 发布。
- [x] CLI 在发布前自验 manifest，并校验 Gateway receipt 的版本、`versionCode`、SHA-256 和大小。
- [x] manifest、APK 签名、版本、摘要、有效期和 feed CAS 任一门禁失败时停止。
- [x] 同一 release 和 APK 摘要重复执行时复用同一个 operationId。
- [x] 发布响应丢失或结果未知时按原 operationId 查询，不创建新 operationId。
- [x] CLI 只有在 `phase: "reconciled"` 时输出成功。
- [x] 原有 Web 管理台发布流程和匿名 App 更新读取流程保持可用。
- [x] 部署、运维、App 开发、共享协议和发布规范已同步说明。

## 影响范围

### 模块影响

- Gateway 新增可选服务凭据和四个 App 自动发布相关路径，复用现有发布账本。
- `tools/release` 新增会话发布命令和测试，不改变现有 `publish.mjs`、`upload.mjs` 的调用方式。
- `deploy` 增加密钥文件配置示例。
- App 运行时、更新清单格式、匿名下载路径和 Android 安装逻辑不变。
- 升级中心原型不增加写操作入口。

### 权限与安全

自动发布密钥属于高于 APK 暂存、低于管理员 Web 发布管理面的专用服务凭据。它只能操作 App 自动发布链路，操作 actor 固定为 `service:app-release-key`，所有发布动作仍进入现有审计和发布账本。凭据不进入仓库，不进入 manifest，不通过会话输出。

本设计不新增第三方依赖，不新增 license 义务，不改变现有产品版本或协议版本。

## 工作项拆分

| 工作项 | 预估 | 状态 |
| --- | ---: | --- |
| Gateway 独立密钥、App 发布路由和 publishApp 恢复语义 | 0.5 天 | 已完成 |
| `release:app` 命令、manifest/receipt 校验和原操作恢复 | 0.5 天 | 已完成 |
| Gateway 与 CLI 权限、幂等、错误边界测试 | 0.5 天 | 已完成 |
| 部署模板、运维说明、共享协议和设计文档 | 0.5 天 | 已完成 |

## 主要功能场景&自测场景check_list

- [x] 正常场景。会话准备有效签名 APK，Gateway 返回一致 receipt，manifest 校验通过，发布操作结算为 `reconciled`。
- [x] 本地预检失败。APK 不存在、签名密钥缺失或 manifest 自验失败时，不发起 Gateway 请求。
- [x] receipt 不一致。Gateway 返回的版本、构建号、摘要或大小与本地 manifest 不一致时停止，不上传 manifest。
- [x] manifest 或 APK 门禁失败。签名、版本、证书、有效期或摘要不匹配时 Gateway 拒绝发布，CLI 不绕过门禁。
- [x] 重试场景。相同 release 和 APK 摘要重复执行，使用同一个 operationId，不产生第二条发布意图。
- [x] 响应丢失场景。publish 响应丢失或返回 `release/unknown` 时，CLI 查询同一个 operationId。查询不到原操作时保留原错误并失败。
- [x] 并发和 CAS 场景。版本冲突、草稿修订变化、feed 冻结或 live 摘要分歧时停止并保留发布账本证据。
- [x] 权限场景。旧 APK 暂存密钥无法调用 manifest、publish 和 App operation status。App 发布密钥无法访问管理台。
- [x] 人工回退场景。未配置 App 发布密钥时，管理员仍可使用 `/console/releases` 完成手动上传和发布。

## 接口文档

### APK 暂存示例

```http
POST /api/v1/releases/app/apk HTTP/1.1
Authorization: Bearer <app-release-key>
Content-Type: application/vnd.android.package-archive
Content-Length: 12345678
X-Cetus-Version: 0.7.12
X-Cetus-Version-Code: 38
X-Cetus-Apk-Sha256: <64 lowercase hex characters>

<APK bytes>
```

```json
{
  "stored": true,
  "releaseId": "release_example",
  "version": "0.7.12",
  "versionCode": 38,
  "sha256": "<64 lowercase hex characters>",
  "sizeBytes": 12345678
}
```

### manifest 上传示例

```http
POST /api/v1/releases/items/release_example/manifest HTTP/1.1
Authorization: Bearer <app-release-key>
Content-Type: application/octet-stream
Content-Length: 1024

<signed manifest bytes>
```

```json
{"stored":true}
```

### App 发布示例

```http
POST /api/v1/releases/app/publish HTTP/1.1
Authorization: Bearer <app-release-key>
Content-Type: application/json

{"releaseId":"release_example","operationId":"op_<22 base64url characters>"}
```

成功响应返回 `ReleaseOperation`，其中 `phase` 必须是 `reconciled` 才表示本次会话发布完成。未知响应示例为：

```json
{
  "error": "release/unknown",
  "operationId": "op_<22 base64url characters>",
  "phase": "unknown"
}
```

### 原操作查询示例

```http
GET /api/v1/releases/app/operations/op_<22 base64url characters> HTTP/1.1
Authorization: Bearer <app-release-key>
```

查询只返回属于 `app` 且 actor 为 `service:app-release-key` 的操作。客户端必须核对 `operationId`、`releaseId`、`action` 和 `phase`，再决定成功或失败。
