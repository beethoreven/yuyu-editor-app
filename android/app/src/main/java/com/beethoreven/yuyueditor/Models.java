package com.beethoreven.yuyueditor;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.math.BigInteger;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/** 語音模型的檔案。下載時核對，每次啟動後第一次用之前再核對一次。不用 Android 的功能，可以單獨測試。 */
class Models {

    record Model(String id, String url, long bytes, String sha256, String prompt) {}

    /** 每讀一段就回報讀了多少；要停下來就丟出例外。 */
    interface Watcher {
        void at(long done) throws IOException;
    }

    static class Damaged extends IOException {
        Damaged(String message) {
            super(message);
        }
    }

    private final File home;
    private final File old;
    private final Map<String, Model> models = new LinkedHashMap<>();
    private final Set<String> checked = new HashSet<>();

    /** old 是以前放模型的地方，別的程式可能改得到，所以核對過才搬進 home。 */
    Models(File home, File old, Collection<Model> models) {
        this.home = home;
        this.old = old;
        for (Model model : models) this.models.put(model.id(), model);
    }

    Model get(String id) throws IOException {
        Model model = models.get(id);
        if (model == null) throw new IOException("沒有這個語音模型");
        return model;
    }

    private static File at(File folder, Model model) {
        return new File(folder, model.id() + ".bin");
    }

    List<String> installed() {
        List<String> found = new ArrayList<>();
        for (Model model : models.values()) if (at(home, model).length() == model.bytes() || at(old, model).length() == model.bytes()) found.add(model.id());
        return found;
    }

    /** 收下整個模型，大小和檢查碼都對才放到正式的位置。 */
    void receive(String id, InputStream in, Watcher watcher) throws IOException {
        Model model = get(id);
        if (!home.isDirectory() && !home.mkdirs() && !home.isDirectory()) throw new IOException("無法存放模型，請檢查手機的剩餘空間");
        File part = new File(home, UUID.randomUUID() + ".part");
        try {
            String hash;
            try (FileOutputStream out = new FileOutputStream(part)) {
                hash = digest(in, out, model.bytes(), watcher);
                out.getFD().sync();
            }
            if (part.length() < model.bytes()) throw new Damaged("下載的檔案不完整，請再試一次");
            // 大小夠了內容卻不對，是放模型的地方換過檔案，再下載幾次都一樣。
            if (part.length() > model.bytes() || !hash.equals(model.sha256())) throw new Damaged("下載的模型和這一版 App 需要的不同，請更新 App");
            synchronized (this) {
                Projects.settle(part, at(home, model));
                checked.add(id);
            }
        } finally {
            part.delete();
        }
    }

    /** 可以拿來用的檔案。內容不對的會刪掉，才能重新下載。 */
    synchronized File ready(String id, Watcher watcher) throws IOException {
        Model model = get(id);
        File file = at(home, model);
        File before = at(old, model);
        if (file.length() != model.bytes()) {
            if (before.length() != model.bytes()) throw new IOException("這個語音模型還沒下載");
            try (InputStream in = new FileInputStream(before)) {
                receive(id, in, watcher);
            } catch (Damaged e) {
                before.delete();
                throw new Damaged("語音模型的檔案壞掉了，已經移除，請重新下載");
            }
        } else if (!checked.contains(id)) {
            try (InputStream in = new FileInputStream(file)) {
                if (!digest(in, null, model.bytes(), watcher).equals(model.sha256())) {
                    file.delete();
                    throw new Damaged("語音模型的檔案壞掉了，已經移除，請重新下載");
                }
            }
            checked.add(id);
        }
        before.delete();
        return file;
    }

    /** 還放在以前位置的模型。 */
    List<String> waiting() {
        List<String> found = new ArrayList<>();
        for (Model model : models.values()) if (at(old, model).isFile()) found.add(model.id());
        return found;
    }

    synchronized void remove(String id) throws IOException {
        Model model = get(id);
        checked.remove(id);
        for (File folder : List.of(home, old)) {
            File file = at(folder, model);
            if (file.isFile() && !file.delete()) throw new IOException("模型刪不掉，請重開 App 再試一次");
        }
    }

    /** 下載到一半就關掉 App 會留下不完整的檔案。啟動時、還沒有任何下載之前呼叫。 */
    void clean() {
        for (File folder : List.of(home, old)) {
            File[] parts = folder.listFiles((dir, name) -> name.endsWith(".part"));
            if (parts != null) for (File part : parts) part.delete();
        }
    }

    private static String digest(InputStream in, OutputStream out, long limit, Watcher watcher) throws IOException {
        MessageDigest digest;
        try {
            digest = MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IOException(e);
        }
        byte[] block = new byte[1 << 16];
        long done = 0;
        for (int n; done <= limit && (n = in.read(block)) > 0; ) {
            digest.update(block, 0, n);
            if (out != null) out.write(block, 0, n);
            done += n;
            watcher.at(done);
        }
        return String.format(Locale.ROOT, "%064x", new BigInteger(1, digest.digest()));
    }
}
