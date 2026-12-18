#!/usr/bin/env bash
# Build the Cetus Release APK on macOS/Linux with a portable toolchain.
#
# The toolchain (JDK 17, Android SDK, NDK, Go, Gradle cache) is expected outside
# the repository, for example on an external disk:
#
#   /Volumes/EXT-1TB/android-toolchain/{jdk-17,android-sdk,go,gradle-home}
#
# Usage:
#   tools/android-env/build-android.sh                  # assembleRelease + verify + copy
#   tools/android-env/build-android.sh --clean          # drop apps/mobile/android first
#   tools/android-env/build-android.sh --skip-tailnet   # reuse an existing cetus-tailnet.aar
#   tools/android-env/build-android.sh --skip-tests     # skip the pinned Go test suite
#
# Environment:
#   CETUS_TOOLCHAIN          toolchain root (default /Volumes/EXT-1TB/android-toolchain)
#   CETUS_GRADLE_MIRROR      optional Gradle distribution mirror base URL, e.g.
#                            https://mirrors.cloud.tencent.com/gradle
#   EXPO_PUBLIC_PLATFORM_ORIGIN / EXPO_PUBLIC_PLATFORM_ID
#                            required platform bootstrap values (see below)
#   CETUS_PLATFORM_ENV_FILE  optional env file with those two values, sourced when the
#                            variables are not already set (default:
#                            $CETUS_TOOLCHAIN/platform.env)
#   EXPO_PUBLIC_CETUS_BUILD  optional acceptance build label (default git short hash + UTC time)
#
# Without both platform values the managed App boots to "平台配置不可用" instead of
# the login screen, so this script refuses to build rather than shipping a dead APK.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
app_root="$repo_root/apps/mobile"
toolchain="${CETUS_TOOLCHAIN:-/Volumes/EXT-1TB/android-toolchain}"

clean=0
skip_tailnet=0
skip_tests=0
for argument in "$@"; do
  case "$argument" in
    --clean) clean=1 ;;
    --skip-tailnet) skip_tailnet=1 ;;
    --skip-tests) skip_tests=1 ;;
    -h|--help) sed -n '2,26p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "unknown argument: $argument" >&2; exit 2 ;;
  esac
done

jdk="$toolchain/jdk-17"
sdk="$toolchain/android-sdk"
ndk="$sdk/ndk/27.1.12297006"
go_root="$toolchain/go"
go_cache="$toolchain/go-cache"
gradle_home="$toolchain/gradle-home"
out_dir="$toolchain/out"

for required in "$jdk/bin/java" "$sdk/platform-tools/adb" "$sdk/build-tools/37.0.0/aapt2" \
  "$sdk/platforms/android-37.0/android.jar" "$ndk/source.properties" "$go_root/bin/go"; do
  if [ ! -e "$required" ]; then
    echo "missing toolchain component: $required" >&2
    echo "see docs/app/development.md for the macOS toolchain layout" >&2
    exit 1
  fi
done
if [ ! -f "$app_root/keystore.properties" ]; then
  echo "missing $app_root/keystore.properties (copy keystore.properties.example)" >&2
  exit 1
fi

platform_env_file="${CETUS_PLATFORM_ENV_FILE:-$toolchain/platform.env}"
if [ -f "$platform_env_file" ]; then
  # Read only the two bootstrap keys so a deployment file with unrelated secrets
  # cannot leak into the JS bundle or this shell.
  while IFS='=' read -r key value; do
    case "$key" in
      EXPO_PUBLIC_PLATFORM_ORIGIN) : "${EXPO_PUBLIC_PLATFORM_ORIGIN:=$value}" ;;
      EXPO_PUBLIC_PLATFORM_ID) : "${EXPO_PUBLIC_PLATFORM_ID:=$value}" ;;
    esac
  done < <(grep -E '^(EXPO_PUBLIC_PLATFORM_ORIGIN|EXPO_PUBLIC_PLATFORM_ID)=' "$platform_env_file" 2>/dev/null || true)
fi
missing_platform=""
[ -n "${EXPO_PUBLIC_PLATFORM_ORIGIN:-}" ] || missing_platform="EXPO_PUBLIC_PLATFORM_ORIGIN"
[ -n "${EXPO_PUBLIC_PLATFORM_ID:-}" ] || missing_platform="${missing_platform:+$missing_platform, }EXPO_PUBLIC_PLATFORM_ID"
if [ -n "$missing_platform" ]; then
  cat >&2 <<EOF
missing platform bootstrap value(s): $missing_platform
The managed App cannot start without them. Provide them in the environment:

  EXPO_PUBLIC_PLATFORM_ORIGIN=https://<public-gateway-origin> \\
  EXPO_PUBLIC_PLATFORM_ID=<gateway keyset issuer> \\
    tools/android-env/build-android.sh

or put those two lines in $toolchain/platform.env (mode 600), or point
CETUS_PLATFORM_ENV_FILE at another file containing them.
EOF
  exit 1
fi
case "$EXPO_PUBLIC_PLATFORM_ORIGIN" in
  https://*[!/]*) : ;;
  *) echo "EXPO_PUBLIC_PLATFORM_ORIGIN must be a lowercase https origin without a trailing slash: $EXPO_PUBLIC_PLATFORM_ORIGIN" >&2; exit 1 ;;
