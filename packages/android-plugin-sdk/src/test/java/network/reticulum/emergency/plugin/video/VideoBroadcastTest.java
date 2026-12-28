package network.reticulum.emergency.plugin.video;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNull;

import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import network.reticulum.emergency.plugin.api.IRemPluginHost;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

public final class VideoBroadcastTest {
    private final BlockingQueue<Object> events = new LinkedBlockingQueue<>();
    private final BlockingQueue<JSONObject> asked = new LinkedBlockingQueue<>();
    private final VideoHost host = new VideoHost(5);
    /** What the hub answered to `video.publish`; null while it has not. */
    private volatile JSONObject hubAnswer;
    private volatile String error;
    private FakeVideoServer server;
    private VideoBroadcast video;

    @Before
    public void startHost() throws Exception {
        server = new FakeVideoServer();
        host.start(new IRemPluginHost.Default() {
            @Override
            public void submitRequest(String raw) {
                try {
                    final JSONObject request = new JSONObject(raw);
                    asked.add(request);
                    host.onHostResponse(answer(request).toString());
                } catch (JSONException broken) {
                    throw new AssertionError(broken);
                }
            }
        });
        video = new VideoBroadcast(host, "camera", null, 640, 360, 30, new VideoBroadcast.Listener() {
            @Override public void onState(VideoBroadcast.State state) { events.add(state); }
            @Override public void onKeyframeNeeded() { events.add("keyframe"); }
            @Override public void onEnded(String reason) { events.add(reason); }
        });
    }

    @After
    public void stop() throws Exception {
        video.stop();
        server.close();
    }

    private JSONObject answer(JSONObject request) throws JSONException {
        final JSONObject response = new JSONObject().put("protocolVersion", 1).put("requestId", request.get("requestId"));
        if (error != null) {
            return response.put("ok", false).put("error", new JSONObject().put("code", error));
        }
        final JSONObject answered = hubAnswer;
        return response.put("ok", true).put("result", "video.publish.take".equals(request.get("operation"))
            ? answered == null ? new JSONObject().put("state", "waiting") : answered
            : new JSONObject().put("requestId", "video-publish-1")
                .put("team", new JSONObject().put("name", "Boats").put("color", "BLUE")));
    }

    private JSONObject address() throws JSONException {
        return new JSONObject().put("state", "answered").put("streamId", "01").put("url", server.url("r3v-01?pass=k"));
    }

    private void expect(Object... expected) throws InterruptedException {
        for (Object event : expected) {
            assertEquals(event, events.poll(5, TimeUnit.SECONDS));
        }
    }

    private JSONObject askedNext(String operation) throws Exception {
        for (JSONObject request = asked.poll(5, TimeUnit.SECONDS); request != null; request = asked.poll(5, TimeUnit.SECONDS)) {
            if (operation.equals(request.get("operation"))) return request.getJSONObject("payload");
        }
        throw new AssertionError(operation + " was not asked");
    }

    @Test
    public void aVideoGoesToTheHubsAddressAndIsTakenBackAtTheEnd() throws Exception {
        video.start();
        expect(VideoBroadcast.State.ASKING);
        final JSONObject ask = askedNext("video.publish");
        assertEquals("camera", ask.get("device"));
        assertEquals("REM names it", false, ask.has("name"));
        assertNull(video.team());
        hubAnswer = address();
        expect(VideoBroadcast.State.CONNECTING, "keyframe");
        video.submit(new byte[] {0, 0, 1, 0x67, 0x42, 0, 0x1e, 0, 0, 1, 0x68, 1, 0, 0, 1, 0x65, 1, 2, 3}, 0);
        expect(VideoBroadcast.State.LIVE);
        assertEquals("Boats", video.team().name);
        assertEquals("BLUE", video.team().color);
        server.nextVideo();
        video.stop();
        assertEquals("01", askedNext("video.unpublish").get("streamId"));
        assertNull("a stop is no failure", events.poll(100, TimeUnit.MILLISECONDS));
    }

    @Test
    public void theEncodersHeaderIsKeptWhenItComesBeforeTheAddress() throws Exception {
        video.start();
        expect(VideoBroadcast.State.ASKING);
        askedNext("video.publish");
        // Encoders give SPS and PPS once, at the start.
        video.submit(new byte[] {0, 0, 1, 0x67, 0x42, 0, 0x1e, 0, 0, 1, 0x68, 1}, 0);
        hubAnswer = address();
        expect(VideoBroadcast.State.CONNECTING, "keyframe");
        video.submit(new byte[] {0, 0, 1, 0x65, 1, 2, 3}, 33_000);
        expect(VideoBroadcast.State.LIVE);
    }

    @Test
    public void theHubsRefusalAndRemsAreTold() throws Exception {
        hubAnswer = new JSONObject().put("state", "refused").put("reason", "unauthorized");
        video.start();
        expect(VideoBroadcast.State.ASKING, "unauthorized");
        assertNotEquals(VideoReason.explain(null), VideoReason.explain("unauthorized"));
        error = "NoHub";
        try {
            host.requestAddress("camera", null);
            throw new AssertionError("an address without a hub");
        } catch (VideoHost.Refused refused) {
            assertEquals(VideoReason.NO_HUB, refused.reason);
        }
    }

    @Test
    public void turningThePluginOffEndsTheVideo() throws Exception {
        hubAnswer = address();
        video.start();
        expect(VideoBroadcast.State.ASKING, VideoBroadcast.State.CONNECTING, "keyframe");
        host.stop();
        expect(VideoReason.NO_HOST);
        video.stop();
        assertNull(events.poll(100, TimeUnit.MILLISECONDS));
    }
}
