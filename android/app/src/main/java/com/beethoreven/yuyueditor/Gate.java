package com.beethoreven.yuyueditor;

import java.util.Locale;

/** 網頁的請求能不能放行。App 自己不連外，所以只有自己的頁面可以。不用 Android 的功能，可以單獨測試。 */
final class Gate {

    private Gate() {}

    /** App 自己的頁面。 */
    static boolean own(String scheme, String host, int port) {
        return "https".equalsIgnoreCase(scheme) && "localhost".equalsIgnoreCase(host) && (port == -1 || port == 443);
    }

    static boolean allows(String scheme, String host, int port, String path) {
        // 這幾種的內容就在頁面裡，不會連線。
        if (scheme != null && (scheme.equalsIgnoreCase("data") || scheme.equalsIgnoreCase("blob") || scheme.equalsIgnoreCase("about"))) return true;
        // Capacitor 內建的這些路徑可以直接讀手機上的檔案，會繞過「只開選過的」檢查。
        return own(scheme, host, port) && (path == null || !path.toLowerCase(Locale.ROOT).startsWith("/_capacitor_"));
    }
}
