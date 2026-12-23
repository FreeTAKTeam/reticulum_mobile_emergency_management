package network.reticulum.emergency.plugins;

import android.content.Context;
import android.content.pm.PackageManager;
import android.util.Log;
import androidx.core.content.pm.PackageInfoCompat;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Iterator;
import java.util.Locale;
import java.util.Set;
import network.reticulum.emergency.plugin.api.CallerCertificateVerifier;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Plugin installers shipped inside this REM build. The catalogue is written by the release build
 * from the exact APKs it bundles and is covered by REM's own signature, so it is the trusted source
 * for each plugin's package, version, hash, signer, defaults and health check. Editions without
 * bundled installers have no catalogue and list nothing.
 */
public final class BundledPlugins {
    public static final String INSTALL = "install";
    public static final String UPDATE = "update";
    public static final String CURRENT = "current";
    public static final String SIGNER_MISMATCH = "signerMismatch";
    private static final String TAG = "REM.BundledPlugins";
    private static final String ASSET_DIR = "rem-plugins";
    private static final String PREFS = "bundled-plugin-activation";

    private BundledPlugins() {}

    /** Catalogue entries with what Activate would do on this device. */
    public static JSONArray list(Context context) throws JSONException {
        final JSONArray result = new JSONArray();
        final JSONArray plugins;
        try (InputStream input = context.getAssets().open(ASSET_DIR + "/catalog.json")) {
            plugins = parse(new String(readAll(input), StandardCharsets.UTF_8));
        } catch (IOException noCatalogue) {
            return result;
        }
        for (int index = 0; index < plugins.length(); index++) {
            final JSONObject entry = plugins.getJSONObject(index);
            result.put(entry
                .put("install", installPlan(context, entry))
                .put("defaultsPending", defaultsPending(context, entry.getString("pluginId"))));
        }
        return result;
    }

    public static JSONObject entry(Context context, String pluginId) throws JSONException {
        final JSONArray items = list(context);
        for (int index = 0; index < items.length(); index++) {
            if (pluginId.equals(items.getJSONObject(index).getString("pluginId"))) return items.getJSONObject(index);
        }
        return null;
    }

    /** Keeps only entries that fully identify an installer; a malformed entry is never offered. */
    static JSONArray parse(String catalogJson) throws JSONException {
        final JSONArray valid = new JSONArray();
        final JSONArray plugins = new JSONObject(catalogJson).optJSONArray("plugins");
        for (int index = 0; plugins != null && index < plugins.length(); index++) {
            final JSONObject entry = plugins.optJSONObject(index);
            if (entry != null
                && entry.optString("pluginId").matches("[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+")
                && entry.optString("packageName").matches("[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+")
                && !entry.optString("displayName").isEmpty()
                && entry.optLong("versionCode", -1) >= 0
                && entry.optString("sha256").matches("[a-f0-9]{64}")
                && entry.optString("signerFingerprint").matches("[a-f0-9]{64}")
                && entry.optString("asset").matches("[a-z0-9-]+-" + entry.optString("sha256") + "\\.apk")) {
                valid.put(entry);
            } else {
                Log.w(TAG, "Ignoring malformed bundled plugin entry " + index);
            }
        }
        return valid;
    }

    private static String installPlan(Context context, JSONObject entry) throws JSONException {
        final String packageName = entry.getString("packageName");
        long installed = -1;
        try {
            installed = PackageInfoCompat.getLongVersionCode(context.getPackageManager().getPackageInfo(packageName, 0));
        } catch (PackageManager.NameNotFoundException notInstalled) {
            // Not installed: Activate installs it.
        }
        return installPlan(entry.getLong("versionCode"), entry.getString("signerFingerprint"), installed,
            CallerCertificateVerifier.currentPackageFingerprints(context, packageName));
    }

    /** A newer installation is never replaced, and another publisher's package is never trusted here. */
    static String installPlan(long bundledVersion, String expectedSigner, long installedVersion, Set<String> installedSigners) {
        if (installedVersion < 0) return INSTALL;
        if (installedSigners.size() != 1 || !installedSigners.contains(expectedSigner)) return SIGNER_MISMATCH;
        return installedVersion < bundledVersion ? UPDATE : CURRENT;
    }

