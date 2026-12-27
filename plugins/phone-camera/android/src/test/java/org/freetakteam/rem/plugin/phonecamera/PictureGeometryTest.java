package org.freetakteam.rem.plugin.phonecamera;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.List;
import org.junit.Test;

public final class PictureGeometryTest {
    private static String choose(int maxHeight, int... offered) {
        final List<PictureGeometry.Dimensions> sizes = new ArrayList<>();
        for (int index = 0; index < offered.length; index += 2) {
            sizes.add(new PictureGeometry.Dimensions(offered[index], offered[index + 1]));
        }
        return PictureGeometry.choose(sizes, maxHeight).toString();
    }

    @Test
    public void theLargestWideSizeThatFitsWins() {
        final int[] phone = {4032, 3024, 1920, 1080, 1440, 1080, 1280, 720, 960, 720, 960, 540, 640, 480, 640, 360, 320, 240};
        assertEquals("1280x720", choose(720, phone));
        assertEquals("960x540", choose(540, phone));
        assertEquals("640x360", choose(360, phone));
    }

    @Test
    public void aCameraWithoutAWideOrSmallSizeStillWorks() {
        assertEquals("640x480", choose(540, 1280, 960, 640, 480, 320, 240));
        assertEquals("1280x720", choose(360, 1920, 1080, 1280, 720));
        // Not exactly 16:9, and close enough.
        assertEquals("864x480", choose(540, 720, 480, 864, 480));
    }

    @Test
    public void thePhoneIsHeldAsItsSensorIsBuiltIn() {
        assertFalse("usual back camera", PictureGeometry.needsReverseLandscape(90, false, 90));
        assertTrue("back camera built in upside down", PictureGeometry.needsReverseLandscape(270, false, 90));
        assertFalse("usual front camera", PictureGeometry.needsReverseLandscape(270, true, 90));
        assertTrue("front camera built in upside down", PictureGeometry.needsReverseLandscape(90, true, 90));
        assertFalse("tablet", PictureGeometry.needsReverseLandscape(0, false, 0));
    }
}
