#!/bin/bash
# One-time setup for Yomi Overlay. Idempotent — run it again after moving the
# project or upgrading Electron; it only redoes what is missing.
#
# What it guarantees: after this run, macOS permissions are granted ONCE and
# survive every future rebuild. That works because
#   1. a self-signed "Yomi Overlay Dev" certificate is created here (no
#      Keychain Access clicking), so the app's designated requirement is
#      certificate-based instead of a per-build cdhash, and
#   2. the bundle contains only shell/bootstrap.js — code, yomi and the
#      index all load from this directory, so editing them never touches the
#      bundle at all. Ordinary changes need an app restart, nothing more.
#
# TCC attributes both Screen Recording and Accessibility to the *responsible
# app* (Yomi Overlay), not to the yomi child it spawns — so a rebuilt yomi
# keeps both grants. It is not free, though: its first capture is refused
# once, and its first read takes up to a minute while Vision compiles its
# model (docs/FOUND-BUGS.md 2). The app's restart and its menu cover both.
#
# Expect up to two password/confirmation dialogs on the first run (trusting the
# new certificate, letting codesign use its key). That is the once.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# One file knows the layout; this script asks it. See tools/paths.sh.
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
  # Trust it for code signing (user domain). This is one of the dialogs.
  security add-trusted-cert -p codeSign -k "$KEYCHAIN" "$TMP/cert.pem"
  # Let codesign reach the key without a per-use prompt where possible.
  security set-key-partition-list -S apple-tool:,apple: -s -k "" "$KEYCHAIN" \
    2>/dev/null || true
  security find-identity -v -p codesigning | grep -F "$IDENTITY" \
    || { echo "certificate creation failed"; exit 1; }
fi

# --- 2. Node dependencies -----------------------------------------------------
# Two manifests, on purpose: app/ is Electron, which the app needs to run, and
# the root one is dev tooling (eslint), which only the checks need. Neither is
# a RUNTIME dependency — the app ships none.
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
# Points git at tools/hooks/, which is tracked, so the pre-commit check is
# reviewed and versioned like the rest. Same script CI runs.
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
# The app's own builder, as Settings runs it. This used to be the retired
# build-index.py, so a fresh checkout started on its flattened schema: no
# images, unknown dictionaries rendered badly, and every removal a rebuild.
if [ -f "$DATA_DIR/index.db" ] && [ -f "$DATA_DIR/dictionaries.json" ]; then
  step "index.db present — skipping build (re-run tools/build-index.sh after adding dictionaries)"
else
  step "Building the lookup index (takes a few minutes)"
  "$TOOLS_DIR/build-index.sh"
fi

# --- 5. Package, sign, install ------------------------------------------------
# What the app this replaces was signed with, for step 6. A first run that made
# the identity and then failed leaves its predecessor installed.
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
# If a previous ad-hoc build was ever granted anything, the grant is keyed to
# the dead identity and shows as a lying checkbox. Clear both so the lists
# start honest — but only when this run made the identity, or replaced an
# ad-hoc build (a first run that failed after making the identity leaves one
# behind, and the re-run that replaces it made nothing). A grant given since
# belongs to the identity that is still here, and every re-run used to clear
# it (test/firstrun: the second run reset both), which is exactly the
# re-grant this script exists to spare.
case "$BEFORE" in *cdhash*) REPLACED_ADHOC=1 ;; *) REPLACED_ADHOC=0 ;; esac
if [ "$NEW_IDENTITY" = 1 ] || [ "$REPLACED_ADHOC" = 1 ]; then
  step "Resetting stale permission entries for $BUNDLE_ID"
  tccutil reset ScreenCapture  "$BUNDLE_ID" 2>/dev/null || true
  tccutil reset Accessibility  "$BUNDLE_ID" 2>/dev/null || true
else
  step "Keeping the permission grants: the signing identity has not changed"
fi

# --- 7. Permissions -----------------------------------------------------------
step "Grant the two permissions (the only manual step, and the last time)"
cat <<'EOF'
    System Settings → Privacy & Security →
      • Screen Recording  → +  → /Applications/Yomi Overlay.app
          (required for every capture — nothing works without it)
      • Accessibility     → +  → /Applications/Yomi Overlay.app
          (powers the Shift-press/click trigger; without it Shift only
           works while the mouse is moving)

    Both panes are being opened for you now.
EOF
open "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
sleep 1
open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"

step "Done"
echo "    Launch:   open -a 'Yomi Overlay'   (or Spotlight; look for the 読 menu-bar item)"
echo "    Settings: ⌘⌥S — pick the target window (shift-click pins one window)"
echo
echo "    From now on:"
echo "      edit app JS / rebuild yomi  → just restart the app"
echo "      re-run build-app.sh (Electron bump)  → same identity, permissions kept"
echo "      moving the project                   → re-run this script (or edit the"
echo "                                             pointer file build-app.sh writes)"
