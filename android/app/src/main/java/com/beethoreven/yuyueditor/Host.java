package com.beethoreven.yuyueditor;

import android.content.Context;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/** 三個外掛共用的小東西。 */
final class Host {

    private static ErrorLog log;

    private Host() {}

    /** 讀整段文字。InputStream.readAllBytes 要 Android 13 才有。 */
    static String text(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] block = new byte[1 << 14];
        for (int n; (n = in.read(block)) > 0; ) out.write(block, 0, n);
        return out.toString(StandardCharsets.UTF_8.name());
    }

    static String asset(Context context, String name) throws IOException {
        try (InputStream in = context.getAssets().open(name)) {
            return text(in);
        }
    }

    /** 放在電腦接上手機也看得到的資料夾，之後要查的時候拿得出來。 */
    static synchronized ErrorLog log(Context context) {
        if (log == null) log = new ErrorLog(new File(context.getExternalFilesDir(null), "log.txt"));
        return log;
    }
}
