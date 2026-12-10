#!/data/data/com.termux/files/usr/bin/bash

set -euo pipefail

APP_DIR="${1:-$HOME/medli-amp}"
PROCESS_NAME="medli-amp"
BOOT_SCRIPT="$HOME/.termux/boot/medli-amp.sh"

fail() {
  printf 'Error: %s\n' "$1" >&2
  exit 1
}

if [ "${PREFIX:-}" != "/data/data/com.termux/files/usr" ]; then
  fail "this script must be run inside Termux"
fi

command -v node >/dev/null 2>&1 || fail "Node.js is not installed (run: pkg install nodejs)"
command -v npm >/dev/null 2>&1 || fail "npm is not installed (run: pkg install nodejs)"

NODE_MAJOR="$(node -p "Number(process.versions.node.split('.')[0])")"
if [ "$NODE_MAJOR" -lt 24 ]; then
  fail "Node.js 24 or newer is required; found $(node --version)"
fi

[ -f "$APP_DIR/dist/main.js" ] || fail "$APP_DIR/dist/main.js does not exist; run npm run termux:setup from the development machine first"
[ -d "$APP_DIR/public" ] || fail "$APP_DIR/public does not exist; run npm run termux:setup from the development machine first"

if ! command -v pm2 >/dev/null 2>&1; then
  printf 'Installing PM2...\n'
  npm install --global pm2
fi

if [ -z "${AUTH_USERNAME:-}" ]; then
  read -r -p "Initial admin username: " AUTH_USERNAME
fi
[ -n "$AUTH_USERNAME" ] || fail "AUTH_USERNAME cannot be empty"
case "$AUTH_USERNAME" in
  *:*) fail "AUTH_USERNAME cannot contain a colon" ;;
esac

if [ -z "${AUTH_PASSWORD:-}" ]; then
  read -r -s -p "Initial admin password: " AUTH_PASSWORD
  printf '\n'
fi
[ -n "$AUTH_PASSWORD" ] || fail "AUTH_PASSWORD cannot be empty"

if [ -z "${TLS_CERT:-}" ]; then
  read -r -p "Absolute path to the TLS certificate: " TLS_CERT
fi
if [ -z "${TLS_KEY:-}" ]; then
  read -r -p "Absolute path to the TLS private key: " TLS_KEY
fi
[ -f "$TLS_CERT" ] || fail "TLS certificate not found: $TLS_CERT"
[ -f "$TLS_KEY" ] || fail "TLS private key not found: $TLS_KEY"

export AUTH_USERNAME AUTH_PASSWORD TLS_CERT TLS_KEY
export HOST="${HOST:-0.0.0.0}"
export ALLOW_INSECURE_NETWORK="${ALLOW_INSECURE_NETWORK:-true}"
export NODE_ENV="${NODE_ENV:-production}"

if pm2 describe "$PROCESS_NAME" >/dev/null 2>&1; then
  pm2 delete "$PROCESS_NAME"
fi

pm2 start "$APP_DIR/dist/main.js" \
  --name "$PROCESS_NAME" \
  --cwd "$APP_DIR" \
  --time

sleep 2
PROCESS_PID="$(pm2 pid "$PROCESS_NAME")"
if [ -z "$PROCESS_PID" ] || [ "$PROCESS_PID" = "0" ]; then
  pm2 logs "$PROCESS_NAME" --lines 30 --nostream || true
  fail "the PM2 process did not stay online; review the log output above"
fi

pm2 save

read -r -p "Restore PM2 when Termux:Boot starts? [Y/n] " ENABLE_BOOT
case "$ENABLE_BOOT" in
  n|N|no|NO)
    printf 'Skipping Termux:Boot configuration.\n'
    ;;
  *)
    mkdir -p "$(dirname "$BOOT_SCRIPT")"
    cat >"$BOOT_SCRIPT" <<EOF
#!$PREFIX/bin/bash
termux-wake-lock
export PATH="$PREFIX/bin:\$PATH"
pm2 resurrect
EOF
    chmod 700 "$BOOT_SCRIPT"
    printf 'Created %s. Install the Termux:Boot app to enable startup after reboot.\n' "$BOOT_SCRIPT"
    ;;
esac

printf '\nPM2 setup complete. Check the process with: pm2 status\n'
printf 'View logs with: pm2 logs %s\n' "$PROCESS_NAME"
