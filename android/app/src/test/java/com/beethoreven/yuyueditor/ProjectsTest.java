package com.beethoreven.yuyueditor;

import static org.junit.Assert.*;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class ProjectsTest {

    @Rule
    public final TemporaryFolder temporary = new TemporaryFolder();

    private File root;
    private Projects projects;

    @Before
    public void start() {
        root = new File(temporary.getRoot(), "projects");
        projects = new Projects(root);
    }

    private File put(String path, String text) throws IOException {
        File file = new File(root, path);
        file.getParentFile().mkdirs();
        Files.write(file.toPath(), text.getBytes(StandardCharsets.UTF_8));
        return file;
    }

    private Set<String> names(File folder) {
        return Set.of(folder.list());
    }

    private Set<String> listed() throws IOException {
        return projects.list().stream().map(Projects.Entry::id).collect(Collectors.toSet());
    }

    @Test
    public void 只碰得到自己的資料夾() throws IOException {
        put("旅行/project.json", "{}");
        put("旅行 2/祕密.txt", "x");
        for (String name : new String[] { "../旅行 2/祕密.txt", "..", ".", "../../外面" }) assertThrows(name, IOException.class, () -> projects.file("旅行", name));
        for (String id : new String[] { "", ".", "..", "旅行/..", "旅行/裡面", null }) assertThrows(String.valueOf(id), IOException.class, () -> projects.file(id, "project.json"));
        assertEquals("{}", projects.read("旅行", "project.json"));
    }

    @Test
    public void 一個專案讀不出來不影響其他的() throws IOException {
        put("好的/project.json", "{\"a\":1}");
        put("好的/cover.jpg", "圖");
        put("壞的/project.json", "{}").setReadable(false);
        put("封面壞了/project.json", "{}");
        put("封面壞了/cover.jpg", "圖").setReadable(false);
        for (Projects.Entry entry : projects.list()) {
            assertEquals(entry.id(), "壞的".equals(entry.id()), entry.problem() != null);
            assertEquals(entry.id(), "壞的".equals(entry.id()), entry.text() == null);
            assertEquals(entry.id(), "好的".equals(entry.id()), entry.cover() != null);
        }
        assertEquals(3, projects.list().size());
    }

    @Test
    public void 完成之前不出現在清單裡() throws IOException {
        String staged = projects.stage();
        projects.write(staged, "project.json", "{}");
        assertEquals(Set.of(), listed());
        assertEquals("海邊", projects.finish(staged, "海邊"));
        assertEquals(Set.of("海邊"), listed());
        assertThrows(IOException.class, () -> projects.finish("海邊", "山上"));
    }

    @Test
    public void 名稱重複或不能用時換一個() throws IOException {
        put("海邊/project.json", "{}");
        assertEquals("海邊 2", projects.finish(projects.stage(), "海邊"));
        assertEquals("a b", projects.finish(projects.stage(), ".a/b. "));
        assertEquals("新影片", projects.finish(projects.stage(), "..."));
        // 表情符號占兩格，不能從中間切開。
        String tooLong = "字".repeat(59) + "😀";
        assertEquals("字".repeat(59), projects.finish(projects.stage(), tooLong));
    }

    @Test
    public void 中途離開留下的清得掉() throws IOException {
        projects.write(projects.stage(), "01 影片.mp4", "x");
        put("好的/project.json", "{}");
        List<File> left = projects.unfinished();
        String later = projects.stage();
        Projects.clean(left);
        assertEquals(Set.of("好的", later), names(root));
    }

    @Test
    public void 複製中斷就什麼都不留() throws IOException {
        put("海邊/project.json", "{}");
        put("海邊/a.mp4", "x");
        int[] asked = { 0 };
        assertThrows(IOException.class, () -> projects.copy("海邊", () -> asked[0]++ > 0));
        assertEquals(Set.of("海邊"), names(root));
        String staged = projects.copy("海邊", () -> false);
        assertEquals(Set.of("海邊"), listed());
        assertEquals(Set.of("project.json", "a.mp4"), names(new File(root, staged)));
        assertThrows(IOException.class, () -> projects.copy("沒有", () -> false));
        assertEquals(2, names(root).size());
    }

    @Test
    public void 刪除專案不會刪到連結指的地方() throws IOException {
        File outside = temporary.newFile("外面.txt");
        put("海邊/project.json", "{}");
        Files.createSymbolicLink(new File(root, "海邊/連結").toPath(), temporary.getRoot().toPath());
        projects.remove("海邊");
        projects.remove("海邊");
        assertEquals(Set.of(), names(root));
        assertTrue(outside.isFile());
    }

    @Test
    public void 寫入失敗不會動到原本的檔案() throws IOException {
        put("海邊/project.json", "舊的");
        projects.write("海邊", "project.json", "新的");
        assertEquals("新的", projects.read("海邊", "project.json"));
        // 正式的位置被占住，換不過去。
        put("海邊/cover/裡面", "x");
        assertThrows(IOException.class, () -> projects.write("海邊", "cover", "x"));
        assertEquals(Set.of("project.json", "cover"), names(new File(root, "海邊")));
        assertThrows(IOException.class, () -> projects.write("沒有", "project.json", "x"));
    }

    @Test
    public void 只刪指定的檔案() throws IOException {
        String half = ".01234567-89ab-cdef-0123-456789abcdef.part";
        String writing = ".ffffffff-89ab-cdef-0123-456789abcdef.part";
        String[] stay = {
            "20261225-生日.mp4", "01 20261225-生日.mp4", "旁白.m4a", "去背-0a1b2c3d.mp4", "0a1b2c3d-手寫.ttf", "影片.mp4.part", ".下載到一半.part", ".0123.part",
            "project.json", "project.previous.json", "project.json.tmp", "made.json", "cover.jpg", "資料夾/裡面.mp4", writing,
        };
        for (String name : stay) put("海邊/" + name, "x");
        for (String name : new String[] { "修復-0a1b2c3d.mp4", half }) put("海邊/" + name, "x");
        put("山上/旅行.mp4", "x");
        File outside = temporary.newFile("外面.txt");
        Files.createSymbolicLink(new File(root, "海邊/連結").toPath(), outside.toPath());

        Set<String> names = Set.of("修復-0a1b2c3d.mp4", "沒有這個.mp4", "project.json", "project.previous.json", "project.json.tmp", "made.json", "cover.jpg", "資料夾", "資料夾/裡面.mp4", "../山上/旅行.mp4", "..", "", "連結");
        projects.tidy("海邊", names, Set.of(projects.file("海邊", writing)));

        for (String name : stay) assertTrue(name, new File(root, "海邊/" + name).exists());
        assertFalse(new File(root, "海邊/修復-0a1b2c3d.mp4").exists());
        assertFalse(new File(root, "海邊/" + half).exists());
        assertTrue(new File(root, "山上/旅行.mp4").exists());
        assertTrue(Files.isSymbolicLink(new File(root, "海邊/連結").toPath()) && outside.exists());
    }

    @Test
    public void 刪不掉的時候說一聲() throws IOException {
        File folder = put("海邊/修復-0a1b2c3d.mp4", "x").getParentFile();
        folder.setWritable(false);
        try {
            assertThrows(IOException.class, () -> projects.tidy("海邊", Set.of("修復-0a1b2c3d.mp4"), Set.of()));
        } finally {
            folder.setWritable(true);
        }
        projects.tidy("海邊", Set.of("修復-0a1b2c3d.mp4"), Set.of());
        projects.tidy("海邊", Set.of("修復-0a1b2c3d.mp4"), Set.of());
        assertEquals(Set.of(), names(folder));
    }

    @Test
    public void 只有自己取的名稱才算還沒完成() throws IOException {
        put(".unfinished-別人的/project.json", "{}");
        put(".unfinished-0123/project.json", "{}");
        put("旅行/project.json", "{}");
        assertEquals(List.of(), projects.unfinished());
        assertEquals(Set.of(".unfinished-別人的", ".unfinished-0123", "旅行"), listed());
        assertThrows(IOException.class, () -> projects.finish(".unfinished-01234567-89ab-cdef-0123-456789abcdef/../旅行", "山上"));
        projects.stage();
        assertEquals(1, projects.unfinished().size());
    }

    @Test
    public void 只收回沒有任何專案提到的權限() throws IOException {
        put("一/project.json", "{\"location\": \"content://a/1\"}");
        put("二/project.previous.json", "{\"location\": \"content://a/2\"}");
        Projects.Check fine = (text) -> {};
        assertEquals(Set.of("content://a/3"), projects.unused(List.of("content://a/1", "content://a/2", "content://a/3"), fine));
        assertThrows(IOException.class, () -> projects.unused(List.of("content://a/3"), (text) -> { throw new IOException("壞掉"); }));
        put("三/project.json", "{}").setReadable(false);
        assertThrows(IOException.class, () -> projects.unused(List.of("content://a/3"), fine));
    }
}
