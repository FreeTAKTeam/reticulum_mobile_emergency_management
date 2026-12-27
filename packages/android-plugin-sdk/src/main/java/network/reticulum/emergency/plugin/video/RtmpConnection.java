package network.reticulum.emergency.plugin.video;

import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * Sends one H.264 video to a video server over RTMP. It only publishes, and carries no sound.
 * One thread uses it; {@link #close} may come from another and ends a call that hangs.
 */
final class RtmpConnection implements Closeable {
    /** The server answered, and does not take this video. */
    static final class Refused extends IOException {
        private static final long serialVersionUID = 1L;

        Refused(String message) {
            super(message);
        }
    }

    private static final int TIMEOUT_MS = 5_000;
    private static final int HANDSHAKE_BYTES = 1536;
    private static final int CHUNK_BYTES = 4096;
    /** No answer to a publisher comes near this. */
    private static final int MAX_MESSAGE_BYTES = 1 << 20;
    private static final int SET_CHUNK_SIZE = 1, ACKNOWLEDGEMENT = 3, USER_CONTROL = 4, WINDOW_SIZE = 5;
    private static final int VIDEO = 9, DATA = 18, COMMAND = 20;
    private static final int PING_REQUEST = 6, PING_RESPONSE = 7;

    private final Socket socket;
    private final DataInputStream in;
    private final DataOutputStream out;
    private final Map<Integer, Incoming> incoming = new HashMap<>();
    private int incomingChunkBytes = 128;
    private long received;
    private long acknowledged;
    private long window = Long.MAX_VALUE;
    private int streamId;

    /** A message of the server, which can arrive in pieces. */
    private static final class Incoming {
        int length;
        int type;
        boolean extendedTime;
        ByteArrayOutputStream body = new ByteArrayOutputStream();
    }

    /** Tells the owner of the socket before it connects, so that it can end a call that hangs. */
    interface Opening {
        void onSocket(Socket socket) throws IOException;
    }

    RtmpConnection(RtmpAddress address, Opening opening) throws IOException {
        Socket connected = new Socket();
        opening.onSocket(connected);
        try {
            connected.setTcpNoDelay(true);
            connected.setSoTimeout(TIMEOUT_MS);
            connected.connect(new InetSocketAddress(address.socketHost(), address.port), TIMEOUT_MS);
            if (address.tls) {
                final SSLSocket secure = (SSLSocket) ((SSLSocketFactory) SSLSocketFactory.getDefault())
                    .createSocket(connected, address.socketHost(), address.port, true);
                final SSLParameters parameters = secure.getSSLParameters();
                parameters.setEndpointIdentificationAlgorithm("HTTPS");
                secure.setSSLParameters(parameters);
                secure.startHandshake();
                connected = secure;
            }
            socket = connected;
            in = new DataInputStream(new java.io.BufferedInputStream(connected.getInputStream()));
            out = new DataOutputStream(new BufferedOutputStream(connected.getOutputStream(), 64 * 1024));
            handshake();
            publish(address);
        } catch (IOException | RuntimeException error) {
            connected.close();
            throw error;
        }
    }

    private void handshake() throws IOException {
        final byte[] hello = new byte[HANDSHAKE_BYTES];
        new java.util.Random().nextBytes(hello);
        java.util.Arrays.fill(hello, 0, 8, (byte) 0);
        out.writeByte(3);
        out.write(hello);
        out.flush();
        if (in.readUnsignedByte() != 3) {
            throw new IOException("This is not a video server");
        }
        final byte[] answer = new byte[HANDSHAKE_BYTES];
        in.readFully(answer);
        out.write(answer);
        out.flush();
        in.readFully(new byte[HANDSHAKE_BYTES]);
    }

    private void publish(RtmpAddress address) throws IOException {
        send(2, SET_CHUNK_SIZE, 0, 0, new byte[] {0, 0, (byte) (CHUNK_BYTES >>> 8), (byte) CHUNK_BYTES}, 128);
        final Map<String, Object> connect = new LinkedHashMap<>();
        connect.put("app", address.app);
        connect.put("type", "nonprivate");
        connect.put("flashVer", "FMLE/3.0 (compatible; REM)");
        connect.put("tcUrl", address.appUrl());
        command(3, 0, Amf0.encode("connect", 1, connect));
        result(1);
        command(3, 0, Amf0.encode("createStream", 2, null));
        final List<Object> created = result(2);
        if (created.size() < 4 || !(created.get(3) instanceof Double)) {
            throw new IOException("The video server gave no stream");
        }
        streamId = ((Double) created.get(3)).intValue();
        command(8, streamId, Amf0.encode("publish", 3, null, address.streamName, "live"));
        while (true) {
            final List<Object> message = nextCommand();
            if (!"onStatus".equals(message.get(0)) || message.size() < 4 || !(message.get(3) instanceof Map)) {
                continue;
            }
            final Object code = ((Map<?, ?>) message.get(3)).get("code");
            if ("NetStream.Publish.Start".equals(code)) {
                return;
            }
            if ("error".equals(((Map<?, ?>) message.get(3)).get("level"))) {
                throw new Refused("The video server refused the video: " + code);
            }
        }
    }

    /** Without this a server waits to see whether sound follows. */
    void sendMetadata(int width, int height, int framesPerSecond) throws IOException {
        final Map<String, Object> metadata = new LinkedHashMap<>();
        metadata.put("width", width);
        metadata.put("height", height);
        metadata.put("framerate", framesPerSecond);
        metadata.put("videocodecid", 7);
        send(4, DATA, streamId, 0, Amf0.encode("@setDataFrame", "onMetaData", metadata), CHUNK_BYTES);
    }

    void sendDecoderConfiguration(byte[] configuration) throws IOException {
        sendVideo(0x17, 0, 0, configuration);
    }

    void sendFrame(byte[] frame, boolean keyframe, long timeMs) throws IOException {
        sendVideo(keyframe ? 0x17 : 0x27, 1, timeMs, frame);
        out.flush();
        while (in.available() > 0) {
            read();
        }
        if (received - acknowledged >= window) {
            acknowledged = received;
            send(2, ACKNOWLEDGEMENT, 0, 0, int32(received), CHUNK_BYTES);
        }
    }

    private void sendVideo(int kind, int packet, long timeMs, byte[] data) throws IOException {
        final byte[] body = new byte[data.length + 5];
        body[0] = (byte) kind;
        body[1] = (byte) packet;
        System.arraycopy(data, 0, body, 5, data.length);
        send(6, VIDEO, streamId, timeMs, body, CHUNK_BYTES);
    }

    private void command(int chunkStream, int stream, byte[] body) throws IOException {
        send(chunkStream, COMMAND, stream, 0, body, CHUNK_BYTES);
        out.flush();
    }

    private void send(int chunkStream, int type, int stream, long timeMs, byte[] body, int chunkBytes)
        throws IOException {
        final boolean extended = timeMs >= 0xffffff;
        out.writeByte(chunkStream);
        write24(extended ? 0xffffff : (int) timeMs);
        write24(body.length);
        out.writeByte(type);
        out.writeInt(Integer.reverseBytes(stream));
        if (extended) {
            out.writeInt((int) timeMs);
        }
        for (int offset = 0; offset < body.length; offset += chunkBytes) {
            if (offset > 0) {
                out.writeByte(0xc0 | chunkStream);
                if (extended) {
                    out.writeInt((int) timeMs);
                }
            }
            out.write(body, offset, Math.min(chunkBytes, body.length - offset));
        }
    }

    private void write24(int value) throws IOException {
        out.writeByte(value >>> 16);
        out.writeShort(value);
    }

    private static byte[] int32(long value) {
        return new byte[] {(byte) (value >>> 24), (byte) (value >>> 16), (byte) (value >>> 8), (byte) value};
    }

    private List<Object> result(int transaction) throws IOException {
        while (true) {
            final List<Object> message = nextCommand();
            final boolean mine = message.size() > 1 && Double.valueOf(transaction).equals(message.get(1));
            if (mine && "_result".equals(message.get(0))) {
                return message;
            }
            if (mine && "_error".equals(message.get(0))) {
                throw new Refused("The video server refused the connection");
            }
        }
    }

    /** Waits for the server's next command. A server that hangs up instead has refused. */
    private List<Object> nextCommand() throws IOException {
        while (true) {
            final List<Object> message;
            try {
                message = read();
            } catch (java.io.EOFException | java.net.SocketException ended) {
                throw new Refused("The video server closed the connection");
            }
            if (message != null && !message.isEmpty()) {
                return message;
            }
        }
    }

    /** Reads one chunk. Returns the command that it completes, if it does. */
    private List<Object> read() throws IOException {
        final int first = in.readUnsignedByte();
        final int format = first >>> 6;
        int chunkStream = first & 0x3f;
        received += 1;
        if (chunkStream < 2) {
            final int more = chunkStream + 1;
            chunkStream = 64 + in.readUnsignedByte() + (more == 2 ? in.readUnsignedByte() * 256 : 0);
            received += more;
        }
        Incoming message = incoming.get(chunkStream);
        if (message == null) {
            message = new Incoming();
            incoming.put(chunkStream, message);
        }
        if (format < 3) {
            message.extendedTime = read24() == 0xffffff;
            received += 3;
        }
        if (format < 2) {
            message.length = read24();
            message.type = in.readUnsignedByte();
            received += 4;
        }
        if (format == 0) {
            in.readInt();
            received += 4;
        }
        if (message.extendedTime) {
            in.readInt();
            received += 4;
        }
        if (message.length > MAX_MESSAGE_BYTES) {
            throw new IOException("The video server's answer is too large");
        }
        final byte[] piece = new byte[Math.min(incomingChunkBytes, message.length - message.body.size())];
        in.readFully(piece);
        received += piece.length;
        message.body.write(piece);
        if (message.body.size() < message.length) {
            return null;
        }
        final byte[] body = message.body.toByteArray();
        message.body = new ByteArrayOutputStream();
        return handle(message.type, body);
    }

    private int read24() throws IOException {
        return in.readUnsignedByte() << 16 | in.readUnsignedShort();
    }

    private List<Object> handle(int type, byte[] body) throws IOException {
        final java.nio.ByteBuffer data = java.nio.ByteBuffer.wrap(body);
        if (type == COMMAND) {
            return Amf0.decode(body, 0);
        }
        if (type == SET_CHUNK_SIZE && body.length >= 4) {
            incomingChunkBytes = Math.max(1, Math.min(data.getInt(), MAX_MESSAGE_BYTES));
        } else if (type == WINDOW_SIZE && body.length >= 4) {
            window = Math.max(1, data.getInt() & 0xffffffffL);
        } else if (type == USER_CONTROL && body.length >= 6 && data.getShort() == PING_REQUEST) {
            final byte[] pong = body.clone();
            pong[1] = PING_RESPONSE;
            send(2, USER_CONTROL, 0, 0, pong, CHUNK_BYTES);
            out.flush();
        }
        return null;
    }

    @Override
    public void close() throws IOException {
        socket.close();
    }
}
