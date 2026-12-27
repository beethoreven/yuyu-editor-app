package com.beethoreven.yuyueditor;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.WebView;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONException;
import org.json.JSONObject;

/** 金鑰用系統金鑰庫加密後存放，只在這裡解開，不會傳回網頁層。請求也在這裡組，網頁只給模型和要校對的內容。 */
@CapacitorPlugin(name = "Claude")
public class ClaudePlugin extends Plugin {

    private static final String ALIAS = "claude";
    // 取消掉的可能還在等連線，不能讓下一次排隊。
    private static final ExecutorService pool = Executors.newCachedThreadPool();

    private static class Request {

        final PluginCall call;
        volatile HttpURLConnection connection;
        private boolean done;

        Request(PluginCall call) {
            this.call = call;
        }

        /** 只能回覆一次。回傳是不是還沒回覆過。 */
        synchronized boolean finish() {
            boolean first = !done;
            done = true;
            return first;
        }

        synchronized boolean done() {
            return done;
        }
    }

    private final Map<String, Request> requests = new ConcurrentHashMap<>();
    private ClaudeRules rules;

    @Override
    public void load() {
        bridge.addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView view) {
                stopAll();
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        stopAll();
    }

    private void stopAll() {
        for (String id : requests.keySet()) stop(id);
    }

    private SharedPreferences store() {
        return getContext().getSharedPreferences("claude", Context.MODE_PRIVATE);
    }

    private static SecretKey secret() throws Exception {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        if (keys.getKey(ALIAS, null) instanceof SecretKey key) return key;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(
            new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build()
        );
        return generator.generateKey();
    }

    /** 真的解得開才算有填。換手機之後檔案可能還在，但是解不開。 */
    @PluginMethod
    public void hasKey(PluginCall call) {
        boolean usable;
        try {
            usable = !open().isEmpty();
        } catch (IOException e) {
            usable = false;
        }
        call.resolve(new JSObject().put("value", usable));
    }

    @PluginMethod
    public void setKey(PluginCall call) {
        String key = call.getString("key", "");
        SharedPreferences.Editor change = store().edit().clear();
        try {
            if (!key.isEmpty()) {
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, secret());
                byte[] sealed = cipher.doFinal(key.getBytes(StandardCharsets.UTF_8));
                change.putString("sealed", Base64.encodeToString(sealed, Base64.NO_WRAP)).putString("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP));
            }
            if (change.commit()) call.resolve();
            else call.reject("金鑰存不進手機，請檢查剩餘空間");
        } catch (Exception e) {
            call.reject("這支手機無法安全保存金鑰");
        }
    }

    private String open() throws IOException {
        String sealed = store().getString("sealed", null);
        if (sealed == null) throw new IOException("還沒填 Claude 金鑰");
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, secret(), new GCMParameterSpec(128, Base64.decode(store().getString("iv", ""), Base64.NO_WRAP)));
            return new String(cipher.doFinal(Base64.decode(sealed, Base64.NO_WRAP)), StandardCharsets.UTF_8);
        } catch (Exception e) {
            throw new IOException("金鑰讀不出來，請在設定重新填一次");
        }
    }

    @PluginMethod
    public void ask(PluginCall call) {
        String model = call.getString("model");
        byte[] body;
        String betas;
        try {
            if (rules == null) rules = ClaudeRules.parse(Host.asset(getContext(), "claude.json"));
            body = new JSONObject(rules.body(model, call.getString("content"))).toString().getBytes(StandardCharsets.UTF_8);
            betas = rules.betasFor(model);
        } catch (IOException | JSONException e) {
            call.reject(Reason.of(e));
            return;
        }
        String id = call.getString("request", "");
        Request request = new Request(call);
        requests.put(id, request);
        pool.execute(() -> {
            try {
                send(request, open(), body, betas);
            } catch (IOException e) {
                if (request.finish()) call.reject(e.getMessage());
            } finally {
                requests.remove(id, request);
            }
        });
    }

    private void send(Request request, String key, byte[] body, String betas) throws IOException {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL("https://api.anthropic.com/v1/messages").openConnection();
            request.connection = connection;
            connection.setRequestMethod("POST");
            connection.setConnectTimeout(20_000);
            connection.setReadTimeout(600_000);
            connection.setDoOutput(true);
            connection.setInstanceFollowRedirects(false);
            // 連線斷掉時系統不會自己重送，才不會同一批算兩次錢。
            connection.setFixedLengthStreamingMode(body.length);
            connection.setRequestProperty("content-type", "application/json");
            connection.setRequestProperty("x-api-key", key);
            connection.setRequestProperty("anthropic-version", "2023-06-01");
            if (!betas.isEmpty()) connection.setRequestProperty("anthropic-beta", betas);
            connection.connect();
            // 連線接通之前中斷沒有作用，所以送出前再看一次。
            if (request.done()) return;
            connection.getOutputStream().write(body);
            int status = connection.getResponseCode();
            String reply = "";
            try (InputStream in = status >= 400 ? connection.getErrorStream() : connection.getInputStream()) {
                if (in != null) reply = Host.text(in);
            }
            if (status >= 400) Host.log(getContext()).add("校對失敗：" + status);
            if (request.finish()) request.call.resolve(new JSObject().put("status", status).put("body", reply));
        } catch (Exception e) {
            if (request.done()) return;
            Host.log(getContext()).add("校對連線失敗：" + e.getClass().getSimpleName());
            throw new IOException("連不上 Claude，請檢查網路");
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    /** 真的中斷連線，不只是不等結果。 */
    private void stop(String id) {
        Request request = requests.remove(id);
        if (request == null) return;
        if (request.finish()) request.call.reject("已取消");
        HttpURLConnection connection = request.connection;
        if (connection != null) pool.execute(connection::disconnect);
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        stop(call.getString("request", ""));
        call.resolve();
    }
}
