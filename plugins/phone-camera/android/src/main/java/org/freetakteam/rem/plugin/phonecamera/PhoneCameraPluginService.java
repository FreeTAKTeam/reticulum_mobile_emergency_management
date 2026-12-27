package org.freetakteam.rem.plugin.phonecamera;

import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import network.reticulum.emergency.plugin.api.IRemPluginConfigurationCallback;
import network.reticulum.emergency.plugin.api.IRemPluginHost;
import network.reticulum.emergency.plugin.api.RemPluginService;
import network.reticulum.emergency.plugin.video.VideoHost;

/** The connection to REM. {@link CameraActivity} does the rest, and only while it is on screen. */
public final class PhoneCameraPluginService extends RemPluginService {
    static final VideoHost HOST = new VideoHost();

    @Override
    protected Set<String> allowedHostCertificateFingerprints() {
        if (BuildConfig.REM_HOST_FINGERPRINTS.trim().isEmpty()) return Collections.emptySet();
        return new HashSet<>(Arrays.asList(BuildConfig.REM_HOST_FINGERPRINTS.toLowerCase(Locale.ROOT).split(",")));
    }

    @Override
    protected Set<String> allowedHostPackageNames() {
        return Collections.singleton(BuildConfig.REM_HOST_PACKAGE);
    }

    @Override
    protected String getDescriptorJson() {
        return "{\"pluginId\":\"org.freetakteam.rem.plugin.phone_camera\",\"apiMajor\":1,\"apiMinor\":6}";
    }

    @Override
    protected void onPluginStart(IRemPluginHost host, String sessionJson) {
        HOST.start(host);
    }

    @Override
    protected void onPluginStop(String reason) {
        HOST.stop();
    }

    @Override
    protected void onHostEvent(String eventJson) {}

    @Override
    protected void onHostResponse(String responseJson) {
        HOST.onHostResponse(responseJson);
    }

    /** It has no settings page: quality and camera are chosen where they are used. */
    @Override
    protected void onConfigurationRequest(String requestJson, IRemPluginConfigurationCallback callback) {
        try {
            callback.onResponse("{\"type\":\"state\"}");
        } catch (android.os.RemoteException gone) {
            android.util.Log.d("REM.PhoneCamera", "REM closed the plugin settings", gone);
        }
    }

    @Override
    public void onDestroy() {
        HOST.stop();
        super.onDestroy();
    }
}
