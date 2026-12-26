# Vehicle HUD

Vehicle HUD shows REM markers, events and chat on a phone lying on the dashboard, read
directly or as a reflection in the windshield. For setup and use, see the
[user manual](../userManual.md#vehicle-hud).

It is a display aid. It has no road-use certification, and its legibility on real glass has
not been measured. See [what still needs a phone and a vehicle](#physical-device-tests).

## Why it is built in

APK plugins run in their own process. They cannot add a Vue screen, and they cannot read
the operator's chat ([Android plugin system](android-plugin-system.md)). The HUD needs both,
so it ships inside REM. It is listed in **Settings > Plugins** under **Built into REM**, is off
until activated, and is loaded only when opened. It is available in Full mode only.

## What it reuses

| Need | Existing REM part |
| --- | --- |
| Markers, names, symbols, colours | `mapMarkersStore` records, `mapMarkerIcons.ts`, `mapMarkerPresentation.ts` |
| Events and MECP wording | `eventsStore`, with a new `incomingRecords` list that leaves out the operator's own |
| Chat | `messagingStore`, with a new `inboundMessages` list |
| Position, speed, course | `telemetryService` and `TelemetryLocationPlugin`, with a new continuous watch |
| Settings pages, save bar, leave dialog | `SettingsPage`, `SettingsSaveBar`, `useSettingsDraft` |

No Rust, LXMF, Fabric, RCH or wire format changed, and no dependency was added. The position
watch only feeds this screen: it does not store or publish anything, and telemetry
publishing keeps its own settings.

[Glow HUD](https://github.com/mujtabachang/glow-hud) (MIT) was the reference for the black
background, vertical mirroring, window-only brightness and lowering other audio during
speech. No code was copied.

## Structure

| Part | Files under `apps/mobile/src` |
| --- | --- |
| Screen | `views/VehicleHudView.vue`, `components/hud/*` |
| Settings | `views/settings/SettingsVehicleHudView.vue`, `utils/hudSettings.ts` |
| Navigation maths, no side effects | `utils/hudNavigation.ts` |
| Card selection, speech queue | `utils/hudFeed.ts`, `utils/hudSpeech.ts` |
| Live data, or demo data | `composables/useHudSource.ts`, `composables/useHudDemoSource.ts` |
| Android bridge | `services/vehicleHud.ts` |

The Android side is `VehicleHudPlugin`, which delegates to `HudWindow` (full screen,
landscape, screen on, brightness), `HudLightSensor`, `HudCompassSensor` and `HudSpeaker`. Leaving the HUD
restores the previous orientation, brightness, system bars and screen timeout. Brightness is
changed for REM's window only, never in the phone's settings. While the HUD is open, Android's
font size setting is not applied, because HUD text is already sized to fill the screen.

## Rules

**Heading.** The first available source wins, and the screen names it:

1. GPS course, at 5 km/h or more.
2. The last GPS course, for up to 120 seconds after stopping.
3. The phone's compass, corrected to true north. It is marked unreliable when it is
   uncalibrated, when the magnetic field is abnormal, or when declination is unknown.
4. None. The compass and markers are not drawn.

The compass takes "forward" from the phone's top edge and its screen normal, so flat,
tilted and upright mounts all work.

**Position.** A fix is fresh for 5 seconds. From 5 to 60 seconds, markers are dimmed and
speed and ETA are hidden. After that the position counts as missing. Speed is also hidden
when accuracy is worse than 50 m.

**Markers.** Distance is Haversine. The horizontal position is
`width / 2 + (relative bearing / field of view) × width`. The nearest marker claims a free
label row first, and a label that fits in neither of the two rows is left out. ETA is
distance divided by speed in a straight line, shown with `~`, and hidden below 5 km/h.

**Daylight.** The phone's light sensor picks one of three levels. A brighter level needs 2
seconds of steady light and a darker one 5 seconds, so street lights and short shadows do
nothing.

| Level | Starts | Ends below | Effect |
| --- | --- | --- | --- |
| Night | | | The chosen colour and brightness |
| Daylight | 800 lux | 300 lux | Full brightness, white and bold; severity stays on the card's bar and icon |
| Direct sun | 6000 lux | 5000 lux | As daylight, with brightness handed to Android |

An app can request only the normal maximum. Android keeps the panel's extra sunlight range for
its own Adaptive brightness: on a Pixel 7 (Android 17) that is 1000 nits instead of 500, for at
most 5 minutes in every 30. When Adaptive brightness is off, the HUD stays at the normal
maximum. A phone without a light sensor stays at the night level.

**Cards.** A Mayday (MECP red) holds the event card for up to 15 minutes over newer routine
events. Unless fading is off, cards disappear after the configured time.

**Speech.** Critical events go first and interrupt routine speech, which is not resumed.
Each item is spoken once, and history from before the HUD opened is never read out. A marker
can be announced again only after it has been left behind by 1.5 times the announcement
distance. If the phone has no usable voice, the HUD keeps working without speech.

## Demo mode

`/hud?demo=1` plays a two-minute synthetic drive, labelled **DEMO** on screen. It never
touches the stores, GPS or network. It exists in development builds, or in a build made with
`VITE_HUD_DEMO=1`. Normal production builds do not contain it.

```bash
npm run web:dev
```

## Automated tests

```bash
npm run test:unit
npx playwright test e2e/vehicle-hud.spec.ts
```

`VehicleHudDeviceTest` covers the native side and runs with
`./gradlew :app:testDebugUnitTest` from `apps/mobile/android`.

## Limitations

- A phone compass is often wrong inside a car. Trust the heading once the vehicle moves.
- Android pop-up notifications still appear over the HUD. Use Do Not Disturb.
- The floating SOS button is hidden while the HUD is open. Leave the HUD to use it.
- The HUD ignores the map's marker visibility setting.
- In a browser there is no compass, speech, screen lock control or orientation lock.
- Only straight-line distance and time are known. There is no road routing.

## Physical device tests

The demo was tried in a vehicle on 26 December 2026 and worked, before the daylight mode was
added. The detailed checks below are still open. Do them parked, or with a passenger operating the phone.

1. Lay the phone flat, top edge toward the windshield. Mirrored text must read correctly in
   the glass, by day and by night.
2. In direct sun, check that the HUD turns white and gets brighter, stays readable after more
   than 5 minutes, and returns to normal in a garage or tunnel.
3. Check that the landscape side is right, and stays right when the phone is laid flat.
4. Compare the parked compass with a known direction, flat and in a tilted mount.
5. Drive a known route: check speed, course, marker side and the change from compass to GPS.
6. Go through a tunnel: values must dim, then disappear, then recover.
7. Play music and receive a call during speech: music must lower and recover, and speech
   must stay silent during the call.
8. Leave with the button and with Back: brightness, rotation, system bars and screen timeout
   must return to normal.
9. Run for an hour on charge in sunlight and check heat and battery.
