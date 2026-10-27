# Android control v2 implementation status

Implemented in the local native module. This page records code and build evidence, not device acceptance.

## Interfaces

Trusted orchestration installs `deviceControlInstallContext` with source kind/identity, owner, task/generation, policy/settings revisions, deadline, UI lease/fence, granted resource identities/actions and the submission setting. `deviceControlCheckContext` checks the existing snapshot; it never grants access. `deviceControlInvalidateTask` releases a nonterminal snapshot and requires a higher generation or lease fence before reinstallation. `deviceControlRevokeTask` is terminal and cannot be undone by installing a larger generation. Source revocation, pause and native socket close stop new dispatch and content release. Remote socket close only terminates tasks bound natively to that actual socket ID. Delayed old close/error events and closing an unknown ID cannot terminate a replacement connection's tasks; existing tasks cannot rebind. Local tasks keep their own state.

`deviceControlExecute` accepts registered resource IDs, not model paths/URIs. Each operation ID is bound to a canonical request hash in SQLite before effects; mutations record dispatched before Android/provider dispatch. On process restart, unsettled dispatched records become unknown and other unsettled records become not_started. The journal contains hashes/status/reasons, not content. Old-operation lookup returns metadata only; authentication and source validity are checked by the trusted phone service.

`deviceControlSelectDocument` is phone UI only, without a task, for long-term resource setup. `deviceControlPickDocument` checks a live installed task before opening and again before releasing a system result. Both use ACTION_OPEN_DOCUMENT / ACTION_CREATE_DOCUMENT, return actual provider/document/MIME/grant bits and do not create a policy grant. Cancel returns null. `safPersistDocument` persists only supplied system READ/WRITE bits. Native picker APIs must never be registered as model tools.

## Supported operations

- `ui.observe`: inspect the current single application window; optionally collect bounded nodes and JPEG image. API 30+ screenshots; API 34+ target-window screenshot. API 30–33 display capture is locally cropped after checking windows and rejecting overlapping or unknown windows.
- `ui.tap`, `ui.longPress`, `ui.scroll`, `ui.setText`, `ui.back`, `ui.openApp`: node actions first; image point tap/long press uses the native observation's stored transform, not model scale values. Point transformId equals image artifactId. Long press uses 600 ms. Scroll supports directional Android actions and explicit forward/backward. Actions report dispatch plus verification not_checked; callers must observe actual results.
- File list and nonrecursive name search; bounded base64 window reads plus full-content SHA-256 version; create, modify, rename, delete; workspace moves and same-provider DocumentsContract.moveDocument with verified source parent and destination grant. No overwrite-on-move. Cross-provider move returns provider-unsupported rather than implicit copy/delete.
- File locations are exact selected SAF documents/tree-root-normalized document identities or canonical paths inside the independent app-private device-workspace. Old broad app roots are not implicitly v2 grants.
- A selected system-created empty single document can be filled by file.create. Policy service must consume the trusted create selection once and provide the matching actual resource; this does not grant siblings or the parent directory.

## Bounds and compatibility

- Screenshot long edge 1600, JPEG quality 75, image limit 2 MiB and 3,000,000 pixels, one current image per task, native image/observation TTL 30 seconds. These are implementation bounds, not measured ROM promises.
- Image chunks at most 64 KiB raw. Native raw response: bytes/totalBytes = whole length, length = current chunk, plus artifactId, offset, eof, mediaType, whole SHA-256. The phone adapter normalizes its public chunk response.
- Node output 0–500 nodes, default 200, traversal depth 40; text fields capped at 1024 characters. setText capped at 16,384 characters. File version/hash reads capped at 8 MiB; individual read window at most 180 KiB; write decoded payload bounded by the 2,800,000-character base64 input bound. Directory pages contain 1–200 entries, default 50. Enumeration is bounded at 5000 actual children, with explicit too-large beyond the bound. Entries sort by real document ID/canonical path; nextCursor binds the listing fingerprint and offset. A changed listing returns conflict rather than skipping or repeating entries. Search is nonrecursive name matching with the same pagination. Document picker expires after 15 minutes.
- No verified submission adapter ships here. With confirmFinalSubmission enabled, UI actions hand off with submission-checkpoint-required. It does not trust a model-supplied risk flag.
- Lock screen, app's own authorization UI, known Android settings/permission/picker packages, overlapping/unknown windows, PIP and secondary displays are rejected. No MediaProjection fallback or mandatory media-projection service was added.
- Public accessibility APIs do not expose reliable window user identity. Multiple Android profiles therefore fail closed for UI control. In the single-profile path, userId is the real UserManager serial and PackageManager UID must belong to Process.myUserHandle. Cross-user document authority prefixes are rejected. This does not claim general dual-app/work-profile compatibility.
- Native stop tombstones are concurrent and can be set without waiting for a previously dispatched file effect. Already dispatched effects can still finish; no rollback is claimed. Result classification is conservative unknown when cancellation prevents verification/release.
- SAF pre-write hash checking is not an atomic compare-and-swap. Provider behavior may yield partial effects; dispatched failures are unknown. There is no claim of cross-provider atomic movement or generic restoration.
- Background model/network lifetime and OEM accessibility/screenshot behavior need device testing. The APK updater foreground service is not reused as a control daemon.

## Validation on 2026-10-27

- JDK: D:\dev\jdk-17. Android SDK: D:\dev\android-sdk. Existing apps/mobile/android prebuild used.
- From apps/mobile/android with JAVA_HOME, ANDROID_HOME/ANDROID_SDK_ROOT and Java bin on PATH: `gradlew.bat :dsh-mobile-native:compileDebugKotlin :dsh-mobile-native:processDebugManifest --offline --console=plain` passed for the final frozen sources (35 seconds, 46 tasks).
- `scripts/test-control.ps1` passed 16 native JVM behavior tests: the original guard/source/task/lease/stop competition checks, delayed old socket close isolation, rejection of task rebind, complete 301-entry pagination over four pages, listing-change cursor conflicts and explicit enumeration bounds.
- Phone TypeScript compilation completed with exit 0 after the MIME declaration was added.
- `D:\dev\android-sdk\platform-tools\adb.exe devices` returned an empty device list. No device installation, Android runtime screenshot/gesture, work-profile, SAF provider, SQLite crash-injection or ROM acceptance was claimed in this work item.
