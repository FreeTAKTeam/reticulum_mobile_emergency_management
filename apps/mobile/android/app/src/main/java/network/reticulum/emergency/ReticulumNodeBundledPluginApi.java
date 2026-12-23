package network.reticulum.emergency;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import java.io.File;
import network.reticulum.emergency.plugins.BundledPlugins;
import network.reticulum.emergency.plugins.PluginConfigurationClient;
import org.json.JSONObject;

/**
 * Activation of plugin installers bundled with this REM build (REM #414). Plugins stay separate
 * Android packages: REM only hands a verified installer to Android, which asks the user to confirm.
 */
public abstract class ReticulumNodeBundledPluginApi extends ReticulumNodeLibraryPluginApi {

    @PluginMethod
    public void listBundledPlugins(PluginCall call) {
        executeBridgeTask(() -> {
            try {
                final JSObject result = new JSObject();
                result.put("items", BundledPlugins.list(getContext()));
                call.resolve(result);
            } catch (Exception error) {
                call.reject("Failed to read the bundled plugin catalogue.", error);
            }
        });
    }

    @PluginMethod
    public void installBundledPlugin(PluginCall call) {
        final String pluginId = call.getString("pluginId", "");
        executeBridgeTask(() -> {
            try {
                final JSONObject entry = BundledPlugins.entry(getContext(), pluginId);
                if (entry == null) {
                    call.reject("This REM edition does not include that plugin.");
                    return;
                }
                final String plan = entry.getString("install");
                if (BundledPlugins.SIGNER_MISMATCH.equals(plan)) {
                    call.reject("An app from a different publisher already uses this plugin's package. Uninstall it, then activate again.");
                    return;
                }
                if (BundledPlugins.CURRENT.equals(plan)) {
                    resolveInstall(call, true);
                    return;
                }
                final Uri installer = FileProvider.getUriForFile(getContext(),
                    getContext().getPackageName() + ".fileprovider", BundledPlugins.verifiedInstaller(getContext(), entry));
                // shortcut: ACTION_INSTALL_PACKAGE is deprecated but still returns a result; move to PackageInstaller sessions if Android removes it.
                @SuppressWarnings("deprecation")
                final Intent intent = new Intent(Intent.ACTION_INSTALL_PACKAGE)
                    .setData(installer)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    .putExtra(Intent.EXTRA_RETURN_RESULT, true);
                // An update keeps the plugin's data, so only a new installation gets the catalogue defaults.
                // Marked before launching: if Android kills REM behind the installer, the callback may never run.
                final boolean freshInstall = BundledPlugins.INSTALL.equals(plan);
                call.getData().put("freshInstall", freshInstall);
                if (freshInstall) BundledPlugins.setDefaultsPending(getContext(), pluginId, true);
                getActivity().runOnUiThread(() -> {
                    try {
                        startActivityForResult(call, intent, "onBundledPluginInstalled");
                    } catch (ActivityNotFoundException error) {
                        if (freshInstall) BundledPlugins.setDefaultsPending(getContext(), pluginId, false);
                        call.reject("Android has no installer available on this device.", error);
                    }
                });
            } catch (Exception error) {
                call.reject(error instanceof java.io.IOException ? error.getMessage() : "Failed to start the plugin installation.", error);
            }
        });
    }

    @ActivityCallback
    private void onBundledPluginInstalled(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        executeBridgeTask(() -> {
            try {
                final String pluginId = call.getString("pluginId", "");
                // The package manager decides the outcome; a cancelled or failed install leaves the old state.
                final JSONObject entry = BundledPlugins.entry(getContext(), pluginId);
                final boolean installed = entry != null && BundledPlugins.CURRENT.equals(entry.getString("install"));
                if (entry != null) {
                    final File installer = new File(new File(getContext().getCacheDir(), "rem-plugins"), entry.getString("asset"));
                    if (installer.exists() && !installer.delete()) writeLogcat("warn", "Could not remove a used plugin installer.");
                }
                if (!installed && call.getBoolean("freshInstall", false)) {
                    BundledPlugins.setDefaultsPending(getContext(), pluginId, false);
                }
                resolveInstall(call, installed);
            } catch (Exception error) {
                call.reject("Failed to confirm the plugin installation.", error);
            }
        });
    }

