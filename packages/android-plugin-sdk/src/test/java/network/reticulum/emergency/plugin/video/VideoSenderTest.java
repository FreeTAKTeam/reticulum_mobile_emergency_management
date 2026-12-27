package network.reticulum.emergency.plugin.video;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.Arrays;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

public final class VideoSenderTest {
    private static final byte[] PARAMETERS = {
        0, 0, 0, 1, 0x67, 0x42, (byte) 0xc0, 0x1e, 1, 0, 0, 0, 1, 0x68, (byte) 0xce, 2,
    };

    private final BlockingQueue<Object> events = new LinkedBlockingQueue<>();
    private final VideoSender.Listener listener = new VideoSender.Listener() {
        @Override public void onState(VideoSender.State state) { events.add(state); }
        @Override public void onKeyframeNeeded() { events.add("keyframe"); }
        @Override public void onFailed(VideoSender.Failure failure) { events.add(failure); }
    };
    private FakeVideoServer server;
    private VideoSender sender;

    @Before
    public void startServer() throws Exception {
        server = new FakeVideoServer();
    }

    @After
    public void stop() throws Exception {
        if (sender != null) sender.stop();
        server.close();
    }

    private void send(String url, long firstMs, long lostMs, long stalledMs) {
        sender = new VideoSender(url, 640, 360, 30, listener, new VideoSender.Patience(firstMs, lostMs, 20, stalledMs));
        sender.start();
    }

    /** A picture with a unit of this many bytes, all of them {@code fill}. */
    private static byte[] picture(boolean keyframe, int bytes, int fill) {
        final byte[] data = new byte[bytes + 4];
        Arrays.fill(data, (byte) fill);
        data[0] = data[1] = data[2] = 0;
        data[3] = 1;
        data[4] = (byte) (keyframe ? 0x65 : 0x41);
        return data;
    }

    private void expect(Object... expected) throws InterruptedException {
        for (Object event : expected) {
            assertEquals(event, events.poll(5, TimeUnit.SECONDS));
        }
    }

    @Test
    public void aVideoArrivesWholeFromItsFirstKeyframe() throws Exception {
        send(server.url("r3v-01?user=rch&pass=k"), 5_000, 5_000, 5_000);
        expect(VideoSender.State.CONNECTING, "keyframe");
        sender.submit(PARAMETERS, 0);
        sender.submit(picture(false, 50, 9), 1_000);
        sender.submit(picture(true, 10_000, 7), 40_000);
        sender.submit(picture(false, 60, 8), 73_000);
        expect(VideoSender.State.LIVE);

        final byte[] configuration = server.nextVideo().body;
        assertArrayEquals(new byte[] {0x17, 0, 0, 0, 0}, Arrays.copyOf(configuration, 5));
        assertArrayEquals(
            H264.decoderConfiguration(new byte[] {0x67, 0x42, (byte) 0xc0, 0x1e, 1}, new byte[] {0x68, (byte) 0xce, 2}),
            Arrays.copyOfRange(configuration, 5, configuration.length)
        );
        final FakeVideoServer.Message key = server.nextVideo();
        assertArrayEquals(new byte[] {0x17, 1, 0, 0, 0, 0, 0, 0x27, 0x10, 0x65, 7}, Arrays.copyOf(key.body, 11));
        assertEquals(10_009, key.body.length);
        assertEquals(0, key.timeMs);
        final FakeVideoServer.Message next = server.nextVideo();
        assertArrayEquals(new byte[] {0x27, 1, 0, 0, 0, 0, 0, 0, 60, 0x41, 8}, Arrays.copyOf(next.body, 11));
        assertEquals(33, next.timeMs);

        final Map<?, ?> connect = (Map<?, ?>) server.commands.take().get(2);
        assertEquals("r3v-01?user=rch&pass=k", connect.get("app"));
        server.commands.take();
        assertEquals("", server.commands.take().get(3));
    }

