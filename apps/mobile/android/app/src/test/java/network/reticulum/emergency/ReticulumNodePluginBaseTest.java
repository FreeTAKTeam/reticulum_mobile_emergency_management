package network.reticulum.emergency;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;

import org.junit.Test;

import java.util.Arrays;

public class ReticulumNodePluginBaseTest {
    @Test
    public void concretePluginInheritsSharedLifecycle() throws Exception {
        assertEquals(
            ReticulumNodeBundledPluginApi.class,
            ReticulumNodePlugin.class.getSuperclass()
        );
        assertEquals(
            ReticulumNodeVideosPluginApi.class,
            ReticulumNodeBundledPluginApi.class.getSuperclass()
        );
        assertEquals(
            ReticulumNodeLibraryPluginApi.class,
            ReticulumNodeVideosPluginApi.class.getSuperclass()
        );
        assertEquals(
            ReticulumNodeChecklistPluginApi.class,
            ReticulumNodeLibraryPluginApi.class.getSuperclass()
        );
        assertEquals(
            ReticulumNodeMapMarkerPluginApi.class,
            ReticulumNodeChecklistPluginApi.class.getSuperclass()
        );
        assertEquals(
            ReticulumNodeAppDataPluginApi.class,
            ReticulumNodeMapMarkerPluginApi.class.getSuperclass()
        );
        assertEquals(
            ReticulumNodeTransportPluginApi.class,
            ReticulumNodeAppDataPluginApi.class.getSuperclass()
        );
        assertEquals(
            ReticulumNodePluginBase.class,
            ReticulumNodeTransportPluginApi.class.getSuperclass()
        );
        assertEquals(
            ReticulumNodePluginBase.class,
            ReticulumNodePlugin.class.getMethod("load").getDeclaringClass()
        );
        assertEquals(
            ReticulumNodePluginBase.class,
            ReticulumNodePluginBase.class.getDeclaredMethod("handleOnResume").getDeclaringClass()
        );
        assertEquals(
            ReticulumNodePluginBase.class,
            ReticulumNodePluginBase.class.getDeclaredMethod("handleOnDestroy").getDeclaringClass()
        );
        assertEquals(
            ReticulumNodeAppDataPluginApi.class,
            ReticulumNodePlugin.class.getMethod("refreshPlugins", PluginCall.class).getDeclaringClass()
        );
        assertEquals(
            ReticulumNodeAppDataPluginApi.class,
            ReticulumNodePlugin.class
                .getMethod("createBlockOnboardingCode", PluginCall.class)
                .getDeclaringClass()
        );
        assertEquals(
            ReticulumNodeMapMarkerPluginApi.class,
            ReticulumNodePlugin.class.getMethod("createMapMarker", PluginCall.class).getDeclaringClass()
        );
        assertEquals(
            ReticulumNodeChecklistPluginApi.class,
            ReticulumNodePlugin.class.getMethod("getChecklists", PluginCall.class).getDeclaringClass()
        );
        assertEquals(
            ReticulumNodeLibraryPluginApi.class,
            ReticulumNodePlugin.class.getMethod("listLibraryItems", PluginCall.class).getDeclaringClass()
        );
        assertEquals(
            ReticulumNodeVideosPluginApi.class,
            ReticulumNodePlugin.class.getMethod("listVideos", PluginCall.class).getDeclaringClass()
        );
        assertEquals(
            ReticulumNodePlugin.class,
            ReticulumNodePlugin.class.getMethod("getEams", PluginCall.class).getDeclaringClass()
        );
    }

    @Test
    public void capacitorDiscoversEveryPublicPluginMethod() throws Exception {
        final long methodCount = Arrays.stream(ReticulumNodePlugin.class.getMethods())
            .filter(method -> method.isAnnotationPresent(PluginMethod.class))
            .count();

        assertEquals(142L, methodCount);
        for (String name : new String[] { "listLocalPropagation", "getLocalPropagationConfig" }) {
            assertTrue(ReticulumNodePlugin.class.getMethod(name, PluginCall.class)
                .isAnnotationPresent(PluginMethod.class));
        }
    }
}
