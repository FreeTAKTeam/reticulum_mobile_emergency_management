package network.reticulum.emergency.plugin.video;

import java.io.IOException;
import java.net.Socket;
import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.TimeUnit;

/**
 * Sends H.264 to the address that REM gave the plugin ({@code video.publish}), and connects again
 * when the network drops. Feed it what an encoder gives, with start codes and without B-frames.
 *
 * <p>When the network is slower than the encoder it leaves out pictures up to the next keyframe, so
 * viewers see the present and not an ever older past. {@link #submit} never waits for the network.
 */
public final class VideoSender {
    public enum State { CONNECTING, LIVE, RECONNECTING }

    public enum Failure {
        /** No answer from the video server. */
        UNREACHABLE,
        /** The server answers and does not take the video: the hub withdrew the address. */
        REFUSED,
    }

    /** Called on the sender's own thread, except for {@link #onKeyframeNeeded}. */
    public interface Listener {
        void onState(State state);

        /** The encoder should make a keyframe soon. Called on any thread. */
        void onKeyframeNeeded();

        /** The sender gave up. It is not called after {@link #stop}. */
        void onFailed(Failure failure);
    }

    /** How long to try. The hub opens an address up to 3 seconds after it gave it. */
    static final class Patience {
        final long firstMs;
        final long lostMs;
        final long betweenMs;
        final long stalledMs;

        Patience(long firstMs, long lostMs, long betweenMs, long stalledMs) {
            this.firstMs = firstMs;
            this.lostMs = lostMs;
            this.betweenMs = betweenMs;
            this.stalledMs = stalledMs;
        }
    }

    private static final Patience DEFAULT_PATIENCE = new Patience(20_000, 120_000, 1_500, 8_000);
    /** Older pictures than this are not worth sending. */
    private static final long MAX_WAITING_US = 2_000_000;

    private static final class Frame {
        final byte[] data;
        final byte[] configuration;
        final boolean keyframe;
        final long timeUs;

        Frame(byte[] data, byte[] configuration, boolean keyframe, long timeUs) {
            this.data = data;
            this.configuration = configuration;
            this.keyframe = keyframe;
            this.timeUs = timeUs;
        }
    }

    private final RtmpAddress address;
    private final int width;
    private final int height;
    private final int framesPerSecond;
    private final Listener listener;
    private final Patience patience;
    private final Thread thread = new Thread(this::run, "rem-video-sender");
    private final ArrayDeque<Frame> waiting = new ArrayDeque<>();
    private byte[] sps;
    private byte[] pps;
    private boolean needsKeyframe = true;
    private boolean stopped;
    private Socket socket;
    private volatile long sendingSinceNs;

    /** @throws IllegalArgumentException when {@code url} is no RTMP address; the message leaves it out */
    public VideoSender(String url, int width, int height, int framesPerSecond, Listener listener) {
        this(url, width, height, framesPerSecond, listener, DEFAULT_PATIENCE);
    }

    VideoSender(String url, int width, int height, int framesPerSecond, Listener listener, Patience patience) {
        address = RtmpAddress.parse(url);
        this.width = width;
        this.height = height;
        this.framesPerSecond = framesPerSecond;
        this.listener = listener;
        this.patience = patience;
    }

    public void start() {
        thread.start();
    }

    /** Ends the video for its viewers. Safe to call twice, and from any thread. */
    public void stop() {
        synchronized (this) {
            stopped = true;
            waiting.clear();
            notifyAll();
        }
        hangUp();
    }

