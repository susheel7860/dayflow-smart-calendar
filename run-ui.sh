#!/usr/bin/env bash
# DayFlow — see the UI.
#
#   ./run-ui.sh            Browser preview at http://localhost:8090 (no phone or emulator needed)
#   ./run-ui.sh android    Build & run on an Android phone (USB debugging) or emulator — needs Android Studio / SDK
#   ./run-ui.sh ios        Build & run on the iOS simulator — macOS with Xcode only
#
# The browser preview is for looking at screens: data resets on reload, and voice,
# Google Sheets, reminders and phone-calendar checks only work in the mobile app.
set -euo pipefail
cd "$(dirname "$0")"

# Expo SDK 58 needs Node 22+.
if [ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "${NVM_DIR:-$HOME/.nvm}/nvm.sh"
  nvm install 22 >/dev/null
  nvm use 22 >/dev/null
fi
major=$(node -p 'process.versions.node.split(".")[0]')
if [ "$major" -lt 22 ]; then
  echo "Node 22+ is required (found $(node -v)). Install it from https://nodejs.org or with nvm." >&2
  exit 1
fi

[ -d node_modules ] || npm install

case "${1:-web}" in
  web)     PORT="${PORT:-8090}" node scripts/preview-web.js ;;
  android) npx expo run:android ;;
  ios)     npx expo run:ios ;;
  *)       echo "Usage: ./run-ui.sh [web|android|ios]" >&2; exit 1 ;;
esac
