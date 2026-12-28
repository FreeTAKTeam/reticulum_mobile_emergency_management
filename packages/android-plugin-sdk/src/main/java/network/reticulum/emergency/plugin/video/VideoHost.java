package network.reticulum.emergency.plugin.video;

import java.io.IOException;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import network.reticulum.emergency.plugin.api.IRemPluginHost;
import network.reticulum.emergency.plugin.api.PluginProtocol;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Asks REM for the address of a video ({@code video.publish}, plugin API 1.6). A plugin keeps one
 * for its process, and passes on what its service gets: {@link #start} from {@code onPluginStart},
 * {@link #stop} from {@code onPluginStop} and {@link #onHostResponse}.
 */
public final class VideoHost {
    /** Holds a key: never log or show {@code url}. */
    static final class Address {
        final String streamId;
        final String url;
        final Team team;

        Address(String streamId, String url, Team team) {
            this.streamId = streamId;
            this.url = url;
            this.team = team;
        }
    }

    /** The team that can watch, named as the person sees it in REM. {@code color} is for example DARK_BLUE. */
    public static final class Team {
        public final String name;
        public final String color;

        Team(String name, String color) {
            this.name = name;
            this.color = color;
        }
    }

    /** {@code reason} is one of {@link VideoReason}'s codes, or the hub's. */
    static final class Refused extends IOException {
        private static final long serialVersionUID = 1L;
        final String reason;

        Refused(String reason) {
            super(reason);
            this.reason = reason;
        }
    }

    private static final long ANSWER_SECONDS = 10;
    /** REM itself gives up earlier, so this ends only a wait that REM forgot. */
    private static final int MAX_LOOKS = 240;

    private final Map<String, CompletableFuture<JSONObject>> pending = new HashMap<>();
    private final long betweenLooksMs;
    private IRemPluginHost host;
    private Runnable onStopped;

    public VideoHost() {
        this(250);
    }

    VideoHost(long betweenLooksMs) {
        this.betweenLooksMs = betweenLooksMs;
    }

    public synchronized void start(IRemPluginHost next) {
        host = next;
    }

    /** REM disconnected, or the operator turned the plugin off. A video that is being sent ends. */
    public void stop() {
        final Runnable ended;
        synchronized (this) {
            host = null;
            for (CompletableFuture<JSONObject> request : pending.values()) {
                request.completeExceptionally(new Refused(VideoReason.NO_HOST));
            }
            pending.clear();
            ended = onStopped;
        }
        if (ended != null) {
            ended.run();
        }
    }

    public void onHostResponse(String responseJson) {
        try {
            final JSONObject response = PluginProtocol.requireEnvelope(responseJson);
            final CompletableFuture<JSONObject> request;
            synchronized (this) {
                request = pending.remove(response.getString("requestId"));
            }
            if (request == null) {
                return;
            }
            final JSONObject result = response.optJSONObject("result");
            if (response.optBoolean("ok") && result != null) {
                request.complete(result);
                return;
            }
            final JSONObject error = response.optJSONObject("error");
            final String code = error == null ? "" : error.optString("code");
            request.completeExceptionally(new Refused(
                "NoHub".equals(code) ? VideoReason.NO_HUB
                    : "PermissionDenied".equals(code) ? VideoReason.NOT_GRANTED
                    : VideoReason.HOST_ERROR
            ));
        } catch (JSONException unreadable) {
            // The request it may have answered runs out of time.
        }
    }

    synchronized void setOnStopped(Runnable action) {
        onStopped = action;
    }

    /** Waits for the hub's answer, so never call it on the main thread. */
    Address requestAddress(String device, String name) throws IOException, InterruptedException {
        try {
            final JSONObject ask = new JSONObject().put("device", device).putOpt("name", name);
            final JSONObject asked = request("video.publish", ask);
            final String requestId = asked.getString("requestId");
            final JSONObject team = asked.getJSONObject("team");
            for (int look = 0; look < MAX_LOOKS; look++) {
                final JSONObject state = request(
                    "video.publish.take", new JSONObject().put("requestId", requestId)
                );
                switch (state.optString("state")) {
                    case "waiting":
                        Thread.sleep(betweenLooksMs);
                        break;
                    case "answered":
                        return new Address(state.getString("streamId"), state.getString("url"),
                            new Team(team.getString("name"), team.getString("color")));
                    case "refused":
                        throw new Refused(state.optString("reason", VideoReason.HOST_ERROR));
                    case "unsent":
                        throw new Refused(VideoReason.UNSENT);
                    default:
                        throw new Refused(VideoReason.NO_ANSWER);
                }
            }
            throw new Refused(VideoReason.NO_ANSWER);
        } catch (JSONException unreadable) {
            throw new Refused(VideoReason.HOST_ERROR);
        }
    }

    /** Tells the team at once that the video ended. Without it the hub notices after some seconds. */
    void unpublish(String streamId) {
        try {
            submit(UUID.randomUUID().toString(), "video.unpublish", new JSONObject().put("streamId", streamId));
        } catch (IOException | JSONException unavailable) {
            // The hub notices by itself that nothing arrives any more.
        }
    }

    private JSONObject request(String operation, JSONObject payload) throws IOException, InterruptedException {
        final String requestId = UUID.randomUUID().toString();
        final CompletableFuture<JSONObject> answer = new CompletableFuture<>();
        synchronized (this) {
            pending.put(requestId, answer);
        }
        try {
            submit(requestId, operation, payload);
            return answer.get(ANSWER_SECONDS, TimeUnit.SECONDS);
        } catch (ExecutionException failed) {
            throw failed.getCause() instanceof Refused
                ? (Refused) failed.getCause() : new Refused(VideoReason.HOST_ERROR);
        } catch (TimeoutException late) {
            throw new Refused(VideoReason.HOST_ERROR);
        } finally {
            synchronized (this) {
                pending.remove(requestId);
            }
        }
    }

    private void submit(String requestId, String operation, JSONObject payload) throws IOException {
        final IRemPluginHost current;
        synchronized (this) {
            current = host;
        }
        if (current == null) {
            throw new Refused(VideoReason.NO_HOST);
        }
        try {
            current.submitRequest(PluginProtocol.request(requestId, operation, payload));
        } catch (android.os.RemoteException | JSONException gone) {
            throw new Refused(VideoReason.NO_HOST);
        }
    }
}
