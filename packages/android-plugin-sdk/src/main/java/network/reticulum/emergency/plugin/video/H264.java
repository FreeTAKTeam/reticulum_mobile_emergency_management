package network.reticulum.emergency.plugin.video;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;

/** Turns H.264 with start codes, as Android's encoder gives it, into the form that RTMP carries. */
final class H264 {
    static final int SLICE_IDR = 5, SPS = 7, PPS = 8, ACCESS_UNIT_DELIMITER = 9;

    private H264() {}

    /** The units between the start codes, without them. */
    static List<byte[]> units(byte[] annexB) {
        final List<byte[]> units = new ArrayList<>();
        int start = -1;
        int index = 0;
        while (index + 2 < annexB.length) {
            if (annexB[index] == 0 && annexB[index + 1] == 0 && annexB[index + 2] == 1) {
                add(units, annexB, start, index);
                index += 3;
                start = index;
            } else {
                index += 1;
            }
        }
        add(units, annexB, start, annexB.length);
        return units;
    }

    private static void add(List<byte[]> units, byte[] data, int start, int end) {
        if (start < 0) {
            return;
        }
        // The zeros in front of the next start code belong to that code.
        while (end > start && data[end - 1] == 0) {
            end -= 1;
        }
        if (end > start) {
            units.add(java.util.Arrays.copyOfRange(data, start, end));
        }
    }

    static int type(byte[] unit) {
        return unit[0] & 0x1f;
    }

    /** The picture data of one frame, each unit after its length. Empty when there is none. */
    static byte[] frame(List<byte[]> units) {
        final ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (byte[] unit : units) {
            final int type = type(unit);
            if (type == SPS || type == PPS || type == ACCESS_UNIT_DELIMITER) {
                continue;
            }
            out.write(unit.length >>> 24);
            out.write(unit.length >>> 16);
            out.write(unit.length >>> 8);
            out.write(unit.length);
            out.write(unit, 0, unit.length);
        }
        return out.toByteArray();
    }

    /** What a decoder needs before the first frame (AVCDecoderConfigurationRecord). */
    static byte[] decoderConfiguration(byte[] sps, byte[] pps) {
        final ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(1);
        out.write(sps, 1, 3); // Profile, constraints and level.
        out.write(0xff); // Lengths of four bytes.
        out.write(0xe1); // One SPS.
        out.write(sps.length >>> 8);
        out.write(sps.length);
        out.write(sps, 0, sps.length);
        out.write(1);
        out.write(pps.length >>> 8);
        out.write(pps.length);
        out.write(pps, 0, pps.length);
        return out.toByteArray();
    }
}
