# Android build environment (P2)

The P2 acceptance target is an Android emulator/device, so the repo carries the
exact bootstrap used to produce the evidence in [docs/archive/reports/p2-report.md](../../docs/archive/reports/p2-report.md).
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

## Live UI work (hot reload)

For iterating on the front end, use the dev loop instead of rebuilding:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File tools/android-env/dev-ui.ps1
```

**The default is a VISIBLE emulator window**, so you can watch and click the app
on your desktop. If the window does not come to the front, look for
"Android Emulator - dsh_p2" in the taskbar. This is a real Android screen, not a
browser page.

It boots the emulator if needed, deletes the `CI`/`NO_COLOR` variables that make
`expo start` abort with `GetEnv.NoBoolean`, kills a stale Metro on port 8081,
wires `adb reverse`, **waits for Metro to listen**, launches the app, and then
streams Metro's log. Editing any `.ts`/`.tsx` file hot-reloads the running app —
no rebuild, no reinstall.

Variants: `-SkipEmulator` (Metro + app only), `-Install` (rebuild the APK first,
needed after native changes), `-Screenshot`, `-Headless` (no window; screenshots/CI
only), `-Stop` (shut emulator + Metro down).

The debug APK does **not** embed a JS bundle (`assets/index.android.bundle` is
absent), which is why the UI always comes from Metro.

### Why the emulator window was invisible before

`start-emulator.ps1` used to launch with `-no-window` (headless) plus
`-WindowStyle Hidden`. The process was `qemu-system-x86_64-headless` and had **no
window at all**, so the only way to see the UI was `adb exec-out screencap`.
Pass `-Windowed` (or use `dev-ui.ps1` without `-Headless`) for a real window; the
process then appears as `qemu-system-x86_64` with title
`Android Emulator - dsh_p2:5554` and a non-zero `MainWindowHandle`.

### Reading the script's output

| Line | Meaning |
|---|---|
| `Booting dsh_p2 (headless)...` | emulator was not running; it is being started now |
| `Emulator already running.` | `adb devices` lists `emulator-5554  device` |
| `STOP: ... is not installed` | the APK is missing — rerun with `-Install`; the script exits 1 rather than starting an idle Metro |
| `Wiring adb reverse ...` | the app will reach Metro over the reversed port |
| `Launching dev.dshmobile.app...` | app force-stopped and restarted so it reloads the bundle |
| QR code / `dshmobile://?__expo_url=...` | **for a physical phone only** — ignore it with the emulator |

### Known pitfalls (all hit in practice)

1. **Do not test `adb get-state` output for the word `device`.** When the AVD is
   not running, adb prints `error: device 'emulator-5554' not found` — which
   contains `device` — so a substring match wrongly reports the emulator as
   running and skips the boot. `dev-ui.ps1` now parses `adb devices` and requires
   an exact `<serial>  device` line.
2. `CI`/`NO_COLOR` set to an **empty string** makes `expo start` exit with
   `GetEnv.NoBoolean: is not a boolean`. Delete the variable; do not blank it.
3. A stale Metro holding port 8081 prevents a new one from starting.
4. A cold-started emulator may show "System UI isn't responding". Dismiss it, or
   `adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS`.
5. Native changes (`apps/mobile/modules/*`, `app.json` plugins) are **not**
   hot-reloaded; rebuild with `-Install`.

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
