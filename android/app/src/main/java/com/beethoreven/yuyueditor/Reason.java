package com.beethoreven.yuyueditor;

import java.io.FileNotFoundException;
import java.nio.file.NoSuchFileException;

/** 把系統的錯誤換成看得懂的話。自己丟出的訊息本來就是中文，原樣顯示。 */
final class Reason {

    private Reason() {}

    static String of(Throwable error) {
        for (Throwable e = error; e != null; e = e.getCause()) {
            String text = String.valueOf(e.getMessage());
            if (text.contains("ENOSPC") || text.contains("No space left")) return "手機的空間不夠，空出一些空間再試一次";
        }
        if (error instanceof FileNotFoundException || error instanceof NoSuchFileException || error instanceof SecurityException) return "找不到檔案";
        return error.getMessage() == null ? error.toString() : error.getMessage();
    }
}
