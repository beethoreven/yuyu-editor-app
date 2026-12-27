package com.beethoreven.yuyueditor;

import static org.junit.Assert.*;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class ModelsTest {

    // 「abc」的 SHA-256。
    private static final String HASH = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    private static final Models.Watcher QUIET = (done) -> {};

    @Rule
    public final TemporaryFolder temporary = new TemporaryFolder();

    private File home;
    private File old;

    @Before
    public void start() throws IOException {
        home = new File(temporary.getRoot(), "home");
        old = temporary.newFolder("old");
    }

    private Models models() {
        return new Models(home, old, List.of(new Models.Model("base", "https://example.com/base", 3, HASH, "")));
    }

    private static ByteArrayInputStream of(String text) {
        return new ByteArrayInputStream(text.getBytes(StandardCharsets.UTF_8));
    }

    private void write(File folder, String text) throws IOException {
        folder.mkdirs();
        Files.write(new File(folder, "base.bin").toPath(), text.getBytes(StandardCharsets.UTF_8));
    }

    @Test
    public void 內容對了才收下() throws IOException {
        Models models = models();
        for (String bad : new String[] { "abx", "abcd" }) assertTrue(assertThrows(bad, Models.Damaged.class, () -> models.receive("base", of(bad), QUIET)).getMessage().contains("請更新 App"));
        assertTrue(assertThrows(Models.Damaged.class, () -> models.receive("base", of("ab"), QUIET)).getMessage().contains("再試一次"));
        assertThrows(IOException.class, () -> models.receive("base", of("abc"), (done) -> { throw new IOException("已取消"); }));
        assertEquals(List.of(), models.installed());
        assertEquals("不留下沒下載完的檔案", 0, home.list().length);
        models.receive("base", of("abc"), QUIET);
        assertEquals(List.of("base"), models.installed());
        assertThrows(IOException.class, () -> models.receive("../x", of("abc"), QUIET));
    }

    @Test
    public void 每次啟動後第一次用之前核對內容() throws IOException {
        write(home, "abx");
        Models models = models();
        assertThrows(Models.Damaged.class, () -> models.ready("base", QUIET));
        assertEquals("壞掉的刪掉才能重新下載", List.of(), models.installed());
        write(home, "abc");
        int[] read = { 0 };
        for (int i = 0; i < 2; i++) assertEquals(new File(home, "base.bin"), models.ready("base", (done) -> read[0]++));
        assertEquals("同一次啟動只核對一次", 1, read[0]);
    }

    @Test
    public void 以前位置的模型核對過才搬() throws IOException {
        write(old, "abc");
        assertEquals(List.of("base"), models().installed());
        assertThrows(IOException.class, () -> models().ready("base", (done) -> { throw new IOException("已取消"); }));
        assertEquals("中斷的話舊的還在", List.of("base"), models().waiting());
        models().ready("base", QUIET);
        assertTrue(new File(home, "base.bin").isFile());
        assertEquals(List.of(), models().waiting());
        new File(home, "base.bin").delete();
        write(old, "abx");
        assertThrows(Models.Damaged.class, () -> models().ready("base", QUIET));
        assertEquals(List.of(), models().installed());
    }

    @Test
    public void 刪除和清理() throws IOException {
        write(home, "abc");
        write(old, "abc");
        Files.write(new File(home, "x.part").toPath(), new byte[1]);
        Models models = models();
        models.clean();
        assertFalse(new File(home, "x.part").exists());
        models.remove("base");
        assertEquals(List.of(), models.installed());
        assertThrows(IOException.class, () -> models.ready("base", QUIET));
    }
}
