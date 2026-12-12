#!/bin/bash
# One-time setup for the Release workflow. Run on your Mac from the repo root:
#   bash scripts/setup-release-secrets.sh
# Needs the GitHub CLI (`brew install gh`, then `gh auth login`).
# Sets the repo secrets the workflow reads and creates the "production"
# environment that pauses store submission for your approval.
# Values go straight from this machine to GitHub; nothing is written to disk.
set -euo pipefail

REPO="${REPO:-jimmyorr/counters}"

ask_file() { # prompt, var
  local path
  read -r -e -p "$1: " path
  path="${path/#\~/$HOME}"
  [ -f "$path" ] || { echo "Not found: $path"; exit 1; }
  printf -v "$2" '%s' "$path"
}
ask_secret() { # prompt, var
  local value
  read -r -s -p "$1: " value; echo
  printf -v "$2" '%s' "$value"
}
set_secret() { # name, value
  printf '%s' "$2" | gh secret set "$1" --repo "$REPO"
}

echo "== Apple: App Store Connect API key (Users and Access > Integrations > Team keys, Admin role) =="
read -r -p "Key ID: " ASC_KEY_ID
read -r -p "Issuer ID: " ASC_ISSUER_ID
ask_file "Path to the AuthKey_XXXX.p8 file" ASC_P8
set_secret ASC_KEY_ID "$ASC_KEY_ID"
set_secret ASC_ISSUER_ID "$ASC_ISSUER_ID"
set_secret ASC_KEY_P8 "$(cat "$ASC_P8")"

echo
echo "== Apple: distribution certificate (Keychain Access > Apple Distribution cert > Export as .p12) =="
ask_file "Path to the .p12 file" P12
ask_secret "Password you gave the .p12" P12_PASSWORD
set_secret IOS_DIST_CERT_P12_BASE64 "$(base64 < "$P12")"
set_secret IOS_DIST_CERT_PASSWORD "$P12_PASSWORD"

echo
echo "== Android: upload keystore =="
ask_file "Path to the upload keystore (.jks or .keystore)" KEYSTORE
read -r -p "Key alias: " KEY_ALIAS
ask_secret "Keystore password" KEYSTORE_PASSWORD
ask_secret "Key password (Enter if same as keystore)" KEY_PASSWORD
set_secret ANDROID_KEYSTORE_BASE64 "$(base64 < "$KEYSTORE")"
set_secret ANDROID_KEYSTORE_PASSWORD "$KEYSTORE_PASSWORD"
set_secret ANDROID_KEY_ALIAS "$KEY_ALIAS"
set_secret ANDROID_KEY_PASSWORD "${KEY_PASSWORD:-$KEYSTORE_PASSWORD}"

echo
echo "== Google Play: service account JSON key =="
ask_file "Path to the service account .json file" PLAY_JSON
set_secret PLAY_SERVICE_ACCOUNT_JSON "$(cat "$PLAY_JSON")"

echo
echo "== Gemini API key for release notes (https://aistudio.google.com/apikey; Enter to skip) =="
ask_secret "Gemini API key" GEMINI_KEY
if [ -n "$GEMINI_KEY" ]; then set_secret GEMINI_API_KEY "$GEMINI_KEY"; fi

echo
echo "== GitHub: production environment with you as the required reviewer =="
USER_ID=$(gh api user --jq .id)
gh api -X PUT "repos/$REPO/environments/production" --input - >/dev/null <<JSON
{"reviewers":[{"type":"User","id":$USER_ID}]}
JSON

echo
echo "Done. Secrets set on $REPO:"
gh secret list --repo "$REPO"
