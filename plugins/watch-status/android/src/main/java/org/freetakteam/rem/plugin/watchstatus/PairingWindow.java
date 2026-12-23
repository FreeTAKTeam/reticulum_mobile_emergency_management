package org.freetakteam.rem.plugin.watchstatus;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.Locale;
import java.util.function.LongSupplier;
import java.util.function.Supplier;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Pairing contract v1. The operator opens a short window; one requester may claim it, both sides
 * show the same number, and the credential is handed out once to the requester the operator approved.
 */
final class PairingWindow {
    static final long WINDOW_MS = 120_000L;
    private final SecureRandom random = new SecureRandom();
    private final LongSupplier clock;
    private final Supplier<String> credential;
    private long expiresAtMs;
    private String requestId = "";
    private String verifier = "";
    private String code = "";
    private boolean approved;

    PairingWindow(LongSupplier clock, Supplier<String> credential) {
        this.clock = clock;
        this.credential = credential;
    }

    synchronized void open() {
        close();
        expiresAtMs = clock.getAsLong() + WINDOW_MS;
    }

    synchronized void close() {
        expiresAtMs = 0;
        requestId = "";
        verifier = "";
        code = "";
        approved = false;
    }

    /** The requester commits to a secret it reveals only when collecting the result. */
    synchronized String request(String verifierHex) throws RadarFailure, JSONException {
        if (verifierHex == null || !verifierHex.matches("[a-f0-9]{64}")) throw new RadarFailure("InvalidRequest", 400);
        requireOpen();
        // A second requester can never displace the one whose number the operator is comparing.
        if (!requestId.isEmpty()) throw new RadarFailure("PairingBusy", 409);
        final byte[] bytes = new byte[16];
        random.nextBytes(bytes);
        requestId = hex(bytes);
        verifier = verifierHex;
        code = code(verifierHex, requestId);
        return json().put("requestId", requestId).put("expiresAtUnixMs", expiresAtMs).toString();
    }

    synchronized void approve(String id) throws RadarFailure {
        requireOpen();
        if (requestId.isEmpty() || !requestId.equals(id)) throw new RadarFailure("PairingRequestChanged", 409);
        approved = true;
    }

    synchronized String result(String id, String secret) throws RadarFailure, JSONException {
        requireOpen();
        if (requestId.isEmpty() || !same(requestId, id) || !same(verifier, sha256Hex(String.valueOf(secret)))) {
            throw new RadarFailure("Unauthorized", 401);
        }
        if (!approved) return json().put("status", "pending").toString();
        final String token = credential.get();
        if (token == null || token.isEmpty()) throw new RadarFailure("HostUnavailable", 503);
        close();
        return json().put("status", "approved").put("credential", token).toString();
    }

    synchronized JSONObject configuration() throws JSONException {
        final long remaining = expiresAtMs - clock.getAsLong();
        if (expiresAtMs != 0 && remaining <= 0) close();
        return new JSONObject().put("pairingOpen", expiresAtMs != 0)
            .put("pairingRemainingMs", expiresAtMs == 0 ? 0 : remaining)
            .put("pairingRequestId", requestId).put("pairingCode", code).put("pairingApproved", approved);
    }

    /** Six digits both sides derive from the requester's commitment and this request. */
    static String code(String verifierHex, String requestId) {
        final byte[] digest = sha256((verifierHex + ":" + requestId).getBytes(StandardCharsets.US_ASCII));
        final long value = ((digest[0] & 0xffL) << 24) | ((digest[1] & 0xffL) << 16) | ((digest[2] & 0xffL) << 8) | (digest[3] & 0xffL);
        return String.format(Locale.ROOT, "%06d", value % 1_000_000L);
    }

    static String sha256Hex(String value) {
        return hex(sha256(value.getBytes(StandardCharsets.US_ASCII)));
    }

    private void requireOpen() throws RadarFailure {
        if (expiresAtMs == 0 || clock.getAsLong() >= expiresAtMs) {
            close();
            throw new RadarFailure("PairingClosed", 403);
        }
    }

    private static JSONObject json() throws JSONException {
        return new JSONObject().put("protocolVersion", 1);
    }

    private static boolean same(String expected, String supplied) {
        return MessageDigest.isEqual(expected.getBytes(StandardCharsets.US_ASCII),
            String.valueOf(supplied).getBytes(StandardCharsets.US_ASCII));
    }

    private static byte[] sha256(byte[] bytes) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(bytes);
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private static String hex(byte[] bytes) {
        final StringBuilder value = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) value.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        return value.toString();
    }
}
