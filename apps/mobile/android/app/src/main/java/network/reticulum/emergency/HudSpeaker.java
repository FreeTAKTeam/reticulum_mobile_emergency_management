package network.reticulum.emergency;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Log;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.function.Consumer;

/** Speaks with voices installed on the phone. One utterance at a time; main thread only. */
final class HudSpeaker {
    static final String DONE = "done";
    static final String BUSY = "busy";
    static final String UNAVAILABLE = "unavailable";
    private static final String TAG = "VehicleHud";
    private static final long INIT_TIMEOUT_MS = 10_000L;

    private final Context context;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final AudioManager audio;
    private final AudioFocusRequest focus;
    private final List<Consumer<Boolean>> waiting = new ArrayList<>();
    private TextToSpeech tts;
    /** Null while the engine is still starting. */
    private Boolean ready;
    private Consumer<String> finish;
    private int utterance;

    HudSpeaker(Context context) {
        this.context = context.getApplicationContext();
        audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            .setAudioAttributes(attributes())
            .setOnAudioFocusChangeListener(change -> {
                // A call or another app took the audio: stop at once.
                if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
                    stop();
                }
            }, main)
            .build();
    }

    private static AudioAttributes attributes() {
        return new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build();
    }

    void whenReady(Consumer<Boolean> action) {
        if (ready != null) {
            action.accept(ready);
            return;
        }
        waiting.add(action);
        if (tts != null) {
            return;
        }
        tts = new TextToSpeech(context, status -> main.post(() -> engineStarted(status == TextToSpeech.SUCCESS)));
        // A phone without any engine may never call back.
        main.postDelayed(() -> engineStarted(false), INIT_TIMEOUT_MS);
    }

    private void engineStarted(boolean success) {
        if (ready != null || tts == null) {
            return;
        }
        ready = success;
        if (success) {
            tts.setAudioAttributes(attributes());
            tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override public void onStart(String id) { }
                @Override public void onDone(String id) { finished(id, DONE); }
                @Override public void onStop(String id, boolean interrupted) { finished(id, DONE); }
                @Override public void onError(String id) { finished(id, UNAVAILABLE); }
            });
        }
        final List<Consumer<Boolean>> actions = new ArrayList<>(waiting);
        waiting.clear();
        actions.forEach(action -> action.accept(success));
    }

    /** Installed voices that need no network, device language first. */
    List<Voice> offlineVoices() {
        final List<Voice> result = new ArrayList<>();
        final Set<Voice> voices;
        try {
            voices = Boolean.TRUE.equals(ready) ? tts.getVoices() : null;
        } catch (RuntimeException error) {
            Log.w(TAG, "The speech engine could not list its voices", error);
            return result;
        }
        if (voices == null) {
            return result;
        }
        for (Voice voice : voices) {
            if (isOffline(voice)) {
                result.add(voice);
            }
        }
        final String language = Locale.getDefault().getLanguage();
        result.sort(Comparator
            .comparing((Voice voice) -> !voice.getLocale().getLanguage().equals(new Locale(language).getLanguage()))
            .thenComparing(voice -> voice.getLocale().toLanguageTag())
            .thenComparing(Voice::getName));
        return result;
    }

    static boolean isOffline(Voice voice) {
        return !voice.isNetworkConnectionRequired()
            && (voice.getFeatures() == null
                || !voice.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED));
    }

    /** The chosen voice, else the best match for the device language. Null when none is installed. */
    static Voice pickVoice(List<Voice> offline, String name, Locale device) {
        Voice sameLanguage = null;
        Voice sameCountry = null;
        for (Voice voice : offline) {
            if (voice.getName().equals(name)) {
                return voice;
            }
            if (voice.getLocale().getLanguage().equals(device.getLanguage())) {
                sameLanguage = sameLanguage == null ? voice : sameLanguage;
                if (sameCountry == null && voice.getLocale().getCountry().equals(device.getCountry())) {
                    sameCountry = voice;
                }
            }
        }
        return sameCountry != null ? sameCountry : sameLanguage;
    }

    void speak(String text, float rate, String voiceName, Consumer<String> result) {
        whenReady(available -> {
            final Voice voice = available ? pickVoice(offlineVoices(), voiceName, Locale.getDefault()) : null;
            if (voice == null || tts.setVoice(voice) != TextToSpeech.SUCCESS) {
                result.accept(UNAVAILABLE);
                return;
            }
            stop();
            if (audio.getMode() != AudioManager.MODE_NORMAL
                || audio.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
                result.accept(BUSY);
                return;
            }
            finish = result;
            tts.setSpeechRate(rate);
            utterance += 1;
            if (tts.speak(text, TextToSpeech.QUEUE_FLUSH, new Bundle(), String.valueOf(utterance))
                != TextToSpeech.SUCCESS) {
                complete(UNAVAILABLE);
            }
        });
    }

    private void finished(String id, String outcome) {
        main.post(() -> {
            if (String.valueOf(utterance).equals(id)) {
                complete(outcome);
            }
        });
    }

    private void complete(String outcome) {
        audio.abandonAudioFocusRequest(focus);
        final Consumer<String> done = finish;
        finish = null;
        if (done != null) {
            done.accept(outcome);
        }
    }

    void stop() {
        if (finish != null) {
            tts.stop();
            complete(DONE);
        }
    }

    void shutdown() {
        stop();
        main.removeCallbacksAndMessages(null);
        if (tts != null) {
            tts.shutdown();
        }
        tts = null;
        ready = null;
        final List<Consumer<Boolean>> actions = new ArrayList<>(waiting);
        waiting.clear();
        actions.forEach(action -> action.accept(false));
    }
}
