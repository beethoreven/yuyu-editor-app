package com.beethoreven.yuyueditor;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import java.util.regex.Pattern;

/** 專案資料夾：一個專案一個資料夾，裡面都是一般檔案。不用 Android 的功能，可以單獨測試。 */
class Projects {

    private static final String UUID_FORM = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
    /** 正在匯入、複製或刪除的資料夾，不會出現在清單裡，中途離開留下的下次清掉。只認自己取的名稱。 */
    private static final String UNFINISHED = ".unfinished-";
    private static final Pattern STAGED = Pattern.compile("\\.unfinished-" + UUID_FORM);
    private static final Pattern PART = Pattern.compile("\\." + UUID_FORM + "\\.part");
    private static final List<String> SAVED = List.of("project.json", "project.previous.json");
    /** 專案自己的檔案，不管誰說要刪都不刪。 */
    private static final Set<String> ESSENTIAL = Set.of("project.json", "project.previous.json", "project.json.tmp", "made.json", "cover.jpg");

    /** problem 有值代表這個專案讀不出來，text 就沒有。 */
    record Entry(String id, String text, byte[] cover, String problem) {}

    interface Check {
        void accept(String text) throws IOException;
    }

    private final File root;

    Projects(File root) {
        this.root = root;
    }

    private File root() throws IOException {
        if (!root.isDirectory() && !root.mkdirs() && !root.isDirectory()) throw new IOException("打不開存放影片的資料夾");
        return root;
    }

    private File[] folders() throws IOException {
        File[] found = root().listFiles(File::isDirectory);
        if (found == null) throw new IOException("打不開存放影片的資料夾");
        return found;
    }

    private static boolean staged(String id) {
        return id != null && STAGED.matcher(id).matches();
    }

    File folder(String id) throws IOException {
        File home = root().getCanonicalFile();
        File folder = id == null ? home : new File(home, id).getCanonicalFile();
        if (!home.equals(folder.getParentFile())) throw new IOException("位置不在專案資料夾裡");
        return folder;
    }

    File file(String id, String name) throws IOException {
        File folder = folder(id);
        File file = name == null ? folder : new File(folder, name).getCanonicalFile();
        // 少了分隔符號的話，「旅行」會碰得到「旅行 2」。
        if (!file.getPath().startsWith(folder.getPath() + File.separator)) throw new IOException("位置不在專案資料夾裡");
        return file;
    }

    /** 檔名不能用的字換成空白。 */
    static String plain(String name) {
        return name.replaceAll("[/\\\\:*?\"<>|\\p{Cntrl}]", " ");
    }

    private String free(String name) throws IOException {
        String clean = plain(name).replaceAll("^[. ]+", "");
        if (clean.length() > 60) clean = clean.substring(0, Character.isHighSurrogate(clean.charAt(59)) ? 59 : 60);
        clean = clean.replaceAll("[. ]+$", "");
        if (clean.isEmpty()) clean = "新影片";
        String id = clean;
        for (int i = 2; new File(root(), id).exists(); i++) id = clean + " " + i;
        return id;
    }

