# Phone Camera plugin

Sends the phone's camera as a live video to the team. REM's **Videos** screen opens it, and RCH's
video wall and REM's **Videos** show what it sends. It has no sound.

For use, see the [user manual](../../docs/userManual.md#send-a-video-from-your-phone). For how a
video gets to the team, see [Live video](../../docs/architecture/live-video.md#sending).

## Needs

- REM with plugin API 1.6, connected to an RCH hub
- An RCH with a MediaMTX video server and a **publish address** that phones reach
- A network on the phone that reaches that address (RTMP, usually TCP 1935)

## How it works

| Class | Does |
|---|---|
| `PhoneCameraPluginService` | Holds the connection to REM |
| `CameraActivity` | The screen: preview, quality, camera, Send and Stop |
| `CameraSource`, `H264Encoder` | Camera2 to the preview and to Android's H.264 encoder |
| `PictureGeometry` | Picks the picture size and how to hold the phone |
| `VideoBroadcast` in the plugin SDK | Asks REM for the address, and sends |

- **It never films unseen.** The camera is open only while the screen is. Leaving it, locking the
  phone or turning the plugin off ends the video.
- **Landscape only.** The encoder gets the picture as the sensor sees it, so turning it for an
  upright phone would need a graphics step in between.
- **Quality** is 360p at 0.4 Mbit/s, 540p at 0.9 or 720p at 2, at up to 30 pictures a second. It is
  chosen before sending. A camera without such a size gives the nearest one.

## Build and test

From `apps/mobile/android`:

```sh
bash ./gradlew -PremHostFingerprints="$REM_HOST_FINGERPRINTS" \
  :phone-camera-plugin:testDebugUnitTest :phone-camera-plugin:assembleDebug
```

`REM_HOST_FINGERPRINTS` is the SHA-256 of the certificate that signed your REM APK. Without it the
plugin refuses REM. `CameraDeviceTest` needs a device or an emulator with a camera, and runs in the
**Plugins** workflow.

A release build needs `apps/mobile/android/phone-camera-keystore.properties`, in the format of the
other plugins.
