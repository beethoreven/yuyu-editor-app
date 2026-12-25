#pragma once
#include <atomic>
#include <functional>
#include <string>
#include <vector>

/** 讀 16kHz 單聲道的 s16le 檔；分塊讀，不會同時留兩份。打不開時丟出例外。 */
std::vector<float> read_sound(const std::string& path);

/** 辨識 16kHz 單聲道的聲音，回傳 JSON：[{"text","start","end"}]，時間是毫秒。失敗時丟出例外。 */
std::string transcribe(const std::string& model, const std::vector<float>& samples, const std::string& prompt, int threads,
                       const std::function<void(int)>& progress, const std::atomic<bool>& cancelled);
