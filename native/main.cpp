// 用法：yuyu-speech <模型> <16kHz 單聲道 s16le 檔> <執行緒數> <提示>
// Windows 版不帶參數執行時，回傳 0 代表這台電腦能用 AVX2 版。
// 進度寫在 stderr（每行一個百分比），結果 JSON 寫在 stdout。
#include <cstdio>
#include <cstdlib>
#include <exception>

#include "speech.h"
#ifdef _WIN32
#include <windows.h>
#endif

int main(int argc, char** argv) {
#ifdef _WIN32
  if (argc == 1) return IsProcessorFeaturePresent(PF_AVX2_INSTRUCTIONS_AVAILABLE) ? 0 : 1;
#endif
  if (argc != 5) return 64;
  std::atomic<bool> cancelled{false};
  try {
    auto progress = [](int percent) { std::fprintf(stderr, "%d\n", percent); std::fflush(stderr); };
    std::string json = transcribe(argv[1], read_sound(argv[2]), argv[4], std::atoi(argv[3]), progress, cancelled);
    std::fwrite(json.data(), 1, json.size(), stdout);
    return 0;
  } catch (const std::exception& e) {
    std::fprintf(stderr, "error %s\n", e.what());
    return 1;
  }
}
