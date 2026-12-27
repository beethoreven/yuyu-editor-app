#!/bin/sh
# 建置正式簽章的 App，放到 release/。
set -e
cd "$(dirname "$0")/.."
: "${JAVA_HOME:=/Applications/Android Studio.app/Contents/jbr/Contents/Home}"
: "${ANDROID_HOME:=$HOME/Library/Android/sdk}"
export JAVA_HOME ANDROID_HOME
# 先確認有簽章設定，不要等全部建好了才失敗。
(cd android && ./gradlew --console=plain -q assembleRelease --dry-run)
npx vite build --logLevel warn
npx cap copy android
native/fetch.sh
(cd android && ./gradlew --console=plain -q assembleRelease)
# 編譯時的路徑會帶著家目錄的名稱，平常會跟著除錯資訊一起去掉。沒去掉就不要拿出去。
apk=android/app/build/outputs/apk/release/app-release.apk
libraries=$(mktemp -d)
trap 'rm -rf "$libraries"' EXIT
unzip -q "$apk" 'lib/*' -d "$libraries"
if grep -rlaF "$HOME" "$libraries"; then
  echo '上面這些檔案裡有家目錄的路徑，沒有放到 release/。' >&2
  exit 1
fi
version=$(node -p "require('./package.json').version")
mkdir -p release
cp "$apk" "release/yuyu-editor-$version.apk"
ls -lh "release/yuyu-editor-$version.apk"
