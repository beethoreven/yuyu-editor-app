package com.beethoreven.yuyueditor;

import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

/** 蓋掉 Capacitor 內建的同名外掛。那個可以把整個網頁換成手機上別的資料夾，設定裡又關不掉，所以用什麼都不會做的取代。 */
@CapacitorPlugin(name = "WebView")
public class WebViewPlugin extends Plugin {}
