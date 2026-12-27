package com.beethoreven.yuyueditor;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Intent;
import android.content.UriPermission;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.system.Os;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import androidx.activity.result.ActivityResult;
import androidx.appcompat.app.AlertDialog;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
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
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONException;
import org.json.JSONObject;

/** 專案資料夾、選檔、讀取素材，以及把影片存進相簿。 */
@CapacitorPlugin(name = "Files")
public class FilesPlugin extends Plugin {

    private static final String BYTES_PATH = "/_bytes/";
    private static final String RELEASES = "https://github.com/beethoreven/yuyu-editor-app/releases";

    // 所有外掛共用一條執行緒，會等很久的事另外跑，其他動作才不用排隊。畫面重建時接著用，不必收掉。
    private static final ExecutorService pool = Executors.newCachedThreadPool();
    /** 複製、刪除整個專案和清理，一次一件：先停下舊的複製，才清得乾淨。 */
    private static final ExecutorService heavy = Executors.newSingleThreadExecutor();
    /** 這次啟動之後使用者選過的檔案。有些來源不給長期權限，只有這次能用。 */
    private static final Set<String> chosen = ConcurrentHashMap.newKeySet();

    private record Source(AssetFileDescriptor descriptor, FileChannel channel, long offset, long size) {
        void close() throws IOException {
            channel.close();
            if (descriptor != null) descriptor.close();
        }
    }

    /** 正在寫的檔案。finish 失敗時可以再試，或用 abort 清掉。 */
    private abstract static class Export {

        FileChannel channel;

        /** 內容真的寫進手機才換檔名，不然突然沒電會留下空的檔案。 */
        void seal() throws IOException {
            if (!channel.isOpen()) return;
            channel.force(true);
            channel.close();
        }

        abstract JSObject finish() throws Exception;

        abstract void abort() throws Exception;
    }

    private static class Placed extends Export {

        final File target;
        final File part;

        Placed(File target) throws IOException {
            this.target = target;
            part = Projects.part(target);
            channel = new FileOutputStream(part).getChannel();
        }

        @Override
        JSObject finish() throws IOException {
            seal();
            Projects.settle(part, target);
            return new JSObject().put("name", target.getName());
        }

        @Override
        void abort() throws IOException {
            channel.close();
            part.delete();
        }
    }

    private static class Shared extends Export {

        final ContentResolver resolver;
        final String name;
        final Uri uri;
        final ParcelFileDescriptor descriptor;

        Shared(ContentResolver resolver, Uri collection, ContentValues values, String name) throws IOException {
            this.resolver = resolver;
            this.name = name;
            uri = resolver.insert(collection, values);
            if (uri == null) throw new IOException("無法建立檔案");
            try {
                descriptor = resolver.openFileDescriptor(uri, "rw");
                if (descriptor == null) throw new IOException("無法建立檔案");
                channel = new FileOutputStream(descriptor.getFileDescriptor()).getChannel();
            } catch (IOException | RuntimeException e) {
                resolver.delete(uri, null, null);
                throw e;
            }
        }

        @Override
        JSObject finish() throws Exception {
            seal();
            descriptor.close();
            String other = Publish.run(name, (as) -> {
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                if (as != null) values.put(MediaStore.MediaColumns.DISPLAY_NAME, as);
                return resolver.update(uri, values, null, null) > 0;
            }, (turn) -> Thread.sleep(200L * turn));
            // 已經有同名的檔案時，系統會自己加上編號。
            return new JSObject().put("name", nameOf(resolver, uri, other == null ? name : other)).put("moved", other != null);
        }

        @Override
        void abort() throws IOException {
            channel.close();
            descriptor.close();
            resolver.delete(uri, null, null);
        }
    }

    private final Map<Integer, Source> sources = new ConcurrentHashMap<>();
    private final Map<Integer, Export> exports = new ConcurrentHashMap<>();
    private final AtomicInteger next = new AtomicInteger(1);
    /** 網頁每載入一次加一，還在複製的就知道結果沒人要了。 */
    private final AtomicInteger page = new AtomicInteger();

