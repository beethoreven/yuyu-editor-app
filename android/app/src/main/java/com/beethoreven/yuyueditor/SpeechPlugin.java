package com.beethoreven.yuyueditor;

import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/** 語音模型的下載與辨識，全部在手機上進行。 */
@CapacitorPlugin(name = "Speech")
public class SpeechPlugin extends Plugin {

    static {
        System.loadLibrary("yuyu_speech");
    }

    private native byte[] transcribeNative(byte[] model, short[] samples, byte[] prompt, int threads) throws IOException;

    private static native void cancelNative();

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final Set<String> cancelled = ConcurrentHashMap.newKeySet();
    private ByteArrayOutputStream sound = new ByteArrayOutputStream();

    private File file(String id) throws IOException {
        if (id == null || !id.matches("[a-z0-9-]+")) throw new IOException("模型名稱不對");
        File dir = new File(getContext().getExternalFilesDir(null), "models");
        dir.mkdirs();
        return new File(dir, id + ".bin");
    }

    private void progress(String name, double ratio) {
        notifyListeners("progress", new JSObject().put("name", name).put("ratio", ratio));
    }

    @SuppressWarnings("unused") // 由原生程式呼叫
    private void onNativeProgress(int percent) {
        progress("speech", percent / 100.0);
    }

    @PluginMethod
    public void installed(PluginCall call) {
        try {
            JSArray ids = new JSArray();
            for (Object item : call.getArray("models").toList()) {
                JSONObject model = (JSONObject) item;
                if (file(model.getString("id")).length() == model.getLong("bytes")) ids.put(model.getString("id"));
            }
            call.resolve(new JSObject().put("ids", ids));
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }

    @PluginMethod
    public void download(PluginCall call) {
        JSObject model = call.getObject("model");
        String id = model.getString("id");
        cancelled.remove(id);
        network.execute(() -> {
            File part = null;
            try {
                File target = file(id);
                part = new File(target.getPath() + ".part");
                URL url = new URL(model.getString("url"));
                if (!"https".equals(url.getProtocol()) || !"huggingface.co".equals(url.getHost())) throw new IOException("不允許的下載位置");
                long bytes = model.getLong("bytes");
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                long done = 0;
                HttpURLConnection connection = (HttpURLConnection) url.openConnection();
                connection.setConnectTimeout(20_000);
                connection.setReadTimeout(60_000);
                try (InputStream in = connection.getInputStream(); FileOutputStream out = new FileOutputStream(part)) {
                    byte[] block = new byte[1 << 16];
                    long shown = 0;
                    for (int n; (n = in.read(block)) > 0 && done <= bytes; ) {
                        if (cancelled.contains(id)) throw new InterruptedException();
                        digest.update(block, 0, n);
                        out.write(block, 0, n);
                        done += n;
                        if (System.currentTimeMillis() - shown > 200) {
                            shown = System.currentTimeMillis();
                            progress("download:" + id, (double) done / bytes);
                        }
                    }
                } finally {
                    connection.disconnect();
                }
                StringBuilder hash = new StringBuilder();
                for (byte b : digest.digest()) hash.append(String.format("%02x", b));
                if (done != bytes || !hash.toString().equals(model.getString("sha256"))) {
                    part.delete();
                    call.reject("下載的檔案不完整，請再試一次");
                } else if (part.renameTo(target)) {
                    call.resolve();
                } else {
                    call.reject("無法存放模型，請檢查手機的剩餘空間");
                }
            } catch (InterruptedException e) {
                part.delete();
                call.reject("已取消");
            } catch (Exception e) {
                if (part != null) part.delete();
                call.reject("下載失敗，請檢查網路和剩餘空間");
            }
        });
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        cancelled.add(call.getString("id", ""));
        call.resolve();
    }

    @PluginMethod
    public void remove(PluginCall call) {
        try {
            file(call.getString("id")).delete();
            call.resolve();
        } catch (IOException e) {
            call.reject(e.getMessage());
        }
    }

    @PluginMethod
    public void begin(PluginCall call) {
        sound = new ByteArrayOutputStream();
        call.resolve();
    }

    @PluginMethod
    public void append(PluginCall call) {
        byte[] data = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
        sound.write(data, 0, data.length);
        call.resolve();
    }

    @PluginMethod
    public void run(PluginCall call) {
        byte[] raw = sound.toByteArray();
        sound = new ByteArrayOutputStream();
        worker.execute(() -> {
            try {
                short[] samples = new short[raw.length / 2];
                ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(samples);
                // 只用大核心，加上小核心反而會互相等待。
                int threads = Math.max(2, Math.min(4, Runtime.getRuntime().availableProcessors() / 2));
                byte[] json = transcribeNative(
                    file(call.getString("id")).getPath().getBytes(StandardCharsets.UTF_8), samples, call.getString("prompt", "").getBytes(StandardCharsets.UTF_8), threads
                );
                call.resolve(new JSObject().put("json", new String(json, StandardCharsets.UTF_8)));
            } catch (Exception e) {
                call.reject("cancelled".equals(e.getMessage()) ? "已取消" : "語音辨識失敗，可以換一個模型再試");
            }
        });
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        cancelNative();
        call.resolve();
    }
}
