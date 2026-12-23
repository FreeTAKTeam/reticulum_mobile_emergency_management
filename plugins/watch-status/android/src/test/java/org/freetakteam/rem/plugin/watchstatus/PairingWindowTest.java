package org.freetakteam.rem.plugin.watchstatus;

import static org.junit.Assert.*;
import java.net.HttpURLConnection;
import java.net.ServerSocket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicLong;
import org.json.JSONObject;
import org.junit.Test;

public class PairingWindowTest {
    private static final String SECRET = "watch-side-secret";
    private static final String VERIFIER = PairingWindow.sha256Hex(SECRET);
    private final AtomicLong clock = new AtomicLong(1_000);
    private final PairingWindow window = new PairingWindow(clock::get, () -> "credential");

    @Test public void credentialGoesOnceToTheApprovedRequester() throws Exception {
        assertEquals("PairingClosed", code(() -> window.request(VERIFIER)));
        window.open();
        final String id = new JSONObject(window.request(VERIFIER)).getString("requestId");
        final JSONObject shown = window.configuration();
        assertEquals(PairingWindow.code(VERIFIER, id), shown.getString("pairingCode"));
        assertTrue(shown.getString("pairingCode").matches("[0-9]{6}"));
        assertEquals("PairingBusy", code(() -> window.request(PairingWindow.sha256Hex("other"))));
        assertEquals("pending", new JSONObject(window.result(id, SECRET)).getString("status"));
        assertEquals("Unauthorized", code(() -> window.result(id, "guess")));
        assertEquals("PairingRequestChanged", code(() -> window.approve("stale")));
        window.approve(id);
        assertEquals("Unauthorized", code(() -> window.result(id, "guess")));
        assertEquals("credential", new JSONObject(window.result(id, SECRET)).getString("credential"));
        assertEquals("PairingClosed", code(() -> window.result(id, SECRET)));
        assertFalse(window.configuration().getBoolean("pairingOpen"));
    }

    @Test public void expiryAndCancellationRejectTheRequest() throws Exception {
        window.open();
        final String id = new JSONObject(window.request(VERIFIER)).getString("requestId");
        clock.addAndGet(PairingWindow.WINDOW_MS);
        assertEquals("PairingClosed", code(() -> window.approve(id)));
        window.open();
        final String next = new JSONObject(window.request(VERIFIER)).getString("requestId");
        window.approve(next);
        window.close();
        assertEquals("PairingClosed", code(() -> window.result(next, SECRET)));
        assertEquals("InvalidRequest", code(() -> window.request("short")));
    }

    @Test public void httpRoutesNeedThePairingHeaders() throws Exception {
        final WatchStatusServer server = new WatchStatusServer();
        final int port;
        try (ServerSocket socket = new ServerSocket(0)) { port = socket.getLocalPort(); }
        server.apply(true, port, () -> "{}", null, window);
        try {
            assertEquals(403, get(port, WatchStatusServer.PAIR_REQUEST, "X-REM-Pair-Verifier", VERIFIER).status);
            window.open();
            assertEquals(400, get(port, WatchStatusServer.PAIR_REQUEST, "Accept", "*/*").status);
            final Reply request = get(port, WatchStatusServer.PAIR_REQUEST, "X-REM-Pair-Verifier", VERIFIER);
            assertEquals(200, request.status);
            final String id = new JSONObject(request.body).getString("requestId");
            window.approve(id);
            final HttpURLConnection result = open(port, WatchStatusServer.PAIR_RESULT);
            result.setRequestProperty("X-REM-Pair-Request", id);
            result.setRequestProperty("X-REM-Pair-Secret", SECRET);
            assertEquals("credential", new JSONObject(read(result).body).getString("credential"));
        } finally {
            server.stop();
        }
    }

    private interface Call { void run() throws Exception; }
    private static final class Reply { int status; String body; }

    private static String code(Call call) throws Exception {
        try { call.run(); } catch (RadarFailure failure) { return failure.code; }
        return "";
    }

    private static HttpURLConnection open(int port, String path) throws Exception {
        return (HttpURLConnection) new URL("http://127.0.0.1:" + port + path).openConnection();
    }

    private static Reply get(int port, String path, String header, String value) throws Exception {
        final HttpURLConnection connection = open(port, path);
        connection.setRequestProperty(header, value);
        return read(connection);
    }

    private static Reply read(HttpURLConnection connection) throws Exception {
        final Reply reply = new Reply();
        reply.status = connection.getResponseCode();
        try (java.io.InputStream stream = reply.status < 400 ? connection.getInputStream() : connection.getErrorStream()) {
            reply.body = new String(stream.readAllBytes(), StandardCharsets.UTF_8);
        }
        return reply;
    }
}
