#!/bin/sh
# 建置測試簽章的 App，放到 release/。
set -e
cd "$(dirname "$0")/.."
: "${JAVA_HOME:=/Applications/Android Studio.app/Contents/jbr/Contents/Home}"
: "${ANDROID_HOME:=$HOME/Library/Android/sdk}"
export JAVA_HOME ANDROID_HOME
npx vite build --logLevel warn
npx cap copy android
native/fetch.sh
(cd android && ./gradlew --console=plain -q assembleDebug)
version=$(node -p "require('./package.json').version")
mkdir -p release
cp android/app/build/outputs/apk/debug/app-debug.apk "release/yuyu-editor-$version.apk"
ls -lh "release/yuyu-editor-$version.apk"
