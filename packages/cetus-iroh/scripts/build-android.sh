#!/usr/bin/env bash
set -euo pipefail
export PATH="$HOME/.cargo/bin:$PATH"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO_ROOT="$(cd "$ROOT/../.." && pwd)"
export ANDROID_NDK_HOME="${ANDROID_NDK_HOME:-/Volumes/EXT-1TB/android-toolchain/android-sdk/ndk/27.1.12297006}"
JNI_OUT="$REPO_ROOT/apps/mobile/modules/dsh-mobile-native/android/src/main/jniLibs"

if [ ! -d "$ANDROID_NDK_HOME" ]; then
  echo "Missing ANDROID_NDK_HOME at $ANDROID_NDK_HOME" >&2
  exit 1
fi

cd "$ROOT"
mkdir -p "$JNI_OUT"
cargo ndk -t arm64-v8a -t x86_64 -o "$JNI_OUT" -- build --release -p cetus-iroh-android
ls -lh "$JNI_OUT/arm64-v8a/libcetus_iroh_android.so" "$JNI_OUT/x86_64/libcetus_iroh_android.so"
