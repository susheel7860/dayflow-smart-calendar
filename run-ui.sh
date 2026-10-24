#!/usr/bin/env bash
# DayFlow — see the UI.
#
#   ./run-ui.sh            Browser preview at http://localhost:8090 (no phone or emulator needed)
#   ./run-ui.sh android    Build & run on an Android phone (USB debugging) or emulator — needs Android Studio / SDK
#   ./run-ui.sh apk        Build a standalone release APK → ./DayFlow.apk (install it on any Android phone)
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

# Android builds need the SDK and a full JDK 17 (one with javac; a JRE is not enough).
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
if [ -z "${JAVA_HOME:-}" ] || [ ! -x "$JAVA_HOME/bin/javac" ]; then
  for jdk in "$HOME"/.jdks/jdk-17* /usr/lib/jvm/java-17-openjdk-*; do
    if [ -x "$jdk/bin/javac" ]; then export JAVA_HOME="$jdk"; break; fi
  done
fi
[ -n "${JAVA_HOME:-}" ] && export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$PATH"

case "${1:-web}" in
  web)     PORT="${PORT:-8090}" node scripts/preview-web.js ;;
  android)
    # Metro watches every folder in the project; Linux's default inotify limit is too low for that.
    watches=$(cat /proc/sys/fs/inotify/max_user_watches 2>/dev/null || echo 524288)
    if [ "$watches" -lt 524288 ]; then
      echo "Your Linux file-watcher limit is $watches; the dev server needs more. Run once:" >&2
      echo "  echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/60-inotify.conf && sudo sysctl --system" >&2
      exit 1
    fi
    npx expo run:android ;;
  apk)
    [ -d android ] || CI=1 npx expo prebuild --platform android
    (cd android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a,x86_64 -Dorg.gradle.java.installations.paths="$JAVA_HOME")
    cp android/app/build/outputs/apk/release/app-release.apk DayFlow.apk
    echo "Built ./DayFlow.apk — install with: adb install -r DayFlow.apk"
    ;;
  ios)     npx expo run:ios ;;
  *)       echo "Usage: ./run-ui.sh [web|android|apk|ios]" >&2; exit 1 ;;
esac
