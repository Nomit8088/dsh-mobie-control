# Android build environment (P2)

The P2 acceptance target is an Android emulator/device, so the repo carries the
exact bootstrap used to produce the evidence in [docs/p2-report.md](../../docs/p2-report.md).
Everything installs under `D:\dev\...` without admin rights: the JDK is a portable
Temurin zip and the Android SDK is a command-line-tools install.

## What gets installed

| Component | Path | Version used for P2 evidence |
|---|---|---|
| JDK 17 (Temurin, portable) | `D:\dev\jdk-17` | 17.x |
| Android SDK | `D:\dev\android-sdk` | cmdline-tools latest |
| platform-tools (adb) | `<sdk>\platform-tools` | 37.0.1 |
| Platform | `<sdk>\platforms\android-36` | API 36 |
| Build tools | `<sdk>\build-tools\36.0.0` | 36.0.0 |
| Emulator | `<sdk>\emulator` | 37.2.12 |
| System image | `<sdk>\system-images\android-36\google_apis\x86_64` | API 36 google_apis |
| AVD | `%USERPROFILE%\.android\avd\dsh_p2.avd` | Pixel 7 / API 36 |

## One-time setup

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File tools/android-env/setup-android-sdk.ps1
```

The script downloads the JDK + command-line tools, accepts SDK licenses, installs the
packages above and creates the `dsh_p2` AVD. It is idempotent: existing JDK/SDK
components are reused.

## Network / proxy note (Windows dev machines)

When `HTTP_PROXY`/`HTTPS_PROXY` are set (e.g. a local proxy on `127.0.0.1:7897`),
Node/pnpm honour them but Java/Gradle do not. `build-android.ps1` reads those
environment variables and passes the equivalent `-Dhttp.proxyHost=...` JVM flags to
Gradle automatically. The Gradle wrapper distribution itself is the first thing that
needs the proxy; without it you get `Downloading gradle-x.y-bin.zip failed: timeout`.
`tools/android-env/setup-android-sdk.ps1` does the same for `sdkmanager`.

## Build + install the debug app

```powershell
# Build debug APK (runs expo prebuild first; regenerates apps/mobile/android)
pwsh -NoProfile -ExecutionPolicy Bypass -File tools/android-env/build-android.ps1

# Install on the running emulator/device and wire Metro
pwsh -NoProfile -ExecutionPolicy Bypass -File tools/android-env/build-android.ps1 -Install
adb reverse tcp:8081 tcp:8081
pnpm --filter @dsh-mobile/mobile exec expo start --dev-client --port 8081
```

`apps/mobile/android/` and `apps/mobile/ios/` are generated output and gitignored;
re-run `expo prebuild` after adding native modules (e.g. `apps/mobile/modules/*`).

## Emulator

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File tools/android-env/start-emulator.ps1
# headless alternative: -Headless (default when -NoWindow is passed)
```

The P2 evidence used a headless emulator (`-no-window -gpu off`) because the host
session has no interactive display; `adb exec-out screencap -p` is used for the
screenshots in the report. The emulator uses the Windows Hypervisor Platform (WHPX).

Known issue: an emulator killed mid-boot leaves `hardware-qemu.ini.lock` /
`multiinstance.lock` behind and the next launch fails with
`Running multiple emulators with the same AVD is an experimental feature`. The start
script removes stale locks and `qemu-system-x86_64-headless` processes before launch.
