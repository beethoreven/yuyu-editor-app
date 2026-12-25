package com.beethoreven.yuyueditor;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** 金鑰用系統金鑰庫加密後存放，只在這裡解開，不會傳回網頁層。 */
@CapacitorPlugin(name = "Claude")
public class ClaudePlugin extends Plugin {

    private static final String ALIAS = "claude";
    private final ExecutorService worker = Executors.newSingleThreadExecutor();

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

    @PluginMethod
    public void hasKey(PluginCall call) {
        call.resolve(new JSObject().put("value", store().contains("sealed")));
    }

    @PluginMethod
    public void setKey(PluginCall call) {
        String key = call.getString("key", "");
        if (key.isEmpty()) {
            store().edit().clear().apply();
            call.resolve();
            return;
        }
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, secret());
            byte[] sealed = cipher.doFinal(key.getBytes(StandardCharsets.UTF_8));
            store().edit()
                .putString("sealed", Base64.encodeToString(sealed, Base64.NO_WRAP))
                .putString("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
                .apply();
            call.resolve();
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

    // InputStream.transferTo 要 Android 13 才有。
    private static void copy(InputStream in, ByteArrayOutputStream out) throws IOException {
        byte[] block = new byte[1 << 14];
        for (int n; (n = in.read(block)) > 0; ) out.write(block, 0, n);
    }

    @PluginMethod
    public void ask(PluginCall call) {
        worker.execute(() -> {
            String key;
            try {
                key = open();
            } catch (IOException e) {
                call.reject(e.getMessage());
                return;
            }
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL("https://api.anthropic.com/v1/messages").openConnection();
                connection.setRequestMethod("POST");
                connection.setConnectTimeout(20_000);
                connection.setReadTimeout(600_000);
                connection.setDoOutput(true);
                connection.setInstanceFollowRedirects(false);
                connection.setRequestProperty("content-type", "application/json");
                connection.setRequestProperty("x-api-key", key);
                connection.setRequestProperty("anthropic-version", "2023-06-01");
                String betas = call.getString("betas", "");
                if (!betas.isEmpty()) connection.setRequestProperty("anthropic-beta", betas);
                connection.getOutputStream().write(call.getString("body", "").getBytes(StandardCharsets.UTF_8));
                int status = connection.getResponseCode();
                ByteArrayOutputStream body = new ByteArrayOutputStream();
                try (InputStream in = status >= 400 ? connection.getErrorStream() : connection.getInputStream()) {
                    if (in != null) copy(in, body);
                }
                call.resolve(new JSObject().put("status", status).put("body", body.toString(StandardCharsets.UTF_8.name())));
            } catch (Exception e) {
                call.reject("連不上 Claude，請檢查網路");
            } finally {
                if (connection != null) connection.disconnect();
            }
        });
    }
}
