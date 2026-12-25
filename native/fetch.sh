#!/bin/sh
# 取得 whisper.cpp 的原始碼，鎖定在固定的提交。
set -e
cd "$(dirname "$0")"
commit=96ec4d9823e9d0211944172da35f9f29134af990 # v1.9.6
[ "$(git -C whisper.cpp rev-parse HEAD 2>/dev/null)" = "$commit" ] && exit 0
[ -d whisper.cpp ] || git init -q whisper.cpp
git -C whisper.cpp fetch -q --depth 1 https://github.com/ggml-org/whisper.cpp.git "$commit"
git -C whisper.cpp checkout -q --detach "$commit"
