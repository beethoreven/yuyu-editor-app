package com.beethoreven.yuyueditor;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;

/** 出錯的原因，方便之後查。只留最近的，不記金鑰和字幕內容。 */
class ErrorLog {

    static final int LIMIT = 200_000;
    private static final int LINE = 2_000;
    /** 比對要花的時間和長度有關，太長的先切掉。切在金鑰中間時，頂多留下認不出來的開頭幾個字。 */
    private static final int LONGEST = 20_000;
    private final File file;

    ErrorLog(File file) {
        this.file = file;
    }

    /** 先遮再截短，才不會剛好切在金鑰中間而認不出來。這個檔案可能會傳給別人看，看得出是誰的也換掉。 */
    static String clean(String text) {
        String safe = (text.length() > LONGEST ? text.substring(0, LONGEST) : text)
            .replaceAll("sk-[\\w-]{8,}", "（金鑰）")
            // 選來的檔案的位置，後面可能帶著帳號和檔名。
            .replaceAll("content://([\\w.-]+)[^\\s\"')]*", "content://$1/…")
            .replaceAll("(?<![\\w.+-])[\\w.+-]++(?:@|%40)[\\w-]++(?:\\.[\\w-]++)+", "（帳號）")
            // 專案的資料夾名稱就是影片的名稱。
            .replaceAll("/projects/(?!\\.unfinished-)[^/:\\r\\n]+", "/projects/…")
            .replaceAll("/storage/(?:emulated/\\d+|[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4})(?=/)|/data/(?:user|media)/\\d+(?=/)", "~")
            .replaceAll("[\\r\\n]\\s*", " ｜ ");
        return safe.length() > LINE ? safe.substring(0, LINE) : safe;
    }

    synchronized void add(String text) {
        try {
            if (file.length() > LIMIT) {
                String kept = read(LIMIT / 2);
                Files.write(file.toPath(), kept.substring(kept.indexOf('\n') + 1).getBytes(StandardCharsets.UTF_8));
            }
            String line = LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss")) + " " + clean(text) + "\n";
            try (FileOutputStream out = new FileOutputStream(file, true)) {
                out.write(line.getBytes(StandardCharsets.UTF_8));
            }
        } catch (IOException ignored) {
            // 記不下來不影響正在做的事。
        }
    }

    /** 最後的幾個字。 */
    synchronized String read(int count) {
        try {
            String all = file.isFile() ? new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8) : "";
            return all.substring(Math.max(0, all.length() - count));
        } catch (IOException e) {
            return "";
        }
    }
}