esac
if [ "$EXPO_PUBLIC_PLATFORM_ORIGIN" != "$(printf '%s' "$EXPO_PUBLIC_PLATFORM_ORIGIN" | tr 'A-Z' 'a-z')" ]; then
  echo "EXPO_PUBLIC_PLATFORM_ORIGIN must be lowercase: $EXPO_PUBLIC_PLATFORM_ORIGIN" >&2; exit 1
fi
export EXPO_PUBLIC_PLATFORM_ORIGIN EXPO_PUBLIC_PLATFORM_ID
echo "=== platform origin: $EXPO_PUBLIC_PLATFORM_ORIGIN (id ${EXPO_PUBLIC_PLATFORM_ID:0:10}…) ==="

export JAVA_HOME="$jdk"
export ANDROID_HOME="$sdk"
export ANDROID_SDK_ROOT="$sdk"
export ANDROID_NDK_HOME="$ndk"
export GRADLE_USER_HOME="$gradle_home"
export EXPO_NO_TELEMETRY=1
export DSH_REQUIRE_RELEASE_SIGNING=1
export PATH="$go_root/bin:$go_cache/tools:$jdk/bin:$sdk/platform-tools:$PATH"

build_stamp="${EXPO_PUBLIC_CETUS_BUILD:-$(git -C "$repo_root" rev-parse --short=10 HEAD)-$(date -u +%Y%m%dT%H%M%SZ)}"
export EXPO_PUBLIC_CETUS_BUILD="$build_stamp"
echo "=== build label: $build_stamp ==="

if [ "$skip_tailnet" -eq 0 ]; then
  export GOPATH="$go_cache/gopath" GOMODCACHE="$go_cache/modcache" GOCACHE="$go_cache/gocache"
  export GOBIN="$go_cache/tools" GOTOOLCHAIN=go1.27.4 GOWORK=off
  export GOPROXY="${GOPROXY:-https://goproxy.cn,direct}"
  mkdir -p "$GOBIN" "$app_root/modules/cetus-tailnet-go/android/build/outputs"
  echo '=== tailnet AAR ==='
  cd "$app_root/modules/cetus-tailnet-go"
  go mod download
  go mod verify
  if [ "$skip_tests" -eq 0 ]; then
    go test -mod=readonly -timeout=120s ./...
  fi
  go build -mod=readonly -trimpath -o "$GOBIN/gobind" golang.org/x/mobile/cmd/gobind
  go build -mod=readonly -trimpath -o "$GOBIN/gomobile" golang.org/x/mobile/cmd/gomobile
  gomobile bind -target=android/arm64,android/amd64 -androidapi=24 -javapkg=dev.cetus.tailnet -trimpath \
    -ldflags='-s -w -extldflags=-Wl,-z,max-page-size=16384' \
    -o android/build/outputs/cetus-tailnet.aar .
fi

if [ "$clean" -eq 1 ]; then
  rm -rf "$app_root/android"
fi
cd "$app_root"
echo '=== expo prebuild ==='
pnpm exec expo prebuild --platform android --no-install

if [ -n "${CETUS_GRADLE_MIRROR:-}" ]; then
  wrapper="$app_root/android/gradle/wrapper/gradle-wrapper.properties"
  distribution="$(sed -n 's/^distributionUrl=.*\/\(gradle-[0-9.]*-bin\.zip\)$/\1/p' "$wrapper")"
  if [ -n "$distribution" ]; then
    sed -i.bak "s#^distributionUrl=.*#distributionUrl=https\\\\://${CETUS_GRADLE_MIRROR#https://}/${distribution}#" "$wrapper"
    rm -f "$wrapper.bak"
    echo "=== Gradle distribution mirror: ${CETUS_GRADLE_MIRROR%/}/$distribution ==="
  fi
fi

cd "$app_root/android"
echo '=== gradle assembleRelease ==='
./gradlew :app:assembleRelease -x lint

apk="$app_root/android/app/build/outputs/apk/release/app-release.apk"
[ -f "$apk" ] || { echo "release APK was not produced" >&2; exit 1; }
bash "$repo_root/tools/android-env/check-platform-bundle.sh" "$apk"

version_name="$("$sdk/build-tools/37.0.0/aapt2" dump badging "$apk" | sed -n "s/.*versionName='\([^']*\)'.*/\1/p" | head -1)"
version_code="$("$sdk/build-tools/37.0.0/aapt2" dump badging "$apk" | sed -n "s/.*versionCode='\([^']*\)'.*/\1/p" | head -1)"
mkdir -p "$out_dir"
artifact="$out_dir/cetus-${version_name}-vc${version_code}-release.apk"
cp "$apk" "$artifact"
(cd "$out_dir" && shasum -a 256 "$(basename "$artifact")" > "$(basename "$artifact").sha256")

echo '=== signature and metadata ==='
"$sdk/build-tools/37.0.0/apksigner" verify --print-certs "$artifact" | grep -E 'Signer|SHA-256 digest'
"$sdk/build-tools/37.0.0/aapt2" dump badging "$artifact" | head -3
unzip -l "$artifact" | grep -E 'index.android.bundle' | head -1
echo "APK: $artifact"
cat "$artifact.sha256"
