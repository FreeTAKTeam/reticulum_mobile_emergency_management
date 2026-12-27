package network.reticulum.emergency.plugins;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

@RunWith(RobolectricTestRunner.class)
public final class PluginVideoScreensTest {
    private static JSONObject camera() throws Exception {
        return new JSONObject().put("pluginId", "org.example.camera").put("trusted", true).put("enabled", true)
            .put("state", "Running").put("grantedCapabilities", new JSONObject().put("videoPublish", true));
    }

    private static String refusal(JSONObject plugin) throws Exception {
        final String catalog = new JSONObject().put("items", new JSONArray().put(plugin)).toString();
        return assertThrows(IllegalStateException.class,
            () -> PluginVideoScreens.allowed(catalog, "org.example.camera")).getMessage();
    }

    @Test
    public void onlyARunningPluginThatMaySendVideoIsOpened() throws Exception {
        final String catalog = new JSONObject().put("items", new JSONArray().put(camera())).toString();
        assertEquals("org.example.camera",
            PluginVideoScreens.allowed(catalog, "org.example.camera").getString("pluginId"));

        final String notAllowed = "Allow the plugin to send live video in Settings > Plugins.";
        assertEquals(notAllowed, refusal(camera().put("trusted", false)));
        assertEquals(notAllowed, refusal(camera().put("enabled", false)));
        assertEquals(notAllowed, refusal(camera().put("grantedCapabilities", new JSONObject())));
        assertEquals("The plugin is not running. Start REM first.", refusal(camera().put("state", "Stopped")));
        assertEquals("The plugin is not installed.", refusal(camera().put("pluginId", "org.example.other")));
        assertEquals("The plugin is not installed.", assertThrows(IllegalStateException.class,
            () -> PluginVideoScreens.allowed(null, "org.example.camera")).getMessage());
    }
}
