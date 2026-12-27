package network.reticulum.emergency;

import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;

/**
 * Live videos of the team. The native runtime keeps the list and passes the WebRTC offer and answer
 * through the hub; the picture goes from the video server straight to the player in the WebView.
 * A video of this phone comes from a plugin with a screen of its own.
 */
public abstract class ReticulumNodeVideosPluginApi extends ReticulumNodeLibraryPluginApi {

    @PluginMethod
    public void listVideos(PluginCall call) {
        runStringServiceCall(call, "Failed to list the videos.", "Invalid video response.",
            ReticulumNodeService::listVideosJson);
    }

    @PluginMethod
    public void refreshVideos(PluginCall call) {
        runStringServiceCall(call, "Failed to ask the hub.", "Invalid video response.",
            ReticulumNodeService::refreshVideosJson);
    }

    @PluginMethod
    public void requestVideoPlay(PluginCall call) {
        final JSObject payload = new JSObject();
        payload.put("streamId", call.getString("streamId", ""));
        payload.put("offer", call.getString("offer", ""));
        runStringServiceCall(call, "Failed to ask the hub.", "Invalid video response.",
            service -> service.requestVideoPlayJson(payload.toString()));
    }

    @PluginMethod
    public void takeVideoPlay(PluginCall call) {
        final JSObject payload = new JSObject();
        payload.put("requestId", call.getString("requestId", ""));
        runStringServiceCall(call, "Failed to read the hub's answer.", "Invalid video response.",
            service -> service.takeVideoPlayJson(payload.toString()));
    }

    @PluginMethod
    public void openVideoPlugin(PluginCall call) {
        final String pluginId = call.getString("pluginId", "");
        executeBridgeTask(() -> {
            try {
                getContext().startActivity(awaitService().pluginVideoIntent(pluginId));
                call.resolve();
            } catch (IllegalStateException refused) {
                call.reject(refused.getMessage(), refused);
            } catch (Exception error) {
                call.reject("Failed to open the plugin.", error);
            }
        });
    }
}
