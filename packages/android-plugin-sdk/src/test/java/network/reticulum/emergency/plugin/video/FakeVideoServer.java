package network.reticulum.emergency.plugin.video;

import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

/** As much of an RTMP server as a publisher sees. */
final class FakeVideoServer implements AutoCloseable {
    static final class Message {
        final int type;
        final long timeMs;
        final byte[] body;

        Message(int type, long timeMs, byte[] body) {
            this.type = type;
            this.timeMs = timeMs;
            this.body = body;
        }
    }

    enum Behaviour { TAKE, REFUSE, HANG_UP, STOP_READING }

    final BlockingQueue<Message> video = new LinkedBlockingQueue<>();
    final BlockingQueue<List<Object>> commands = new LinkedBlockingQueue<>();
    volatile Behaviour behaviour = Behaviour.TAKE;
    volatile Socket client;
    private final ServerSocket server = new ServerSocket(0, 5, InetAddress.getLoopbackAddress());

    FakeVideoServer() throws IOException {
        final Thread thread = new Thread(() -> {
            while (!server.isClosed()) {
                try (Socket accepted = server.accept()) {
                    client = accepted;
                    serve(accepted);
                } catch (IOException ended) {
                    // The next connection comes.
                }
            }
        }, "fake-video-server");
        thread.setDaemon(true);
        thread.start();
    }

    String url(String path) {
        return "rtmp://127.0.0.1:" + server.getLocalPort() + "/" + path;
    }

    Message nextVideo() throws InterruptedException {
        final Message message = video.poll(5, TimeUnit.SECONDS);
        if (message == null) {
            throw new AssertionError("No video arrived");
        }
        return message;
    }

    private void serve(Socket socket) throws IOException {
        final DataInputStream in = new DataInputStream(new java.io.BufferedInputStream(socket.getInputStream()));
        final DataOutputStream out = new DataOutputStream(socket.getOutputStream());
        if (in.readUnsignedByte() != 3) {
            throw new IOException("version");
        }
        final byte[] hello = new byte[1536];
        in.readFully(hello);
        out.write(3);
        out.write(hello);
        out.write(hello);
        in.readFully(new byte[1536]);
        final Map<Integer, int[]> headers = new HashMap<>();
        final Map<Integer, ByteArrayOutputStream> bodies = new HashMap<>();
        int chunkBytes = 128;
        while (true) {
            final int first = in.read();
            if (first < 0) {
                throw new EOFException();
            }
            final int stream = first & 0x3f;
            if (first >>> 6 == 0) {
                final int time = in.readUnsignedByte() << 16 | in.readUnsignedShort();
                final int length = in.readUnsignedByte() << 16 | in.readUnsignedShort();
                final int type = in.readUnsignedByte();
                in.readInt();
                headers.put(stream, new int[] {time == 0xffffff ? in.readInt() : time, length, type, time});
                bodies.put(stream, new ByteArrayOutputStream());
            } else if (headers.get(stream)[3] == 0xffffff) {
                in.readInt();
            }
            final int[] header = headers.get(stream);
            final ByteArrayOutputStream body = bodies.get(stream);
            final byte[] piece = new byte[Math.min(chunkBytes, header[1] - body.size())];
            in.readFully(piece);
            body.write(piece);
            if (body.size() < header[1]) {
                continue;
            }
            final byte[] data = body.toByteArray();
            if (header[2] == 1) {
                chunkBytes = java.nio.ByteBuffer.wrap(data).getInt();
            } else if (header[2] == 9) {
                video.add(new Message(9, header[0], data));
                if (behaviour == Behaviour.STOP_READING) {
                    sleepUntilClosed(socket);
                    return;
                }
            } else if (header[2] == 20) {
                final List<Object> command = Amf0.decode(data, 0);
                commands.add(command);
                if (!answer(out, command)) {
                    return;
                }
            }
        }
    }

    private boolean answer(DataOutputStream out, List<Object> command) throws IOException {
        final Object transaction = command.get(1);
        switch (String.valueOf(command.get(0))) {
            case "connect":
                // A larger window and chunk size, as real servers announce them, and a ping.
                write(out, 5, new byte[] {0, 0x26, 0x25, (byte) 0xa0});
                write(out, 4, new byte[] {0, 6, 0, 0, 0, 1});
                write(out, 20, Amf0.encode("_result", transaction, null, Map.of("code", "NetConnection.Connect.Success")));
                return true;
            case "createStream":
                write(out, 20, Amf0.encode("_result", transaction, null, 1));
                return true;
            case "publish":
                if (behaviour == Behaviour.HANG_UP) {
                    return false;
                }
                final boolean refused = behaviour == Behaviour.REFUSE;
                write(out, 20, Amf0.encode("onStatus", 0, null, Map.of(
                    "level", refused ? "error" : "status",
                    "code", refused ? "NetStream.Publish.BadName" : "NetStream.Publish.Start"
                )));
                return true;
            default:
                return true;
        }
    }

    private static void write(DataOutputStream out, int type, byte[] body) throws IOException {
        out.writeByte(3);
        out.write(new byte[] {0, 0, 0, 0, (byte) (body.length >>> 8), (byte) body.length, (byte) type, 0, 0, 0, 0});
        for (int offset = 0; offset < body.length; offset += 128) {
            if (offset > 0) {
                out.writeByte(0xc3);
            }
            out.write(body, offset, Math.min(128, body.length - offset));
        }
        out.flush();
    }

    private static void sleepUntilClosed(Socket socket) {
        try {
            while (!socket.isClosed()) {
                Thread.sleep(20);
            }
        } catch (InterruptedException ended) {
            Thread.currentThread().interrupt();
        }
    }

    @Override
    public void close() throws IOException {
        server.close();
        if (client != null) {
            client.close();
        }
    }
}
