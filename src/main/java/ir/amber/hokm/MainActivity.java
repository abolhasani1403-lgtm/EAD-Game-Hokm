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
import android.net.DhcpInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.wifi.WifiManager;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;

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
        public String newPlayerId() {
            return java.util.UUID.randomUUID().toString();
        }

        @JavascriptInterface
        public String networkStatus(boolean host) {
            if (host) {
                String ip = LocalServer.detectLocalIp();
                return "127.0.0.1".equals(ip)
                    ? "آدرس شبکه پیدا نشد؛ هات‌اسپات را در تنظیمات بررسی کنید"
                    : "آدرس شبکه موجود است؛ روشن بودن هات‌اسپات را در تنظیمات بررسی کنید";
            }
            try {
                ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
                for (Network network : cm.getAllNetworks()) {
                    NetworkCapabilities caps = cm.getNetworkCapabilities(network);
                    if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI))
                        return "وای‌فای متصل است؛ در حال بررسی شبکهٔ میزبان";
                }
                return "وای‌فای متصل نیست";
            } catch (Exception ignored) {
                return "وضعیت وای‌فای قابل تشخیص نیست";
            }
        }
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
                WifiManager.MulticastLock multicastLock = null;
                try {
                    // Collect candidate IPs
                    LinkedHashSet<String> candidates = new LinkedHashSet<>();

                    try {
                        WifiManager wifiManager = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
                        if (wifiManager != null) {
                            DhcpInfo dhcpInfo = wifiManager.getDhcpInfo();
                            if (dhcpInfo != null) {
                                // Gateway from DHCP (little-endian to IPv4)
                                int gatewayInt = dhcpInfo.gateway;
                                if (gatewayInt != 0) {
                                    String gateway = String.format("%d.%d.%d.%d",
                                        (gatewayInt & 0xFF),
                                        (gatewayInt >> 8) & 0xFF,
                                        (gatewayInt >> 16) & 0xFF,
                                        (gatewayInt >> 24) & 0xFF);
                                    candidates.add(gateway);
                                }

                                // Device IP subnet .1
                                int deviceIp = dhcpInfo.ipAddress;
                                if (deviceIp != 0) {
                                    String ipStr = String.format("%d.%d.%d.%d",
                                        (deviceIp & 0xFF),
                                        (deviceIp >> 8) & 0xFF,
                                        (deviceIp >> 16) & 0xFF,
                                        (deviceIp >> 24) & 0xFF);
                                    String[] parts = ipStr.split("\\.");
                                    if (parts.length == 4) {
                                        String subnet = parts[0] + "." + parts[1] + "." + parts[2] + ".1";
                                        candidates.add(subnet);
                                    }
                                }
                            }

                            // Acquire MulticastLock
                            try {
                                multicastLock = wifiManager.createMulticastLock("hokm_disc");
                                multicastLock.setReferenceCounted(false);
                                multicastLock.acquire();
                            } catch (Exception e) {
                                // Ignore if not available
                            }
                        }
                    } catch (Exception e) {
                        // Ignore network errors
                    }

                    // Add common Android hotspot gateways
                    candidates.add("192.168.43.1");
                    candidates.add("192.168.137.1");
                    candidates.add("192.168.49.1");
                    candidates.add("192.168.1.1");
                    candidates.add("192.168.0.1");
                    candidates.add("10.0.0.1");

                    // Call hybrid discovery
                    String json = LocalServer.discoverRoomsHybrid(new ArrayList<>(candidates), 2200);
                    if (json == null || json.isEmpty()) {
                        json = "[]";
                    }

                    // Post to UI thread
                    final String jsonResult = json;
                    runOnUiThread(() -> {
                        discovering = false;
                        if (game != null) {
                            game.evaluateJavascript("window.onRoomsFound && window.onRoomsFound(JSON.parse(" + JSONObject.quote(jsonResult).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029") + "))", null);
                        }
                    });
                } catch (Exception e) {
                    discovering = false;
                    runOnUiThread(() -> {
                        if (game != null) {
                            game.evaluateJavascript("window.onRoomsFound && window.onRoomsFound([])", null);
                        }
                    });
                } finally {
                    if (multicastLock != null && multicastLock.isHeld()) {
                        try {
                            multicastLock.release();
                        } catch (Exception ignored) {
                        }
                    }
                }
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