    private interface Job {
        void run() throws Exception;
    }

    private void attempt(PluginCall call, Job job) {
        try {
            job.run();
        } catch (Exception e) {
            call.reject(Reason.of(e));
        }
    }

    private void later(ExecutorService where, PluginCall call, Job job) {
        where.execute(() -> attempt(call, job));
    }

    private void log(String text) {
        Host.log(getContext()).add(text);
    }

    @Override
    public void load() {
        // 影像資料走網頁請求送進去，不用轉成文字，大檔案才讀得快。
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (!Gate.allows(url.getScheme(), url.getHost(), url.getPort(), url.getPath())) return blocked();
                if (own(url) && url.getPath() != null && url.getPath().startsWith(BYTES_PATH)) return bytes(url);
                return super.shouldInterceptRequest(view, request);
            }
        });
        // 背景的網頁程式不經過上面那一關。App 沒有用到，全部擋掉。
        ServiceWorkerController.getInstance().setServiceWorkerClient(new ServiceWorkerClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
                return blocked();
            }
        });
        guardPages();
        bridge.addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView view) {
                reset();
            }
        });
        dropAbandoned();
        releaseUnused();
    }

    private static boolean own(Uri url) {
        return Gate.own(url.getScheme(), url.getHost(), url.getPort());
    }

    private static WebResourceResponse blocked() {
        return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", Map.of(), new ByteArrayInputStream(new byte[0]));
    }

    /** 每個頁面開始之前先執行：拿掉不受其他限制管的連線方式。 */
    private void guardPages() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return;
        try {
            WebViewCompat.addDocumentStartJavaScript(bridge.getWebView(), Host.asset(getContext(), "page_start.js"), Set.of("*"));
        } catch (IOException e) {
            log("沒有裝上頁面的限制：" + e.getMessage());
        }
    }

    /** 網頁只能留在 App 自己的頁面，不會跳到外面，也不會叫瀏覽器打開。 */
    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        return own(url) ? null : true;
    }

    private static <T> List<T> drain(Map<Integer, T> map) {
        List<T> out = new ArrayList<>();
        for (Integer key : map.keySet()) {
            T value = map.remove(key);
            if (value != null) out.add(value);
        }
        return out;
    }

    /** 網頁剛開始載入，或畫面要結束：之前的網頁開著、寫到一半的都不會再用到。 */
    private void reset() {
        page.incrementAndGet();
        holds = 0;
        getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        List<Source> opened = drain(sources);
        List<Export> writing = drain(exports);
        List<File> left = new ArrayList<>();
        try {
            left.addAll(projects().unfinished());
        } catch (IOException e) {
            log("沒有清理還沒完成的專案：" + e.getMessage());
        }
        heavy.execute(() -> {
            for (Source source : opened) quietly(source::close);
            for (Export export : writing) quietly(export::abort);
            Projects.clean(left);
        });
    }

    private void quietly(Job job) {
        try {
            job.run();
        } catch (Exception e) {
            log("沒有清理乾淨：" + e.getMessage());
        }
    }

    @Override
    protected void handleOnDestroy() {
        reset();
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

    private Projects projects() throws IOException {
        File home = getContext().getExternalFilesDir(null);
        if (home == null) throw new IOException("打不開存放影片的資料夾");
        return new Projects(new File(home, "projects"));
    }

    @PluginMethod
    public void list(PluginCall call) {
        later(pool, call, () -> {
            JSArray found = new JSArray();
            for (Projects.Entry entry : projects().list()) {
                found.put(
                    new JSObject()
                        .put("id", entry.id())
                        .put("text", entry.text())
                        .put("cover", entry.cover() == null ? null : Base64.encodeToString(entry.cover(), Base64.NO_WRAP))
                        .put("problem", entry.problem())
                );
            }
            call.resolve(new JSObject().put("projects", found));
        });
    }

    @PluginMethod
    public void stage(PluginCall call) {
        attempt(call, () -> call.resolve(new JSObject().put("id", projects().stage())));
    }

    @PluginMethod
    public void finish(PluginCall call) {
        attempt(call, () -> call.resolve(new JSObject().put("id", projects().finish(call.getString("id"), call.getString("name", "")))));
    }

    @PluginMethod
    public void copy(PluginCall call) {
        int mine = page.get();
        later(heavy, call, () -> call.resolve(new JSObject().put("id", projects().copy(call.getString("id"), () -> page.get() != mine))));
    }

    @PluginMethod
    public void remove(PluginCall call) {
        later(heavy, call, () -> {
            projects().remove(call.getString("id"));
            call.resolve();
        });
    }

    @PluginMethod
    public void tidy(PluginCall call) {
        attempt(call, () -> {
            Set<String> names = new HashSet<>();
            for (Object name : call.getArray("names").toList()) names.add((String) name);
            Set<File> writing = new HashSet<>();
            for (Export export : exports.values()) if (export instanceof Placed placed) writing.add(placed.part);
            projects().tidy(call.getString("id"), names, writing);
            call.resolve();
        });
    }

    @PluginMethod
    public void read(PluginCall call) {
        attempt(call, () -> call.resolve(new JSObject().put("text", projects().read(call.getString("id"), call.getString("name")))));
    }

    @PluginMethod
    public void write(PluginCall call) {
        attempt(call, () -> {
            projects().write(call.getString("id"), call.getString("name"), call.getString("text", ""));
            call.resolve();
        });
    }

    @PluginMethod
    public void rename(PluginCall call) {
        attempt(call, () -> {
            projects().rename(call.getString("id"), call.getString("from"), call.getString("to"));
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
        // 字幕、字型、濾鏡和備份檔讀完就不用了，不占長期權限的名額。
        boolean lasting = Set.of("visual", "image", "audio").contains(call.getString("kind", "visual"));
        List<Uri> uris = new ArrayList<>();
        Intent data = result.getData();
        if (result.getResultCode() == Activity.RESULT_OK && data != null) {
            ClipData many = data.getClipData();
            if (many != null) for (int i = 0; i < many.getItemCount(); i++) uris.add(many.getItemAt(i).getUri());
            else if (data.getData() != null) uris.add(data.getData());
        }
        // 先記下來，才不會剛選好就被當成沒人用的收回去。
        synchronized (chosen) {
            for (Uri uri : uris) chosen.add(uri.toString());
        }
        later(pool, call, () -> {
            JSArray files = new JSArray();
            for (Uri uri : uris) files.put(describe(uri, lasting));
            call.resolve(new JSObject().put("files", files));
        });
    }

    private JSObject describe(Uri uri, boolean lasting) {
        ContentResolver resolver = getContext().getContentResolver();
        // 保留長期讀取權限，App 重開後專案才打得開素材。
        if (lasting) try {
            resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (SecurityException ignored) {
            // 少數來源不提供長期權限，這次仍可使用。
        }
        String type = null;
        try {
            type = resolver.getType(uri);
        } catch (RuntimeException ignored) {
            // 不知道類型就照檔名判斷。
        }
        return new JSObject().put("name", nameOf(resolver, uri, "檔案")).put("location", uri.toString()).put("type", type);
    }

    private static String nameOf(ContentResolver resolver, Uri uri, String otherwise) {
        try (Cursor cursor = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && cursor.getString(0) != null) return cursor.getString(0);
        } catch (RuntimeException ignored) {
            // 來源不肯說檔名，不影響使用。
        }
        return otherwise;
    }

    /** 只開使用者選過的：這次選的，或系統還記著長期權限的。專案檔裡寫了別的位置也不開。 */
    private boolean picked(Uri uri) {
        if (chosen.contains(uri.toString())) return true;
        for (UriPermission held : getContext().getContentResolver().getPersistedUriPermissions()) if (held.isReadPermission() && held.getUri().equals(uri)) return true;
        return false;
    }

    /** 選過的檔案各占一個長期權限，系統有數量上限，滿了會丟掉最舊的。啟動時把沒有任何專案在用的還回去。 */
    private void releaseUnused() {
        ContentResolver resolver = getContext().getContentResolver();
        List<String> held = new ArrayList<>();
        for (UriPermission permission : resolver.getPersistedUriPermissions()) held.add(permission.getUri().toString());
        if (held.isEmpty()) return;
        heavy.execute(() -> {
            try {
                Set<String> unused = projects().unused(held, (text) -> {
                    try {
                        new JSONObject(text);
                    } catch (JSONException e) {
                        throw new IOException("有專案檔讀不出來");
                    }
                });
                synchronized (chosen) {
                    for (String location : unused) if (!chosen.contains(location)) resolver.releasePersistableUriPermission(Uri.parse(location), Intent.FLAG_GRANT_READ_URI_PERMISSION);
                }
            } catch (IOException | RuntimeException e) {
                log("沒有整理讀取權限：" + e.getMessage());
            }
        });
    }

    private Source source(String id, String location) throws Exception {
        if (location.startsWith("project:")) {
            FileChannel channel = new FileInputStream(projects().file(id, location.substring(8))).getChannel();
            return new Source(null, channel, 0, channel.size());
        }
        Uri uri = Uri.parse(location);
        if (!ContentResolver.SCHEME_CONTENT.equals(uri.getScheme()) || !picked(uri)) throw new FileNotFoundException();
        AssetFileDescriptor descriptor;
        try {
            descriptor = getContext().getContentResolver().openAssetFileDescriptor(uri, "r");
        } catch (RuntimeException e) {
            // 檔案已經刪除時，有些來源不是丟找不到檔案。
            throw new FileNotFoundException();
        }
        if (descriptor == null) throw new FileNotFoundException();
        long offset = descriptor.getStartOffset();
        long length = descriptor.getLength();
        long size = length >= 0 ? length : Os.fstat(descriptor.getFileDescriptor()).st_size - offset;
        return new Source(descriptor, new FileInputStream(descriptor.getFileDescriptor()).getChannel(), offset, size);
    }

    @PluginMethod
    public void open(PluginCall call) {
        int mine = page.get();
        // 雲端的檔案可能要先下載，會等很久。
        later(pool, call, () -> {
            Source source = source(call.getString("id", ""), call.getString("location", ""));
            int handle = next.getAndIncrement();
            sources.put(handle, source);
            if (page.get() != mine && sources.remove(handle) != null) source.close();
            call.resolve(new JSObject().put("handle", handle).put("size", source.size));
        });
    }

    @PluginMethod
    public void close(PluginCall call) {
        attempt(call, () -> {
            Source source = sources.remove(call.getInt("handle", 0));
            if (source != null) source.close();
            call.resolve();
        });
    }

    // 輸出

    private void begin(PluginCall call, Export export) {
        int handle = next.getAndIncrement();
        exports.put(handle, export);
        call.resolve(new JSObject().put("handle", handle));
    }

    @PluginMethod
    public void beginExport(PluginCall call) {
        attempt(call, () -> {
            boolean video = "video".equals(call.getString("kind", "video"));
            String name = Projects.plain(call.getString("name", "")).replaceAll("^[. ]+", "");
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            values.put(MediaStore.MediaColumns.MIME_TYPE, video ? "video/mp4" : "application/zip");
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, video ? Environment.DIRECTORY_MOVIES + "/yuyu-editor" : Environment.DIRECTORY_DOWNLOADS);
            // 寫完之前別的 App 看不到，相簿不會出現半支影片。
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            begin(call, new Shared(getContext().getContentResolver(), collection(video), values, name));
        });
    }

    private static Uri collection(boolean video) {
        return video ? MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY) : MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
    }

    /** 上次輸出到一半 App 就被關掉的話，會留下別人看不到、卻占著空間的檔案。 */
    private void dropAbandoned() {
        ContentResolver resolver = getContext().getContentResolver();
        // 只清這次啟動以前的，剛開始的輸出不能算進去。
        String where = MediaStore.MediaColumns.IS_PENDING + "=1 AND " + MediaStore.MediaColumns.OWNER_PACKAGE_NAME + "=? AND " + MediaStore.MediaColumns.DATE_ADDED + "<?";
        String[] values = { getContext().getPackageName(), String.valueOf(System.currentTimeMillis() / 1000) };
        heavy.execute(() -> {
            for (boolean video : new boolean[] { true, false }) quietly(() -> {
                Bundle query = new Bundle();
                query.putString(ContentResolver.QUERY_ARG_SQL_SELECTION, where);
                query.putStringArray(ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS, values);
                Uri from = collection(video);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) query.putInt(MediaStore.QUERY_ARG_MATCH_PENDING, MediaStore.MATCH_INCLUDE);
                else from = MediaStore.setIncludePending(from);
                List<Uri> found = new ArrayList<>();
                try (Cursor cursor = resolver.query(from, new String[] { MediaStore.MediaColumns._ID }, query, null)) {
                    while (cursor != null && cursor.moveToNext()) found.add(ContentUris.withAppendedId(collection(video), cursor.getLong(0)));
                }
                for (Uri uri : found) resolver.delete(uri, null, null);
            });
        });
    }

    /** 把檔案寫進專案資料夾，寫完才換成正式的檔名。 */
    @PluginMethod
    public void place(PluginCall call) {
        attempt(call, () -> begin(call, new Placed(projects().file(call.getString("id"), call.getString("name")))));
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
        later(pool, call, () -> {
            int handle = call.getInt("handle", 0);
            Export export = exports.get(handle);
            if (export == null) throw new IOException("輸出已經結束");
            JSObject done = new JSObject();
            if (call.getBoolean("keep", false)) done = export.finish();
            else export.abort();
            // 成功或清乾淨才算結束；換檔名失敗時還找得到它，才清得掉。
            exports.remove(handle);
            call.resolve(done);
        });
    }

    private int holds = 0;

    /** 費時的工作、播放和錄音期間螢幕不要自己關掉，關掉系統就會暫停處理。 */
    @PluginMethod
    public void awake(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            holds = Math.max(0, holds + (call.getBoolean("on", false) ? 1 : -1));
            if (holds > 0) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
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
        later(pool, call, () -> {
            Uri uri = result.getData() == null ? null : result.getData().getData();
            boolean saved = result.getResultCode() == Activity.RESULT_OK && uri != null;
            if (saved) try (OutputStream out = getContext().getContentResolver().openOutputStream(uri, "wt")) {
                if (out == null) throw new IOException("無法寫入這個位置");
                out.write(call.getString("text", "").getBytes(StandardCharsets.UTF_8));
            }
            call.resolve(new JSObject().put("saved", saved));
        });
    }

    // 其他

    /** 網址寫死在這裡，網頁不能要求打開別的地方。 */
    @PluginMethod
    public void openReleases(PluginCall call) {
        try {
            getActivity().startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(RELEASES)).addCategory(Intent.CATEGORY_BROWSABLE));
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("這支手機沒有可以打開網頁的 App");
        }
    }

    @PluginMethod
    public void log(PluginCall call) {
        log(call.getString("text", ""));
        call.resolve();
    }

    @PluginMethod
    public void openLog(PluginCall call) {
        String text = Host.log(getContext()).read(20_000);
        getActivity().runOnUiThread(() ->
            new AlertDialog.Builder(getActivity())
                .setTitle("錯誤紀錄")
                .setMessage(text.isEmpty() ? "還沒有任何紀錄" : text)
                .setPositiveButton("關閉", null)
                .setNeutralButton("複製", (dialog, which) -> getActivity().getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("錯誤紀錄", text)))
                .show()
        );
        call.resolve();
    }
}
