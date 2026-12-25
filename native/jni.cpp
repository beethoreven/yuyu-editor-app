#include <jni.h>

#include <exception>

#include "speech.h"

static std::atomic<bool> cancelled{false};

static std::string text(JNIEnv* env, jbyteArray data) {
  std::string out(env->GetArrayLength(data), '\0');
  env->GetByteArrayRegion(data, 0, out.size(), reinterpret_cast<jbyte*>(out.data()));
  return out;
}

extern "C" JNIEXPORT void JNICALL Java_com_beethoreven_yuyueditor_SpeechPlugin_cancelNative(JNIEnv*, jclass) { cancelled = true; }

/** 字串都用 UTF-8 位元組傳，Java 的 modified UTF-8 遇到表情符號會壞掉。 */
extern "C" JNIEXPORT jbyteArray JNICALL Java_com_beethoreven_yuyueditor_SpeechPlugin_transcribeNative(
    JNIEnv* env, jobject self, jbyteArray model, jshortArray samples, jbyteArray prompt, jint threads) {
  cancelled = false;
  std::vector<jshort> raw(env->GetArrayLength(samples));
  env->GetShortArrayRegion(samples, 0, raw.size(), raw.data());
  std::vector<float> audio(raw.size());
  for (size_t i = 0; i < raw.size(); i++) audio[i] = raw[i] / 32768.0f;
  raw = {};
  jmethodID report = env->GetMethodID(env->GetObjectClass(self), "onNativeProgress", "(I)V");
  try {
    // whisper 從呼叫 whisper_full 的執行緒回報進度，可以直接用這個 env。
    std::string json = transcribe(text(env, model), audio, text(env, prompt), threads, [&](int p) { env->CallVoidMethod(self, report, p); }, cancelled);
    jbyteArray out = env->NewByteArray(json.size());
    env->SetByteArrayRegion(out, 0, json.size(), reinterpret_cast<const jbyte*>(json.data()));
    return out;
  } catch (const std::exception&) {
    env->ThrowNew(env->FindClass("java/io/IOException"), cancelled ? "cancelled" : "failed");
    return nullptr;
  }
}