    private static void resolveInstall(PluginCall call, boolean installed) {
        final JSObject result = new JSObject();
        result.put("installed", installed);
        call.resolve(result);
    }

    @PluginMethod
    public void applyBundledPluginDefaults(PluginCall call) {
        final String pluginId = call.getString("pluginId", "");
        final JSArray consents = call.getArray("consents", new JSArray());
        executeBridgeTask(() -> {
            try {
                final JSONObject entry = BundledPlugins.entry(getContext(), pluginId);
                final JSONObject request = entry == null || !entry.getBoolean("defaultsPending")
                    ? null
                    : BundledPlugins.defaultsRequest(entry, consents);
                if (request != null) {
                    final JSONObject response = PluginConfigurationClient.request(getContext(), trustedPlugin(pluginId), request);
                    if ("validationError".equals(response.optString("type"))) {
                        call.reject("The plugin rejected its default settings: " + response.optString("message"));
                        return;
                    }
                }
                BundledPlugins.setDefaultsPending(getContext(), pluginId, false);
                call.resolve();
            } catch (Exception error) {
                call.reject("Failed to apply the plugin's default settings.", error);
            }
        });
    }

    @PluginMethod
    public void checkBundledPluginHealth(PluginCall call) {
        final String pluginId = call.getString("pluginId", "");
        executeBridgeTask(() -> {
            try {
                final JSONObject entry = BundledPlugins.entry(getContext(), pluginId);
                if (entry == null || entry.optJSONObject("health") == null) {
                    call.reject("This plugin has no health check.");
                    return;
                }
                final JSONObject state = PluginConfigurationClient.request(getContext(), trustedPlugin(pluginId),
                    new JSONObject().put("type", "getState"));
                call.resolve(new JSObject(BundledPlugins.health(entry, state).toString()));
            } catch (Exception error) {
                call.reject("Failed to check the plugin.", error);
            }
        });
    }

    @PluginMethod
    public void uninstallPlugin(PluginCall call) {
        final String packageName = call.getString("packageName", "");
        executeBridgeTask(() -> {
            try {
                // Only packages that export the REM plugin service can be offered for removal from here.
                final Intent query = new Intent(network.reticulum.emergency.plugin.api.PluginProtocol.SERVICE_ACTION)
                    .setPackage(packageName);
                if (packageName.isEmpty() || getContext().getPackageManager().queryIntentServices(query, 0).isEmpty()) {
                    call.reject("That plugin is not installed.");
                    return;
                }
                final Intent intent = new Intent(Intent.ACTION_DELETE, Uri.parse("package:" + packageName));
                getActivity().runOnUiThread(() -> {
                    try {
                        startActivityForResult(call, intent, "onPluginUninstallClosed");
                    } catch (ActivityNotFoundException error) {
                        call.reject("Android cannot remove apps from here on this device.", error);
                    }
                });
            } catch (Exception error) {
                call.reject("Failed to start the plugin removal.", error);
            }
        });
    }

    @ActivityCallback
    private void onPluginUninstallClosed(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        final JSObject outcome = new JSObject();
        try {
            getContext().getPackageManager().getPackageInfo(call.getString("packageName", ""), 0);
            outcome.put("uninstalled", false);
        } catch (PackageManager.NameNotFoundException removed) {
            outcome.put("uninstalled", true);
        }
        call.resolve(outcome);
    }

    private JSONObject trustedPlugin(String pluginId) throws Exception {
        final JSONObject plugin = BundledPlugins.trustedPlugin(awaitService().listPluginsJson(), pluginId);
        if (plugin == null) {
            throw new IllegalStateException("The plugin's publisher is not approved.");
        }
        return plugin;
    }
}
