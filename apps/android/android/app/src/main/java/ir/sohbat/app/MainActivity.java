package ir.sohbat.app;

import android.os.Bundle;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SohBatLog.installUncaughtHandler(this);
        registerPlugin(SohBatCallServicePlugin.class);
        super.onCreate(savedInstanceState);

        if (getBridge() != null) {
            WebView webView = getBridge().getWebView();
            if (webView != null) {
                // Remote voice must play without a tap, including after the
                // app returns from background. Microphone capture requests
                // are granted by Capacitor's BridgeWebChromeClient after the
                // RECORD_AUDIO runtime permission.
                webView.getSettings().setMediaPlaybackRequiresUserGesture(false);
            }
        }
    }

    @Override
    public void onBackPressed() {
        if (CallForegroundService.isRunning()) {
            // Keep the activity (and the WebRTC call inside it) alive.
            moveTaskToBack(true);
            return;
        }
        super.onBackPressed();
    }
}
