package com.beethoreven.yuyueditor;

import android.util.Base64;
import android.webkit.WebView;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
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
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** 語音模型的下載與辨識，全部在手機上進行。介面只給模型的 id，網址和檢查碼照 App 裡的清單。 */
@CapacitorPlugin(name = "Speech")
public class SpeechPlugin extends Plugin {

    static {
        System.loadLibrary("yuyu_speech");
    }

    /** 取消的記號。每一次辨識各有一個，還沒開始就取消也算數。 */
    private static native long newFlag();

    private static native void raiseFlag(long flag);

    private static native void freeFlag(long flag);

    private native byte[] transcribeNative(byte[] model, byte[] sound, byte[] prompt, int threads, long flag) throws IOException;

    /** 一次只辨識一段聲音，後來的排隊。 */
    private static final ExecutorService worker = Executors.newSingleThreadExecutor();
    private static final ExecutorService network = Executors.newCachedThreadPool();

    /** 一次聽寫：自己的聲音暫存檔和取消記號，不會和別次混在一起。 */
    private static class Recording {

        final File file;
        final OutputStream out;
        private long flag = newFlag();
        private boolean cancelled;

        Recording(File file) throws IOException {
            this.file = file;
            out = new BufferedOutputStream(new FileOutputStream(file));
        }

        synchronized void cancel() {
            cancelled = true;
            if (flag != 0) raiseFlag(flag);
        }

        synchronized boolean cancelled() {
            return cancelled;
        }

        void check() throws IOException {
            if (cancelled()) throw new IOException("已取消");
        }

        synchronized void finish() {
            if (flag != 0) freeFlag(flag);
            flag = 0;
            try {
                out.close();
            } catch (IOException ignored) {
                // 反正要刪掉。
            }
            file.delete();
        }
    }

    private static class Download {

        final Models.Model model;
        /** 畫面重新載入過的話，同一次下載會有好幾個在等的。 */
        final List<PluginCall> calls = new ArrayList<>();
        volatile HttpURLConnection connection;
        volatile boolean cancelled;
        volatile double ratio;

        Download(Models.Model model) {
            this.model = model;
        }
    }

    private Models models;
    private final Map<String, Recording> recordings = new ConcurrentHashMap<>();
    /** 還在下載的模型。增減和 calls 都要先鎖住它。 */
    private final Map<String, Download> downloads = new HashMap<>();
    private String listening;