    /** Copies the installer where Android's installer can read it, refusing bytes the catalogue does not name. */
    public static File verifiedInstaller(Context context, JSONObject entry) throws IOException, JSONException {
        final File directory = new File(context.getCacheDir(), ASSET_DIR);
        if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("Could not prepare the plugin installer");
        final File file = new File(directory, entry.getString("asset"));
        try (InputStream input = context.getAssets().open(ASSET_DIR + "/" + entry.getString("asset"));
             OutputStream output = new FileOutputStream(file)) {
            copyVerified(input, output, entry.getString("sha256"));
        } catch (IOException error) {
            if (file.exists() && !file.delete()) Log.w(TAG, "Could not remove a rejected installer");
            throw error;
        }
        return file;
    }

    static void copyVerified(InputStream input, OutputStream output, String sha256) throws IOException {
        try {
            final MessageDigest digest = MessageDigest.getInstance("SHA-256");
            final byte[] buffer = new byte[16384];
            int count;
            while ((count = input.read(buffer)) != -1) {
                digest.update(buffer, 0, count);
                output.write(buffer, 0, count);
            }
            final StringBuilder actual = new StringBuilder();
            for (byte value : digest.digest()) actual.append(String.format(Locale.ROOT, "%02x", value & 0xff));
            if (!sha256.contentEquals(actual)) throw new IOException("The bundled plugin installer is damaged");
        } catch (NoSuchAlgorithmException error) {
            throw new IOException("SHA-256 unavailable", error);
        }
    }

    /** Defaults belong to the first activation only; later activations keep the operator's settings. */
    public static void setDefaultsPending(Context context, String pluginId, boolean pending) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(pluginId, pending).apply();
    }

    public static boolean defaultsPending(Context context, String pluginId) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(pluginId, false);
    }

    /** The catalogue's defaults plus the settings of each option the operator consented to; null when there are none. */
    public static JSONObject defaultsRequest(JSONObject entry, JSONArray consents) throws JSONException {
        final JSONObject request = new JSONObject();
        merge(request, entry.optJSONObject("defaults"));
        final JSONArray options = entry.optJSONArray("consents");
        for (int index = 0; options != null && index < options.length(); index++) {
            final JSONObject option = options.getJSONObject(index);
            for (int chosen = 0; consents != null && chosen < consents.length(); chosen++) {
                if (option.optString("key").equals(consents.optString(chosen))) merge(request, option.optJSONObject("configuration"));
            }
        }
        return request.length() == 0 ? null : request.put("type", "update");
    }

    /** Only the listener facts the catalogue's health check names; credentials in the plugin's state stay native. */
    public static JSONObject health(JSONObject entry, JSONObject state) throws JSONException {
        final JSONObject check = entry.getJSONObject("health");
        return new JSONObject()
            .put("enabled", state.optBoolean(check.optString("enabled"), true))
            .put("running", state.optBoolean(check.optString("running"), false))
            .put("error", state.optString(check.optString("error"), ""));
    }

    /** The trusted, installed plugin with this ID from the native catalogue, or null. */
    public static JSONObject trustedPlugin(String pluginsJson, String pluginId) throws JSONException {
        final JSONArray items = pluginsJson == null ? null : new JSONObject(pluginsJson).optJSONArray("items");
        for (int index = 0; items != null && index < items.length(); index++) {
            final JSONObject plugin = items.getJSONObject(index);
            if (pluginId.equals(plugin.optString("pluginId"))) return plugin.optBoolean("trusted") ? plugin : null;
        }
        return null;
    }

    private static void merge(JSONObject target, JSONObject source) throws JSONException {
        if (source == null) return;
        for (Iterator<String> keys = source.keys(); keys.hasNext();) {
            final String key = keys.next();
            target.put(key, source.get(key));
        }
    }

    private static byte[] readAll(InputStream input) throws IOException {
        final java.io.ByteArrayOutputStream output = new java.io.ByteArrayOutputStream();
        final byte[] buffer = new byte[8192];
        int count;
        while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
        return output.toByteArray();
    }
}
