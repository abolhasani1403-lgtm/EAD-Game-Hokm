package ir.amber.hokm;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.graphics.Insets;
import android.os.Build;
import android.os.Bundle;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.window.OnBackInvokedDispatcher;
import android.widget.FrameLayout;

import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends Activity {
    WebView game;
    private LocalServer localServer;
    private volatile boolean discovering = false;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        localServer = new LocalServer(getAssets(), LocalServer.DEFAULT_PORT);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xff04151b);

        game = new WebView(this);
        game.setBackgroundColor(0xff04151b);
        game.getSettings().setJavaScriptEnabled(true);
        game.getSettings().setAllowFileAccess(false);
        game.getSettings().setDomStorageEnabled(true);
        game.getSettings().setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        game.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, android.webkit.WebResourceRequest request) {
                return true;
            }
        });
        game.addJavascriptInterface(new Bridge(), "EADAndroid");
        game.setWebChromeClient(new WebChromeClient());

        root.addView(game, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets bars = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            } else {
                v.setPadding(
                        insets.getSystemWindowInsetLeft(),
                        insets.getSystemWindowInsetTop(),
                        insets.getSystemWindowInsetRight(),
                        insets.getSystemWindowInsetBottom());
            }
            return insets;
        });

        setContentView(root);
        root.requestApplyInsets();
        game.loadUrl("file:///android_asset/index.html");

        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                    this::dispatchBackToWeb);
        }
    }

    private final class Bridge {
        @JavascriptInterface
        public void cut() {
            Vibrator v = (Vibrator) getSystemService(VIBRATOR_SERVICE);
            if (v != null && v.hasVibrator()) {
                v.vibrate(VibrationEffect.createWaveform(new long[]{0, 100, 55, 125}, -1));
            }
        }

        @JavascriptInterface
        public void exitApp() {
            runOnUiThread(() -> {
                if (localServer != null) {
                    localServer.stop();
                }
                finishAffinity();
            });
        }

        @JavascriptInterface
        public String startHost(String hostName) {
            JSONObject res = new JSONObject();
            try {
                localServer.start(hostName);
                String ip = LocalServer.detectLocalIp();
                res.put("ok", true);
                res.put("ip", ip);
                res.put("port", localServer.getPort());
                res.put("url", "http://" + ip + ":" + localServer.getPort());
            } catch (Exception e) {
                try {
                    res.put("ok", false);
                    res.put("error", e.getMessage() != null ? e.getMessage() : "خطا در شروع سرور");
                } catch (Exception ignored) {
                }
            }
            return res.toString();
        }

        @JavascriptInterface
        public void stopHost() {
            if (localServer != null) {
                localServer.stop();
            }
        }

        @JavascriptInterface
        public String getLocalIp() {
            return LocalServer.detectLocalIp();
        }

        @JavascriptInterface
        public void copyText(String text) {
            runOnUiThread(() -> {
                try {
                    ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                    if (cm != null) {
                        cm.setPrimaryClip(ClipData.newPlainText("Hokm", text));
                    }
                } catch (Exception ignored) {
                }
            });
        }

        @JavascriptInterface
        public void discoverRooms() {
            if (discovering) return;
            discovering = true;
            new Thread(() -> {
                JSONArray found = LocalServer.discoverRooms(1800);
                final String js = "if(window.onRoomsFound)window.onRoomsFound(" + found.toString() + ");";
                runOnUiThread(() -> {
                    discovering = false;
                    if (game != null) {
                        game.evaluateJavascript(js, null);
                    }
                });
            }, "Hokm-Discovery").start();
        }
    }

    private void dispatchBackToWeb() {
        if (game != null) {
            game.evaluateJavascript("if(typeof handleBack==='function')handleBack();else if(typeof menu==='function')menu();", null);
        }
    }

    @Override
    public void onBackPressed() {
        dispatchBackToWeb();
    }

    @Override
    protected void onPause() {
        game.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        game.onResume();
    }

    @Override
    protected void onDestroy() {
        if (localServer != null) {
            localServer.stop();
        }
        super.onDestroy();
    }
}
