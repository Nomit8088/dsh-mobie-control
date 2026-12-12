#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
OUT_APP="${CETUS_HELPER_APP_OUT:-$PKG_DIR/build/CetusComputerHelper.app}"
DEFAULT_IDENTITY="${CETUS_CODESIGN_IDENTITY:-Cetus Local Helper Signing}"
BUNDLE_ID="dev.cetus.computer-helper"
ALLOW_ADHOC=0
ACTION="build"

usage() {
  cat <<EOF
Usage: $(basename "$0") [options]

Options:
  --check-cert       Inspect login keychain for a valid code-signing certificate and exit.
  --create-cert      Create and import a 10-year self-signed code-signing certificate
                     ("$DEFAULT_IDENTITY") into login.keychain-db and request trust.
  --allow-adhoc      Permit fallback to ad-hoc signing (-) if no valid certificate exists
                     (DEV ONLY: ad-hoc CDHash changes on rebuild and resets macOS TCC).
  --out <path>       Override output .app path (default: $OUT_APP).
  -h, --help         Show this help.

Environment:
  CETUS_CODESIGN_IDENTITY  Preferred keychain identity name or SHA-1 hash
                           (default: "Cetus Local Helper Signing").
  CETUS_HELPER_APP_OUT     Override output .app path.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --check-cert)
      ACTION="check"
      shift
      ;;
    --create-cert)
      ACTION="create-cert"
      shift
      ;;
    --allow-adhoc)
      ALLOW_ADHOC=1
      shift
      ;;
    --out)
      OUT_APP="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

find_valid_identity() {
  local preferred="$1"
  local list
  list="$(security find-identity -v -p codesigning 2>/dev/null || true)"

  # 1. Exact match for preferred identity name or hash.
  local matched_hash
  matched_hash="$(printf '%s\n' "$list" | awk -v pat="$preferred" '
    index($0, "\"" pat "\"") > 0 || $2 == pat { print $2; exit }
  ')"
  if [[ -n "$matched_hash" ]]; then
    printf '%s\n' "$matched_hash"
    return 0
  fi

  # 2. If CETUS_CODESIGN_IDENTITY was not explicitly set, accept any valid local code-signing cert.
  if [[ -z "${CETUS_CODESIGN_IDENTITY:-}" ]]; then
    matched_hash="$(printf '%s\n' "$list" | awk '/^[[:space:]]*[0-9]+\)/ { print $2; exit }')"
    if [[ -n "$matched_hash" ]]; then
      printf '%s\n' "$matched_hash"
      return 0
    fi
  fi

  return 1
}

find_untrusted_identity() {
  local preferred="$1"
  local list
  list="$(security find-identity -p codesigning 2>/dev/null || true)"
  printf '%s\n' "$list" | awk -v pat="$preferred" '
    /Valid identities only/ { exit }
    index($0, "\"" pat "\"") > 0 || $2 == pat { print $2; exit }
  '
}

print_untrusted_cert_guide() {
  local hash="$1"
  cat >&2 <<EOF

[CetusComputerHelper] Found certificate "$DEFAULT_IDENTITY" ($hash) in login keychain,
but macOS reports CSSMERR_TP_NOT_TRUSTED (it is not yet marked trusted for Code Signing).

Fix in 10 seconds (Keychain Access / 钥匙串访问):
  1. Double-click "$DEFAULT_IDENTITY" in Keychain Access (登录 -> 我的证书).
  2. Expand "Trust" (信任) -> set "Code Signing" (代码签名) to "Always Trust" (始终信任).
     (Or leave "When using this certificate" as "Always Trust".)
  3. Close the window and enter your Mac password / Touch ID to save.
  4. Re-run:
     bash $SCRIPT_DIR/build-helper.sh
     (When macOS pops up "codesign wants to sign using key ...", click "Always Allow" / 始终允许.)

EOF
}

