#!/bin/bash
# One-time setup for Yomi Overlay; safe to re-run. A self-signed certificate keeps
# macOS permissions across rebuilds. Expect up to two password dialogs on the first run.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/tools/paths.sh"
IDENTITY="${SIGN_IDENTITY:-Yomi Overlay Dev}"
KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"
BUNDLE_ID="local.yomioverlay"

step() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }

# --- 1. Stable signing identity ---------------------------------------------
NEW_IDENTITY=0
if security find-identity -v -p codesigning 2>/dev/null | grep -F "$IDENTITY" >/dev/null; then
  step "Signing identity \"$IDENTITY\" already exists — keeping it"
else
  NEW_IDENTITY=1
  step "Creating signing identity \"$IDENTITY\" (this is what makes permissions survive rebuilds)"
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  # Config file rather than -addext: macOS ships LibreSSL, which lacks -addext.
  cat > "$TMP/req.conf" <<EOF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $IDENTITY
[ext]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
EOF
  openssl req -x509 -newkey rsa:2048 -sha256 -days 3650 -nodes \
    -keyout "$TMP/key.pem" -out "$TMP/cert.pem" -config "$TMP/req.conf" 2>/dev/null
  openssl pkcs12 -export -out "$TMP/cert.p12" \
    -inkey "$TMP/key.pem" -in "$TMP/cert.pem" -passout pass:yomi
  # -T pre-authorizes codesign to use the key, minimizing prompts.
  security import "$TMP/cert.p12" -k "$KEYCHAIN" -P yomi -T /usr/bin/codesign
  # Trust it for code signing (user domain); this shows a dialog.
  security add-trusted-cert -p codeSign -k "$KEYCHAIN" "$TMP/cert.pem"
  # Let codesign reach the key without a per-use prompt where possible.
  security set-key-partition-list -S apple-tool:,apple: -s -k "" "$KEYCHAIN" \
    2>/dev/null || true
  security find-identity -v -p codesigning | grep -F "$IDENTITY" \
    || { echo "certificate creation failed"; exit 1; }
fi

# --- 2. Node dependencies -----------------------------------------------------
# app/ holds Electron; the root manifest holds lint tooling.
if [ -x "$APP_DIR/node_modules/.bin/electron-packager" ]; then
  step "npm dependencies present — skipping"
else
  step "Installing npm dependencies"
  ( cd "$APP_DIR" && npm install )
fi
if [ -d "$PROJECT_ROOT/node_modules/eslint" ]; then
  step "lint tooling present — skipping"
else
  step "Installing lint tooling"
  ( cd "$PROJECT_ROOT" && npm install )
fi

# --- 2b. Git hooks ------------------------------------------------------------
if git -C "$PROJECT_ROOT" rev-parse --git-dir >/dev/null 2>&1; then
  git -C "$PROJECT_ROOT" config core.hooksPath tools/hooks
  step "pre-commit hook installed (tools/hooks/)"
fi

# --- 3. Dictionaries ----------------------------------------------------------
if ls "$DATA_DIR"/dicts/*.zip >/dev/null 2>&1; then
  step "Dictionaries present — skipping download"
else
  step "Downloading freely licensed dictionaries"
  python3 "$TOOLS_DIR/fetch-dicts.py"
fi

# --- 4. Lookup index ----------------------------------------------------------
if [ -f "$DATA_DIR/index.db" ] && [ -f "$DATA_DIR/dictionaries.json" ]; then
  step "index.db present — skipping build (re-run tools/build-index.sh after adding dictionaries)"
else
  step "Building the lookup index (takes a few minutes)"
  "$TOOLS_DIR/build-index.sh"
fi

# --- 5. Package, sign, install ------------------------------------------------
# The old app's signature, for step 6.
BEFORE="$(codesign -d -r- "/Applications/Yomi Overlay.app" 2>&1 | grep '^designated' || true)"
step "Building and installing Yomi Overlay.app (signed with \"$IDENTITY\")"
"$TOOLS_DIR/build-app.sh"

REQ="$(codesign -d -r- "/Applications/Yomi Overlay.app" 2>&1 | grep '^designated' || true)"
case "$REQ" in
  *cdhash*)
    echo "WARNING: the app is still ad-hoc signed; permissions will NOT survive rebuilds."
    echo "         Something went wrong creating the certificate above." ;;
esac

# --- 6. Clear stale permission grants ----------------------------------------
# A grant to an old ad-hoc build shows as checked but does nothing. Reset only when the
# identity is new or an ad-hoc build was replaced, so a valid grant is kept.
case "$BEFORE" in *cdhash*) REPLACED_ADHOC=1 ;; *) REPLACED_ADHOC=0 ;; esac
if [ "$NEW_IDENTITY" = 1 ] || [ "$REPLACED_ADHOC" = 1 ]; then
  step "Resetting stale permission entries for $BUNDLE_ID"
  tccutil reset ScreenCapture  "$BUNDLE_ID" 2>/dev/null || true
else
  step "Keeping the permission grants: the signing identity has not changed"
fi

step "Done"
echo "    Launch:   open -a 'Yomi Overlay'   (or Spotlight; look for the 読 menu-bar item)"
echo "    Its setup asks for Screen Recording and the window you read in."
echo
echo "    From now on:"
echo "      edit app JS / rebuild yomi  → just restart the app"
echo "      re-run build-app.sh (Electron bump)  → same identity, permissions kept"
echo "      moving the project                   → re-run this script (or edit the"
echo "                                             pointer file build-app.sh writes)"
