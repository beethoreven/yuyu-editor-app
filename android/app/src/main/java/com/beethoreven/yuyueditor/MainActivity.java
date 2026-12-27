package com.beethoreven.yuyueditor;

import android.os.Bundle;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(FilesPlugin.class);
        registerPlugin(SpeechPlugin.class);
        registerPlugin(ClaudePlugin.class);
        registerPlugin(WebViewPlugin.class);
        super.onCreate(savedInstanceState);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                // 先讓介面收起面板或回到列表；已經在最外層才退到背景。
                bridge.getWebView().evaluateJavascript("window.yuyuEditorBack ? window.yuyuEditorBack() : false", (handled) -> {
                    if (!"true".equals(handled)) moveTaskToBack(true);
                });
            }
        });
    }
}
