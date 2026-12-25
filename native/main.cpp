// 用法：yuyu-speech <模型> <16kHz 單聲道 s16le 檔> <執行緒數> <提示>
// 進度寫在 stderr（每行一個百分比），結果 JSON 寫在 stdout。
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <exception>
#include <fstream>
#include <vector>

#include "speech.h"

int main(int argc, char** argv) {
  if (argc != 5) return 64;
  std::ifstream file(argv[2], std::ios::binary);
  if (!file) return 66;
  std::vector<float> samples;
  std::vector<int16_t> block(1 << 16);
  while (file.read(reinterpret_cast<char*>(block.data()), block.size() * 2) || file.gcount())
    for (std::streamsize i = 0; i < file.gcount() / 2; i++) samples.push_back(block[i] / 32768.0f);
  std::atomic<bool> cancelled{false};
  try {
    auto progress = [](int percent) { std::fprintf(stderr, "%d\n", percent); std::fflush(stderr); };
    std::string json = transcribe(argv[1], samples, argv[4], std::atoi(argv[3]), progress, cancelled);
    std::fwrite(json.data(), 1, json.size(), stdout);
    return 0;
  } catch (const std::exception& e) {
    std::fprintf(stderr, "error %s\n", e.what());
    return 1;
  }
}
