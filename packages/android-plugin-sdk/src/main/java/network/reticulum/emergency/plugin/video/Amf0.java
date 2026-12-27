package network.reticulum.emergency.plugin.video;

import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** The part of AMF0 that RTMP commands use: numbers, booleans, strings, objects and null. */
final class Amf0 {
    private static final int NUMBER = 0, BOOLEAN = 1, STRING = 2, OBJECT = 3, NULL = 5, UNDEFINED = 6;
    private static final int ECMA_ARRAY = 8, OBJECT_END = 9;
    private static final int MAX_DEPTH = 8;

    private Amf0() {}

    static byte[] encode(Object... values) throws IOException {
        final ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        final DataOutputStream out = new DataOutputStream(bytes);
        for (Object value : values) {
            write(out, value);
        }
        return bytes.toByteArray();
    }

    /** Reads what it knows. A value of another type ends the list, since its length is not known. */
    static List<Object> decode(byte[] data, int offset) throws IOException {
        final DataInputStream in = new DataInputStream(
            new java.io.ByteArrayInputStream(data, offset, data.length - offset)
        );
        final List<Object> values = new ArrayList<>();
        while (in.available() > 0) {
            try {
                values.add(read(in, 0));
            } catch (UnsupportedOperationException unknown) {
                break;
            }
        }
        return values;
    }

    private static void write(DataOutputStream out, Object value) throws IOException {
        if (value == null) {
            out.writeByte(NULL);
        } else if (value instanceof Boolean) {
            out.writeByte(BOOLEAN);
            out.writeBoolean((Boolean) value);
        } else if (value instanceof Number) {
            out.writeByte(NUMBER);
            out.writeDouble(((Number) value).doubleValue());
        } else if (value instanceof Map) {
            out.writeByte(OBJECT);
            for (Map.Entry<?, ?> entry : ((Map<?, ?>) value).entrySet()) {
                writeText(out, String.valueOf(entry.getKey()));
                write(out, entry.getValue());
            }
            writeText(out, "");
            out.writeByte(OBJECT_END);
        } else {
            out.writeByte(STRING);
            writeText(out, value.toString());
        }
    }

    private static void writeText(DataOutputStream out, String text) throws IOException {
        final byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > 0xffff) {
            throw new IOException("Text is too long for the video server");
        }
        out.writeShort(bytes.length);
        out.write(bytes);
    }

    private static Object read(DataInputStream in, int depth) throws IOException {
        final int type = in.readUnsignedByte();
        switch (type) {
            case NUMBER: return in.readDouble();
            case BOOLEAN: return in.readBoolean();
            case STRING: return readText(in);
            case NULL: case UNDEFINED: return null;
            case ECMA_ARRAY: in.readInt(); return readObject(in, depth);
            case OBJECT: return readObject(in, depth);
            default: throw new UnsupportedOperationException("AMF0 type " + type);
        }
    }

    private static Map<String, Object> readObject(DataInputStream in, int depth) throws IOException {
        if (depth >= MAX_DEPTH) {
            throw new IOException("The video server's answer is nested too deeply");
        }
        final Map<String, Object> object = new LinkedHashMap<>();
        while (true) {
            final String key = readText(in);
            if (key.isEmpty()) {
                in.readUnsignedByte();
                return object;
            }
            object.put(key, read(in, depth + 1));
        }
    }

    private static String readText(DataInputStream in) throws IOException {
        final byte[] bytes = new byte[in.readUnsignedShort()];
        in.readFully(bytes);
        return new String(bytes, StandardCharsets.UTF_8);
    }
}
