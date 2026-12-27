package org.freetakteam.rem.plugin.phonecamera;

/** How much of the network a video takes. The sizes are what fits a phone's 16:9 picture. */
enum VideoQuality {
    LOW("Low", 360, 400),
    MEDIUM("Medium", 540, 900),
    HIGH("High", 720, 2000);

    static final int FRAMES_PER_SECOND = 30;

    final String label;
    final int height;
    final int kilobitsPerSecond;

    VideoQuality(String label, int height, int kilobitsPerSecond) {
        this.label = label;
        this.height = height;
        this.kilobitsPerSecond = kilobitsPerSecond;
    }

    int megabytesPerHour() {
        return kilobitsPerSecond * 3600 / 8 / 1000;
    }

    VideoQuality next() {
        return values()[(ordinal() + 1) % values().length];
    }

    static VideoQuality named(String name) {
        for (VideoQuality quality : values()) {
            if (quality.name().equals(name)) {
                return quality;
            }
        }
        return MEDIUM;
    }
}
