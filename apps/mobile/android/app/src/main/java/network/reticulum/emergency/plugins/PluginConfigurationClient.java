package network.reticulum.emergency.plugins;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.IBinder;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import network.reticulum.emergency.plugin.api.CallerCertificateVerifier;
import network.reticulum.emergency.plugin.api.IRemPluginConfigurationCallback;
import network.reticulum.emergency.plugin.api.IRemPluginService;
import network.reticulum.emergency.plugin.api.PluginProtocol;
import org.json.JSONObject;

/** One request over a plugin's configuration contract, without opening its settings page. */
public final class PluginConfigurationClient {
    private PluginConfigurationClient() {}

    /** Blocks for the plugin's answer; call it off the main thread. `plugin` comes from the native catalogue. */
    public static JSONObject request(Context context, JSONObject plugin, JSONObject request) throws Exception {
        final String packageName = plugin.getString("packageName");
        final Set<String> signers = CallerCertificateVerifier.currentPackageFingerprints(context, packageName);
        if (signers.size() != 1 || !signers.contains(
                CallerCertificateVerifier.normalizeFingerprint(plugin.getString("publisherFingerprint")))) {
            throw new SecurityException("The plugin's publisher changed");
        }
        final CompletableFuture<String> response = new CompletableFuture<>();
        final ServiceConnection connection = new ServiceConnection() {
            @Override public void onServiceConnected(ComponentName name, IBinder binder) {
                try {
                    IRemPluginService.Stub.asInterface(binder).handleConfigurationRequest(request.toString(),
                        new IRemPluginConfigurationCallback.Stub() {
                            @Override public void onResponse(String responseJson) { response.complete(responseJson); }
                        });
                } catch (Exception error) {
                    response.completeExceptionally(error);
                }
            }

            @Override public void onServiceDisconnected(ComponentName name) {
                response.completeExceptionally(new IllegalStateException("The plugin stopped"));
            }
        };
        final Intent intent = new Intent(PluginProtocol.SERVICE_ACTION)
            .setComponent(new ComponentName(packageName, plugin.getString("serviceClassName")));
        try {
            if (!context.bindService(intent, connection, Context.BIND_AUTO_CREATE)) {
                throw new IllegalStateException("Android refused the plugin service binding");
            }
            final String raw = response.get(5, TimeUnit.SECONDS);
            PluginProtocol.requireJsonSize(raw, "Plugin configuration response");
            return new JSONObject(raw);
        } finally {
            context.unbindService(connection);
        }
    }
}
