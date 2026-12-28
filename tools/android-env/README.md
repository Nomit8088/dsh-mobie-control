# Android build environment

These scripts set up a portable Temurin JDK, the Android SDK and an emulator under the configured paths. See the [App development guide](../../docs/app/development.md) for the current managed connection and device checks.

The PowerShell scripts below target Windows. On macOS/Linux use [`build-android.sh`](build-android.sh), which builds the pinned tailnet AAR, runs `expo prebuild`, produces a signed Release APK and copies it to `$CETUS_TOOLCHAIN/out`. The toolchain can live on an external disk; see [macOS and external toolchains](#macos-and-external-toolchains).

For a managed Release APK, set `EXPO_PUBLIC_PLATFORM_ORIGIN` and `EXPO_PUBLIC_PLATFORM_ID` or point `CETUS_PLATFORM_ENV_FILE` to a file with one `NAME=value` per line. Both scripts [validate the configuration](check-platform-bundle.mjs) before building and check the embedded bundle after assembly. Keep `tar.exe` available on Windows and `unzip` on macOS/Linux.

For the CET-078 build in development, `CETUS_PLATFORM_PRESET` defaults to `managed`. To build without a bundled platform, explicitly select `none` and omit both `EXPO_PUBLIC_PLATFORM_*` inputs and `CETUS_PLATFORM_ENV_FILE` entirely. Empty strings still count as set. The checker verifies the exact `assets/cetus-platform.json` bytes and the native reader in the JS bundle. See [isolated checks](personal-debug/README.md) for resource and debug build boundaries.

## What gets installed

| Component | Path | Default version or path |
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

Use `-Windowed` with `start-emulator.ps1` to show the emulator directly, or use `dev-ui.ps1` without `-Headless`.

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

## macOS and external toolchains

`build-android.sh` keeps every JDK, SDK, NDK, Go and Gradle artifact in one directory outside the repository, so the whole toolchain can sit on an external APFS disk. The default root is `/Volumes/EXT-1TB/android-toolchain`; override it with `CETUS_TOOLCHAIN`.

```text
$CETUS_TOOLCHAIN/
  jdk-17/          Temurin 17 (Contents/Home layout)
  android-sdk/     platform-tools 37.0.3, platforms/android-37.0, build-tools/37.0.0,
                   ndk/27.1.12297006, cmake/3.22.1-2, cmdline-tools/latest
  go/              Go 1.27.4
  go-cache/        GOPATH, module cache and the pinned gobind/gomobile tools
  gradle-home/     Gradle distribution, dependency cache and init.d mirrors
  out/             built APKs and SHA-256 files
  keys/official/   release keystore, passwords.json and the update-manifest key pair
  keys/archive-*/  retired keys, kept only for reference
```

One-time toolchain setup (macOS, Apple Silicon):

```sh
# Temurin 17 and Go come as portable tarballs; unpack them into jdk-17/ and go/.
# The Android SDK is installed through cmdline-tools; a reachable mirror avoids
# the slow dl.google.com package download.
export SDK_TEST_BASE_URL='https://mirrors.cloud.tencent.com/AndroidSDK/'
sdkmanager --sdk_root="$CETUS_TOOLCHAIN/android-sdk" --install \
  'platform-tools' 'platforms;android-37.0' 'build-tools;37.0.0' \
  'ndk;27.1.12297006' 'cmake;3.22.1' 'platforms;android-36' 'build-tools;36.0.0'
yes | sdkmanager --sdk_root="$CETUS_TOOLCHAIN/android-sdk" --licenses
```

Build and verify from the repository root:

```sh
EXPO_PUBLIC_PLATFORM_ORIGIN=https://<public-gateway-origin> \
EXPO_PUBLIC_PLATFORM_ID=<gateway keyset issuer> \
CETUS_GRADLE_MIRROR=https://mirrors.cloud.tencent.com/gradle \
  tools/android-env/build-android.sh
```

The shell script also reads `$CETUS_TOOLCHAIN/platform.env` (mode 600) by default. The issuer is the Gateway keyset issuer (`platform_meta.issuer`, also returned by `GET <origin>/api/v1/trust/keys`).

The script refuses to build without `apps/mobile/keystore.properties`, runs the pinned Go tests, writes `$CETUS_TOOLCHAIN/out/cetus-<version>-vc<code>-release.apk`, and prints the signing certificate plus SHA-256. `--clean`, `--skip-tailnet` and `--skip-tests` shorten iteration. Android only allows in-place upgrades signed by the same key: keep `keys/` backed up, otherwise uninstall (which also clears the Keystore-wrapped device identity and requires re-pairing).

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

The emulator uses Windows Hypervisor Platform (WHPX). Capture a screen with `adb exec-out screencap -p`.

Known issue: an emulator killed mid-boot leaves `hardware-qemu.ini.lock` /
`multiinstance.lock` behind and the next launch fails with
`Running multiple emulators with the same AVD is an experimental feature`. The start
script removes stale locks and `qemu-system-x86_64-headless` processes before launch.
