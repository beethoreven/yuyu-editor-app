package com.beethoreven.yuyueditor;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.net.Uri;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.system.Os;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/** 專案資料夾、選檔、讀取素材，以及把影片存進相簿。 */
@CapacitorPlugin(name = "Files")
public class FilesPlugin extends Plugin {

    private static final String BYTES_PATH = "/_bytes/";

    private static class Source {
        AssetFileDescriptor descriptor;
        FileChannel channel;
        long offset;
        long size;
    }

    private static class Export {
        Uri uri;
        File file;
        ParcelFileDescriptor descriptor;
        FileChannel channel;
    }

    private final Map<Integer, Source> sources = new ConcurrentHashMap<>();
    private final Map<Integer, Export> exports = new ConcurrentHashMap<>();
    private final AtomicInteger next = new AtomicInteger(1);

    private interface Job {
        void run() throws Exception;
    }

    private void attempt(PluginCall call, Job job) {
        try {
            job.run();
        } catch (FileNotFoundException | SecurityException e) {
            call.reject("找不到檔案");
        } catch (Exception e) {
            call.reject(e.getMessage() == null ? e.toString() : e.getMessage());
        }
    }

    @Override
    public void load() {
        // 影像資料走網頁請求送進去，不用轉成文字，大檔案才讀得快。
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if ("localhost".equals(url.getHost()) && url.getPath() != null && url.getPath().startsWith(BYTES_PATH)) return bytes(url);
                return super.shouldInterceptRequest(view, request);
            }
        });
    }

    private WebResourceResponse bytes(Uri url) {
        try {
            Source source = sources.get(Integer.parseInt(url.getLastPathSegment()));
            long start = Long.parseLong(url.getQueryParameter("s"));
            long end = Long.parseLong(url.getQueryParameter("e"));
            if (source == null || start < 0 || end < start || end > source.size || end - start > (64 << 20)) throw new IOException("範圍不對");
            ByteBuffer buffer = ByteBuffer.allocate((int) (end - start));
            while (buffer.hasRemaining()) {
                // 指定位置讀取，不會動到共用的檔案指標，可以同時處理好幾個請求。
                if (source.channel.read(buffer, source.offset + start + buffer.position()) < 0) throw new IOException("檔案比預期短");
            }
            return new WebResourceResponse("application/octet-stream", null, 200, "OK", Map.of("Cache-Control", "no-store"), new ByteArrayInputStream(buffer.array()));
        } catch (Exception e) {
            return new WebResourceResponse("text/plain", "utf-8", 500, "Failed", Map.of(), new ByteArrayInputStream(new byte[0]));
        }
    }

    // 專案資料夾

    private File root() {
        File dir = new File(getContext().getExternalFilesDir(null), "projects");
        dir.mkdirs();
        return dir;
    }

    private File inside(String id, String name) throws IOException {
        File base = new File(root(), id).getCanonicalFile();
        File file = name == null ? base : new File(base, name).getCanonicalFile();
        boolean safe = base.getParentFile() != null && base.getParentFile().equals(root().getCanonicalFile()) && file.getPath().startsWith(base.getPath());
        if (!safe) throw new IOException("位置不在專案資料夾裡");
        return file;
    }

    private String folderName(String name) {
        String clean = name.replaceAll("[/\\\\:*?\"<>|\\p{Cntrl}]", " ").replaceAll("^\\.+", "").trim();
        if (clean.isEmpty()) clean = "新影片";
        if (clean.length() > 60) clean = clean.substring(0, 60);
        String id = clean;
        for (int i = 2; new File(root(), id).exists(); i++) id = clean + " " + i;
        return id;
    }

    private static String text(File file) throws IOException {
        return file.isFile() ? new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8) : null;
    }

    private static void write(File file, byte[] data) throws IOException {
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(data);
            out.getFD().sync();
        }
    }

    @PluginMethod
    public void list(PluginCall call) {
        attempt(call, () -> {
            JSArray found = new JSArray();
            File[] folders = root().listFiles(File::isDirectory);
            for (File folder : folders == null ? new File[0] : folders) {
                String text = text(new File(folder, "project.json"));
                if (text == null) text = text(new File(folder, "project.previous.json"));
                if (text == null) continue;
                JSObject entry = new JSObject().put("id", folder.getName()).put("text", text);
                File cover = new File(folder, "cover.jpg");
                if (cover.isFile()) entry.put("cover", Base64.encodeToString(Files.readAllBytes(cover.toPath()), Base64.NO_WRAP));
                found.put(entry);
            }
            call.resolve(new JSObject().put("projects", found));
        });
    }

    @PluginMethod
    public void create(PluginCall call) {
        attempt(call, () -> {
            String id = folderName(call.getString("name", ""));
            if (!inside(id, null).mkdir()) throw new IOException("無法建立專案資料夾");
            call.resolve(new JSObject().put("id", id));
        });
    }

    @PluginMethod
    public void copy(PluginCall call) {
        attempt(call, () -> {
            String id = folderName(call.getString("name", ""));
            copyTree(inside(call.getString("id"), null), inside(id, null));
            call.resolve(new JSObject().put("id", id));
        });
    }

    private static void copyTree(File from, File to) throws IOException {
        if (from.isDirectory()) {
            if (!to.mkdirs()) throw new IOException("無法建立資料夾");
            File[] children = from.listFiles();
            for (File child : children == null ? new File[0] : children) copyTree(child, new File(to, child.getName()));
        } else {
            Files.copy(from.toPath(), to.toPath());
        }
    }

    @PluginMethod
    public void remove(PluginCall call) {
        attempt(call, () -> {
            delete(inside(call.getString("id"), null));
            call.resolve();
        });
    }

    private static void delete(File file) throws IOException {
        File[] children = file.listFiles();
        if (children != null) for (File child : children) delete(child);
        Files.deleteIfExists(file.toPath());
    }

    @PluginMethod
    public void read(PluginCall call) {
        attempt(call, () -> call.resolve(new JSObject().put("text", text(inside(call.getString("id"), call.getString("name"))))));
    }

    @PluginMethod
    public void write(PluginCall call) {
        attempt(call, () -> {
            String text = call.getString("text");
            byte[] data = text != null ? text.getBytes(StandardCharsets.UTF_8) : Base64.decode(call.getString("data"), Base64.DEFAULT);
            write(inside(call.getString("id"), call.getString("name")), data);
            call.resolve();
        });
    }

    @PluginMethod
    public void rename(PluginCall call) {
        attempt(call, () -> {
            String id = call.getString("id");
            Files.move(inside(id, call.getString("from")).toPath(), inside(id, call.getString("to")).toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            call.resolve();
        });
    }

    // 選檔與讀取

    @PluginMethod
    public void pick(PluginCall call) {
        String kind = call.getString("kind", "visual");
        String[] types = "audio".equals(kind) ? new String[] { "audio/*", "video/*" } : "image".equals(kind) ? new String[] { "image/*" } : "visual".equals(kind) ? new String[] { "video/*", "image/*" } : new String[] { "*/*" };
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(types.length == 1 ? types[0] : "*/*")
            .putExtra(Intent.EXTRA_MIME_TYPES, types)
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, call.getBoolean("multiple", false))
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(call, intent, "picked");
    }

    @ActivityCallback
    private void picked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        attempt(call, () -> {
            JSArray files = new JSArray();
            Intent data = result.getData();
            if (result.getResultCode() == Activity.RESULT_OK && data != null) {
                ClipData many = data.getClipData();
                if (many != null) for (int i = 0; i < many.getItemCount(); i++) files.put(keep(many.getItemAt(i).getUri()));
                else if (data.getData() != null) files.put(keep(data.getData()));
            }
            call.resolve(new JSObject().put("files", files));
        });
    }

    /** 保留長期讀取權限，App 重開後專案才打得開素材。 */
    private JSObject keep(Uri uri) {
        ContentResolver resolver = getContext().getContentResolver();
        try {
            resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (SecurityException ignored) {
            // 少數來源不提供長期權限，這次仍可使用。
        }
        String name = "檔案";
        try (Cursor cursor = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && cursor.getString(0) != null) name = cursor.getString(0);
        }
        String type = resolver.getType(uri);
        return new JSObject().put("name", name).put("location", uri.toString()).put("type", type);
    }

    @PluginMethod
    public void open(PluginCall call) {
        attempt(call, () -> {
            String location = call.getString("location", "");
            Source source = new Source();
            if (location.startsWith("project:")) {
                File file = inside(call.getString("id"), location.substring(8));
                source.channel = new FileInputStream(file).getChannel();
                source.size = source.channel.size();
            } else {
                Uri uri = Uri.parse(location);
                if (!ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) throw new IOException("不支援的位置");
                source.descriptor = getContext().getContentResolver().openAssetFileDescriptor(uri, "r");
                if (source.descriptor == null) throw new FileNotFoundException();
                source.channel = new FileInputStream(source.descriptor.getFileDescriptor()).getChannel();
                source.offset = source.descriptor.getStartOffset();
                long length = source.descriptor.getLength();
                source.size = length >= 0 ? length : Os.fstat(source.descriptor.getFileDescriptor()).st_size - source.offset;
            }
            int handle = next.getAndIncrement();
            sources.put(handle, source);
            call.resolve(new JSObject().put("handle", handle).put("size", source.size));
        });
    }

    @PluginMethod
    public void close(PluginCall call) {
        attempt(call, () -> {
            Source source = sources.remove(call.getInt("handle", 0));
            if (source != null) {
                source.channel.close();
                if (source.descriptor != null) source.descriptor.close();
            }
            call.resolve();
        });
    }

    // 輸出

    @PluginMethod
    public void beginExport(PluginCall call) {
        attempt(call, () -> {
            ContentValues values = new ContentValues();
            boolean video = "video".equals(call.getString("kind", "video"));
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, call.getString("name"));
            values.put(MediaStore.MediaColumns.MIME_TYPE, video ? "video/mp4" : "application/zip");
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, video ? Environment.DIRECTORY_MOVIES + "/yuyu-editor" : Environment.DIRECTORY_DOWNLOADS);
            // 寫完之前別的 App 看不到，相簿不會出現半支影片。
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            ContentResolver resolver = getContext().getContentResolver();
            Export export = new Export();
            export.uri = resolver.insert(
                video ? MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY) : MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY),
                values
            );
            if (export.uri == null) throw new IOException("無法建立檔案");
            export.descriptor = resolver.openFileDescriptor(export.uri, "rw");
            export.channel = new FileOutputStream(export.descriptor.getFileDescriptor()).getChannel();
            int handle = next.getAndIncrement();
            exports.put(handle, export);
            call.resolve(new JSObject().put("handle", handle));
        });
    }

    /** 匯入備份時把素材寫進專案資料夾，寫完才換成正式的檔名。 */
    @PluginMethod
    public void place(PluginCall call) {
        attempt(call, () -> {
            Export export = new Export();
            export.file = inside(call.getString("id"), call.getString("name"));
            export.channel = new FileOutputStream(export.file.getPath() + ".part").getChannel();
            int handle = next.getAndIncrement();
            exports.put(handle, export);
            call.resolve(new JSObject().put("handle", handle));
        });
    }

    @PluginMethod
    public void writeExport(PluginCall call) {
        attempt(call, () -> {
            Export export = exports.get(call.getInt("handle", 0));
            if (export == null) throw new IOException("輸出已經結束");
            ByteBuffer data = ByteBuffer.wrap(Base64.decode(call.getString("data"), Base64.DEFAULT));
            long at = call.getData().getLong("position");
            while (data.hasRemaining()) at += export.channel.write(data, at);
            call.resolve();
        });
    }

    @PluginMethod
    public void endExport(PluginCall call) {
        attempt(call, () -> {
            Export export = exports.remove(call.getInt("handle", 0));
            if (export == null) throw new IOException("輸出已經結束");
            ContentResolver resolver = getContext().getContentResolver();
            export.channel.close();
            if (export.file != null) {
                File part = new File(export.file.getPath() + ".part");
                if (call.getBoolean("keep", false)) Files.move(part.toPath(), export.file.toPath(), StandardCopyOption.REPLACE_EXISTING);
                else part.delete();
                call.resolve();
                return;
            }
            export.descriptor.close();
            if (call.getBoolean("keep", false)) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Video.Media.IS_PENDING, 0);
                resolver.update(export.uri, values, null, null);
            } else {
                resolver.delete(export.uri, null, null);
            }
            call.resolve();
        });
    }

    private int holds = 0;

    /** 費時的工作期間螢幕不要自己關掉，關掉系統就會暫停處理。 */
    @PluginMethod
    public void awake(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            holds = Math.max(0, holds + (call.getBoolean("on", false) ? 1 : -1));
            boolean on = holds > 0;
            if (on) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        });
        call.resolve();
    }

    @PluginMethod
    public void saveText(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("application/octet-stream")
            .putExtra(Intent.EXTRA_TITLE, call.getString("name"));
        startActivityForResult(call, intent, "textPlaced");
    }

    @ActivityCallback
    private void textPlaced(PluginCall call, ActivityResult result) {
        if (call == null) return;
        attempt(call, () -> {
            Uri uri = result.getData() == null ? null : result.getData().getData();
            boolean saved = result.getResultCode() == Activity.RESULT_OK && uri != null;
            if (saved) try (OutputStream out = getContext().getContentResolver().openOutputStream(uri, "wt")) {
                if (out == null) throw new IOException("無法寫入這個位置");
                out.write(call.getString("text", "").getBytes(StandardCharsets.UTF_8));
            }
            call.resolve(new JSObject().put("saved", saved));
        });
    }

    @Override
    protected void handleOnDestroy() {
        for (Export export : exports.values()) if (export.uri != null) getContext().getContentResolver().delete(export.uri, null, null);
    }
}
