package com.beethoreven.yuyueditor;

import static org.junit.Assert.*;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class SmallPartsTest {

    @Rule
    public final TemporaryFolder temporary = new TemporaryFolder();

    @Test
    public void 換檔名失敗先重試再換名稱() throws Exception {
        List<String> tried = new ArrayList<>();
        assertNull(Publish.run("海邊.mp4", (name) -> tried.add(String.valueOf(name)) && tried.size() == 2, (turn) -> {}));
        tried.clear();
        String other = Publish.run("海邊.mp4", (name) -> {
            tried.add(String.valueOf(name));
            if (name == null) throw new IllegalStateException("占用");
            return "海邊 3.mp4".equals(name);
        }, (turn) -> {});
        assertEquals("海邊 3.mp4", other);
        assertEquals(List.of("null", "null", "null", "海邊 2.mp4", "海邊 3.mp4"), tried);
        assertThrows(IOException.class, () -> Publish.run("海邊", (name) -> false, (turn) -> {}));
    }

    @Test
    public void 校對的請求只收清單上的模型和有限的內容() throws IOException {
        ClaudeRules rules = new ClaudeRules(Set.of("big", "small"), Set.of("small"), 10, Map.of("max_tokens", 16000, "system", "規則"), "default", "beta-1");
        List<?> messages = List.of(Map.of("role", "user", "content", "字幕"));
        assertEquals(Map.of("model", "big", "max_tokens", 16000, "system", "規則", "fallbacks", "default", "messages", messages), rules.body("big", "字幕"));
        assertEquals("beta-1", rules.betasFor("big"));
        assertEquals(Map.of("model", "small", "max_tokens", 16000, "system", "規則", "messages", messages), rules.body("small", "字幕"));
        assertEquals("", rules.betasFor("small"));
        assertThrows(IOException.class, () -> rules.body("別的", "字幕"));
        assertThrows(IOException.class, () -> rules.body(null, "字幕"));
        assertThrows(IOException.class, () -> rules.body("big", "字".repeat(11)));
        assertThrows(IOException.class, () -> rules.body("big", ""));
    }

    @Test
    public void 錯誤換成看得懂的話() {
        assertEquals("找不到檔案", Reason.of(new FileNotFoundException("/data/x: open failed: ENOENT")));
        assertTrue(Reason.of(new FileNotFoundException("open failed: ENOSPC (No space left on device)")).contains("空間不夠"));
        assertTrue(Reason.of(new IOException("寫入", new IOException("write failed: ENOSPC"))).contains("空間不夠"));
        assertEquals("模型名稱不對", Reason.of(new IOException("模型名稱不對")));
    }

    @Test
    public void 只放行自己的頁面() {
        assertTrue(Gate.allows("https", "localhost", -1, "/assets/index.js"));
        assertTrue(Gate.allows("https", "localhost", -1, "/_bytes/3"));
        assertTrue(Gate.allows("data", null, -1, null) && Gate.allows("blob", null, -1, null) && Gate.allows("about", null, -1, null));
        for (String path : new String[] { "/_capacitor_file_/data/x", "/_capacitor_content_/a/1", "/_capacitor_http_interceptor_", "/_CAPACITOR_file_/x" }) assertFalse(path, Gate.allows("https", "localhost", -1, path));
        assertFalse(Gate.allows("https", "example.com", -1, "/"));
        assertFalse(Gate.allows("https", "localhost.example.com", -1, "/_bytes/3"));
        assertFalse(Gate.allows("https", "localhost", 8443, "/"));
        assertFalse(Gate.allows("http", "localhost", -1, "/"));
        assertFalse(Gate.allows("content", "media", -1, "/1") || Gate.allows("file", "", -1, "/x") || Gate.allows(null, null, -1, null));
    }

    @Test
    public void 錯誤紀錄不留金鑰也看不出是誰() {
        // 剛好切在金鑰中間時，先截短就認不出來了。
        String cut = ErrorLog.clean("x".repeat(1990) + " sk-ant-api03-abcdefgh_123");
        assertFalse(cut, cut.contains("sk-") || cut.contains("abcdefgh"));
        assertEquals("第一行 ｜ 第二行 ｜ 第三行 ｜ 完", ErrorLog.clean("第一行\n第二行\r第三行\r\n\n  完"));
        assertEquals("content://com.google.android.gm.sapi/… 打不開", ErrorLog.clean("content://com.google.android.gm.sapi/someone@example.com/message/1 打不開"));
        assertEquals("登入 （帳號） 失敗", ErrorLog.clean("登入 some.one@example.com 失敗"));
        assertEquals("~/Android/data/app/files/projects/…/a.mp4: open failed", ErrorLog.clean("/storage/emulated/0/Android/data/app/files/projects/小明 三歲/a.mp4: open failed"));
        assertEquals("~/app/files/models/base.bin", ErrorLog.clean("/data/user/0/app/files/models/base.bin"));
        assertEquals("/projects/.unfinished-1/x", ErrorLog.clean("/projects/.unfinished-1/x"));
    }

    @Test(timeout = 5000)
    public void 很長的錯誤訊息不會卡住() {
        for (String part : new String[] { "x", " ", "\n", "a.", "sk-", "a@" }) assertTrue(ErrorLog.clean(part.repeat(1_000_000)).length() <= 2000);
    }

    @Test
    public void 錯誤紀錄不會一直變大() {
        File file = new File(temporary.getRoot(), "log.txt");
        ErrorLog log = new ErrorLog(file);
        for (int i = 0; i < 300; i++) log.add(i + " " + "x".repeat(3000));
        assertTrue(file.length() < ErrorLog.LIMIT + 3000);
        assertTrue(log.read(5000).contains(" 299 xxx"));
        assertFalse(log.read(ErrorLog.LIMIT).contains(" 0 xxx"));
    }
}
