#include <jni.h>

#include <stdexcept>

#include "speech.h"

static std::string text(JNIEnv* env, jbyteArray data) {
  std::string out(env->GetArrayLength(data), '\0');
  env->GetByteArrayRegion(data, 0, out.size(), reinterpret_cast<jbyte*>(out.data()));
  return out;
}

using Flag = std::atomic<bool>;

/** 每一次辨識各有一個取消記號。由 Java 那邊建立和收掉，開始之前就取消也算數，也不會停到別次。 */
extern "C" JNIEXPORT jlong JNICALL Java_com_beethoreven_yuyueditor_SpeechPlugin_newFlag(JNIEnv*, jclass) { return reinterpret_cast<jlong>(new Flag(false)); }
extern "C" JNIEXPORT void JNICALL Java_com_beethoreven_yuyueditor_SpeechPlugin_raiseFlag(JNIEnv*, jclass, jlong flag) { *reinterpret_cast<Flag*>(flag) = true; }
extern "C" JNIEXPORT void JNICALL Java_com_beethoreven_yuyueditor_SpeechPlugin_freeFlag(JNIEnv*, jclass, jlong flag) { delete reinterpret_cast<Flag*>(flag); }

/** 字串都用 UTF-8 位元組傳，Java 的 modified UTF-8 遇到表情符號會壞掉。 */
extern "C" JNIEXPORT jbyteArray JNICALL Java_com_beethoreven_yuyueditor_SpeechPlugin_transcribeNative(
    JNIEnv* env, jobject self, jbyteArray model, jbyteArray sound, jbyteArray prompt, jint threads, jlong flag) {
  const Flag& cancelled = *reinterpret_cast<Flag*>(flag);
  jmethodID report = env->GetMethodID(env->GetObjectClass(self), "onNativeProgress", "(I)V");
  try {
    std::vector<float> samples = read_sound(text(env, sound));
    // 讀聲音和載入模型都要好幾秒，已經取消就不用再往下做。
    if (cancelled) throw std::runtime_error("cancelled");
    // whisper 從呼叫 whisper_full 的執行緒回報進度，可以直接用這個 env。
    std::string json = transcribe(text(env, model), samples, text(env, prompt), threads, [&](int p) { env->CallVoidMethod(self, report, p); }, cancelled);
    jbyteArray out = env->NewByteArray(json.size());
    env->SetByteArrayRegion(out, 0, json.size(), reinterpret_cast<const jbyte*>(json.data()));
    return out;
  } catch (const std::exception& e) {
    env->ThrowNew(env->FindClass("java/io/IOException"), e.what());
    return nullptr;
  }
}
