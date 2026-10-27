# Android 设备能力与权限事实调研

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 调研范围：Android 平台能力与权限事实（文件访问、逐能力权限、后台存活、读写分离设计）。
> 目标读者：要直接改 `apps/mobile/android/app/src/main/AndroidManifest.xml`、`app.json` 与 `apps/mobile/modules/dsh-mobile-native` 的工程师。
> 工作语言：中文。

## 来源标注规则

- 【官方文档】= 已核实的 developer.android.com / source.android.com / support.google.com(Play 政策) 页面，附 URL。
  - ⚠️ **方法学限制（评审后置顶）**：developer.android.com 页面正文由 JS 渲染，抓取工具只能取到导航框架（见文末「调研方法说明」）。因此本文标注【官方文档】的条目实际证据强度是 **「页面可达 + 主题匹配 + 平台既有知识」**，**正文级细节（数值、条款原文）未经页面正文核实**，落地前必须逐一复核并降级对待。
- 【常见实践】= 社区/项目（Termux、SAF 桥接、proot-distro 等）的通行做法，非官方承诺。
- 【推断】= 本文作者基于以上两类事实的推理，未经实测。
- 「未核实」= 本次调研未能确认，落地前必须自行验证。

### 本仓库现状（事实基线）

以下均已在仓库中**实际读取确认**（非推测）：

- 产品：Cetus，`apps/mobile`。**Expo SDK `58.0.14`**、**React Native `0.88.0`**、Hermes（`hermesEnabled=true`）、`newArchEnabled=true`、`edgeToEdgeEnabled=true`（`android/gradle.properties`）。
- Android 包名 `dev.dshmobile.app`，`versionCode 3`，URL scheme `dshmobile`（`app.json`）。
- ⚠️ **重要修正**：`app.json` 的 `android.permissions` 只列了 `CAMERA`、`INTERNET`，但**真正生效的是已提交的源 Manifest** `apps/mobile/android/app/src/main/AndroidManifest.xml`，它当前已声明：
  - `CAMERA`、`INTERNET`、`VIBRATE`
  - `READ_EXTERNAL_STORAGE` / `WRITE_EXTERNAL_STORAGE`（均带 `android:maxSdkVersion="32"`）
  - `REQUEST_INSTALL_PACKAGES`（自更新用，属 Play 受限能力）
  - **`SYSTEM_ALERT_WINDOW`**（已有！——这正是第 4.5 节"后台启动 Activity"最常用的豁免条件）
  - `RECORD_AUDIO` 通过 `tools:node="remove"` 显式移除
  - `<queries>` 已声明 `ACTION_VIEW` + `https`（包可见性已就绪）
  - `FileProvider`（`dev.dshmobile.app.updatefiles`）+ 自定义 scheme `dshmobile` 的 `intent-filter`
- 原生模块 `apps/mobile/modules/dsh-mobile-native`（Expo Module，含 `android/`）的 Manifest 当前已声明：
  - `FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_DATA_SYNC`、`WAKE_LOCK`、`POST_NOTIFICATIONS`、`INTERNET`、`REQUEST_INSTALL_PACKAGES`
  - `UpdateDownloadService`，已带 `android:foregroundServiceType="dataSync"`、`android:stopWithTask="false"`
  - 【推断】这说明**前台服务 + Android 14 FGS type 的骨架已经在仓库里跑通了**，新增"引擎服务"可以直接复用这套模式（第 5.4 节）。
- `targetSdkVersion` / `compileSdkVersion` / `minSdkVersion` **仍未核实具体数值**：`apps/mobile/android/build.gradle` 使用 `apply plugin: "expo-root-project"`，这三个值由 Expo 的 gradle 插件注入 `rootProject.ext.*`（`app/build.gradle` 只做引用），因此**仓库内没有明文数值**。落地前请用以下任一方式确认：
  - `cd apps/mobile/android && ./gradlew :app:properties | Select-String targetSdk`
  - 或构建后查看 `apps/mobile/android/app/build/intermediates/merged_manifest/**/AndroidManifest.xml` 的 `uses-sdk` 节点。
  - ⚠️ 这个值决定第 1 节与第 5 节几乎所有行为是否生效（分区存储强制、FGS type 强制、`READ_MEDIA_VISUAL_USER_SELECTED`），**属于必须优先确认项**。

---

## 0. 结论速览（TL;DR）

**最推荐的文件授权路线（一句话）**：**以 SAF（`ACTION_OPEN_DOCUMENT_TREE`）为主路线**——它是 Android 上唯一能在 OS 层原生表达"只读 vs 可写"（靠 `takePersistableUriPermission` 只持久化 `FLAG_GRANT_READ_URI_PERMISSION`）且 Play 审核风险最低的方案；`MANAGE_EXTERNAL_STORAGE` 仅作为**用户主动开启的可选增强**，用于让内置 Linux 引擎通过真实路径 `/sdcard` 直接读写。

关键结论 10 条：

1. **只有 SAF 能表达读写分离**；`MANAGE_EXTERNAL_STORAGE` 是全有全无且必然含写，因此"读写分离"的最终强制点只能放在 App 级策略引擎（第 6 节）。
2. **SAF 的只读是自己裁出来的**：DocumentsUI 选目录时通常同时给 READ|WRITE，必须在 `takePersistableUriPermission()` 时主动只传 READ 位。
3. **`content://` URI 不能 `open()`**。非 root 设备上把 SAF 桥接给 Linux 进程**只有"复制进出"一条可靠路径**；FUSE 挂载需要 root。
4. **proot 的 `-b` 能在非 root 下 bind，但解决不了权限**：它只是用户态路径翻译，宿主路径仍须以 App 的 UID 可访问 → 想要 Linux 看到 `/sdcard` 内容，仍需 `MANAGE_EXTERNAL_STORAGE`。
5. **参考截图里"存储出现在 Linux 的 /sdcard"只可能由 `MANAGE_EXTERNAL_STORAGE` 实现**，这直接把产品与 Play 的 All files access 政策绑在一起（需提交声明，用途是否获批**未核实**）。
6. **Android 14 的 `READ_MEDIA_VISUAL_USER_SELECTED` 是"部分照片访问"**：用户可能只授予所选照片，`READ_MEDIA_IMAGES` 会被拒；而 **Photo Picker（`ACTION_PICK_IMAGES`）零权限**，是"找照片"类需求的首选。
7. **大量能力可零权限实现**：新建日程/联系人用 `ACTION_INSERT`、发短信草稿用 `ACTION_SENDTO`（`smsto:`）、找照片用 Photo Picker。**这些应当作为默认实现，而不是降级路径**。
8. **三类高风险能力**（可能被 Play 拒审）：无障碍自动化、通知使用权、`SEND_SMS`/`MANAGE_EXTERNAL_STORAGE`。建议 Play 版本默认不启用无障碍，"操作任意 App"改为深链 + 人在回路。
9. **后台存活最大的坑是 Android 12+ phantom process killer（默认 32 个子进程上限）**，对 proot+Node 多进程环境极不友好；正确解法是**把引擎做成单进程/少 fork**，而不是教用户改 ADB 设置。另外 Android 15 的 `dataSync` FGS **每 24 小时累计 6 小时**会被强制停止。
10. **"引擎会重启一次"是设计必然**：proot 的 bind 列表启动时固定、无法热更新；授权变更后必须重建 MountPlan 并重启引擎，才能保证授权快照一致。

**落地起点（本仓库已有的资产，可直接复用）**：

- 前台服务骨架已存在：`dsh-mobile-native` 里的 `UpdateDownloadService` 已带 `android:foregroundServiceType="dataSync"`，`FOREGROUND_SERVICE(_DATA_SYNC)` / `POST_NOTIFICATIONS` / `WAKE_LOCK` 已声明 → 新增"引擎服务"照抄即可（注意第 5.4/5.5 节的 type 与 6 小时超时）。
- `SYSTEM_ALERT_WINDOW` 已声明 → 第 4.5 节的"后台深链唤起"很可能已具备豁免条件。
- `<queries>`（`ACTION_VIEW`+`https`）已声明 → 包可见性无需追加。
- `READ/WRITE_EXTERNAL_STORAGE` 已按 `maxSdkVersion="32"` 正确声明 → 与第 1.6 节结论一致，无需改动。
- 待补：`MANAGE_EXTERNAL_STORAGE`（可选增强）、`READ_MEDIA_*`、`FOREGROUND_SERVICE_SPECIAL_USE`、无障碍/通知监听 service（高风险，建议默认关闭）。

---

## 1. 文件访问五条路线对比

### 1.1 总览表

| 维度 | ① SAF（DocumentsUI） | ② MANAGE_EXTERNAL_STORAGE | ③ MediaStore | ④ app-specific 目录 | ⑤ 直接 `java.io.File` |
|---|---|---|---|---|---|
| 代表 API | `Intent.ACTION_OPEN_DOCUMENT_TREE`、`ACTION_OPEN_DOCUMENT`、`ACTION_CREATE_DOCUMENT`；`ContentResolver`、`DocumentFile` | `Environment.isExternalStorageManager()`；`java.io.File` | `MediaStore.Images/Video/Audio/Files`、`MediaStore.createWriteRequest()`、`MediaStore.ACTION_PICK_IMAGES` | `Context.getExternalFilesDir()`、`getExternalCacheDir()` | `java.io.File` / `FileInputStream` |
| 能读什么 | 仅用户挑选的那棵树/那些文件（含 `/sdcard` 全部子目录、SD 卡、云盘 provider） | 几乎全部共享存储（`/storage/emulated/0`、SD 卡） | 媒体库（图片/视频/音频），不含任意文档 | 仅自己包名的 `Android/data/<pkg>/` | targetSdk≤29 或持有路线②时：同路线②；否则仅自己目录 |
| 能写什么 | 同一棵树内（若持有写 flag）；`ACTION_CREATE_DOCUMENT` 新建文件 | 几乎全部共享存储 | 自己插入的媒体项；他人媒体需 `createWriteRequest/ createDeleteRequest` 逐批弹窗授权 | 仅自己目录 | 同路线② |
| 用户授权动作 | 打开系统文件选择器手动选目录；**不弹权限框** | 跳系统设置页手动开「所有文件访问」开关（`Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION`） | Android 13+ 运行时权限弹窗（`READ_MEDIA_*`）；Android 14+ 可选「选择照片」部分授权；Photo Picker 零权限 | **无需任何授权** | 运行时权限弹窗（仅 targetSdk≤29 有效） |
| Android 版本差异 | 4.4(API19)+，11(API30) 起禁止用 `ACTION_OPEN_DOCUMENT_TREE` 选 `/` 和 `Download` 根（`Download` 需 `ACTION_OPEN_DOCUMENT_TREE` 并单独确认） | 11(API30) 引入；≤10 走 legacy 存储 | 13(API33) 起 `READ_MEDIA_*` 取代 `READ_EXTERNAL_STORAGE`；14(API34) 引入部分照片访问 | 自 API19 起一直可用；11+ 禁止他 App 访问 | 10(API29) 默认分区存储；11(API30)+ 对 targetSdk≥30 强制 |
| Play 上架风险 | **低**（官方推荐路线） | **高**：需在 Play Console 提交「所有文件访问」声明并通过审核，仅限特定核心用途 | 中：照片/视频权限受 Play「照片和视频权限」政策约束，须为核心功能 | 无 | 高（等价于路线②） |
| **能否表达"只读 vs 可写"两种授权** | ✅ **能**（`takePersistableUriPermission` 只持久化 `FLAG_GRANT_READ_URI_PERMISSION` 即为只读） | ❌ **不能**，全有全无，且**天然含写** | ⚠️ 部分能：读用 `READ_MEDIA_*`；写他人媒体走逐批同意弹窗 | 不适用（自己的沙箱，天然可读写） | ❌ 不能 |
| 对 Linux 进程可用性 | ❌ 只有 `content://` URI，无路径 | ✅ 有真实路径 | ❌ 需 `ContentResolver` | ✅ 有真实路径 | ✅ 有真实路径 |

