#pragma once
#include <atomic>
#include <functional>
#include <string>
#include <vector>

/** 辨識 16kHz 單聲道的聲音，回傳 JSON：[{"text","start","end"}]，時間是毫秒。失敗時丟出例外。 */
std::string transcribe(const std::string& model, const std::vector<float>& samples, const std::string& prompt, int threads,
                       const std::function<void(int)>& progress, const std::atomic<bool>& cancelled);