    @Override
    public void load() {
        List<Models.Model> known = new ArrayList<>();
        try {
            JSONArray list = new JSONArray(Host.asset(getContext(), "models.json"));
            for (int i = 0; i < list.length(); i++) {
                JSONObject m = list.getJSONObject(i);
                known.add(new Models.Model(m.getString("id"), m.getString("url"), m.getLong("bytes"), m.getString("sha256"), m.getString("prompt")));
            }
        } catch (IOException | JSONException e) {
            log("讀不到語音模型的清單：" + e.getMessage());
        }
        models = new Models(new File(getContext().getFilesDir(), "models"), new File(getContext().getExternalFilesDir(null), "models"), known);
        models.clean();
        // 上次聽寫到一半 App 就被關掉的話，聲音還留著。
        File[] left = getContext().getCacheDir().listFiles((dir, name) -> name.startsWith("speech") && name.endsWith(".pcm"));
        if (left != null) for (File file : left) file.delete();
        for (String id : models.waiting()) worker.execute(() -> {
            try {
                models.ready(id, (done) -> {});
            } catch (IOException e) {
                log("模型沒有搬到新的位置：" + e.getMessage());
            }
        });
        bridge.addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView view) {
                // 重新載入後沒有人在等聽寫的結果了；下載照樣繼續，新的畫面會接著等。
                stopListening();
            }
        });
    }

    private void stopListening() {
        for (String session : recordings.keySet()) drop(session);
    }

    /** 取消並收掉。收尾排在 worker 上，正在辨識的那一段停下來之後才輪到，不會把還在用的東西收走。 */
    private void drop(String session) {
        Recording recording = recordings.remove(session);
        if (recording == null) return;
        recording.cancel();
        worker.execute(recording::finish);
    }

    @Override
    protected void handleOnDestroy() {
        stopListening();
        synchronized (downloads) {
            for (String id : new ArrayList<>(downloads.keySet())) stop(id);
        }
    }

    private void log(String text) {
        Host.log(getContext()).add(text);
    }

    private void progress(String name, double ratio) {
        notifyListeners("progress", new JSObject().put("name", name).put("ratio", ratio));
    }

    @SuppressWarnings("unused") // 由原生程式呼叫
    private void onNativeProgress(int percent) {
        progress("speech:" + listening, percent / 100.0);
    }

    @PluginMethod
    public void installed(PluginCall call) {
        call.resolve(new JSObject().put("ids", new JSArray(models.installed())));
    }

    @PluginMethod
    public void downloading(PluginCall call) {
        JSObject ratios = new JSObject();
        synchronized (downloads) {
            for (Download download : downloads.values()) ratios.put(download.model.id(), download.ratio);
        }
        call.resolve(new JSObject().put("ratios", ratios));
    }

    @PluginMethod
    public void download(PluginCall call) {
        try {
            Models.Model model = models.get(call.getString("id"));
            synchronized (downloads) {
                Download now = downloads.get(model.id());
                if (now == null) {
                    // 重新載入的畫面來接的時候，可能剛好下載完。
                    if (models.installed().contains(model.id())) {
                        call.resolve();
                        return;
                    }
                    Download started = new Download(model);
                    now = started;
                    downloads.put(model.id(), started);
                    network.execute(() -> fetch(started));
                }
                now.calls.add(call);
            }
        } catch (IOException e) {
            call.reject(Reason.of(e));
        }
    }

    private void fetch(Download download) {
        Models.Model model = download.model;
        String problem = null;
        try {
            HttpURLConnection connection = (HttpURLConnection) new URL(model.url()).openConnection();
            download.connection = connection;
            connection.setConnectTimeout(20_000);
            connection.setReadTimeout(60_000);
            long[] shown = { 0 };
            try (InputStream in = connection.getInputStream()) {
                models.receive(model.id(), in, (done) -> {
                    if (download.cancelled) throw new IOException("已取消");
                    download.ratio = Math.min(1, (double) done / model.bytes());
                    if (System.currentTimeMillis() - shown[0] < 200) return;
                    shown[0] = System.currentTimeMillis();
                    progress("download:" + model.id(), download.ratio);
                });
            } finally {
                connection.disconnect();
            }
        } catch (Exception e) {
            String reason = Reason.of(e);
            problem = e instanceof Models.Damaged || reason.contains("空間") ? reason : "下載失敗，請檢查網路後再試";
            if (!download.cancelled) log("模型下載失敗：" + e);
        }
        List<PluginCall> waiting;
        synchronized (downloads) {
            downloads.remove(model.id(), download);
            waiting = new ArrayList<>(download.calls);
        }
        for (PluginCall call : waiting) {
            if (download.cancelled) call.reject("已取消");
            else if (problem != null) call.reject(problem);
            else call.resolve();
        }
    }

    /** 馬上從清單拿掉，取消後立刻再按下載才會重新開始。呼叫前要鎖住 downloads。 */
    private void stop(String id) {
        Download download = downloads.remove(id);
        if (download == null) return;
        download.cancelled = true;
        HttpURLConnection connection = download.connection;
        if (connection != null) network.execute(connection::disconnect);
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        synchronized (downloads) {
            stop(call.getString("id", ""));
        }
        call.resolve();
    }

    @PluginMethod
    public void remove(PluginCall call) {
        // 可能要等正在核對的那一個做完。
        network.execute(() -> {
            try {
                models.remove(call.getString("id"));
                call.resolve();
            } catch (IOException e) {
                call.reject(Reason.of(e));
            }
        });
    }

    // 長影片的聲音有上百 MB，直接寫到暫存檔，不放在記憶體。
    @PluginMethod
    public void begin(PluginCall call) {
        String session = UUID.randomUUID().toString();
        try {
            recordings.put(session, new Recording(new File(getContext().getCacheDir(), "speech-" + session + ".pcm")));
            call.resolve(new JSObject().put("session", session));
        } catch (IOException e) {
            call.reject("無法建立暫存檔，請檢查手機的剩餘空間");
        }
    }

    @PluginMethod
    public void append(PluginCall call) {
        Recording recording = recordings.get(call.getString("session", ""));
        try {
            if (recording == null) throw new IOException("聽寫已經結束");
            recording.check();
            recording.out.write(Base64.decode(call.getString("data", ""), Base64.DEFAULT));
            call.resolve();
        } catch (IOException e) {
            call.reject(Reason.of(e));
        }
    }

    /** 取出聲音的途中取消或出錯時，把暫存檔清掉。 */
    @PluginMethod
    public void discard(PluginCall call) {
        drop(call.getString("session", ""));
        call.resolve();
    }

    @PluginMethod
    public void run(PluginCall call) {
        String session = call.getString("session", "");
        Recording recording = recordings.get(session);
        if (recording == null) {
            call.reject("聽寫已經結束");
            return;
        }
        worker.execute(() -> {
            try {
                recording.out.close();
                String id = call.getString("id");
                File model = models.ready(id, (done) -> recording.check());
                recording.check();
                listening = session;
                call.resolve(new JSObject().put("json", transcribe(model, recording, models.get(id).prompt())));
            } catch (Exception e) {
                call.reject(recording.cancelled() ? "已取消" : Reason.of(e));
            } finally {
                recordings.remove(session);
                recording.finish();
            }
        });
    }

    private String transcribe(File model, Recording recording, String prompt) throws IOException {
        // 只用大核心，加上小核心反而會互相等待。
        int threads = Math.max(2, Math.min(4, Runtime.getRuntime().availableProcessors() / 2));
        try {
            return new String(transcribeNative(utf8(model.getPath()), utf8(recording.file.getPath()), utf8(prompt), threads, recording.flag), StandardCharsets.UTF_8);
        } catch (IOException e) {
            if (!recording.cancelled()) log("語音辨識失敗：" + e.getMessage());
            throw new IOException("語音辨識失敗，可以換一個模型再試");
        }
    }

    private static byte[] utf8(String text) {
        return text.getBytes(StandardCharsets.UTF_8);
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        Recording recording = recordings.get(call.getString("session", ""));
        if (recording != null) recording.cancel();
        call.resolve();
    }
}
