package com.beethoreven.yuyueditor;

import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Map;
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

    private native byte[] transcribeNative(byte[] model, byte[] sound, byte[] prompt, int threads) throws IOException;

    private static native void cancelNative();

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final ExecutorService network = Executors.newCachedThreadPool();
    /** 下載中的模型；取消時直接中斷連線。 */
    private final Map<String, HttpURLConnection> downloads = new ConcurrentHashMap<>();
    private final Set<String> cancelled = ConcurrentHashMap.newKeySet();
    private OutputStream sound;

    private File soundFile() {
        return new File(getContext().getCacheDir(), "speech.pcm");
    }

    private void closeSound() throws IOException {
        if (sound != null) sound.close();
        sound = null;
    }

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
                String id = model.getString("id");
                // 下載到一半就關掉 App 會留下不完整的檔案。
                if (!downloads.containsKey(id)) new File(file(id).getPath() + ".part").delete();
                if (file(id).length() == model.getLong("bytes")) ids.put(id);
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
        HttpURLConnection connection;
        try {
            URL url = new URL(model.getString("url"));
            if (!"https".equals(url.getProtocol()) || !"huggingface.co".equals(url.getHost())) throw new IOException("不允許的下載位置");
            connection = (HttpURLConnection) url.openConnection();
        } catch (IOException e) {
            call.reject(e.getMessage());
            return;
        }
        if (downloads.putIfAbsent(id, connection) != null) {
            call.reject("已經在下載了");
            return;
        }
        cancelled.remove(id);
        network.execute(() -> {
            File part = null;
            try {
                File target = file(id);
                part = new File(target.getPath() + ".part");
                long bytes = model.getLong("bytes");
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                long done = 0;
                connection.setConnectTimeout(20_000);
                connection.setReadTimeout(60_000);
                try (InputStream in = connection.getInputStream(); FileOutputStream out = new FileOutputStream(part)) {
                    byte[] block = new byte[1 << 16];
                    long shown = 0;
                    for (int n; (n = in.read(block)) > 0 && done <= bytes; ) {
                        if (cancelled.contains(id)) throw new IOException();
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
            } catch (Exception e) {
                if (part != null) part.delete();
                call.reject(cancelled.contains(id) ? "已取消" : "下載失敗，請檢查網路和剩餘空間");
            } finally {
                downloads.remove(id);
            }
        });
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        String id = call.getString("id", "");
        cancelled.add(id);
        HttpURLConnection connection = downloads.get(id);
        if (connection != null) network.execute(connection::disconnect);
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

    // 長影片的聲音有上百 MB，直接寫到暫存檔，不放在記憶體。
    @PluginMethod
    public void begin(PluginCall call) {
        try {
            closeSound();
            sound = new BufferedOutputStream(new FileOutputStream(soundFile()));
            call.resolve();
        } catch (IOException e) {
            call.reject("無法建立暫存檔，請檢查手機的剩餘空間");
        }
    }

    @PluginMethod
    public void append(PluginCall call) {
        try {
            sound.write(Base64.decode(call.getString("data", ""), Base64.DEFAULT));
            call.resolve();
        } catch (IOException e) {
            call.reject("無法寫入暫存檔，請檢查手機的剩餘空間");
        }
    }

    @PluginMethod
    public void discard(PluginCall call) {
        try {
            closeSound();
        } catch (IOException ignored) {
            // 反正要刪掉。
        }
        soundFile().delete();
        call.resolve();
    }

    @PluginMethod
    public void run(PluginCall call) {
        worker.execute(() -> {
            try {
                closeSound();
                // 只用大核心，加上小核心反而會互相等待。
                int threads = Math.max(2, Math.min(4, Runtime.getRuntime().availableProcessors() / 2));
                byte[] json = transcribeNative(utf8(file(call.getString("id")).getPath()), utf8(soundFile().getPath()), utf8(call.getString("prompt", "")), threads);
                call.resolve(new JSObject().put("json", new String(json, StandardCharsets.UTF_8)));
            } catch (Exception e) {
                call.reject("cancelled".equals(e.getMessage()) ? "已取消" : "語音辨識失敗，可以換一個模型再試");
            } finally {
                soundFile().delete();
            }
        });
    }

    private static byte[] utf8(String text) {
        return text.getBytes(StandardCharsets.UTF_8);
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        cancelNative();
        call.resolve();
    }
}
