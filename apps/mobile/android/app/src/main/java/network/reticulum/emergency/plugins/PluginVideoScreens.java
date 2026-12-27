package network.reticulum.emergency.plugins;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import java.util.Set;
import network.reticulum.emergency.plugin.api.CallerCertificateVerifier;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Finds the screen where a video plugin (API 1.6) shows its picture and sends it. */
public final class PluginVideoScreens {
    /** The class name of an exported activity in the plugin's own package. */
    public static final String META_VIDEO_ACTIVITY = "rem.plugin.videoActivity";

    private PluginVideoScreens() {}

    /**
     * @param catalog the native plugin list, which says what the operator allowed
     * @throws IllegalStateException with the reason in words for the operator
     */
    public static Intent intentFor(Context context, String catalog, String pluginId) throws JSONException {
        final JSONObject plugin = allowed(catalog, pluginId);
        final String packageName = plugin.getString("packageName");
        final Set<String> signers = CallerCertificateVerifier.currentPackageFingerprints(context, packageName);
        if (signers.size() != 1 || !signers.contains(
                CallerCertificateVerifier.normalizeFingerprint(plugin.getString("publisherFingerprint")))) {
            throw new IllegalStateException("The plugin's publisher changed. Check it in Settings > Plugins.");
        }
        final PackageManager manager = context.getPackageManager();
        try {
            final ServiceInfo service = manager.getServiceInfo(
                new ComponentName(packageName, plugin.getString("serviceClassName")), PackageManager.GET_META_DATA
            );
            final String className = service.metaData == null ? null : service.metaData.getString(META_VIDEO_ACTIVITY);
            if (className != null) {
                final ComponentName screen = new ComponentName(packageName, className);
                final ActivityInfo activity = manager.getActivityInfo(screen, 0);
                if (activity.exported) {
                    return new Intent().setComponent(screen).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                }
            }
        } catch (PackageManager.NameNotFoundException missing) {
            throw new IllegalStateException("The plugin has no video screen.", missing);
        }
        throw new IllegalStateException("The plugin has no video screen.");
    }

    static JSONObject allowed(String catalog, String pluginId) throws JSONException {
        final JSONArray items = catalog == null ? null : new JSONObject(catalog).optJSONArray("items");
        for (int index = 0; items != null && index < items.length(); index++) {
            final JSONObject plugin = items.getJSONObject(index);
            if (!plugin.optString("pluginId").equals(pluginId)) {
                continue;
            }
            final JSONObject granted = plugin.optJSONObject("grantedCapabilities");
            if (!plugin.optBoolean("trusted") || !plugin.optBoolean("enabled")
                || granted == null || !granted.optBoolean("videoPublish")) {
                throw new IllegalStateException("Allow the plugin to send live video in Settings > Plugins.");
            }
            if (!"Running".equals(plugin.optString("state"))) {
                throw new IllegalStateException("The plugin is not running. Start REM first.");
            }
            return plugin;
        }
        throw new IllegalStateException("The plugin is not installed.");
    }
}