    @Test
    public void aLostConnectionComesBackWithAKeyframeAndANewClock() throws Exception {
        send(server.url("uas/one?k=1"), 5_000, 5_000, 5_000);
        expect(VideoSender.State.CONNECTING, "keyframe");
        sender.submit(PARAMETERS, 0);
        sender.submit(picture(true, 100, 1), 0);
        expect(VideoSender.State.LIVE);
        server.nextVideo();
        server.nextVideo();
        server.client.close();
        for (int turn = 1; !events.contains(VideoSender.State.RECONNECTING); turn++) {
            assertTrue("the loss was not seen", turn < 200);
            sender.submit(picture(false, 100, 2), turn * 33_000L);
            Thread.sleep(10);
        }
        expect(VideoSender.State.RECONNECTING, "keyframe");
        server.video.clear();
        sender.submit(picture(true, 100, 3), 9_000_000);
        expect(VideoSender.State.LIVE);
        assertEquals("the configuration comes again", 0, server.nextVideo().body[1]);
        assertEquals(0, server.nextVideo().timeMs);
    }

    @Test
    public void aRefusalIsToldFromAServerThatDoesNotAnswer() throws Exception {
        for (FakeVideoServer.Behaviour no : new FakeVideoServer.Behaviour[] {
            FakeVideoServer.Behaviour.REFUSE, FakeVideoServer.Behaviour.HANG_UP,
        }) {
            server.behaviour = no;
            send(server.url("r3v-01"), 150, 150, 5_000);
            expect(VideoSender.State.CONNECTING, VideoSender.Failure.REFUSED);
        }
        final String gone = server.url("r3v-01");
        server.close();
        send(gone, 150, 150, 5_000);
        expect(VideoSender.State.CONNECTING, VideoSender.Failure.UNREACHABLE);
    }

    @Test
    public void anAddressThatOpensLateIsTriedAgain() throws Exception {
        server.behaviour = FakeVideoServer.Behaviour.HANG_UP;
        send(server.url("r3v-01"), 5_000, 5_000, 5_000);
        Thread.sleep(100);
        server.behaviour = FakeVideoServer.Behaviour.TAKE;
        expect(VideoSender.State.CONNECTING, "keyframe");
    }

    @Test
    public void aNetworkThatStallsNeitherBlocksTheEncoderNorKeepsOldPictures() throws Exception {
        server.behaviour = FakeVideoServer.Behaviour.STOP_READING;
        send(server.url("r3v-01"), 5_000, 5_000, 300);
        expect(VideoSender.State.CONNECTING, "keyframe");
        sender.submit(PARAMETERS, 0);
        // More than the buffers of a socket hold, at a pace that the sender follows while it can.
        for (int index = 0; index < 150; index++) {
            final long started = System.nanoTime();
            sender.submit(picture(index == 0, 400_000, 1), index * 33_000L);
            assertTrue("submit waited", System.nanoTime() - started < 1_000_000_000L);
            Thread.sleep(3);
        }
        expect(VideoSender.State.LIVE);
        assertTrue("old pictures were kept", events.contains("keyframe"));
        for (int turn = 0; !events.contains(VideoSender.State.RECONNECTING); turn++) {
            assertTrue("the stall was not ended", turn < 200);
            sender.submit(picture(false, 100, 2), 5_000_000 + turn * 33_000L);
            Thread.sleep(10);
        }
    }

    @Test
    public void afterStopNothingIsToldOrSent() throws Exception {
        send(server.url("r3v-01"), 5_000, 5_000, 5_000);
        expect(VideoSender.State.CONNECTING, "keyframe");
        sender.stop();
        sender.submit(PARAMETERS, 0);
        sender.submit(picture(true, 100, 1), 0);
        assertNull(events.poll(200, TimeUnit.MILLISECONDS));
        assertTrue(server.video.isEmpty());
    }

    @Test
    public void addressesAreReadAsVideoServersReadThem() {
        final RtmpAddress two = RtmpAddress.parse("rtmps://[::1]/live/uas/one?user=a&pass=b");
        assertEquals("live/uas", two.app);
        assertEquals("one?user=a&pass=b", two.streamName);
        assertEquals("::1", two.socketHost());
        assertEquals("rtmps://[::1]:443/live/uas", two.appUrl());
        assertFalse(two.toString().contains("pass"));
        for (String bad : new String[] {"http://host/a", "rtmp://host", "rtmp:///a", "secret key", "", null}) {
            try {
                RtmpAddress.parse(bad);
                throw new AssertionError("taken: " + bad);
            } catch (IllegalArgumentException expected) {
                assertEquals("Not a video server address", expected.getMessage());
            }
        }
    }
}
