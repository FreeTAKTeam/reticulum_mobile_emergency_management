package network.reticulum.emergency.plugin.video;

import java.io.IOException;

/**
 * One live video from start to end: asks REM for an address, sends the pictures there and tells the
 * hub when it is over. A plugin only supplies H.264, whether from a camera, binoculars or a night
 * vision device. Use a new one for each video.
 */
public final class VideoBroadcast {
    public enum State { ASKING, CONNECTING, LIVE, RECONNECTING }

    /** Called on threads of this class. */
    public interface Listener {
        void onState(State state);

        void onKeyframeNeeded();

        /** It ended by itself; {@link VideoReason#explain} has the words. Not called after {@link #stop}. */
        void onEnded(String reason);
    }

    private final VideoHost host;
    private final String device;
    private final String name;
    private final int width;
    private final int height;
    private final int framesPerSecond;
    private final Listener listener;
    private final Thread asking = new Thread(this::ask, "rem-video-ask");
    private VideoSender sender;
    private String streamId;
    private VideoHost.Team team;
    /** The encoder gives SPS and PPS once, often before the hub answers. */
    private byte[] header;
    private boolean stopped;

    /**
     * @param device what the hub shows it as: {@code camera}, {@code binox}, {@code nightVision} or {@code drone}
     * @param name up to 24 bytes, or null to name the video after the person who uses REM
     */
    public VideoBroadcast(
        VideoHost host, String device, String name, int width, int height, int framesPerSecond, Listener listener
    ) {
        this.host = host;
        this.device = device;
        this.name = name;
        this.width = width;
        this.height = height;
        this.framesPerSecond = framesPerSecond;
        this.listener = listener;
    }

    public void start() {
        host.setOnStopped(() -> end(VideoReason.NO_HOST));
        asking.start();
    }

    /** Who can watch, or null before the hub gave an address. */
    public synchronized VideoHost.Team team() {
        return team;
    }

    /** Takes one buffer of the encoder, with start codes. Until there is an address it keeps only SPS and PPS. */
    public void submit(byte[] annexB, long presentationTimeUs) {
        final VideoSender current;
        synchronized (this) {
            current = sender;
            if (current == null) {
                for (byte[] unit : H264.units(annexB)) {
                    if (H264.type(unit) == H264.SPS) header = annexB;
                }
            }
        }
        if (current != null) {
            current.submit(annexB, presentationTimeUs);
        }
    }

    /** Ends the video. Safe to call twice, and from any thread. */
    public void stop() {
        finish();
    }

    private void end(String reason) {
        if (finish()) {
            listener.onEnded(reason);
        }
    }

    private boolean finish() {
        final VideoSender current;
        final String ended;
        synchronized (this) {
            if (stopped) {
                return false;
            }
            stopped = true;
            current = sender;
            ended = streamId;
        }
        host.setOnStopped(null);
        if (Thread.currentThread() != asking) {
            asking.interrupt();
        }
        if (current != null) {
            current.stop();
        }
        if (ended != null) {
            host.unpublish(ended);
        }
        return true;
    }

    private void ask() {
        tell(State.ASKING);
        final VideoHost.Address address;
        try {
            address = host.requestAddress(device, name);
        } catch (VideoHost.Refused refused) {
            end(refused.reason);
            return;
        } catch (IOException | InterruptedException failed) {
            end(VideoReason.HOST_ERROR);
            return;
        }
        final VideoSender ready;
        try {
            ready = new VideoSender(address.url, width, height, framesPerSecond, new Sending());
        } catch (IllegalArgumentException unusable) {
            host.unpublish(address.streamId);
            end(VideoReason.HOST_ERROR);
            return;
        }
        synchronized (this) {
            if (!stopped) {
                streamId = address.streamId;
                team = address.team;
                sender = ready;
                if (header != null) {
                    ready.submit(header, 0);
                }
                ready.start();
                return;
            }
        }
        // Stopped while the hub was answering: nobody will use the address.
        host.unpublish(address.streamId);
    }

    private void tell(State state) {
        synchronized (this) {
            if (stopped) {
                return;
            }
        }
        listener.onState(state);
    }

    private final class Sending implements VideoSender.Listener {
        @Override
        public void onState(VideoSender.State state) {
            tell(State.valueOf(state.name()));
        }

        @Override
        public void onKeyframeNeeded() {
            listener.onKeyframeNeeded();
        }

        @Override
        public void onFailed(VideoSender.Failure failure) {
            end(failure == VideoSender.Failure.REFUSED ? VideoReason.WITHDRAWN : VideoReason.UNREACHABLE);
        }
    }
}
