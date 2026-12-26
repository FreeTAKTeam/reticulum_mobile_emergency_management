package network.reticulum.emergency;

import android.speech.tts.Voice;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Phone features of the Vehicle HUD: screen state, daylight, compass and offline speech. */
@CapacitorPlugin(name = "VehicleHud")
public class VehicleHudPlugin extends Plugin {
    private HudWindow window;
    private HudCompassSensor compass;
    private HudLightSensor light;
    private boolean daylightBoost;
    private int savedTextZoom;
    private HudSpeaker speaker;

    @Override
    public void load() {
        window = new HudWindow(getActivity());
        speaker = new HudSpeaker(getContext());
        light = new HudLightSensor(getContext(), level -> {
            window.setLightLevel(level);
            notifyListeners("daylight", new JSObject().put("daylight", level != HudLightSensor.NIGHT));
        });
        compass = new HudCompassSensor(getContext(), (heading, reliable) -> {
            final JSObject event = new JSObject();
            event.put("heading", heading);
            event.put("reliable", reliable);
            event.put("timestamp", System.currentTimeMillis());
            notifyListeners("compass", event);
        });
    }

    /** Safe to call again while the HUD is open, e.g. after a settings change. */
    @PluginMethod
    public void enter(PluginCall call) {
        final float brightness = call.getInt("brightness", 100) / 100f;
        final boolean boost = call.getBoolean("daylightBoost", true);
        getActivity().runOnUiThread(() -> {
            daylightBoost = boost;
            if (!window.isActive()) {
                savedTextZoom = getBridge().getWebView().getSettings().getTextZoom();
            }
            // HUD text is sized to the screen; Android's font size would push it off the edges.
            getBridge().getWebView().getSettings().setTextZoom(100);
            window.enter(brightness);
            stopSensors();
            startSensors();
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

    private void startSensors() {
        compass.start();
        if (daylightBoost) {
            light.start();
        } else {
            window.setLightLevel(HudLightSensor.NIGHT);
        }
    }

    private void stopSensors() {
        compass.stop();
        light.stop();
    }

    private void close() {
        stopSensors();
        speaker.shutdown();
        if (window.isActive()) {
            getBridge().getWebView().getSettings().setTextZoom(savedTextZoom);
        }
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
        stopSensors();
        speaker.stop();
        super.handleOnPause();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (window.isActive()) {
            startSensors();
        }
    }

    @Override
    protected void handleOnDestroy() {
        close();
        super.handleOnDestroy();
    }
}
