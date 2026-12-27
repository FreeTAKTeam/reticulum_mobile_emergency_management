package org.freetakteam.rem.plugin.phonecamera;

import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.Surface;
import java.io.IOException;
import java.nio.ByteBuffer;

/** Makes H.264 of what is drawn on its {@link #surface}. */
final class H264Encoder implements AutoCloseable {
    interface Output {
        void onPicture(byte[] annexB, long presentationTimeUs);
    }

    private static final String TAG = "REM.PhoneCamera";
    private static final int KEYFRAME_SECONDS = 2;
    private static final long WAIT_US = 100_000;

    final Surface surface;
    private final MediaCodec codec;
    private final Output output;
    private final Thread thread = new Thread(this::drain, "rem-camera-encoder");
    private volatile boolean closed;

    H264Encoder(PictureGeometry.Dimensions size, VideoQuality quality, Output output) throws IOException {
        this.output = output;
        final MediaFormat format = MediaFormat.createVideoFormat(
            MediaFormat.MIMETYPE_VIDEO_AVC, size.width, size.height
        );
        format.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
        format.setInteger(MediaFormat.KEY_BIT_RATE, quality.kilobitsPerSecond * 1000);
        format.setInteger(MediaFormat.KEY_FRAME_RATE, VideoQuality.FRAMES_PER_SECOND);
        format.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, KEYFRAME_SECONDS);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            // The video server can't pass B-frames on to a viewer.
            format.setInteger(MediaFormat.KEY_MAX_B_FRAMES, 0);
        }
        codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
        Surface input = null;
        try {
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            input = codec.createInputSurface();
            codec.start();
        } catch (RuntimeException unsupported) {
            if (input != null) input.release();
            codec.release();
            throw new IOException("This phone can't encode " + size, unsupported);
        }
        surface = input;
        thread.start();
    }

    void requestKeyframe() {
        final Bundle now = new Bundle();
        now.putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0);
        try {
            if (!closed) codec.setParameters(now);
        } catch (IllegalStateException ended) {
            Log.d(TAG, "The encoder ended before a keyframe was asked for", ended);
        }
    }

    private void drain() {
        final MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        try {
            while (!closed) {
                final int index = codec.dequeueOutputBuffer(info, WAIT_US);
                if (index < 0) continue;
                final ByteBuffer buffer = codec.getOutputBuffer(index);
                if (buffer != null && info.size > 0) {
                    final byte[] data = new byte[info.size];
                    buffer.position(info.offset);
                    buffer.get(data);
                    output.onPicture(data, info.presentationTimeUs);
                }
                codec.releaseOutputBuffer(index, false);
            }
        } catch (IllegalStateException failed) {
            if (!closed) Log.w(TAG, "The encoder failed", failed);
        } finally {
            codec.release();
            surface.release();
        }
    }

    /** Its thread releases the codec, so nothing waits here. */
    @Override
    public void close() {
        closed = true;
    }
}