    /** Takes one buffer of the encoder: a picture, or the SPS and PPS that come before the first. */
    public void submit(byte[] annexB, long presentationTimeUs) {
        final long since = sendingSinceNs;
        if (since != 0 && System.nanoTime() - since > TimeUnit.MILLISECONDS.toNanos(patience.stalledMs)) {
            // A lost network can leave a send waiting for many minutes.
            hangUp();
        }
        final List<byte[]> units = H264.units(annexB);
        boolean keyframe = false;
        final boolean overrun;
        synchronized (this) {
            for (byte[] unit : units) {
                final int type = H264.type(unit);
                if (type == H264.SPS && unit.length >= 4) {
                    sps = unit;
                } else if (type == H264.PPS) {
                    pps = unit;
                } else if (type == H264.SLICE_IDR) {
                    keyframe = true;
                }
            }
            final byte[] data = H264.frame(units);
            if (stopped || data.length == 0 || sps == null || pps == null || (needsKeyframe && !keyframe)) {
                return;
            }
            overrun = !keyframe && !waiting.isEmpty()
                && presentationTimeUs - waiting.peekFirst().timeUs > MAX_WAITING_US;
            if (overrun) {
                waiting.clear();
                needsKeyframe = true;
            } else {
                if (keyframe && needsKeyframe) {
                    waiting.clear();
                }
                needsKeyframe = false;
                waiting.add(new Frame(
                    data, keyframe ? H264.decoderConfiguration(sps, pps) : null, keyframe, presentationTimeUs
                ));
                notifyAll();
            }
        }
        if (overrun) {
            listener.onKeyframeNeeded();
        }
    }

    private void run() {
        long giveUpAtNs = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(patience.firstMs);
        listener.onState(State.CONNECTING);
        while (!isStopped()) {
            Failure failure = Failure.UNREACHABLE;
            final boolean[] live = {false};
            try (RtmpConnection connection = new RtmpConnection(address, this::use)) {
                send(connection, live);
            } catch (RtmpConnection.Refused refused) {
                failure = Failure.REFUSED;
            } catch (IOException | RuntimeException lost) {
                // Tried again below. The message could name the address, so it goes nowhere.
                failure = Failure.UNREACHABLE;
            } finally {
                sendingSinceNs = 0;
            }
            if (live[0]) {
                giveUpAtNs = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(patience.lostMs);
            }
            if (isStopped()) {
                return;
            }
            if (System.nanoTime() - giveUpAtNs >= 0) {
                stop();
                listener.onFailed(failure);
                return;
            }
            if (live[0]) {
                listener.onState(State.RECONNECTING);
            }
            pause();
        }
    }

    private void send(RtmpConnection connection, boolean[] live) throws IOException {
        synchronized (this) {
            waiting.clear();
            needsKeyframe = true;
        }
        listener.onKeyframeNeeded();
        connection.sendMetadata(width, height, framesPerSecond);
        byte[] configuration = null;
        long startUs = 0;
        for (Frame frame = next(); frame != null; frame = next()) {
            sendingSinceNs = System.nanoTime();
            if (frame.keyframe && !Arrays.equals(configuration, frame.configuration)) {
                if (configuration == null) {
                    startUs = frame.timeUs;
                }
                configuration = frame.configuration;
                connection.sendDecoderConfiguration(configuration);
            }
            connection.sendFrame(frame.data, frame.keyframe, Math.max(0, (frame.timeUs - startUs) / 1000));
            sendingSinceNs = 0;
            if (!live[0]) {
                live[0] = true;
                listener.onState(State.LIVE);
            }
        }
    }

    /** Waits for the next frame; null once the sender is stopped. */
    private synchronized Frame next() throws IOException {
        while (waiting.isEmpty() && !stopped) {
            try {
                wait();
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                throw new IOException("Interrupted");
            }
        }
        return stopped ? null : waiting.poll();
    }

    private synchronized void pause() {
        final long untilNs = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(patience.betweenMs);
        long leftMs = patience.betweenMs;
        while (!stopped && leftMs > 0) {
            try {
                wait(leftMs);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                stopped = true;
            }
            leftMs = TimeUnit.NANOSECONDS.toMillis(untilNs - System.nanoTime());
        }
    }

    private synchronized boolean isStopped() {
        return stopped;
    }

    private synchronized void use(Socket opened) throws IOException {
        socket = opened;
        if (stopped) {
            opened.close();
        }
    }

    private void hangUp() {
        final Socket current;
        synchronized (this) {
            current = socket;
            socket = null;
        }
        if (current == null) {
            return;
        }
        // Closing a TLS socket sends a farewell, which must not run on Android's main thread.
        new Thread(() -> {
            try {
                current.close();
            } catch (IOException ended) {
                // It is closed either way.
            }
        }, "rem-video-hang-up").start();
    }
}
