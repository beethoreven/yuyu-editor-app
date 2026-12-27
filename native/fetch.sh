#!/bin/sh
# 取得 whisper.cpp 的原始碼，鎖定在固定的提交，內容也要和那個提交完全相同。
set -e
cd "$(dirname "$0")"
commit=96ec4d9823e9d0211944172da35f9f29134af990 # v1.9.6
[ -d whisper.cpp ] || git init -q whisper.cpp
# 這個資料夾要是自己的 repo。不是的話，git 會往上找到外面的專案，還原時會動到那邊的檔案。
if [ "$(git -C whisper.cpp rev-parse --git-dir)" != .git ]; then
  echo "native/whisper.cpp 不是獨立的 repo，請先刪掉這個資料夾" >&2
  exit 1
fi
if [ "$(git -C whisper.cpp rev-parse --verify -q HEAD || true)" != "$commit" ]; then
  git -C whisper.cpp fetch -q --depth 1 https://github.com/ggml-org/whisper.cpp.git "$commit"
fi
# 被改過的檔案還原，多出來的檔案清掉。
git -C whisper.cpp checkout -q --force --detach "$commit"
git -C whisper.cpp clean -ffdxq
[ -z "$(git -C whisper.cpp status --porcelain)" ]
