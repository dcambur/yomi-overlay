#!/bin/bash
# Give the release workflow what it needs to sign and notarize. Run it twice:
#
#   tools/signing-setup.sh request
#       Makes a private key and the request file an Apple account holder turns
#       into a "Developer ID Application" certificate. The key stays here.
#
#   tools/signing-setup.sh publish CERT.cer AuthKey_XXXX.p8 ISSUER_ID
#       Checks both against Apple, then stores them as this repository's secrets.
set -euo pipefail

DIR="$HOME/.yomi-signing"
KEY="$DIR/developer-id.key"
REQUEST="$DIR/yomi-overlay.certSigningRequest"
# Apple's own, not Homebrew's: `security import` cannot read what OpenSSL 3 writes.
SSL=/usr/bin/openssl
die() { echo "$*" >&2; exit 1; }
umask 077

case "${1:-}" in
request)
  [ ! -e "$KEY" ] || die "There is already a key in $DIR. Its request: $REQUEST"
  mkdir -p "$DIR"
  "$SSL" req -new -newkey rsa:2048 -nodes -keyout "$KEY" -out "$REQUEST" \
    -subj "/CN=Yomi Overlay releases" 2>/dev/null
  echo "Send this file to the Apple account holder: $REQUEST"
  echo "Never send or share the other one:          $KEY"
  ;;

publish)
  [ $# -eq 4 ] || die "usage: signing-setup.sh publish CERT.cer AuthKey_XXXX.p8 ISSUER_ID"
  cer="$2"; p8="$3"; issuer="$4"
  key_id="$(basename "$p8" .p8)"; key_id="${key_id#AuthKey_}"
  [ -e "$KEY" ] || die "No private key in $DIR: run '$0 request' first."
  tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT

  "$SSL" x509 -inform DER -in "$cer" -out "$tmp/cert.pem" 2>/dev/null \
    || "$SSL" x509 -in "$cer" -out "$tmp/cert.pem"
  name="$("$SSL" x509 -in "$tmp/cert.pem" -noout -subject | sed 's#.*/CN=##; s#/.*##')"
  case "$name" in *"Developer ID Application"*) ;; *) die "Not a Developer ID Application certificate: $name" ;; esac
  [ "$("$SSL" x509 -in "$tmp/cert.pem" -noout -pubkey)" = "$("$SSL" pkey -in "$KEY" -pubout)" ] \
    || die "That certificate was made from a different request, so it does not fit $KEY"

  # Asked for now, because a bad key would otherwise surface mid-release.
  echo "Asking Apple whether the notarization key works..."
  xcrun notarytool history --key "$p8" --key-id "$key_id" --issuer "$issuer" > /dev/null

  # The runner may lack Apple's intermediate certificate, so it travels along.
  curl -fsS https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer \
    | "$SSL" x509 -inform DER -out "$tmp/ca.pem"
  PW="$("$SSL" rand -hex 24)"; export PW
  "$SSL" pkcs12 -export -inkey "$KEY" -in "$tmp/cert.pem" -certfile "$tmp/ca.pem" \
    -out "$tmp/cert.p12" -passout env:PW

  put() { gh secret set "$1"; }
  base64 < "$tmp/cert.p12" | put MACOS_CERT_P12
  printf '%s' "$PW" | put MACOS_CERT_PASSWORD
  base64 < "$p8" | put APPLE_NOTARY_KEY
  printf '%s' "$key_id" | put APPLE_NOTARY_KEY_ID
  printf '%s' "$issuer" | put APPLE_NOTARY_ISSUER
  echo "Done. The next release is signed as: $name"
  ;;

*) sed -n '2,10s/^# \{0,1\}//p' "$0"; exit 2 ;;
esac