print_cert_guide() {
  cat >&2 <<EOF

[CetusComputerHelper] No trusted code-signing certificate found in login keychain!
Using ad-hoc signing (\`codesign -s -\`) changes the binary CDHash on every rebuild
and causes macOS to reset Screen Recording & Accessibility TCC permissions.

Recommended one-time setup (choose either option):

  Option A (GUI — 15 seconds):
    1. Open "Keychain Access" (钥匙串访问) on Mac mini.
    2. Menu: Keychain Access -> Certificate Assistant -> Create a Certificate...
       (钥匙串访问 -> 证书助理 -> 创建证书...)
    3. Name:             $DEFAULT_IDENTITY
       Identity Type:    Self Signed Root (自签名根证书)
       Certificate Type: Code Signing (代码签名)
    4. Double-click the created certificate -> expand "Trust" (信任) ->
       set "Code Signing" (代码签名) to "Always Trust" (始终信任), close and confirm.
    5. Re-run:
       bash $SCRIPT_DIR/build-helper.sh

  Option B (CLI — prompts once for macOS password/Touch ID to trust cert):
    bash $SCRIPT_DIR/build-helper.sh --create-cert
    bash $SCRIPT_DIR/build-helper.sh

  Option C (temporary dev fallback only — NOT recommended for permanent TCC):
    bash $SCRIPT_DIR/build-helper.sh --allow-adhoc

EOF
}

if [[ "$ACTION" == "check" ]]; then
  echo "=== Code Signing Identities (security find-identity -v -p codesigning) ==="
  security find-identity -v -p codesigning || true
  if HASH="$(find_valid_identity "$DEFAULT_IDENTITY")"; then
    echo "OK: Found trusted signing identity: $HASH"
    exit 0
  elif UNTRUSTED_HASH="$(find_untrusted_identity "$DEFAULT_IDENTITY")" && [[ -n "$UNTRUSTED_HASH" ]]; then
    print_untrusted_cert_guide "$UNTRUSTED_HASH"
    exit 1
  else
    print_cert_guide
    exit 1
  fi
fi

if [[ "$ACTION" == "create-cert" ]]; then
  if HASH="$(find_valid_identity "$DEFAULT_IDENTITY")"; then
    echo "Trusted code-signing identity already exists: $HASH"
    exit 0
  fi

  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT
  chmod 700 "$TMP_DIR"

  cat > "$TMP_DIR/codesign.cnf" <<EOF
[ req ]
distinguished_name = req_distinguished_name
prompt = no
x509_extensions = codesign_ext

[ req_distinguished_name ]
CN = $DEFAULT_IDENTITY
O = Cetus Local

[ codesign_ext ]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
subjectKeyIdentifier = hash
EOF

  P12_PASS="$(/usr/bin/openssl rand -hex 16)"
  /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes \
    -keyout "$TMP_DIR/key.pem" -out "$TMP_DIR/cert.pem" \
    -days 3650 -config "$TMP_DIR/codesign.cnf" >/dev/null 2>&1
  /usr/bin/openssl pkcs12 -export \
    -out "$TMP_DIR/cert.p12" \
    -inkey "$TMP_DIR/key.pem" -in "$TMP_DIR/cert.pem" \
    -passout "pass:$P12_PASS" >/dev/null 2>&1

  LOGIN_KC="$HOME/Library/Keychains/login.keychain-db"
  security import "$TMP_DIR/cert.p12" -k "$LOGIN_KC" -P "$P12_PASS" \
    -T /usr/bin/codesign -T /usr/bin/security

  echo "Marking certificate as trusted for Code Signing (macOS may prompt for user authorization)..."
  security add-trusted-cert -r trustRoot -p codeSign -k "$LOGIN_KC" "$TMP_DIR/cert.pem"

  echo "Verifying..."
  security find-identity -v -p codesigning
  exit 0
fi

# Build CetusComputerHelper.app
SIGN_IDENTITY=""
SIGN_MODE="stable"
if HASH="$(find_valid_identity "$DEFAULT_IDENTITY")"; then
  SIGN_IDENTITY="$HASH"
  SIGN_MODE="stable"
elif [[ "$ALLOW_ADHOC" -eq 1 ]]; then
  SIGN_IDENTITY="-"
  SIGN_MODE="adhoc"
  echo "[CetusComputerHelper] WARNING: Building with ad-hoc signature (-). TCC permissions will reset on rebuild!" >&2
elif UNTRUSTED_HASH="$(find_untrusted_identity "$DEFAULT_IDENTITY")" && [[ -n "$UNTRUSTED_HASH" ]]; then
  print_untrusted_cert_guide "$UNTRUSTED_HASH"
  exit 1
else
  print_cert_guide
  exit 1
fi

CONTENTS_DIR="$OUT_APP/Contents"
MACOS_DIR="$CONTENTS_DIR/MacOS"
BIN_PATH="$MACOS_DIR/CetusComputerHelper"

mkdir -p "$MACOS_DIR"
cp "$SCRIPT_DIR/Info.plist" "$CONTENTS_DIR/Info.plist"

echo "[CetusComputerHelper] Compiling Swift helper -> $BIN_PATH"
swiftc \
  -swift-version 5 \
  -O \
  -target arm64-apple-macosx14.0 \
  -import-objc-header "$SCRIPT_DIR/CGVirtualDisplayBridge.h" \
  -framework AppKit \
  -framework ApplicationServices \
  -framework CoreGraphics \
  -framework CoreImage \
  -framework CoreMedia \
  -framework CoreVideo \
  -framework Foundation \
  -framework ScreenCaptureKit \
  -o "$BIN_PATH" \
  "$SCRIPT_DIR/NativePolicy.swift" "$SCRIPT_DIR/main.swift"

chmod 755 "$BIN_PATH"

echo "[CetusComputerHelper] Code signing ($SIGN_MODE) with identity: $SIGN_IDENTITY"
if [[ "$SIGN_MODE" == "stable" ]]; then
  codesign --force --deep \
    --sign "$SIGN_IDENTITY" \
    --identifier "$BUNDLE_ID" \
    --timestamp=none \
    "$OUT_APP"
else
  codesign --force --deep \
    --sign - \
    --identifier "$BUNDLE_ID" \
    "$OUT_APP"
fi

echo "[CetusComputerHelper] Verifying signature:"
codesign --verify --deep --strict --verbose=2 "$OUT_APP"
codesign -dvv "$OUT_APP" 2>&1 | grep -E '^(Executable|Identifier|Format|Signature|Authority|TeamIdentifier|CDHash)=' || true
codesign -d -r- "$OUT_APP" 2>&1 || true
echo "[CetusComputerHelper] Built successfully: $OUT_APP (mode=$SIGN_MODE)"
