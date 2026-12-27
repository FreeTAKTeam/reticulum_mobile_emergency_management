package org.freetakteam.rem.plugin.phonecamera;

import java.util.List;

/** Which picture size to take from a camera, and how to hold the phone so that it is upright. */
final class PictureGeometry {
    static final class Dimensions {
        final int width;
        final int height;

        Dimensions(int width, int height) {
            this.width = width;
            this.height = height;
        }

        private boolean isWide() {
            return Math.abs((double) width / height - 16.0 / 9.0) < 0.03;
        }

        @Override
        public String toString() {
            return width + "x" + height;
        }
    }

    private PictureGeometry() {}

    /** The largest 16:9 size up to {@code maxHeight}; without one the largest that fits, else the smallest. */
    static Dimensions choose(List<Dimensions> offered, int maxHeight) {
        Dimensions best = null;
        for (Dimensions size : offered) {
            if (best == null || isBetter(size, best, maxHeight)) {
                best = size;
            }
        }
        if (best == null) {
            throw new IllegalArgumentException("The camera offers no picture size");
        }
        return best;
    }

    private static boolean isBetter(Dimensions size, Dimensions best, int maxHeight) {
        final boolean fits = size.height <= maxHeight;
        if (fits != best.height <= maxHeight) {
            return fits;
        }
        if (!fits) {
            return size.height < best.height;
        }
        if (size.isWide() != best.isWide()) {
            return size.isWide();
        }
        return size.width * size.height > best.width * best.height;
    }

    /**
     * An encoder gets the picture as the sensor sees it, so the phone has to be held as the sensor
     * is built in. True when that is landscape the other way round.
     *
     * @param landscapeRotation degrees between the phone's natural orientation and landscape
     */
    static boolean needsReverseLandscape(int sensorOrientation, boolean front, int landscapeRotation) {
        final int turn = front ? sensorOrientation + landscapeRotation : sensorOrientation - landscapeRotation;
        return Math.floorMod(turn, 360) == 180;
    }
}
