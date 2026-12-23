package network.reticulum.emergency.plugins;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashSet;
import java.util.Arrays;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28, manifest = Config.NONE)
public class BundledPluginsTest {
    private static final String HELLO_SHA = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
    private static final String SIGNER = "aa".repeat(32);
    private static final String OTHER = "bb".repeat(32);

    private static JSONObject entry() throws Exception {
        return new JSONObject()
            .put("pluginId", "org.example.rem.plugin.watch").put("packageName", "org.example.watch")
            .put("displayName", "Watch").put("version", "1.2.0").put("versionCode", 8)
            .put("asset", "watch-status-" + HELLO_SHA + ".apk").put("sha256", HELLO_SHA)
            .put("signerFingerprint", SIGNER)
            .put("defaults", new JSONObject().put("enabled", true).put("port", 29863).put("radarEnabled", false))
            .put("consents", new JSONArray().put(new JSONObject().put("key", "radar")
                .put("configuration", new JSONObject().put("radarEnabled", true))))
            .put("health", new JSONObject().put("enabled", "enabled").put("running", "running").put("error", "bindError"));
    }

    @Test
    public void onlyFullyIdentifiedInstallersAreOffered() throws Exception {
        final JSONArray plugins = new JSONArray()
            .put(entry())
            .put(entry().put("asset", "watch-status-" + SIGNER + ".apk"))
            .put(entry().put("signerFingerprint", "unknown"));
        assertEquals(1, BundledPlugins.parse(new JSONObject().put("plugins", plugins).toString()).length());
        assertEquals(0, BundledPlugins.parse("{}").length());
    }

    @Test
    public void neverDowngradesOrReplacesAnotherPublisher() {
        assertEquals(BundledPlugins.INSTALL, BundledPlugins.installPlan(8, SIGNER, -1, Collections.emptySet()));
        assertEquals(BundledPlugins.UPDATE, BundledPlugins.installPlan(8, SIGNER, 7, Collections.singleton(SIGNER)));
        assertEquals(BundledPlugins.CURRENT, BundledPlugins.installPlan(8, SIGNER, 8, Collections.singleton(SIGNER)));
        assertEquals(BundledPlugins.CURRENT, BundledPlugins.installPlan(8, SIGNER, 9, Collections.singleton(SIGNER)));
        assertEquals(BundledPlugins.SIGNER_MISMATCH, BundledPlugins.installPlan(8, SIGNER, 7, Collections.singleton(OTHER)));
        assertEquals(BundledPlugins.SIGNER_MISMATCH,
            BundledPlugins.installPlan(8, SIGNER, 9, new HashSet<>(Arrays.asList(SIGNER, OTHER))));
    }

    @Test
    public void refusesInstallerBytesTheCatalogueDoesNotName() throws Exception {
        final byte[] data = "hello".getBytes(StandardCharsets.UTF_8);
        final ByteArrayOutputStream output = new ByteArrayOutputStream();
        BundledPlugins.copyVerified(new ByteArrayInputStream(data), output, HELLO_SHA);
        assertArrayEquals(data, output.toByteArray());
        assertThrows(IOException.class, () -> BundledPlugins.copyVerified(
            new ByteArrayInputStream("hellp".getBytes(StandardCharsets.UTF_8)), new ByteArrayOutputStream(), HELLO_SHA));
    }

    @Test
    public void defaultsEnableRadarOnlyWithConsent() throws Exception {
        final JSONObject silent = BundledPlugins.defaultsRequest(entry(), new JSONArray());
        assertEquals("update", silent.getString("type"));
        assertEquals(29863, silent.getInt("port"));
        assertFalse(silent.getBoolean("radarEnabled"));
        assertTrue(BundledPlugins.defaultsRequest(entry(), new JSONArray().put("radar")).getBoolean("radarEnabled"));
        assertNull(BundledPlugins.defaultsRequest(new JSONObject(), new JSONArray().put("radar")));
    }

    @Test
    public void healthExposesOnlyListenerFacts() throws Exception {
        final JSONObject health = BundledPlugins.health(entry(), new JSONObject()
            .put("enabled", true).put("running", false).put("bindError", "Loopback bind failed").put("radarToken", "secret"));
        assertEquals("Loopback bind failed", health.getString("error"));
        assertFalse(health.getBoolean("running"));
        assertEquals(3, health.length());
    }

    @Test
    public void configurationNeedsAnApprovedPublisher() throws Exception {
        final String plugins = new JSONObject().put("items", new JSONArray()
            .put(new JSONObject().put("pluginId", "a.b").put("trusted", false))
            .put(new JSONObject().put("pluginId", "c.d").put("trusted", true))).toString();
        assertNull(BundledPlugins.trustedPlugin(plugins, "a.b"));
        assertNull(BundledPlugins.trustedPlugin(plugins, "x.y"));
        assertEquals("c.d", BundledPlugins.trustedPlugin(plugins, "c.d").getString("pluginId"));
    }
}
