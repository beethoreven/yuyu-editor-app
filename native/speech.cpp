#include "speech.h"

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <stdexcept>
#include <vector>

#include "whisper.h"

namespace {

struct Hooks {
  const std::function<void(int)>& progress;
  const std::atomic<bool>& cancelled;
};

void quote(std::string& out, const std::string& text) {
  out += '"';
  for (unsigned char c : text) {
    if (c == '"' || c == '\\') {
      out += '\\';
      out += static_cast<char>(c);
    } else if (c < 0x20) {
      char code[8];
      std::snprintf(code, sizeof code, "\\u%04x", c);
      out += code;
    } else {
      out += static_cast<char>(c);
    }
  }
  out += '"';
}

/** 字尾是不是一個還沒寫完的 UTF-8 字。 */
bool unfinished(const std::string& text) {
  size_t back = 0;
  while (back < 4 && back < text.size() && (static_cast<unsigned char>(text[text.size() - 1 - back]) & 0xC0) == 0x80) back++;
  if (back == text.size()) return back > 0;
  unsigned char lead = text[text.size() - 1 - back];
  size_t need = lead >= 0xF0 ? 3 : lead >= 0xE0 ? 2 : lead >= 0xC0 ? 1 : 0;
  return back < need;
}

}  // namespace

std::vector<float> read_sound(const std::string& path) {
  std::ifstream file(path, std::ios::binary | std::ios::ate);
  if (!file) throw std::runtime_error("讀不到聲音檔");
  std::vector<float> samples;
  samples.reserve(static_cast<size_t>(file.tellg()) / 2);
  file.seekg(0);
  std::vector<int16_t> block(1 << 16);
  while (file.read(reinterpret_cast<char*>(block.data()), block.size() * 2) || file.gcount())
    for (std::streamsize i = 0; i < file.gcount() / 2; i++) samples.push_back(block[i] / 32768.0f);
  return samples;
}

/** 依模型大小挑對齊用的注意力頭；認不出來就不用。檔頭是 magic 加上 11 個整數，第 9 個是解碼器層數。 */
static whisper_alignment_heads_preset alignment_heads(const std::string& model) {
  int32_t header[12] = {};
  std::ifstream(model, std::ios::binary).read(reinterpret_cast<char*>(header), sizeof header);
  switch (header[9]) {
    case 6: return WHISPER_AHEADS_BASE;
    case 12: return WHISPER_AHEADS_SMALL;
    case 32: return WHISPER_AHEADS_LARGE_V2;
    default: return WHISPER_AHEADS_NONE;
  }
}

std::string transcribe(const std::string& model, const std::vector<float>& samples, const std::string& prompt, int threads,
                       const std::function<void(int)>& progress, const std::atomic<bool>& cancelled) {
  whisper_log_set([](ggml_log_level, const char*, void*) {}, nullptr);
  whisper_context_params settings = whisper_context_default_params();
  // 用注意力對齊每個字的時間，比模型輸出的時間準很多；要關掉 flash attention 才能用。
  settings.dtw_aheads_preset = alignment_heads(model);
  settings.dtw_token_timestamps = settings.dtw_aheads_preset != WHISPER_AHEADS_NONE;
  if (settings.dtw_token_timestamps) settings.flash_attn = false;
  // 預設的 128 MB 遇到字很多的段落會不夠。
  settings.dtw_mem_size = size_t{512} << 20;
  whisper_context* context = whisper_init_from_file_with_params(model.c_str(), settings);
  if (!context) throw std::runtime_error("無法載入語音模型");

  Hooks hooks{progress, cancelled};
  whisper_full_params params = whisper_full_default_params(WHISPER_SAMPLING_BEAM_SEARCH);
  params.beam_search.beam_size = 5;
  params.n_threads = threads;
  params.language = "zh";
  params.initial_prompt = prompt.c_str();
  params.token_timestamps = true;
  params.suppress_nst = true;
  // 不拿前一段的結果當提示，才不會整段重複同一句。
  params.no_context = true;
  params.print_progress = params.print_realtime = params.print_special = params.print_timestamps = false;
  params.progress_callback_user_data = params.abort_callback_user_data = &hooks;
  params.progress_callback = [](whisper_context*, whisper_state*, int percent, void* data) { static_cast<Hooks*>(data)->progress(percent); };
  params.abort_callback = [](void* data) { return static_cast<Hooks*>(data)->cancelled.load(); };

  int failed = whisper_full(context, params, samples.data(), static_cast<int>(samples.size()));
  if (failed || cancelled) {
    whisper_free(context);
    throw std::runtime_error(cancelled ? "已取消" : "語音辨識失敗");
  }

  struct Piece { std::string text; long long start, end; bool first; };
  std::vector<Piece> pieces;
  for (int s = 0; s < whisper_full_n_segments(context); s++) {
    std::string text;
    long long start = 0;
    bool first = true;
    for (int t = 0; t < whisper_full_n_tokens(context, s); t++) {
      whisper_token_data token = whisper_full_get_token_data(context, s, t);
      if (token.id >= whisper_token_eot(context)) continue;
      if (text.empty()) start = token.t_dtw >= 0 ? token.t_dtw : token.t0;
      text += whisper_full_get_token_text(context, s, t);
      // 一個中文字可能拆成好幾個 token，湊完整才輸出。
      if (unfinished(text)) continue;
      if (!pieces.empty()) start = std::max(start, pieces.back().start);
      pieces.push_back({text, start, std::max<long long>(start, token.t1), first});
      first = false;
      text.clear();
    }
  }
  whisper_free(context);

  std::string out = "[";
  for (size_t i = 0; i < pieces.size(); i++) {
    // 結束時間接到下一個字；中間隔很久就是停頓，一個字最長算一秒。
    long long end = std::min(i + 1 < pieces.size() ? pieces[i + 1].start : pieces[i].end, pieces[i].start + 100);
    if (i) out += ',';
    out += "{\"text\":";
    quote(out, pieces[i].text);
    out += ",\"start\":" + std::to_string(pieces[i].start * 10) + ",\"end\":" + std::to_string(end * 10) + (pieces[i].first ? ",\"first\":true}" : "}");
  }
  return out + "]";
}
