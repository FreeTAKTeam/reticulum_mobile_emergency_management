# Phone test: REM with the Phone Camera plugin and Fabric 0.21.0

Your own REM and its data stay as they are. The test REM is an app of its own on a hub of its own.

**Needs:** your Ubuntu machine connected, the phone on USB with USB debugging on, both on the same Wi-Fi, and TCP 1935 plus UDP 8189 open on the machine.

## Set up

1. `check`, then `hub`, `build` and `install`.
2. In the test REM's setup: a call sign, only the TCP server `127.0.0.1:4249`, and **Semi-autonomous** with the hub "UAS test". If the hub isn't in the list yet, pick it later under **Settings > Routing & hubs** and restart the node.
3. Run `team`. In REM, restart the node once more so that it reads its team.

## Send video

1. **Settings > Plugins > Phone Camera**: activate it, and allow "Send live video to your team". *It says Running.*
2. **More > Library > Videos** (in a build without PR 435: **More > Videos**). *Phone Camera is under "Send a video". On a narrow phone, the four tabs are readable.*
3. **Open**, allow the camera, hold the phone sideways. *The preview is the right way up, on the back and on the front camera.*
4. **Send** at Medium. *It says Live within 10 seconds, and RCH shows the video under Files > Videos.*
5. Compare the wall with the phone. *Right way up, not stretched, not mirrored, a few seconds behind at most.*
6. Turn Wi-Fi off for 20 seconds. *It says that it tries again, then Live.*
7. **Stop**. *The video leaves the wall.* Then send again and lock the phone. *The video ends.*
8. Send at High for 10 minutes. *No stop, and the phone doesn't get too hot to hold.*

## Watch video

1. While the phone sends, go back to **Videos** on a second phone, or run `uas-stream-test.sh selftest` for a test picture. *It's in the list.*
2. **Watch**, **Maximize**, back button, **Stop watching**. *Picture within 5 seconds.*

## Chat and pictures on Fabric 0.21.0

1. In RCH's **Chat**, write to the phone. *It arrives in REM's Chat, once.*
2. Answer from REM. The sender must be a saved Inner peer first. *RCH shows it, and REM shows it as delivered.*
3. Upload a photo of about 1 MB in RCH with **Files > Upload Image**. In REM: **Library > RCH > Refresh from hub**, then download and open it. *The picture is whole.*
4. Turn the phone's network off, send a chat, turn it on again. *The chat arrives once.*

## Clean up

`remove` takes both test apps off the phone and stops the hub.
