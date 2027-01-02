#!/usr/bin/env bash
set -euo pipefail
export PATH="$HOME/.cargo/bin:$PATH"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

PROFILE="${CETUS_IROH_PROFILE:-release}"
if [ "$PROFILE" = "release" ]; then
  cargo build --release -p cetus-iroh-napi
  OUT_DIR="$ROOT/target/release"
else
  cargo build -p cetus-iroh-napi
  OUT_DIR="$ROOT/target/debug"
fi

OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
ARCH="$(uname -m)"
case "$OS" in
  darwin) NODE_OS="darwin"; LIB_EXT="dylib" ;;
  linux) NODE_OS="linux"; LIB_EXT="so" ;;
  *) echo "Unsupported OS: $OS" >&2; exit 1 ;;
esac
case "$ARCH" in
  arm64|aarch64) NODE_ARCH="arm64" ;;
  x86_64|amd64) NODE_ARCH="x64" ;;
  *) echo "Unsupported arch: $ARCH" >&2; exit 1 ;;
esac

mkdir -p "$ROOT/native"
cp -f "$OUT_DIR/libcetus_iroh_napi.$LIB_EXT" "$ROOT/native/cetus_iroh.${NODE_OS}-${NODE_ARCH}.node"
echo "Built $ROOT/native/cetus_iroh.${NODE_OS}-${NODE_ARCH}.node"
