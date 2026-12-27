package com.beethoreven.yuyueditor;

import java.io.IOException;

/** 把寫好的檔案換成正式的檔名。換不過去時不能讓做好的影片白費：先重試，再不行就換一個檔名。 */
final class Publish {

    private Publish() {}

    interface Attempt {
        /** name 是 null 代表照原本的檔名。回傳有沒有換成功。 */
        boolean as(String name) throws Exception;
    }

    interface Pause {
        void wait(int turn) throws InterruptedException;
    }

    /** 回傳改用的檔名；照原本的就是 null。 */
    static String run(String name, Attempt attempt, Pause pause) throws Exception {
        int dot = name.lastIndexOf('.');
        String stem = dot > 0 ? name.substring(0, dot) : name;
        String extension = dot > 0 ? name.substring(dot) : "";
        Exception reason = null;
        for (int turn = 0; turn < 6; turn++) {
            if (turn > 0) pause.wait(turn);
            String other = turn < 3 ? null : stem + " " + (turn - 1) + extension;
            try {
                if (attempt.as(other)) return other;
            } catch (RuntimeException e) {
                reason = e;
            }
        }
        throw new IOException("做好了，但是存不進手機，請檢查剩餘空間再試一次", reason);
    }
}
