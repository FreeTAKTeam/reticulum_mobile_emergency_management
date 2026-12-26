package network.reticulum.emergency;

import android.speech.tts.Voice;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Phone features of the Vehicle HUD: screen state, compass and offline speech. */
@CapacitorPlugin(name = "VehicleHud")
public class VehicleHudPlugin extends Plugin {
    private HudWindow window;
    private HudCompassSensor compass;
    private HudSpeaker speaker;

    @Override
    public void load() {
        window = new HudWindow(getActivity());
        speaker = new HudSpeaker(getContext());
        compass = new HudCompassSensor(getContext(), (heading, reliable) -> {
            final JSObject event = new JSObject();
            event.put("heading", heading);
            event.put("reliable", reliable);
            event.put("timestamp", System.currentTimeMillis());
            notifyListeners("compass", event);
        });
    }

    /** Safe to call again while the HUD is open, e.g. after a brightness change. */
    @PluginMethod
    public void enter(PluginCall call) {
        final float brightness = call.getInt("brightness", 100) / 100f;
        getActivity().runOnUiThread(() -> {
            window.enter(brightness);
            compass.stop();
            compass.start();
            call.resolve();
        });
    }

    @PluginMethod
    public void exit(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            close();
            call.resolve();
        });
    }

    private void close() {
        compass.stop();
        speaker.shutdown();
        window.exit();
    }

    @PluginMethod
    public void speak(PluginCall call) {
        final String text = call.getString("text", "");
        final float rate = call.getFloat("rate", 1f);
        final String voice = call.getString("voice", "");
        getActivity().runOnUiThread(() -> speaker.speak(text, rate, voice, result ->
            call.resolve(new JSObject().put("result", result))));
    }

    @PluginMethod
    public void stopSpeaking(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            speaker.stop();
            call.resolve();
        });
    }

    @PluginMethod
    public void listVoices(PluginCall call) {
        getActivity().runOnUiThread(() -> speaker.whenReady(available -> {
            final JSArray voices = new JSArray();
            if (available) {
                for (Voice voice : speaker.offlineVoices()) {
                    voices.put(new JSObject()
                        .put("name", voice.getName())
                        .put("language", voice.getLocale().getDisplayName()));
                }
            }
            call.resolve(new JSObject().put("voices", voices));
        }));
    }

    @Override
    protected void handleOnPause() {
        compass.stop();
        speaker.stop();
        super.handleOnPause();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (window.isActive()) {
            compass.start();
        }
    }

    @Override
    protected void handleOnDestroy() {
        close();
        super.handleOnDestroy();
    }
}
