#!/bin/sh
# 建置 Mac 用的語音辨識程式：build/native/yuyu_speech-x64 和 -arm64。
set -e
cd "$(dirname "$0")"
./fetch.sh
mkdir -p ../build/native
configure() {
  cmake -S . -B "../dist/native-$1" -DCMAKE_BUILD_TYPE=Release -DCMAKE_OSX_DEPLOYMENT_TARGET=13.3 -DCMAKE_SYSTEM_NAME=Darwin "-DCMAKE_OSX_ARCHITECTURES=$2" "-DCMAKE_SYSTEM_PROCESSOR=$2" $3 >/dev/null
}
# 設定階段會改到共用的原始碼資料夾，要一個一個來；編譯可以同時跑。
configure x64 x86_64 "-DGGML_METAL=OFF -DGGML_AVX2=ON -DGGML_FMA=ON -DGGML_F16C=ON -DGGML_BMI2=ON"
configure arm64 arm64 "-DGGML_METAL=ON -DGGML_METAL_EMBED_LIBRARY=ON"
jobs=""
for arch in x64 arm64; do
  cmake --build "../dist/native-$arch" -j 5 --target yuyu_speech >"../dist/native-$arch.log" 2>&1 &
  jobs="$jobs $!"
done
for job in $jobs; do wait "$job" || { tail -20 ../dist/native-*.log; exit 1; }; done
for arch in x64 arm64; do
  # 執行檔會公開，裡面不能有這台電腦的帳號名稱。
  if LC_ALL=C grep -qaF "$HOME" "../dist/native-$arch/yuyu_speech"; then echo "$arch 裡有家目錄的路徑，刪掉 dist/native-$arch 再建一次"; exit 1; fi
  cp "../dist/native-$arch/yuyu_speech" "../build/native/yuyu_speech-$arch"
  # 只能依賴系統內建的函式庫，不然搬到別台就打不開。
  if otool -L "../build/native/yuyu_speech-$arch" | grep -q "@rpath\|/usr/local\|/opt/"; then echo "$arch 有外部依賴"; exit 1; fi
done
file ../build/native/*
