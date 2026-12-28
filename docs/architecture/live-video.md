# Live video

REM lists and plays the live videos of its team. The videos come from drones,
binoculars, night vision or cameras, and go through a video server
([MediaMTX](https://mediamtx.org)) that RCH controls. LXMF only carries what
exists and how to connect. The picture never goes over LXMF.

The hub's side is in RCH's
[video-server.md](https://github.com/FreeTAKTeam/Reticulum-Community-Hub/blob/main/docs/video-server.md),
and the announcement format in R3AKT's
[r3v-video.md](https://github.com/FreeTAKTeam/R3AKT/blob/main/docs/architecture/r3v-video.md).

## Ownership

| Layer | Owns |
|---|---|
| R3AKT `r3akt-video` | The announcement format (R3V/1), shared by RCH, REM and R3AKT UAS |
| Rust `app_state/videos.rs` | `rem_videos` and `rem_video_requests`: what is live, how old the hub's word is, what became of a request |
| Rust `runtime/video_receive.rs` | Announcements (field 13) and answers (field 10), from the configured hub only |
| Rust `node/videos.rs` | Requests to the hub, and whether an IP connection is up |
| JNI `videos_api.rs`, Java `ReticulumNodeVideosPluginApi` | JSON calls: list, refresh, request to watch, take its answer |
| Vue `VideosView`, `LiveVideoPlayer`, `videosStore`, `useLiveVideo` | The Videos tab of the Library, the WebRTC connection and the words for each state |

## What is live

- A start adds a video or changes it, and an end removes it. Both carry a revision of the hub. REM ignores one that is not higher than what it knows, because messages can arrive late, twice or in the wrong order.
- The hub's word is good for 30 minutes from when it was sent. After that the video reads "Not confirmed since 14:20", because it may well be live. After a day without word REM forgets it.
- `mission.video.list` confirms the videos in the answer. If the answer holds all of them, a video that is missing has ended, unless it was announced after REM asked.
- REM asks for the list by itself 20 seconds after a start, if an interface other than a radio is up. Otherwise it asks when the person opens the Videos tab or presses Refresh.
- Without a hub, or in Autonomous mode, there are no videos and REM asks nobody.

## Watching

1. The person presses **Watch**. Nothing plays by itself.
2. The player makes a WebRTC offer with all of the phone's addresses, and `mission.video.play` takes it to the hub.
3. The hub answers with the video server's WebRTC answer. REM gives it to the player once and deletes it.
4. The player connects to the video server. The phone needs a network that reaches it, so over a radio alone **Watch** is off.

- One video plays at a time. It can fill the screen. It stops when the app goes to the background and connects again when it comes back.
- A picture that stands still for 4 seconds is marked as frozen. After 6 seconds the player connects again, up to 3 times.
- Without a first picture after 10 seconds the player says whether the video server can't be reached or sends nothing.
- A request to watch has 45 seconds, since the hub drops one that is older than 30. A list has 2 minutes.

The player is part of REM and runs in its WebView, so it needs no extra app. Only the offer and the answer cross to native code, so a player in a plugin could use the same two calls.

## Notifications

A new live video is notified once per start: by the app while it is on screen, by the Android service otherwise. Essential mode has no Videos screen and mutes the first kind.

## Sending

A plugin has the picture, and REM has the connection to the hub. So REM asks for the address, and the plugin sends there by itself.

1. The person opens a plugin's own screen from **Videos** and presses **Send** there.
2. The plugin asks REM with `video.publish` (plugin API 1.6). REM names the video after the person, adds the active team and sends `mission.video.publish` to the hub.
3. The hub answers with an RTMP address for this device alone. It holds a key. REM gives it to the plugin once, deletes it, and never logs or shows it.
4. The plugin sends H.264 to the video server. The hub sees it arrive and tells the team.
5. At the end the plugin says `video.unpublish`, so the video ends for the team at once.

- The plugin SDK has all of this but the picture: [`VideoBroadcast`](../../packages/android-plugin-sdk/README.md#live-video) asks, sends over RTMP or RTMPS, leaves out old pictures on a slow network and connects again. It uses no library. Phone Camera is the first plugin with it; ATN BinoX and night vision can use the same.
- The hub lets everyone in a team send, unless its operator revoked that. A hub older than RCH's #441 needs the right `mission.video.publish` first.
- REM needs no network for this. The plugin does, and says so when it can't reach the video server.

## Not there yet

- Plugins for ATN BinoX and night vision.
- Sound, and a video that goes on while another app is on screen.
- iOS and the web build: the calls are native and only Android has them.