    private static String text(File file) throws IOException {
        return file.isFile() ? new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8) : null;
    }

    String read(String id, String name) throws IOException {
        return text(file(id, name));
    }

    /** 寫到一半的檔案。每次的名稱都不一樣，同時寫兩份也不會混在一起。 */
    static File part(File target) {
        return new File(target.getParentFile(), "." + UUID.randomUUID() + ".part");
    }

    static void settle(File part, File target) throws IOException {
        Files.move(part.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
    }

    void write(String id, String name, String text) throws IOException {
        File target = file(id, name);
        File part = part(target);
        try {
            try (FileOutputStream out = new FileOutputStream(part)) {
                out.write(text.getBytes(StandardCharsets.UTF_8));
                out.getFD().sync();
            }
            settle(part, target);
        } finally {
            part.delete();
        }
    }

    void rename(String id, String from, String to) throws IOException {
        settle(file(id, from), file(id, to));
    }

    /** 一個資料夾讀不出來只影響它自己。 */
    List<Entry> list() throws IOException {
        List<Entry> found = new ArrayList<>();
        for (File folder : folders()) {
            if (staged(folder.getName())) continue;
            byte[] cover = null;
            try {
                File image = new File(folder, "cover.jpg");
                if (image.isFile()) cover = Files.readAllBytes(image.toPath());
            } catch (IOException ignored) {
                // 沒有封面也打得開。
            }
            try {
                String text = null;
                for (String name : SAVED) if (text == null) text = text(new File(folder, name));
                if (text != null) found.add(new Entry(folder.getName(), text, cover, null));
            } catch (IOException e) {
                found.add(new Entry(folder.getName(), null, cover, "讀不到這支影片的專案檔"));
            }
        }
        return found;
    }

    String stage() throws IOException {
        String id = UNFINISHED + UUID.randomUUID();
        if (!folder(id).mkdir()) throw new IOException("無法建立專案資料夾");
        return id;
    }

    synchronized String finish(String staged, String name) throws IOException {
        if (!staged(staged)) throw new IOException("這個專案已經建立好了");
        String id = free(name);
        Files.move(folder(staged).toPath(), folder(id).toPath(), StandardCopyOption.ATOMIC_MOVE);
        return id;
    }

    /** 複製成還沒完成的資料夾；中途失敗或 stopped 就不留下任何東西。 */
    String copy(String id, BooleanSupplier stopped) throws IOException {
        File from = folder(id);
        if (!from.isDirectory()) throw new IOException("找不到這支影片");
        String staged = stage();
        try {
            copyInto(from, folder(staged), stopped);
            return staged;
        } catch (IOException | RuntimeException e) {
            delete(folder(staged));
            throw e;
        }
    }

    private static void copyInto(File from, File to, BooleanSupplier stopped) throws IOException {
        File[] children = from.listFiles();
        if (children == null) throw new IOException("讀不到這支影片的檔案");
        for (File child : children) {
            if (stopped.getAsBoolean()) throw new IOException("已取消");
            File target = new File(to, child.getName());
            if (child.isDirectory()) {
                Files.createDirectory(target.toPath());
                copyInto(child, target, stopped);
            } else if (!PART.matcher(child.getName()).matches()) {
                Files.copy(child.toPath(), target.toPath());
            }
        }
    }

    /** 先改成還沒完成的名稱再刪，刪到一半被中斷也不會在清單裡留下缺檔案的專案。 */
    void remove(String id) throws IOException {
        File folder = folder(id);
        if (!folder.isDirectory()) return;
        if (!staged(id)) {
            File going = folder(UNFINISHED + UUID.randomUUID());
            Files.move(folder.toPath(), going.toPath(), StandardCopyOption.ATOMIC_MOVE);
            folder = going;
        }
        delete(folder);
    }

    private static void delete(File file) throws IOException {
        // 連結只刪連結本身，不能刪到它指的地方。
        File[] children = Files.isSymbolicLink(file.toPath()) ? null : file.listFiles();
        if (children != null) for (File child : children) delete(child);
        Files.deleteIfExists(file.toPath());
    }

    List<File> unfinished() throws IOException {
        List<File> found = new ArrayList<>();
        for (File folder : folders()) if (staged(folder.getName())) found.add(folder);
        return found;
    }

    static void clean(List<File> folders) {
        for (File folder : folders) {
            try {
                delete(folder);
            } catch (IOException ignored) {
                // 下次再清。
            }
        }
    }

    /**
     * 刪掉專案資料夾裡的這幾個檔案，還有以前寫到一半留下的。writing 是現在還在寫的。
     * 照資料夾裡真正的檔名比對，不拿給的名稱去組路徑：帶路徑的、大小寫不同的都對不上，碰不到別的地方。
     */
    void tidy(String id, Set<String> names, Set<File> writing) throws IOException {
        File[] files = folder(id).listFiles();
        if (files == null) return;
        boolean stuck = false;
        for (File file : files) {
            String name = file.getName();
            boolean wanted = PART.matcher(name).matches() ? !writing.contains(file) : names.contains(name);
            if (!wanted || ESSENTIAL.contains(name.toLowerCase(Locale.ROOT)) || !Files.isRegularFile(file.toPath(), LinkOption.NOFOLLOW_LINKS)) continue;
            if (!file.delete()) stuck = true;
        }
        // 說一聲，介面才會留著登記，下次再清。
        if (stuck) throw new IOException("有用不到的檔案刪不掉");
    }

    /** 沒有任何專案提到的位置。只要有一份專案檔讀不出來就丟出例外，寧可不清。 */
    Set<String> unused(Collection<String> locations, Check check) throws IOException {
        Set<String> left = new HashSet<>(locations);
        for (File folder : folders()) {
            for (String name : List.of("project.json", "project.previous.json", "project.json.tmp")) {
                String text = text(new File(folder, name));
                if (text == null) continue;
                check.accept(text);
                left.removeIf(text::contains);
            }
        }
        return left;
    }
}