### 1.2 路线①：SAF —— 唯一原生支持"读写分离"的路线

**关键事实（官方文档 + 推断混合，逐条标注）**

- 【官方文档】`ACTION_OPEN_DOCUMENT_TREE` 由系统 DocumentsUI 提供目录选择界面，返回 tree URI（形如 `content://com.android.externalstorage.documents/tree/primary%3ADCIM`）。文档：[Access documents and other files from shared storage](https://developer.android.com/training/data-storage/shared/documents-files)。
- 【官方文档】启动 Intent 时必须携带 `Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION`，返回后调用：
  ```java
  final int takeFlags = data.getFlags()
      & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
  getContentResolver().takePersistableUriPermission(treeUri, takeFlags);
  ```
- 【推断／关键结论】**"读写分离"在这里的实现方式是"你持久化哪些 flag"**：
  - 想给只读根：`takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)`（**只传 READ**），之后永不调用 `openOutputStream` —— 该根在 OS 层就是只读授权。
  - 想给可写根：传入 `READ | WRITE` 两个 flag。
  - 注意：DocumentsUI 在用户选目录时**通常同时授予 READ 和 WRITE**（`intent.getFlags()` 里两个位都可能置位），所以"只读"是**你在持久化时主动裁掉 WRITE 位**得到的，而不是系统给了你一个单独的"只读开关"。这一点必须在代码里显式实现，不要指望 picker 帮你区分。
  - ⚠️ 因此 OS 层的"只读"强度取决于 App 自身不作恶 —— 详见第 6 节：**真正的强制点在 App 级策略引擎**。
- 【官方文档】持久化授权的**数量上限**：每个 App 可持久化的 URI 数量有限（历史上限 128，Android 11 起提升到 512）。**具体数值未核实**，落地时按"少量根目录"设计（例如 ≤16 个根），不要按文件粒度授权。
- 【官方文档】读写数据一律走 `ContentResolver`：
  ```java
  try (InputStream in = resolver.openInputStream(uri)) { ... }
  try (OutputStream out = resolver.openOutputStream(uri, "wt")) { ... }
  try (ParcelFileDescriptor pfd = resolver.openFileDescriptor(uri, "r")) { ... }
  ```
- 【常见实践】`DocumentFile.fromTreeUri()` 便于遍历，但**每次调用都是一次跨进程 ContentResolver 查询**，递归扫描大目录极慢。做批量扫描应改用 `DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)` 一次 cursor 查询拿一层的全部子项。
- 【官方文档/推断】Android 11(API 30) 起，`ACTION_OPEN_DOCUMENT_TREE` **不允许选择 `/` 根和 `Download` 目录根**（`Download` 被特殊限制，仅 `ACTION_OPEN_DOCUMENT_TREE` + 单独确认才可）。文档：[Android 11 behavior changes](https://developer.android.com/about/versions/11/behavior-changes-11)。适用版本：Android 11+。

**SAF 的核心约束（决定架构）**：SAF 给的是 `content://` URI，**不是文件系统路径**。`new File(uri)`、`open(2)`、`stat(2)` 全部无效。详见第 2.3 与第 3 节。

### 1.3 路线②：MANAGE_EXTERNAL_STORAGE（All files access）

- 【官方文档】Manifest：`<uses-permission android:name="android.permission.MANAGE_EXTERNAL_STORAGE" />`。文档：[Manage all files on a storage device](https://developer.android.com/training/data-storage/manage-all-files)。
- 【官方文档】**不是运行时权限**，无法用 `requestPermissions()` 申请。必须跳系统设置：
  ```java
  if (!Environment.isExternalStorageManager()) {
      Intent i = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                            Uri.parse("package:" + getPackageName()));
      startActivity(i);   // 全机型兜底：Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION
  }
  ```
  回到前台后在 `onResume` 里重新 `Environment.isExternalStorageManager()` 复查（设置页返回没有 `onActivityResult` 语义）。
- 【官方文档】引入版本：Android 11 (API 30)。targetSdk ≤ 29 的 App 在 Android 10 及以下走 legacy 存储即可，不需要此权限。
- 【官方文档/Play 政策】受 Play 政策强约束：需在 Play Console 提交「所有文件访问」声明，且仅限下列核心用途（文件管理器、备份还原、杀毒、文档管理、设备间迁移、根目录文件搜索等）。文档：[Use of all files access (MANAGE_EXTERNAL_STORAGE) permission](https://support.google.com/googleplay/android-developer/answer/10467955)。**风险：若 App 核心用途不属于上述类别，会被拒审或强制下架。** 一个"手机 AI 助手"是否算合格用途，**未核实**，需法务/审核前评估。
- 【推断】**无法表达只读**：一旦持有，`/sdcard` 对该 App 就是可读可写的真实路径。要给 AI 只读，只能在 App 层拦截（第 6 节）。
- 【推断／重要】**这是唯一能让"App 内 Linux 进程用普通 `open()` 读手机存储"的路线**（第 3 节展开）。

### 1.4 路线③：MediaStore

- 【官方文档】读媒体库。Android 13 (API 33)+ 用 `READ_MEDIA_IMAGES` / `READ_MEDIA_VIDEO` / `READ_MEDIA_AUDIO` 取代 `READ_EXTERNAL_STORAGE`。文档：[Access media files from shared storage](https://developer.android.com/training/data-storage/shared/media)、[Android 13 behavior changes](https://developer.android.com/about/versions/13/behavior-changes-13)。
- 【官方文档】Android 14 (API 34) 新增 `READ_MEDIA_VISUAL_USER_SELECTED`（部分照片/视频访问）。用户在权限弹窗选「选择照片」时，系统授予此权限而**拒绝** `READ_MEDIA_IMAGES`/`READ_MEDIA_VIDEO`。Manifest 需同时声明三者并按部分访问逻辑处理。文档：[Grant partial access to photos and videos](https://developer.android.com/about/versions/14/changes/partial-photo-video-access)。适用版本：Android 14+。
  ```xml
  <uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />
  <uses-permission android:name="android.permission.READ_MEDIA_VIDEO" />
  <uses-permission android:name="android.permission.READ_MEDIA_VISUAL_USER_SELECTED" />
  ```
  判定当前拿到的是全量还是部分：查询 `MediaStore.getPickImagesMaxLimit()` 或用 `ContentResolver.getPermissions` 逻辑判断；【未核实】具体判定 API 的确切写法（`READ_MEDIA_VISUAL_USER_SELECTED` 已授予 && `READ_MEDIA_IMAGES` 未授予 → 部分访问）。
- 【官方文档】**Photo Picker 零权限**：`MediaStore.ACTION_PICK_IMAGES`（`ActivityResultContracts.PickVisualMedia`）让用户挑照片，**不需要任何存储权限**。Android 13+ 原生提供；Android 11/12 通过 Google Play services 向后移植（无 GMS 的设备不可用，**未核实**）。文档同上 MediaStore 页 + [Photo picker](https://developer.android.com/training/data-storage/shared/photopicker)。**这是"找照片"类需求的最低摩擦路线，强烈建议优先。**
- 【官方文档】写他人媒体的正确姿势（Android 11+，天然逐批同意）：
  ```java
  PendingIntent pi = MediaStore.createWriteRequest(resolver, uris);   // 修改
  PendingIntent pi2 = MediaStore.createDeleteRequest(resolver, uris); // 删除
  // 交给 ActivityResultContracts.StartIntentSenderForResult 启动，用户在系统弹窗点「允许」后才能真正写/删
  ```
  【推断】这正好可以作为第 6 节"写操作二次确认"的 **OS 级**实现，且不需要 MANAGE_EXTERNAL_STORAGE。
- 【官方文档】写入自有媒体（新增照片）在 Android 10+ 用 `MediaStore` insert + `MediaStore.MediaColumns.IS_PENDING`，**不需要** `WRITE_EXTERNAL_STORAGE`。
- 【推断】MediaStore **不能**用于"读任意文档"（PDF/zip/文本）；只有媒体集合。

### 1.5 路线④：app-specific 目录

- 【官方文档】`getExternalFilesDir(null)` → `/storage/emulated/0/Android/data/<pkg>/files`；`getExternalCacheDir()` → `.../cache`。**不需要任何权限**，卸载时随 App 删除。文档：[App-specific storage](https://developer.android.com/training/data-storage/app-specific)。
- 【推断】**对 Linux 进程最友好**：是真实路径、普通 `open()` 可用、无授权流程。适合作为引擎的**工作区/中转区**（SAF 读来的文件先落到这里再交给 Linux 处理）。
- 限制：用户和其他 App 看不到（Android 11+ 其他 App 也无法访问）；存在被系统"清理缓存"逻辑影响 `cache` 子目录的风险。

### 1.6 路线⑤：直接 `java.io.File`

- 【官方文档】Android 10 (API 29) 引入分区存储（scoped storage）为默认；可用 `android:requestLegacyExternalStorage="true"` 退回旧行为。Android 11 (API 30) 起，**targetSdk ≥ 30 时该属性被忽略**，分区存储强制生效。文档：[Android 10 behavior changes](https://developer.android.com/about/versions/10/behavior-changes-10#scoped-storage)、[Android 11 behavior changes](https://developer.android.com/about/versions/11/behavior-changes-11)。
- 【官方文档】Android 11+ 对 targetSdk ≥ 30：`WRITE_EXTERNAL_STORAGE` **不再提供任何额外访问权限**；`READ_EXTERNAL_STORAGE` 仅提供**对媒体文件的只读**路径访问（配合原生库使用）。建议给 `WRITE_EXTERNAL_STORAGE` 加 `android:maxSdkVersion="32"`（Android 13+ 已由 `READ_MEDIA_*` 取代读权限）。
- 【推断】因此在 targetSdk ≥ 30 的现代设备上，"用 `File` 直接读写 `/sdcard` 任意文件"**只有持有路线②才能做到**。

### 1.7 对本项目的路线建议（推断）

| 需求 | 建议路线 |
|---|---|
| AI 读/改文档类文件（用户指定范围）、且要**读写分离** | 路线① SAF（读根只持久化 READ，写根持久化 READ\|WRITE） |
| AI 读相册、语义搜索照片 | 路线③ MediaStore + Photo Picker；全量搜索需 `READ_MEDIA_IMAGES`（Play 需说明用途） |
| App 内 Linux 引擎需要在 `/sdcard` 下用 `open()` 读文件 | **必须**路线②（否则只能"复制进 App 私有目录"再处理） |
| 引擎自己的工作区 | 路线④ |
| 桌面 DSH 需要"像本机一样"操作手机文件 | 路线①+②组合：② 给引擎真实路径，① 作为无②权限时的降级 |

## 2. 沙箱与路径语义

### 2.1 `/sdcard` = `/storage/emulated/0` 的真实含义

- 【官方文档】`Environment.getExternalStorageDirectory()` 返回 `/storage/emulated/0`（已废弃，但仍是事实标准）。文档：[Environment](https://developer.android.com/reference/android/os/Environment)。
- 【官方文档/AOSP】路径链路：
  - `/sdcard` → 符号链接到 `/storage/self/primary` → 再解析到 `/storage/emulated/<userId>`。
  - 主用户（user 0）即 `/storage/emulated/0`。
  - 多用户/工作资料下 userId 不同，所以**代码里绝不要硬编码 `/sdcard` 或 `/storage/emulated/0`**，要用 `Environment.getExternalStorageDirectory()` 或 `context.getExternalFilesDir()`。
- 【关键，官方文档/AOSP】【重要】`/storage/emulated/0` 不是一块磁盘，而是**FUSE 视图（per-app view）**。Android 11 起 AOSP 用 FUSE（`/system/bin/fuse_daemon`，由 MediaProvider 实现策略）替代旧的 sdcardfs。含义：
  - **每个 App 看到的 `/sdcard` 是被过滤/伪装的视图**：同一个路径，不同 App 的 UID `open()` 会得到不同结果（该看到的看到，不该看到的返回 `EACCES`/`ENOENT`）。
  - 权限判定发生在 **FUSE 层**，由内核把请求转给用户态 MediaProvider 决策。
  - 文档：[Scoped storage (AOSP)](https://source.android.com/docs/core/storage/scoped)、[Using scoped storage with FUSE](https://source.android.com/docs/core/storage/scoped#using-scoped-storage-with-fuse)。
  - 【推断】**推论 1**：`open("/sdcard/foo")` 是否成功，取决于调用进程的 UID 与 Android 权限，而**不取决于文件本身的 `rwx` 位**。
  - 【推断】**推论 2**：这就是为什么"给 Linux 进程一个路径"这件事在 Android 上比 Linux 复杂 —— 路径存在，但语义是"按发起 App 的权限过滤后的视图"。
- 【官方文档】`/storage/emulated/0` 之外的**可移动存储（SD 卡）**挂载为 `/storage/XXXX-XXXX`（卷 UUID）。Android 10+ 用 `Context.getExternalFilesDirs()` 拿各卷上的 app-specific 目录；访问 SD 卡上任意文件同样需要 SAF 或路线②。
- 【推断】内部私有目录 `/data/user/0/<pkg>`（`/data/data/<pkg>` 是其符号链接）**不在 `/sdcard` 下**，其他 App 完全不可见，普通 Linux 进程（非本 App UID）也无法访问。

### 2.2 Android 11+ 对 `/Android/data`、`/Android/obb` 的限制

- 【官方文档】Android 11 (API 30) 起，为保护 App 数据，系统限制对 `/sdcard/Android/data/` 与 `/sdcard/Android/obb/` 的访问。文档：[Android 11 behavior changes — Storage](https://developer.android.com/about/versions/11/behavior-changes-11)、[Storage updates in Android 11](https://developer.android.com/about/versions/11/privacy/storage)。
- 【推断】对**其他 App** 的 `/Android/data/<other-pkg>/`：SAF、MediaStore 均无法访问；DocumentsUI 也不再提供该入口。
- 【常见实践】Termux 等项目的实际经验是：普通 App（含 SAF）无法访问 `/sdcard/Android/data`。
- ⚠️ **未核实（重要，必须实测）**：持有 `MANAGE_EXTERNAL_STORAGE` 的 App 是否**仍能**用 `java.io.File` 直接读写 `/storage/emulated/0/Android/data/` 与其他 App 的 `Android/obb/`？
  - 社区说法不一致：一部分文件管理器（持 All files access）能列出 `Android/data`，另一部分设备/版本上被 SELinux 或 MediaProvider 拒绝。
  - **保守设计假设：不可访问**。即：即使拿到 All files access，`/sdcard/Android/data` 与 `/sdcard/Android/obb` 也当作不可读，不要把它写进产品承诺。
  - **落地前实测方法**（需真机）：
    ```bash
    # 1) App 内持有 MANAGE_EXTERNAL_STORAGE 后，执行
    adb shell run-as dev.dshmobile.app ls -la /storage/emulated/0/Android/data
    adb shell run-as dev.dshmobile.app ls -la /storage/emulated/0/Android/obb
    # 2) 或在 App 内代码里直接 File.listFiles() 并输出 errno / 异常
    ```
  - 【推断】对产品的影响很小：AI 需要操作的用户数据（相册、下载、文档）都不在 `Android/data` 下。

### 2.3 SAF URI 为什么不能被普通 Linux 进程 `open()`

**这是整个"Linux 引擎"方案里最硬的一条约束，必须理解透。**

- 【官方文档/推断】SAF 返回的是 `content://` URI，例如：
  ```
  content://com.android.externalstorage.documents/tree/primary%3ADCIM
  ```
  它由 `DocumentsProvider`（这里是 `ExternalStorageProvider`/MediaProvider）解析，`MediaStore`/`DocumentsContract` 通过 Binder 把**文档 ID**翻译成一个 **`ParcelFileDescriptor`**。
- 【推断】`content://` URI **不是路径**。对 Linux 进程而言：
  - `open("/content://...")` → `ENOENT`（这不是挂载点里的名字）。
  - `stat`/`opendir`/`readlink` 同样无效。
  - 路径解析发生在 VFS/FUSE 层，而 FUSE 挂载点 `/storage/emulated/0` **只认识自己视图内的真实名字**，不认识 `content://` 这个 scheme。
- 【推断／可分级的三种桥接手段】（按可行性排序）：
  1. **复制进出（copy-in / copy-out）— 无 root 唯一可靠方案。**
     `ContentResolver.openInputStream(uri)` → 写入 App 私有目录（路线④）→ 交给 Linux 进程处理 → 处理结果用 `openOutputStream(uri)` 写回。缺点：双倍 I/O 与临时空间，大文件/流式场景差。**这是不申请 All files access 时的必选降级路径。**
  2. **传单个 fd（`/proc/self/fd/N`）— 有限可用。**
     `ParcelFileDescriptor pfd = resolver.openFileDescriptor(uri, "r"); int fd = pfd.detachFd();`
     把 `fd` 传给本进程内的原生代码，或（同一进程树内）用 `/proc/self/fd/<fd>` 交给某些接受路径的库。限制极多：**只对"这一个已打开的 fd"有效**，无法用于目录遍历（不能 `openat` 出子文件）、fd 不可继承/不可 seek 时会失败、目标库若按路径 `reopen` 就失效。**不要把它当通用方案。**
  3. **FUSE 桥接（把 SAF 挂成一个真实挂载点）— 需要 root。**
     理论上可写一个用户态 FUSE daemon，把 SAF 树映射为挂载点；但挂载需要 `CAP_SYS_ADMIN`，Android 上 App 无法获得，且 `/dev/fuse` 对 App 通常受 SELinux 限制。
     【常见实践】**结论：非 root 设备上不可行**；Termux 亦无法在无 root 时挂载 FUSE。**是否存在厂商 ROM 的例外，未核实。**
- 【推断】**因此架构上必须二选一**：
  - **A. 不申请 All files access** → Linux 引擎永远看不到 `/sdcard`，只能看到 App 私有目录；所有 SAF 内容靠"复制进出"搬运。
  - **B. 申请 All files access** → Linux 引擎能直接把 `/storage/emulated/0` 当作真实路径使用（`proot -b /storage/emulated/0:/sdcard`），体验才与参考截图一致。
  参考截图里"手机内部存储会出现在 Linux 环境的 /sdcard 下"的描述，**只可能由 B 实现**（或由 A 做全量预复制，不现实）。

## 3. proot/Termux 式 Linux 环境的存储接入

### 3.1 symlink vs bind mount：实际做法

- 【常见实践】**Termux 的 `termux-setup-storage` 用的是符号链接，不是 bind mount**：它在 `$HOME/storage/` 下建 `shared -> /storage/emulated/0`、`dcim -> /storage/emulated/0/DCIM`、`downloads`、`pictures`、`music`、`movies` 等符号链接。原因：bind mount 需要 `mount(2)` + `CAP_SYS_ADMIN`，非 root App 做不到；symlink 是普通文件系统操作，不需要特权。
  - 代码形态（Termux 的 `TermuxConstants`/`termux-am` 逻辑同构）：
    ```java
    Os.symlink("/storage/emulated/0", home + "/storage/shared");
    ```
  - 【推断】symlink 方案的前提是**目标路径对本 App UID 可读**，即仍然需要路线②（或目标落在路线④）。
- 【常见实践】**proot 的 `-b/--bind` 可以在非 root 下工作**，这是关键区别：
  ```bash
  proot -b /storage/emulated/0:/sdcard -b /data/data/dev.dshmobile.app/files/rootfs:/ ... /bin/sh
  ```
  proot 是**用户态路径翻译**（通过 ptrace/seccomp 拦截 syscall 并改写路径），不是内核 `mount()`，因此不需要特权。
  - 但 proot 只能"翻译路径"，**不能凭空提权**：它 bind 的宿主路径必须**以 proot 进程自身的 UID 可访问**。所以 `-b /storage/emulated/0:/sdcard` 是否真能读到内容，取决于宿主 App 是否有路线②。
  - 【推断】**结论**：`proot -b` 解决的是"路径可见性/命名空间"问题，**不解决 Android 权限问题**。要 `/sdcard` 真正可用，仍然需要 `MANAGE_EXTERNAL_STORAGE`。
- ⚠️ **未核实**：proot 的 `-b host:guest` 语法是否支持 `:ro`（只读）后缀。主流 proot 文档只描述 `-b` 双向映射，**未见到官方 `:ro` 支持**。落地时的正确做法**不是**依赖挂载只读，而是把只读约束放在第 6 节的策略引擎里（见 3.4）。

### 3.2 哪些访问必须依赖 MANAGE_EXTERNAL_STORAGE

| 想做的事 | 无 All files access | 有 All files access |
|---|---|---|
| Linux 进程读 `/sdcard/DCIM/**.jpg` | ❌ 只能 App 侧读 URI → 复制到私有目录 | ✅ 直接 `open()` |
| Linux 进程写 `/sdcard/Documents/x.md` | ❌ 只能写私有目录再 App 侧 `openOutputStream` 写回 | ✅ 直接 `open()` |
| Linux 进程看到 `/sdcard` 这个挂载点 | ⚠️ 可以 bind，但目录内容为空/`EACCES` | ✅ 正常 |
| 访问 SD 卡任意文件（`/storage/XXXX-XXXX`） | ❌ | ✅（**未核实**是否需额外处理，推断可行） |
| 访问 `/sdcard/Android/data` | ❌ | ⚠️ **未核实**（见 2.2） |
| 访问自己 App 私有目录 | ✅ | ✅ |

- 【推断】上表意味着：**"引擎内置 Linux 且 AI 能读写手机存储"这一产品描述，与 Play 的 All files access 政策是强耦合的**。如果不申请该权限，产品话术必须改成"AI 可以把文件复制到工作区处理后再写回"。

### 3.3 不申请 All files access 时的替代架构（推断）

如果 Play 审核风险不可接受，可退化为：

1. **SAF 选根**（用户显式选 `DCIM`、`Documents`、`Download`）→ 持久化 URI 授权（只读或读写）。
2. AI 需要处理某文件时：`openInputStream` → 写入 `getExternalFilesDir("workspace")`（真实路径，Linux 可见）。
3. Linux 引擎在私有工作区里处理。
4. 需要写回时：App 侧 `openOutputStream(uri, "wt")`。**写回前必须过第 6 节的写授权检查**。
5. 目录列表/搜索：用 `DocumentsContract.buildChildDocumentsUriUsingTree()` 在 App 侧查，把结果作为结构化文本喂给 AI（**不让 Linux 进程碰 URI**）。

- 优点：Play 风险低、天然读写分离。
- 缺点：大文件/批量操作慢；用户必须手动选根；"像本机一样浏览手机"的体验做不到。
- 【推断】**推荐**：默认走本方案（SAF + 复制进出）；把 All files access 作为**可选增强**（用户主动在设置里开启，并在 UI 明确说明"仅用于让引擎直接读写存储"），这样即使 Play 不批也能出货。

### 3.4 给引擎的"挂载计划"（MountPlan，推断）

无论走哪条路线，都建议把"给 Linux 环境看什么"建模成一份显式计划，而不是散落在启动参数里：

```jsonc
// files/mountplan.json（App 私有目录，由策略引擎生成，引擎启动时读取）
{
  "version": 1,
  "generatedAt": 1750000000000,
  "binds": [
    // 只读根：绑到 /mnt/ro/<id>，策略层保证不会有写指令指向这里
    { "host": "/storage/emulated/0/DCIM", "guest": "/mnt/ro/dcim", "mode": "ro", "grantId": "saf:dcim" },
    // 可写根：绑到 /sdcard 语义位置
    { "host": "/storage/emulated/0/Documents/AI", "guest": "/sdcard/Documents/AI", "mode": "rw", "grantId": "allfiles:docs-ai" }
  ],
  "workspace": { "host": "/data/user/0/dev.dshmobile.app/files/workspace", "guest": "/workspace" }
}
```

- 【推断】启动参数形态（proot 示例，`:ro` 支持情况见 3.1 的未核实项）：
  ```bash
  proot --link2symlink -0 -r $ROOTFS \
        -b $HOST_DCIM:/mnt/ro/dcim \
        -b $HOST_DOCS_AI:/sdcard/Documents/AI \
        -b $WORKSPACE:/workspace \
        /usr/bin/env -i HOME=/root PATH=/usr/bin:/bin /bin/bash -lc "..."
  ```
- 【重要，推断】**只读不能靠挂载强制**：因为宿主路径在有 All files access 时本身就是可写的，proot 的 guest 进程若知道宿主绝对路径（`/storage/emulated/0/...` 一般对 guest 可见）就可能绕过。因此"只读"必须同时满足：
  1. 工具层（AI 只能调用受控的 file 工具，不能执行任意 shell 写命令）；
  2. 策略层（写指令一律先解析授权）；
  3. 可选加固：在 guest 里不暴露宿主真实路径（只暴露 `/mnt/ro/*`），并限制 shell 工具的执行面。
- 【推断】**引擎重启是必须的**：bind 列表在 proot 启动时固定，新增/撤销授权无法热更新；且刚拿到 All files access 后，缓存过的目录 fd / FUSE 视图状态需要刷新（**FUSE 视图是否需要重启进程才能生效，未核实**）。这条正好解释了参考截图里"引擎会重启一次"的提示。

## 4. 逐能力权限清单表（重点）

### 4.1 主表

「单独开关」= 需要用户去**系统设置页**手动开启（无法用运行时弹窗申请）。这类授权**最容易流失用户**，因为跳出去后不回来就无法感知。

| # | 能力 | 所需权限常量 / API | 需用户单独开关 | Play 政策风险 | 失败 / 被拒时的降级路径 |
|---|---|---|---|---|---|
| 1 | **读取日程** | `READ_CALENDAR`（dangerous）+ `CalendarContract.Calendars`/`Instances` 查询 | 否（运行时弹窗） | 低 | 读本地 App 自己的提醒数据库 |
| 2 | **新建日程** | ①`WRITE_CALENDAR`（dangerous）②**零权限**：`Intent.ACTION_INSERT` + `setData(CalendarContract.Events.CONTENT_URI)` | 否 | 低 | **优先用 ②**：零权限、体验好（系统日历 UI 预填，用户点保存）。失败则存 App 内待办 |
| 3 | **搜索相册照片** | ①全量：`READ_MEDIA_IMAGES`(+`READ_MEDIA_VIDEO`)②部分：`READ_MEDIA_VISUAL_USER_SELECTED`（API 34+）③**零权限**：`MediaStore.ACTION_PICK_IMAGES` / `ActivityResultContracts.PickVisualMedia` | 否（运行时弹窗） | 中：照片/视频权限须为核心功能，Play 需说明用途（见 4.4） | **优先 ③ Photo Picker**（零权限）；全量搜索被拒 → 退回"仅搜索用户已选的子集" |
| 4 | **发本地通知** | `POST_NOTIFICATIONS`（API 33+，dangerous） | 否 | 低 | 被拒后 FGS 仍能运行，但通知不可见；改用 App 内 UI 展示进度/结果 |
| 5 | **写联系人** | ①`WRITE_CONTACTS`(dangerous) ②`READ_CONTACTS` ③**零权限**：`Intent.ACTION_INSERT` + `setType(ContactsContract.Contacts.CONTENT_TYPE)` | 否 | 低（`READ_CONTACTS` 若用于非联系人用途需额外声明） | **优先 ③**（系统新建联系人 UI）；被拒则写 App 内独立联系人簿 |
| 6 | **读联系人** | `READ_CONTACTS`（dangerous） | 否 | 低 | 只能让用户手动输入/粘贴 |
| 7 | **写短信草稿** | 写 `Telephony.Sms.CONTENT_URI` **要求本 App 是默认短信应用**（`Telephony.Sms.getDefaultSmsPackage()` 比对），需 `RoleManager.ROLE_SMS` 角色（API 29+） | **是**：需用户把 App 设为默认短信应用（角色请求弹窗） | **极高**：抢占默认短信角色会触发 Play 对短信权限的严格审查 | **务实降级**：`Intent.ACTION_SENDTO` + `Uri.parse("smsto:<号码>")` + `putExtra("sms_body", 文本)` —— 零权限，跳到系统短信 App 并预填，用户手点发送。**推荐直接用这个，不做真草稿。** |
| 8 | **真正发送短信** | `SEND_SMS`（dangerous） | 否 | **极高**：SMS 权限属 Play 受限权限，需提交声明并证明为核心功能，普通 AI 助手基本必被拒 | 走 7 的 `ACTION_SENDTO` 交给用户确认发送 |
| 9 | **打开 App / 深链唤起订票页** | `Intent.ACTION_VIEW` + `Uri`（https 深链或自定义 scheme）；跨 App 查询需 Manifest `<queries>`（API 30+） | 否 | 中：`QUERY_ALL_PACKAGES` 属受限权限，**不要用**，改用 `<queries>` 精确声明 | 深链失败 → 退回打开网页 URL；再失败 → 复制链接给用户 |
| 10 | **无障碍点击/输入** | `AccessibilityService` + `<service android:permission="android.permission.BIND_ACCESSIBILITY_SERVICE">` + `res/xml/*_accessibility_config.xml`；API：`dispatchGesture()`、`AccessibilityNodeInfo.performAction(ACTION_CLICK / ACTION_SET_TEXT)`、`findAccessibilityNodeInfosByViewId()`、`getWindows()` | **是**：设置 → 无障碍 → 已下载的服务，手动开启 | **极高**：Play「无障碍 API」政策限定仅用于"帮助残障用户"；把无障碍用作通用自动化/助手**很可能被拒审或下架**。Android 13+ 对侧载 App 还有「受限设置」需用户额外放行 | 降级到 #9 深链（如果目标 App 支持）；再降级到"生成操作指引让用户自己点" |
| 11 | **截屏** | `MediaProjectionManager.createScreenCaptureIntent()`（每次会话都要用户点同意）+ API 34+ 需 `FOREGROUND_SERVICE_MEDIA_PROJECTION` 权限且已启动 `foregroundServiceType="mediaProjection"` 的 FGS | 否（但**每次截屏会话都要弹窗同意**） | 中：Play 要求显著披露录屏用途 | 无真正降级；只能让用户手动截图后通过相册分享进来 |
| 12 | **读剪贴板** | 无权限，但 **API 29+ 只有"当前有焦点的 App"或默认输入法能读**，后台读取返回 `null`；API 31+ 读取时系统弹提示 | 否（隐含"App 必须在前台且有焦点"） | 低 | AI 后台运行时读不到剪贴板；改为"用户切到 App 再粘贴" |
| 13 | **写剪贴板** | `ClipboardManager.setPrimaryClip()`，无权限 | 否 | 低 | 无 |
| 14 | **定位（前台）** | `ACCESS_COARSE_LOCATION` / `ACCESS_FINE_LOCATION`（dangerous） | 否 | 低 | 让用户手输城市/地址 |
| 15 | **定位（后台）** | `ACCESS_BACKGROUND_LOCATION`（API 29+） | **是**：必须先有前台定位，再单独引导到设置页选「始终允许」 | **高**：后台定位需 Play 声明 + 审核 | 只在 FGS 前台期间定位；或让用户主动触发"定位一次" |
| 16 | **前台服务（保活）** | `FOREGROUND_SERVICE` + **按类型**的 `FOREGROUND_SERVICE_<TYPE>`；API 34+ Manifest 必须写 `android:foregroundServiceType`；API 35+ `dataSync` 有 6 小时超时 | 否 | 中：`specialUse` 需提交用途说明 | 退 WorkManager 定期任务（最小间隔 15 分钟）；`shortService` 做短任务 |
| 17 | **读通知** | `NotificationListenerService` + `<service android:permission="android.permission.BIND_NOTIFICATION_LISTENER_SERVICE">` | **是**：设置 → 通知 → 通知使用权（`Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS`） | **高**：属受限能力，仅限核心功能，需声明 | 无降级；只能提示用户去开启 |
| 18 | **读写手机文件** | 见第 1 节五条路线 | 视路线而定（②需设置页开关） | 见第 1 节 | 见第 1、6 节 |

### 4.2 需要"跳系统设置页"的授权与对应 Intent action

这四类**无法用运行时弹窗拿到**，必须跳设置并在 `onResume` 复查：

| 授权 | Intent action | 复查 API |
|---|---|---|
| 所有文件访问 | `Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION`（带 `package:` URI）；兜底 `Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION` | `Environment.isExternalStorageManager()` |
| 无障碍服务 | `Settings.ACTION_ACCESSIBILITY_SETTINGS` | `AccessibilityManager.getEnabledAccessibilityServiceList(FEEDBACK_ALL_MASK)`；或读 `Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES` |
| 通知使用权 | `Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS` | `NotificationManagerCompat.getEnabledListenerPackages(context)` 是否含本包名 |
| 忽略电池优化 | `Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`（需 `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` **且受 Play 限制**）；更安全的是 `Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS`（只跳列表页，无权限、无政策风险） | `PowerManager.isIgnoringBatteryOptimizations(pkg)` |

- 【推断】统一封装一个 `SettingsRedirector`，把"跳到哪个页面 + 回来怎么复查"做成表驱动，避免散落在各处。

### 4.3 可直接粘贴的 Manifest 片段

```xml
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
          xmlns:tools="http://schemas.android.com/tools">

  <!-- 基础 -->
  <uses-permission android:name="android.permission.INTERNET" />
  <uses-permission android:name="android.permission.POST_NOTIFICATIONS" /> <!-- API 33+ -->

  <!-- 前台服务：API 34+ 每个 type 需单独权限，且 service 上必须声明 foregroundServiceType -->
  <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
  <uses-permission android:name="android.permission.FOREGROUND_SERVICE_DATA_SYNC" />
  <uses-permission android:name="android.permission.FOREGROUND_SERVICE_SPECIAL_USE" />
  <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION" />
  <uses-permission android:name="android.permission.FOREGROUND_SERVICE_LOCATION" />

  <!-- 文件：路线②（可选增强，Play 需声明） -->
  <uses-permission android:name="android.permission.MANAGE_EXTERNAL_STORAGE"
                   tools:ignore="ScopedStorage" />
  <!-- 文件：路线③（照片搜索） -->
  <uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />
  <uses-permission android:name="android.permission.READ_MEDIA_VIDEO" />
  <uses-permission android:name="android.permission.READ_MEDIA_VISUAL_USER_SELECTED" />
  <!-- 兼容 API <=32；API 30+ 上 WRITE_EXTERNAL_STORAGE 已无额外效果 -->
  <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE"
                   android:maxSdkVersion="32" />
  <uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE"
                   android:maxSdkVersion="32" />

  <!-- 日程 / 联系人（仅在真的要用 provider 直写时才声明；用 ACTION_INSERT 则不需要） -->
  <uses-permission android:name="android.permission.READ_CALENDAR" />
  <uses-permission android:name="android.permission.WRITE_CALENDAR" />
  <uses-permission android:name="android.permission.READ_CONTACTS" />
  <uses-permission android:name="android.permission.WRITE_CONTACTS" />

  <!-- 定位 -->
  <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
  <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
  <uses-permission android:name="android.permission.ACCESS_BACKGROUND_LOCATION" />

  <!-- 包可见性：API 30+ 用 <queries> 精确声明，绝不要用 QUERY_ALL_PACKAGES（Play 受限） -->
  <queries>
    <intent>
      <action android:name="android.intent.action.VIEW" />
      <data android:scheme="https" />
    </intent>
    <intent>
      <action android:name="android.intent.action.SENDTO" />
      <data android:scheme="smsto" />
    </intent>
    <!-- 需要判断某个订票 App 是否安装时，显式列包名 -->
    <package android:name="com.example.bookingapp" />
  </queries>

  <application>
    <!-- 引擎前台服务：API 34+ 必须带 type -->
    <service
        android:name=".engine.DshEngineService"
        android:exported="false"
        android:foregroundServiceType="dataSync|specialUse">
      <property
          android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE"
          android:value="on_device_ai_agent_runtime" />
    </service>

    <!-- 无障碍（高风险，建议做成可选开关，默认不开启） -->
    <service
        android:name=".automation.DshAccessibilityService"
        android:exported="true"
        android:permission="android.permission.BIND_ACCESSIBILITY_SERVICE">
      <intent-filter>
        <action android:name="android.accessibilityservice.AccessibilityService" />
      </intent-filter>
      <meta-data
          android:name="android.accessibilityservice"
          android:resource="@xml/dsh_accessibility_config" />
    </service>

    <!-- 通知监听（高风险） -->
    <service
        android:name=".automation.DshNotificationListener"
        android:exported="true"
        android:permission="android.permission.BIND_NOTIFICATION_LISTENER_SERVICE">
      <intent-filter>
        <action android:name="android.service.notification.NotificationListenerService" />
      </intent-filter>
    </service>
  </application>
</manifest>
```

`res/xml/dsh_accessibility_config.xml`：
```xml
<accessibility-service xmlns:android="http://schemas.android.com/apk/res/android"
    android:accessibilityEventTypes="typeAllMask"
    android:accessibilityFeedbackType="feedbackGeneric"
    android:accessibilityFlags="flagDefault|flagRetrieveInteractiveWindows|flagReportViewIds"
    android:canRetrieveWindowContent="true"
    android:canPerformGestures="true"
    android:notificationTimeout="100"
    android:description="@string/accessibility_service_description" />
```
- 【官方文档】`canPerformGestures="true"` 是 `dispatchGesture()` 的前提；`canRetrieveWindowContent="true"` 是读节点树的前提。文档：[Create your own accessibility service](https://developer.android.com/guide/topics/ui/accessibility/service)。

### 4.4 Play 政策风险详解（判断"哪些能力不能作为卖点"）

- 【官方文档】`MANAGE_EXTERNAL_STORAGE`：必须提交声明，仅限特定核心用途。文档：[Use of all files access permission](https://support.google.com/googleplay/android-developer/answer/10467955)。
- 【官方文档/推断】其余受限能力（SMS/Call Log、无障碍、通知使用权、`QUERY_ALL_PACKAGES`、后台定位、精确闹钟、`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`）统属 Play 的**权限与 API 政策**。各条目的直链本次**未核实**（政策中心页面结构常变），请在 [Google Play 政策中心](https://play.google.com/about/developer-content-policy/) 检索对应条目后再定方案。
- 【推断】**产品化结论**：
  - 「订票」不要做成"App 自动点"，而应做成"App 用深链把用户送到订票页并预填参数"（能力 #9，零风险）。
  - 「发短信」不要申请 `SEND_SMS`，用 `ACTION_SENDTO` 预填（能力 #7 的降级路径）。
  - 「操作任意 App」若靠无障碍实现，**上架风险最高**，建议：Play 版本不启用，或仅作为开发者/侧载能力。
  - 无障碍与通知监听在 Android 13+ 侧载时还会遇到「受限设置」（用户需在应用信息页手动允许）。

### 4.5 能力 #9（深链唤起订票页）的具体代码形态

- 【常见实践】标准深链：
  ```java
  Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse("https://booking.example.com/train?from=SH&to=BJ&date=2026-11-01"));
  i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
  startActivity(i);   // 交给系统 chooser / App Links 匹配
  ```
- 【官方文档】让自家或合作方 App 接管 https 链接：intent-filter 加 `android:autoVerify="true"`（App Links，API 23+，需 `assetlinks.json`）。
- 【官方文档/未核实】**后台启动 Activity 受限**：Android 10 (API 29) 起，后台进程 `startActivity()` 会被系统拦截（`Background activity start` 被拒，logcat 有 `Background activity start ... blocked`）。豁免情形包括：有可见窗口、有 `SYSTEM_ALERT_WINDOW`、由可见 App 给的 `PendingIntent`、设备所有者等。**"启用了无障碍服务的 App 是否豁免"本次未核实**，落地前必须实测（用 `adb shell am start` 与后台 FGS 内 `startActivity` 各测一次）。
  - 文档：[Restrictions on starting activities from the background](https://developer.android.com/guide/components/activities/background-starts)。
  - ✅ **利好事实**：本仓库源 Manifest **已经声明了 `SYSTEM_ALERT_WINDOW`**（见"本仓库现状"），而它正是该限制的**文档化豁免条件之一**。所以深链唤起在"用户已授予悬浮窗权限"的前提下**大概率可用**，无需依赖无障碍豁免。仍需实测确认。
  - 【推断】工程上的稳妥做法：**深链唤起一律挂到"用户可见的通知"上**（通知里带 `PendingIntent`），用户点击才真正跳转。这既绕开后台启动限制，又符合"人在回路"的授权理念。

## 5. 后台存活约束

对一个"App 内跑 Node/Linux 常驻引擎"的产品，后台存活是**最容易翻车**的部分。四层机制会杀你：Doze、FGS 限制、phantom process killer、厂商 ROM 省电。

### 5.1 Doze 与 App Standby

- 【官方文档】Doze（API 23+，Android 6.0）：设备未充电、熄屏、静止一段时间后进入 IDLE。表现：**延迟**网络访问、忽略 wake lock、推迟 `JobScheduler`/`AlarmManager`/同步任务。文档：[Optimize for Doze and App Standby](https://developer.android.com/training/monitoring-device-state/doze-standby)。
- 【官方文档】App Standby（API 23+）：长期未使用的 App 被降级，网络/任务被推迟，直到用户再次交互。
- 【官方文档】**前台服务（FGS）本身不受 Doze 的 CPU/网络推迟**——这是保活的基座。
- 【官方文档】两个豁免入口：
  - `Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`（需 `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` 权限，**Play 受限**，仅限闹钟/VoIP 等少数场景）。
  - `Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS`（只跳列表页，**无需权限、无政策风险**）。检查：`PowerManager.isIgnoringBatteryOptimizations(pkg)`。
- 【推断】本项目应直接用后者（跳列表页），让用户自己把 App 加白。**不要**申请 `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`。

### 5.2 Android 12+ 前台服务启动限制

- 【官方文档】Android 12 (API 31) 起，**后台运行的 App 不能随意启动前台服务**，否则抛 `ForegroundServiceStartNotAllowedException`。文档：[Android 12 behavior changes](https://developer.android.com/about/versions/12/behavior-changes-12)。
  - 允许的豁免（大意）：App 处于前台、有可见 Activity、用户交互（点击通知等）、收到高优先级 FCM、精确闹钟、`ACTION_BOOT_COMPLETED` 的部分场景、设备所有者等。
- 【推断】**对引擎的影响**：引擎不能"自己从后台醒来"。必须在**用户可见的时机**（打开 App、点通知）启动 FGS，之后一直保持。

### 5.3 phantom process killer（Android 12+，多进程 Node/Linux 的头号杀手）

- 【常见实践/AOSP 源码，官方 developer.android.com 页面**未核实**】Android 12 (API 31) 引入对"幽灵进程（phantom processes）"的数量限制：**App 通过 `fork()` 产生、但不由 zygote 孵化、系统不认识的子进程**，总数默认上限 **32**。超限时系统会 kill 掉这些子进程，并在 logcat 打印类似：
  ```
  Removing phantom process <pid> (<name>) for excessive cpu usage
  / PhantomProcessList: Killing phantom process ...
  ```
  - AOSP 实现：`frameworks/base/services/core/java/com/android/server/am/PhantomProcessList.java`。
  - 社区权威整理：[agnostic-apollo/Android-Docs — Phantom/cached/empty processes](https://github.com/agnostic-apollo/Android-Docs/blob/master/en/docs/apps/processes/phantom-cached-and-empty-processes.md)（**非官方，但被 Termux 生态广泛引用**）。
- 【常见实践】受影响最重的就是 Termux 式环境：`proot` + `node` + `npm` + shell 管道很容易瞬间超过 32 个进程，表现为"跑着跑着命令莫名被杀"。
- 【常见实践】绕过方式（**都需要 ADB 或 root，普通用户无法自助**）：
  ```bash
  adb shell settings put global settings_enable_monitor_phantom_procs false
  adb shell device_config put activity_manager max_phantom_processes 2147483647
  ```
  部分 ROM 还需 `adb shell device_config set_sync_disabled_for_tests persistent` 才能让配置持久化。**具体键名与持久化方式在不同 Android 版本上不一致，未核实**（Android 12/13/14 上可能不同）。
- 【推断】**架构结论（非常重要）**：把引擎设计成**单进程、少 fork**才是正确的工程决策，而不是教用户改 ADB 设置：
  1. Node 侧：用 `worker_threads` 而非 `child_process` 做并发；不要每次工具调用都 spawn；
  2. 能用 Node 原生实现的（HTTP、文件、JSON、图片元数据）就不要 spawn `python`/`ffmpeg`；
  3. 必须 spawn 时串行化，并把并发上限压到个位数；
  4. 起一个 watchdog 监控子进程退出原因，区分"被 phantom killer 杀"和"正常退出"，前者要在 UI 上显式告知用户"系统限制了后台进程数"。
  5. 若必须重度多进程（如完整 Linux 发行版），把它定位成**"用户主动开启的高级模式"**，并在开启页明确写清需要 ADB 白名单。

### 5.4 Android 14+ 前台服务类型强制要求

- 【官方文档】Android 14 (API 34) 起，**所有前台服务必须在 Manifest 声明 `android:foregroundServiceType`，并持有对应权限**，否则 `startForeground()` 抛异常。文档：[Foreground service types are required](https://developer.android.com/about/versions/14/changes/fgs-types-required)、[Foreground service types](https://developer.android.com/develop/background-work/services/fgs/service-types)。
- 常用类型与对应权限（**常量名逐字**）：

  | `foregroundServiceType` | Manifest 权限 | 额外运行时权限 |
  |---|---|---|
  | `dataSync` | `FOREGROUND_SERVICE_DATA_SYNC` | 无 |
  | `mediaProjection` | `FOREGROUND_SERVICE_MEDIA_PROJECTION` | 需先获得 MediaProjection 用户同意 |
  | `location` | `FOREGROUND_SERVICE_LOCATION` | `ACCESS_COARSE_LOCATION` 或 `ACCESS_FINE_LOCATION` |
  | `microphone` | `FOREGROUND_SERVICE_MICROPHONE` | `RECORD_AUDIO` |
  | `camera` | `FOREGROUND_SERVICE_CAMERA` | `CAMERA` |
  | `connectedDevice` | `FOREGROUND_SERVICE_CONNECTED_DEVICE` | 视具体蓝牙/USB 而定 |
  | `mediaPlayback` | `FOREGROUND_SERVICE_MEDIA_PLAYBACK` | 无 |
  | `phoneCall` | `FOREGROUND_SERVICE_PHONE_CALL` | 需为默认拨号器等 |
  | `remoteMessaging` | `FOREGROUND_SERVICE_REMOTE_MESSAGING` | 无 |
  | `shortService` | 无（无需额外权限） | 无；**有约 3 分钟时限**，超时需自行停止 |
  | `specialUse` | `FOREGROUND_SERVICE_SPECIAL_USE` | 无；**必须**声明 `<property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE" ...>`，Play 审核需说明 |
  | `systemExempted` | `FOREGROUND_SERVICE_SYSTEM_EXEMPTED` | 仅特定系统场景 |

  - 【推断】本项目的引擎服务建议声明 `dataSync|specialUse` 两个 type，并在 `startForeground()` 时选择实际使用的那一个：
    ```java
    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
    ```
  - 【官方文档】`specialUse` 需要 `<property>` 声明，且 Play 会审核用途，是最"贵"的类型 —— 能不用就不用。

### 5.5 Android 15/16 的新增约束

- 【官方文档】Android 15 (API 35)：`dataSync` 与 `mediaProcessing` 类型的 FGS **每 24 小时累计最多运行 6 小时**，超时后系统调用 `Service.onTimeout()` 并停止服务。文档：[Foreground service timeouts](https://developer.android.com/develop/background-work/services/fgs/timeout)、[Android 15 behavior changes](https://developer.android.com/about/versions/15/behavior-changes-15)。
  - 【推断】**对本项目的直接影响**：把引擎长期挂在 `dataSync` 上，**每天会被系统强制停一次**。必须实现：
    ```java
    @Override public void onTimeout(int startId, int fgsType) { stopSelf(); /* 走"用户点击通知恢复"流程 */ }
    ```
    以及"超时后用 `specialUse` 或让用户手动重启"的兜底 UI。
- 【官方文档/未核实】Android 15 还禁止在 `ACTION_BOOT_COMPLETED` 广播中启动 `dataSync`、`camera`、`mediaPlayback`、`phoneCall`、`mediaProjection`、`microphone` 类型的 FGS。
- ⚠️ **未核实**：Android 16 (API 36) 针对文件访问 / FGS 的进一步变更。本次调研未核实到 Android 16 在本文范围内的重大改动，**落地前请查阅 [Android 16 behavior changes](https://developer.android.com/about/versions/16/behavior-changes-16)**。

### 5.6 厂商 ROM 省电（真实世界最大变量）

- 【常见实践】小米 MIUI/HyperOS、华为 EMUI、OPPO ColorOS、vivo OriginOS、三星 One UI 都会在"省电模式/后台清理"时杀掉 FGS 之外的一切，甚至杀掉 FGS。这些**没有 API 可编程解决**，只能：
  - 引导用户到厂商的自启动白名单页（各 ROM 的 Activity 名不同，常用做法是 `Intent` 探测 + 兜底跳应用详情页 `Settings.ACTION_APPLICATION_DETAILS_SETTINGS`）；
  - 在 UI 上给出图文指引（"请允许 Cetus 自启动 / 加入电池优化白名单"）。
- 【推断】产品要有"引擎掉线检测 + 一键恢复"的显式交互，不要假设引擎永远活着。

### 5.7 后台存活清单（可直接当验收标准）

| 项 | 要求 |
|---|---|
| 引擎以 FGS 运行 | `startForeground(id, notification)`，Manifest 带 `foregroundServiceType` |
| 通知可见 | 申请 `POST_NOTIFICATIONS`（API 33+），被拒也不能崩 |
| 用户可加白 | 提供跳 `ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS` 的引导 |
| 6 小时超时 | 实现 `onTimeout()`，不依赖 `dataSync` 常驻 |
| 进程数 | 常驻子进程 ≤ 8，避免触发 32 上限 |
| 掉线恢复 | 引擎死亡可被检测并在 UI 提示"点击恢复" |
| 不做的事 | 不申请 `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`；不依赖后台自动启动 FGS |

## 6. 「读写分离」落地设计

### 6.1 为什么必须是"两级模型"

- 【推断】**OS 级**只能提供粗粒度、异构的授权，且**表达能力不一致**：

  | OS 路线 | OS 级能否表达只读 | 说明 |
  |---|---|---|
  | SAF | ✅ 能 | `takePersistableUriPermission` 只传 `FLAG_GRANT_READ_URI_PERMISSION` |
  | MANAGE_EXTERNAL_STORAGE | ❌ 不能 | 全有全无，且必然含写 |
  | MediaStore | ⚠️ 部分 | 读靠 `READ_MEDIA_*`；写他人媒体靠 `createWriteRequest` 逐批同意 |
  | app-specific | 不适用 | 自己的沙箱，天然可读写 |
  | `java.io.File` | ❌ 不能 | 依赖 MANAGE_EXTERNAL_STORAGE |

- 【推断】**结论**：既然只有 SAF 能在 OS 层表达只读，而"让 Linux 引擎直接读 `/sdcard`"又必须要 MANAGE_EXTERNAL_STORAGE（OS 层无法只读），那么**"读写分离"的最终强制点只能是 App 级策略引擎**。OS 级授权是"能力来源"，App 级策略是"使用许可"。两者职责必须分清，否则会出现"UI 显示只读、实际能写"的严重不一致。

### 6.2 两级模型总览

```
┌──────────────────────────────────────────────────────────────┐
│ L1 OS 级授权（能力来源，由系统裁决，用户显式操作）            │
│  · SAF tree URI + 持久化的 read/write flags                  │
│  · MANAGE_EXTERNAL_STORAGE（真机真实路径，rw）                │
│  · READ_MEDIA_* / READ_MEDIA_VISUAL_USER_SELECTED            │
│  · app-specific 目录（无条件 rw）                             │
└───────────────────────────┬──────────────────────────────────┘
                            │ 归一化成 Grant
┌───────────────────────────▼──────────────────────────────────┐
│ L2 App 级策略引擎 FilePolicyEngine（使用许可，唯一强制点）     │
│  · resolve(op) → allow / deny / need-confirm                 │
│  · 路径归一化（URI ↔ 路径 ↔ 最长前缀匹配）                     │
│  · 只读根 / 可写根 / TTL / 吊销                               │
│  · 写操作二次确认（WriteTicket）                              │
│  · 审计日志（append-only, hash chain）                        │
└───────────────────────────┬──────────────────────────────────┘
                            │ 只有 allow 才下发
┌───────────────────────────▼──────────────────────────────────┐
│ 工具层（给 AI / DSH 暴露的 file 工具）与引擎 MountPlan        │
└──────────────────────────────────────────────────────────────┘
```

- 【推断】**铁律**：AI 永远拿不到裸 `open()/write()` 权限；所有文件操作都必须经过工具层的受控 API，由 `FilePolicyEngine.resolve()` 裁决。这也是第 3.4 节"只读不能靠挂载强制"的配套措施。

### 6.3 数据结构建议

```ts
/** 授权模式：只读 / 读写 */
type GrantMode = 'ro' | 'rw';

/** 授权来源，决定底层用哪个 Android API 执行 */
type GrantSource = 'saf' | 'allfiles' | 'media-full' | 'media-selected' | 'appdir';

interface FileGrant {
  /** 稳定 ID，如 "saf:primary:DCIM" / "allfiles:sdcard" / "appdir:workspace" */
  rootId: string;
  /** UI 展示名，如 "相册 (DCIM)" */
  displayName: string;

  // —— 定位方式（二选一）——
  /** SAF tree URI，如 content://com.android.externalstorage.documents/tree/primary%3ADCIM */
  treeUri?: string;
  /** 绝对路径，仅 allfiles / appdir 有值，如 /storage/emulated/0/DCIM */
  absPath?: string;

  mode: GrantMode;
  source: GrantSource;

  /** 细粒度能力位，允许"能读能列但不能删" */
  caps: {
    list: boolean;
    read: boolean;
    write: boolean;   // 覆盖 openOutputStream / 写入已有文件
    create: boolean;  // 新建文件/目录
    delete: boolean;  // 删除（默认 false，需单独勾选）
    rename: boolean;
  };

  /** 过期时间，epoch ms；null 表示不过期 */
  expiresAt: number | null;
  createdAt: number;
  createdBy: 'user' | 'policy';
  /** 吊销时间；非空即失效（软删除，保留审计线索） */
  revokedAt?: number;
}

/** 写操作票据：二次确认后发放，短时效、限定范围 */
interface WriteTicket {
  ticketId: string;
  grantId: string;
  /** 允许写入的路径前缀或 URI 集合 */
  scope: { pathPrefix?: string; treeUri?: string; docUris?: string[] };
  /** 票据有效期（建议 5–10 分钟） */
  expiresAt: number;
  /** 允许的最大操作数（防止"一次确认写一万个文件"） */
  maxOps: number;
  usedOps: number;
  /** 该票据由哪次用户确认产生，便于审计回溯 */
  approvedBy: 'ui-confirm' | 'media-createWriteRequest';
  createdAt: number;
}

interface FileAuditEntry {
  seq: number;
  ts: number;
  op: 'list' | 'read' | 'stat' | 'write' | 'create' | 'delete' | 'rename' | 'mount';
  grantId: string | null;
  /** 归一化后的目标（URI 或路径），记录可读形式即可，避免泄露完整路径时做 hash */
  target: string;
  bytes?: number;
  decision: 'allow' | 'deny';
  denyReason?: 'no-grant' | 'read-only' | 'expired' | 'revoked' | 'needs-ticket' | 'outside-root' | 'ticket-exhausted';
  ticketId?: string;
  /** AI/DSH 侧发起的调用标识，便于关联到某次会话 */
  correlationId?: string;
  prevHash: string;  // 前一条的 hash
  hash: string;      // sha256(prevHash + canonicalJson(entryWithoutHash))
}
```

- 【推断】**持久化位置**：`FileGrant[]` / `WriteTicket[]` 放 App 私有目录（`files/grants.json`），并同步一份到 `expo-secure-store` 或 `EncryptedSharedPreferences`；`FileAuditEntry` 用 append-only JSONL（`files/audit/audit-YYYYMMDD.jsonl`），hash 链保证不可静默篡改。

### 6.4 状态机

**授权生命周期（每个 root 一个实例）**

```
        ┌─────────┐
        │  none   │
        └────┬────┘
             │ 用户在 UI 点「授权」
             ▼
        ┌─────────────┐
        │ requesting  │ ── 系统弹窗/设置页
        └──┬───┬───┬──┘
  用户拒绝 │   │   │ 用户同意只读
           │   │   └──────────────► ┌──────────┐
           │   │                    │ granted  │
           │   │  用户同意可写      │  (ro)    │
           │   └──────────────────► └────┬─────┘
           ▼                           │       ▲
      ┌─────────┐                      │       │ 用户升级为可写
      │ denied  │                      ▼       │
      └────┬────┘                 ┌──────────┐ │
           │ 用户重试              │ granted  │─┘
           └──────────────────────│  (rw)    │
                                  └────┬─────┘
                                       │ TTL 到期 / 用户吊销 / OS 权限被收回
                                       ▼
                              ┌──────────────────┐
                              │ expired | revoked│
                              └──────────────────┘
```

- 【推断】关键点：
  - `granted(ro) → granted(rw)` 是**唯一的升级路径，必须一次显式用户确认**（"允许 Cetus 写入这个文件夹？"）。
  - `granted(rw) → granted(ro)` 允许静默降级（更安全的方向不需要确认）。
  - **OS 权限被收回**（用户去设置里关掉 All files access、或撤销 SAF 授权）必须能检测到：每次 resolve 前做一次廉价校验（`Environment.isExternalStorageManager()` / `resolver.persistedUriPermissions` 是否还含该 URI），不一致则把 grant 标 `revoked` 并在 UI 告警。

**单次写操作状态机**

```
op(create|write|delete|rename)
   │
   ▼
[1] 归一化目标 → 找最长前缀匹配的 grant（要求 !revoked && !expired）
   │  未命中 ──────────────────────────► deny(no-grant / outside-root)
   ▼
[2] grant.mode === 'ro' 或 caps.write === false
   │  是 ──────────────────────────────► deny(read-only)
   ▼
[3] 有效 WriteTicket 覆盖该目标？
   │  否 → 发起二次确认 ──► 用户同意 ──► 发放 WriteTicket
   │                       用户拒绝 ──► deny(needs-ticket)
   │  是
   ▼
[4] ticket.usedOps < ticket.maxOps ？
   │  否 ─────────────────────────────► deny(ticket-exhausted)
   ▼
[5] allow → 执行 → ticket.usedOps++ → 写审计
```

### 6.5 「用户点『授权并开启』」完整时序（含引擎重启）

以"用户选择给引擎读写 `/sdcard/Documents/AI`，并希望 AI 能读相册"为例。

```
[0] 前置：App 已在前台（必要，见 5.2：后台不能启动 FGS）

[1] 用户点「授权并开启」
    └─ UI 显示将申请的能力清单（透明度 + Play 披露要求）

[2] 申请「所有文件访问」（可选增强，用于让引擎看到真实路径）
    ├─ Environment.isExternalStorageManager() === false
    ├─ startActivity(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
    │                Uri.parse("package:dev.dshmobile.app"))
    └─ 返回 onResume → 复查 isExternalStorageManager()
         ├─ true  → 继续
         └─ false → 记录 grant=denied，降级到「SAF 模式」（见 [3']），不阻塞流程

[3] 申请 SAF 根（无论是否有 All files access 都建议做，作为可移植的授权表达）
    ├─ Intent(ACTION_OPEN_DOCUMENT_TREE)
    │    .putExtra("android.provider.extra.INITIAL_URI", <初始目录>)
    │    .addFlags(FLAG_GRANT_READ_URI_PERMISSION
    │             | FLAG_GRANT_WRITE_URI_PERMISSION       // 若用户选了"可写"
    │             | FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
    ├─ onActivityResult → data.getData() 得到 treeUri
    ├─ takeFlags = data.getFlags() & (READ|WRITE)
    │   【只读根】takeFlags &= ~FLAG_GRANT_WRITE_URI_PERMISSION   ← 读写分离在此落地
    └─ resolver.takePersistableUriPermission(treeUri, takeFlags)

[3'] SAF 降级模式（无 All files access 时）
    └─ 引擎只能访问 app-specific 工作区；SAF 内容通过 copy-in/copy-out 搬运（见 2.3 / 3.3）

[4] 申请相册读取
    ├─ API 34+：RequestMultiplePermissions(
    │     READ_MEDIA_IMAGES, READ_MEDIA_VIDEO, READ_MEDIA_VISUAL_USER_SELECTED)
    │     → 用户可能只给"选择照片"部分授权 → 记为 source='media-selected'
    └─ API 33 ：RequestMultiplePermissions(READ_MEDIA_IMAGES, READ_MEDIA_VIDEO)
    └─ 更省事：直接用 Photo Picker（零权限），仅在需要"全库搜索"时才申请权限

[5] 申请通知权限（API 33+）
    └─ RequestPermission(POST_NOTIFICATIONS)
        └─ 被拒也继续（FGS 仍可运行，只是通知不可见）

[6] 生成 Grant 列表并落盘
    ├─ FileGrant{rootId:'allfiles:sdcard', absPath:'/storage/emulated/0', mode:'rw', ...}
    ├─ FileGrant{rootId:'saf:docs-ai', treeUri:'content://...', mode:'rw', ...}
    ├─ FileGrant{rootId:'saf:dcim',    treeUri:'content://...', mode:'ro', ...}   ← 只读根
    └─ 写 files/grants.json（原子写：临时文件 + rename）

[7] 生成 MountPlan（见 3.4）并落盘 files/mountplan.json
    └─ 只读根绑到 /mnt/ro/*，可写根绑到 /sdcard/...，工作区绑到 /workspace

[8] ★ 重启引擎（参考截图里的"引擎会重启一次"）
    ├─ 停止旧进程：先 stopForeground(STOP_FOREGROUND_REMOVE) + 优雅 SIGTERM，超时后 SIGKILL
    ├─ 清理：关闭所有缓存的 fd / 断开旧 proot 会话
    ├─ 重新启动：proot ... -b <按 mountplan> ... node <agent-entry>.js
    │   └─ 以 FGS 承载：startForeground(id, notification, FOREGROUND_SERVICE_TYPE_DATA_SYNC)
    └─ 为什么必须重启：
         a) proot 的 bind 列表在启动时固定，无法热更新（3.4）
         b) 避免持有失效的目录 fd / 权限视图缓存
         c) 让引擎在"全新且一致的授权快照"下启动，便于审计
        【未核实】仅新增 SAF（无 All files access 变化）时是否真的必须重启 —— 推断可以做成
        "SAF 变更不重启、All files access 变更才重启"，但需实测确认无缓存问题。

[9] 健康检查与回执
    ├─ 引擎上报：可见根列表、每个根的实际可读/可写自检结果
    ├─ 若自检发现"UI 说可写但实际写失败"（如 SAF 持久化丢失）→ 立刻把 grant 降级为 ro 并在 UI 告警
    └─ UI 显示：「已开启 · 3 个位置（2 可写 / 1 只读）· 引擎运行中」

[10] 审计
     └─ 写 audit 首条：{op:'mount', grants:[...], mountplanHash}
```

- 【推断】**撤销时序**（对称）：
  1. 用户在 App 内点「撤销」→ 该 grant `revokedAt = now`；
  2. 若仍有其他 grant 依赖同一 OS 授权，保留；否则调用 `resolver.releasePersistableUriPermission(treeUri, flags)`；
  3. 重新生成 mountplan → **重启引擎**；
  4. 写审计；UI 更新。
  5. 【推断】撤销必须"立即生效"，不能等 TTL —— 因此重启引擎的代价是可接受的。

### 6.6 策略引擎最小接口（建议形态）

```ts
interface FileOpRequest {
  op: 'list' | 'read' | 'stat' | 'write' | 'create' | 'delete' | 'rename';
  /** 目标：SAF 用 docUri，allfiles/appdir 用路径 */
  target: { kind: 'uri'; uri: string } | { kind: 'path'; path: string };
  /** 写操作的载荷大小，用于配额与提示 */
  bytes?: number;
  correlationId?: string;
}

type Decision =
  | { kind: 'allow'; grantId: string; viaTicket?: string }
  | { kind: 'deny'; reason: FileAuditEntry['denyReason'] }
  | { kind: 'needs-confirm'; prompt: { title: string; detail: string; paths: string[] } };

interface FilePolicyEngine {
  /** 纯函数式裁决，不做 IO 副作用（写审计除外） */
  resolve(req: FileOpRequest): Promise<Decision>;
  /** 用户在 UI 上点了「允许这一次」后调用，发放 WriteTicket */
  approve(req: FileOpRequest, ttlMs?: number, maxOps?: number): Promise<WriteTicket>;
  /** 实际执行（内部先 resolve，再调用对应 ContentResolver / fs API） */
  execute(req: FileOpRequest, ticketId?: string): Promise<unknown>;
  listGrants(): FileGrant[];
  revoke(rootId: string): Promise<void>;
  /** 生成给引擎用的挂载计划 */
  buildMountPlan(): MountPlan;
}
```

- 【推断】**路径归一化是正确性的关键**，必须防住这些绕过：
  - `..` 穿越：`/storage/emulated/0/Documents/AI/../../DCIM`
  - 符号链接指向授权根之外（引擎侧 `realpath` 后再比对，且 Wine/proot 场景要小心）
  - 大小写与 Unicode 归一化（部分文件系统不区分大小写）
  - URI 与路径混用：同一物理文件可能既有 `content://` 又有 `/storage/...` 两种表示，做最长前缀匹配时要能识别"SAF 根 ⊂ allfiles 根"的包含关系，避免用只读的 SAF 根去限制一个更宽的可写 allfiles 根（或反之，导致越权）
  - 【推断】**建议**：匹配时用"最具体的根优先（longest root wins）"，且若两个根权限不同而目标同时命中，取**更严格**的那个。

### 6.7 建议的 UI 承诺（与合规相关）

- 【推断】为满足"读写分离"的产品承诺，UI 上至少要能表达：
  - 每个授权位置显示 **只读** / **可写** 徽标；
  - 写操作前有**明确的二次确认**（可批量、有时效），并显示将写入的具体路径/文件名与字节数；
  - 提供「最近写入记录」列表（直接读审计日志）；
  - 提供「一键全部吊销」；
  - 提供 TTL 设置（如"1 小时后自动收回写权限"）。
- 【官方文档】Play 要求对敏感能力做**显著披露（prominent disclosure）**：在申请前用独立界面说明用途，且不能只用隐私政策代替。**具体条文直链未核实**，见 [Google Play 政策中心](https://play.google.com/about/developer-content-policy/)。

---

## 附录 A：未核实清单

> 下列各项本次调研**未能确认**，落地前必须自行验证。按"影响面"排序。

| # | 未核实项 | 影响 | 建议验证方式 |
|---|---|---|---|
| 1 | 本仓库 `targetSdkVersion` / `compileSdkVersion` / `minSdkVersion` 的具体数值 | **高**：第 5 节所有 FGS 行为、第 1 节所有存储行为都以 targetSdk 为开关 | 已确认由 `expo-root-project` 插件注入 `rootProject.ext.*`，仓库内无明文。用 `./gradlew :app:properties` 或读构建产物 merged manifest 的 `uses-sdk` 节点确认 |
| 2 | 持 `MANAGE_EXTERNAL_STORAGE` 能否访问 `/sdcard/Android/data`（含其他 App 的）与 `/sdcard/Android/obb` | **高**：影响"能否浏览全部存储"的产品承诺 | 真机：App 内 `File.listFiles()` + 捕获 `ErrnoException`；并对比 `adb shell` 结果 |
| 3 | Play 是否批准"手机 AI 助手"类 App 申请 `MANAGE_EXTERNAL_STORAGE` | **高**：决定主推路线是 ① 还是 ② | 提交 Play Console 声明做预审；或先按 ① 出货 |
| 4 | 当前每 App 可持久化的 SAF URI 数量上限准确值（128/512？） | 中：影响 Grant 数量设计 | 官方 `ContentResolver` 文档 + 真机压力测试 |
| 5 | 仅新增 SAF 授权（All files access 未变）时，引擎是否**必须**重启 | 中：影响 UX（每次授权都重启很重） | 实测：热更新 mountplan 后从引擎内读新目录 |
| 6 | 刚授予 All files access 后，FUSE 视图是否需重启 App/引擎进程才反映 | 中：关系到"授予后必须重启"这条 UX 文案的正确性 | 实测：授权后不重启，直接 `File.exists()` |
| 7 | 非 root 设备上是否存在任何 FUSE 挂载 SAF 的例外（厂商 ROM / 特殊权限） | 中：若能成立则路线 ① 可完全替代 ② | 在主流 ROM 上测 `/dev/fuse` 可访问性与 `mount(2)` 返回值 |
| 8 | proot 的 `-b host:guest` 是否支持 `:ro` 只读后缀 | 中：影响只读加固手段 | 读 proot 源码/文档，实测 `-b /a:/b:ro` |
| 9 | 无障碍服务是否豁免 Android 10+ 的"后台启动 Activity"限制 | **高**：决定"AI 自动打开订票页"能否实现 | 真机：后台 FGS 中 `startActivity()`，看 logcat 是否 `blocked` |
| 10 | phantom process killer 的开关键名与持久化方式（Android 12/13/14/15 是否一致，`settings` vs `device_config`） | 中：影响"高级模式"的用户指引 | 各版本真机 `adb shell settings list global \| grep phantom` |
| 11 | Android 15 禁止在 `BOOT_COMPLETED` 启动的 FGS 类型清单的准确范围 | 低：本项目不做开机自启 | 查 [Android 15 behavior changes](https://developer.android.com/about/versions/15/behavior-changes-15) |
| 12 | Android 16 (API 36) 在文件访问 / FGS 上是否有进一步收紧 | 中：影响长期路线 | 查 [Android 16 behavior changes](https://developer.android.com/about/versions/16/behavior-changes-16) |
| 13 | Photo Picker 在 Android 11/12 **无 GMS** 设备上是否可用 | 中：影响"零权限找照片"的覆盖率 | 无 GMS 设备实测 `MediaStore.ACTION_PICK_IMAGES` 是否 resolve |
| 14 | `READ_MEDIA_VISUAL_USER_SELECTED` 部分访问的准确判定代码 | 中：判定错会显示错误的全量/部分 UI | 真机授权后逐项 `checkSelfPermission`，对照 `MediaStore.getPickImagesMaxLimit()` |
| 15 | Play 政策各条目直链（SMS/Call Log、无障碍 API、通知使用权、`QUERY_ALL_PACKAGES`、后台定位、精确闹钟、`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`） | 中：合规结论需引用条文 | 在 [Google Play 政策中心](https://play.google.com/about/developer-content-policy/) 逐条检索并留档 |
| 16 | 剪贴板自动清除的准确时长与触发版本（"1 小时后清除"的说法） | 低 | 官方 [Android 13 behavior changes](https://developer.android.com/about/versions/13/behavior-changes-13) |
| 17 | `DocumentsUI` 对 `ACTION_OPEN_DOCUMENT_TREE` 授予的 flag 在不同 ROM 上是否总是 READ\|WRITE | 中：若某 ROM 只给 READ，"可写根"会静默失败 | 各 ROM 打印 `data.getFlags()` 并断言 |

## 附录 B：参考资料

**Android 官方文档（本调研期间均返回 HTTP 200，页面标题与主题一致）**

- [Access documents and other files from shared storage（SAF）](https://developer.android.com/training/data-storage/shared/documents-files)
- [Manage all files on a storage device（MANAGE_EXTERNAL_STORAGE）](https://developer.android.com/training/data-storage/manage-all-files)
- [Access media files from shared storage（MediaStore）](https://developer.android.com/training/data-storage/shared/media)
- [App-specific storage](https://developer.android.com/training/data-storage/app-specific)
- [Grant partial access to photos and videos（Android 14）](https://developer.android.com/about/versions/14/changes/partial-photo-video-access)
- [Foreground service types are required（Android 14）](https://developer.android.com/about/versions/14/changes/fgs-types-required)
- [Foreground service types](https://developer.android.com/develop/background-work/services/fgs/service-types)
- [Foreground service timeouts（Android 15）](https://developer.android.com/develop/background-work/services/fgs/timeout)
- [Behavior changes: Apps targeting Android 12](https://developer.android.com/about/versions/12/behavior-changes-12)
- [Behavior changes: Apps targeting Android 15](https://developer.android.com/about/versions/15/behavior-changes-15)
- [Optimize for Doze and App Standby](https://developer.android.com/training/monitoring-device-state/doze-standby)
- [Restrictions on starting activities from the background](https://developer.android.com/guide/components/activities/background-starts)
- [Create your own accessibility service](https://developer.android.com/guide/topics/ui/accessibility/service)
- [Scoped storage（AOSP）](https://source.android.com/docs/core/storage/scoped)
- [Use of all files access (MANAGE_EXTERNAL_STORAGE) permission（Play 政策）](https://support.google.com/googleplay/android-developer/answer/10467955)
- [Google Play 政策中心](https://play.google.com/about/developer-content-policy/)

**非官方但常被引用**

- [agnostic-apollo/Android-Docs — Phantom/cached/empty processes](https://github.com/agnostic-apollo/Android-Docs/blob/master/en/docs/apps/processes/phantom-cached-and-empty-processes.md)（Termux 生态对 Android 12 phantom process killer 的整理）
- AOSP 源码 `frameworks/base/services/core/java/com/android/server/am/PhantomProcessList.java`

**调研方法说明**

- 本次共发起 9 次 `web_fetch`（其中 8 次命中 developer.android.com / developer.android.google.cn）与 2 次 `web_search`。
- developer.android.com 的页面正文由 JS 渲染，抓取工具**只能取到导航框架**，因此本文的"事实"部分依赖：页面 URL 与标题的可达性验证 + 对 Android 平台既有知识的整理。
- 凡本文标注【官方文档】的条目，其对应页面均已确认可达且主题匹配；但**具体 API 细节/数值仍以落地时查阅页面正文为准**。
- 凡本文标注【推断】的条目，均为作者基于上述事实的推理，**未经实测**。
