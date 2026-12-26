package network.reticulum.emergency;

import android.os.Bundle;
import android.util.Log;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static final String TAG = "ReticulumNode";
    private static final String CAPACITOR_TRIGGER_EVENT_SHIM =
        "window.Capacitor = window.Capacitor || {};" +
        "if (typeof window.Capacitor.triggerEvent !== 'function') {" +
        "window.Capacitor.triggerEvent = function(){ return false; };" +
        "}";

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Register custom plugin before bridge startup.
        registerPlugin(ReticulumNodePlugin.class);
        registerPlugin(TelemetryLocationPlugin.class);
        registerPlugin(VehicleHudPlugin.class);
        super.onCreate(savedInstanceState);
        // Capacitor applies its own default while creating the bridge.
        configureWebViewDebugging();
        installCapacitorTriggerEventShim();
        Log.i(TAG, "MainActivity initialized and ReticulumNode plugin registered.");
    }

    @Override
    public void onResume() {
        super.onResume();
        installCapacitorTriggerEventShim();
    }

    private void installCapacitorTriggerEventShim() {
        if (bridge == null || bridge.getWebView() == null) {
            return;
        }
        bridge.getWebView().post(() -> bridge.getWebView().evaluateJavascript(CAPACITOR_TRIGGER_EVENT_SHIM, null));
    }

    private void configureWebViewDebugging() {
        final boolean enabled = BuildConfig.DEBUG || BuildConfig.ENABLE_WEBVIEW_DEBUGGING;
        WebView.setWebContentsDebuggingEnabled(enabled);
        if (enabled) {
            Log.i(TAG, "Android WebView debugging enabled.");
        }
    }
}
