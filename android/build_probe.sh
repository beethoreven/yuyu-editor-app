#!/bin/sh
# 建置相容性檢查用的 APK（測試簽章），放到 release/。
set -e
cd "$(dirname "$0")/.."
: "${JAVA_HOME:=/Applications/Android Studio.app/Contents/jbr/Contents/Home}"
: "${ANDROID_HOME:=$HOME/Library/Android/sdk}"
export JAVA_HOME ANDROID_HOME YUYU_EDITOR_TARGET=probe
npx vite build -c vite.probe.config.ts --logLevel warn
npx cap copy android
native/fetch.sh
(cd android && ./gradlew --console=plain -q assembleDebug -Pprobe)
version=$(node -p "require('./package.json').version")
mkdir -p release
cp android/app/build/outputs/apk/debug/app-debug.apk "release/yuyu-editor-probe-$version.apk"
ls -lh "release/yuyu-editor-probe-$version.apk"
