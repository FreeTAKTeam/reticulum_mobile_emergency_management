# REM Android Plugin SDK

REM Android plugins are independently installed APKs. They expose a bound service through the
versioned AIDL contract in this AAR; REM discovers that service, verifies the package signing
certificate, asks the operator to trust the publisher, and grants only explicitly approved REM
capabilities.

The current host API is `1.6`; REM negotiates the minor at bind time. Plugin processes do not
receive raw Reticulum or LXMF objects. They submit structured requests to the host and receive
asynchronous responses identified by a request ID, plus host events such as map session events.
API 1.2 adds map markers, the symbol catalog and the observer fix; API 1.3 adds operator-selected
map sessions (see the Map API section of the guide).

## Live video

API 1.6 lets a plugin send a live video to the team. `network.reticulum.emergency.plugin.video` has
what every such plugin needs: it asks REM for the address, sends H.264 over RTMP or RTMPS, and
connects again after a loss. A plugin supplies the pictures.

```java
// One for the process. The plugin service passes on onPluginStart, onPluginStop and onHostResponse.
static final VideoHost HOST = new VideoHost();

VideoBroadcast video = new VideoBroadcast(HOST, "binox", null, 1280, 720, 30, listener);
video.start();
video.submit(annexB, presentationTimeUs); // Every buffer of the encoder, the first included.
video.stop();
```

Use baseline H.264 without B-frames, since viewers' browsers can't play those. Make a keyframe when the listener asks for one. `VideoReason.explain`
has the words for a video that ended by itself. `plugins/phone-camera` is the reference.

See [`docs/plugins/android-plugin-system.md`](../../docs/plugins/android-plugin-system.md) for the
manifest, lifecycle, configuration, signing, and wire contracts.

Plugin services subclass `RemPluginService` and must configure both
`allowedHostPackageNames()` and `allowedHostCertificateFingerprints()`. Release builds should
source the REM host identity from local or CI signing configuration; a developer build may add
an explicit local debug fingerprint.
