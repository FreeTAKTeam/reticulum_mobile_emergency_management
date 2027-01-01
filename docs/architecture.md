# Event And Telemetry Flow Architecture

For the current Rust, Android, NodeStore, node-client, and Vue module ownership
boundaries, see [`runtime-modules.md`](runtime-modules.md). The executable
responsiveness and source-size invariants described there apply to every flow
in this document.

This diagram shows the end-to-end mobile event replication flow over LXMF, including local creation, peer LXMF destination resolution, Community Hub-compatible mission payload transport, receiver-side application, and acknowledgement handling.

Current mobile behavior differs from the older store-centric sketch below in two important ways:
- Rust now owns local `upsert_eam` and `upsert_event` replication scheduling. The Vue stores persist locally by calling the native command surface; Rust immediately selects mission-capable peer targets and enqueues LXMF sends.
- When an EAM is created without explicit `team_member_uid` or `team_uid`, Rust fills the member linkage from the local identity and the currently active canonical team before persisting and replicating the record.
- The Rust runtime restores saved peers into the managed set during startup before the first status/peer snapshot is exposed to the app, so immediate post-launch sends use intentional peers instead of waiting for later TypeScript auto-connect work.
- Saved peers persist a durable route profile when one is known: canonical LXMF delivery destination, identity, REM capability app data, display name, route timestamp, and hop count. The runtime can rebuild a stale saved peer from that profile after restart or missed announces, which lets propagation planning target the peer without waiting for a fresh peer snapshot.
- Event and EAM replication use intentional native fanout: they never target merely discovered peers, and each recipient has an independent immutable LXMF wire. A missing open link does not establish that the recipient is offline. Eligible chat, events, EAM, checklists and latest-fix telemetry try bounded direct delivery, then use compiled LXMF-rs local custody and relay recovery. SOS and community-status retain their dedicated routing policies. See [local propagation](architecture/local-propagation.md) for custody, recovery and the remaining constrained-retrieval gate.
- RCH compatibility is mode-driven. `Autonomous` preserves local discovery/direct fanout. `SemiAutonomous` periodically refreshes a TEAM-scoped hub directory by sending `rem.registry.team_peers.list` in LXMF `FIELD_COMMANDS (0x09)` to the selected RCH. The latest successful directory is a local membership allowlist: routing intersects it with locally observed announce/link state instead of trusting hub presence labels or querying the hub during each send. Refresh failures retain the last successful directory; a node that has never received a valid directory still fails closed for RCH-owned recipients. In `Connected`, local members still use their direct routes while the same-color RCH roster is sent through the selected hub; an `effective_connected_mode=true` hub response temporarily applies that split routing to `SemiAutonomous`.
- In `SemiAutonomous` and `Connected`, the RCH hub's LXMF delivery destination is maintained infrastructure rather than a team-membership Link: REM announces when a relay-capable (non-RNode) interface comes up (at most once a minute, besides the 0/10/30 s startup burst and the periodic announce), keeps the hub in the `[link][maintain]` desired set (path request first, same backoff and LoRa-only exclusion as other managed Links), and lets a `DirectOnly` send with no current route request a path and wait up to 12 s for the path response before failing. `Autonomous` is unchanged. See `crates/reticulum_mobile/src/runtime/hub_presence.rs`.
- SOS uses the same numeric LXMF command slot in this repo: `FIELD_COMMANDS (0x09)`. The shared Rust constants are the source of truth, and the runtime separates SOS from RCH by envelope keys (`sos_state` / `incident_id` vs `command_type` / `command_id`). The earlier SOS note that said `FIELD_COMMANDS (0x06)` is stale for the current REM/RCH wire contract.

## Community Foundation Contracts

Rust owns the household, circle, onboarding, and power-policy rules. Android and
the node-client carry typed values across the boundary; Vue renders native
projections and invokes native commands. They do not sign onboarding data,
canonicalize its wire representation, decide whether an outbound class is
allowed, or reinterpret a community record as an Emergency Action Message.

### Household status and B04

A household profile contains a stable 16-hex-character household ID, a display
name, adult/child/pet counts, up to five role badges, one of `all_home`,
`one_missing`, `evacuated`, or `needs_help`, and a preferred map layer. A
profile is never stored empty: Rust fills a blank name with the standard
`Household <call sign>` and a blank ID with the first 16 hex characters of the
node's own app destination as soon as the identity is known (on save, on read,
on publish, and on Block Code import). Only an ID typed by the operator is
validated for shape. Rejections carry a field-naming reason through the bridge
error context, and the app's save verification accepts the defaults the runtime
filled in. A status
publish creates one Rust-owned `event.create` projection in mission
`rem-community`, with topic `rem.community-status.v1` and a stable UID derived
from the sender identity. Its body starts with `MECP/2/B04`, carries a matching
`#HH_<household-id>` tag, and contains the canonical `REMCS1` payload. B04 is a
community beacon/event record; it is not an EAM and never enters EAM storage.

The receiver rejects malformed tags, unsupported versions, records more than
five minutes in the future, records older than seven days, and same-or-older
replays for the stable sender UID. Newer records replace older records. Because
the projection is persisted as an event, the existing event replay/sync path
also makes the latest accepted household state available to a late joiner.

### SOS beacon events (B01 / B03)

When an SOS becomes active, Rust (`node/sos_events.rs`) stores and replicates an
ordinary `mission.registry.log_entry.upsert` event in the default mission with
body `MECP/0/B01 #SOS_<incident>`. When an active SOS is deactivated it posts
`MECP/2/B03 #SOS_<incident>`. The UIDs are `rem-sos-b01-v1:<identity>:<incident>`
and `rem-sos-b03-v1:<identity>:<incident>`, both sent with the `Sos` traffic
class so saver mode admits them. These events are a timeline record next to the
LXMF SOS fan-out, which stays the emergency channel. A failed event publish is
reported on the event bus and never blocks the SOS. Activation after a non-zero
countdown runs on a background thread without a `Node` handle and does not post
B01; release settings force the countdown to zero.

### Household situation: one choice, three messages

The operator picks one situation and Rust derives every message it implies
(`docs/plans/household-situation.md`). The table has one owner,
`node/household_situation.rs`; `node/household_situation_api.rs` exposes
`set_situation(situation, detail)`, `get_household_situation()` and
`set_household_mode(mode)` through UniFFI, JNI (`setSituationJson`,
`getHouseholdSituationJson`, `setHouseholdModeJson`) and `packages/node-client`.
The UI sends only the choice. No wire format changes: B04 stays `REMCS1` v1,
the event is an ordinary MECP log entry and the EAM is a real EAM.

| Situation | B04 status | MECP event | EAM factors set |
|---|---|---|---|
| `all_ok` | `all_home` | `MECP/2/R07` | restores what the previous situation set |
| `sheltering_in_place` | `all_home` | `MECP/2/P03` | security Yellow |
| `evacuating` | `evacuated` | `MECP/2/P02` (+ destination text) | security Yellow |
| `someone_missing` | `one_missing` | `MECP/1/P07` | security Red |
| `lost` | `needs_help` | `MECP/1/P06` | security Yellow |
| `stranded` | `needs_help` | `MECP/1/P01` | mobility Red |
| `threat_nearby` | `needs_help` | `MECP/1/X01` | security Red |
| `need_supplies` | `needs_help` | `MECP/1/S01`–`S06` (detail: water, food, medication, power, fuel, tools) | preparedness Red |
| `medical_help_needed` | `needs_help` | `MECP/0/M01` (detail: `M01`–`M09`) | medical Red |
| `sos` | `needs_help` | none here: the SOS runtime posts B01 | medical Red, security Red |

Flow of one `set_situation` call:

1. SOS side effects run first. `sos` calls `trigger_sos(Manual)` (re-broadcasts
   when already active). If that only starts a countdown, nothing is stored or
   sent and every message reports `waiting_for_sos_countdown`, so cancelling
   the countdown leaves no `needs_help` B04 or red EAM behind; the fan-out
   happens on the next `sos` choice once the SOS is active (phase 3 ties this
   to activation). `all_ok` while an SOS is engaged calls
   `deactivate_sos(detail)`: `detail` carries the cancel PIN, is never stored, and
   a wrong PIN fails the call before anything changes.
2. Under the node lock, Rust loads the stored situation, the household mode and
   this device's own EAM (callsign = display name), builds the MECP event
   (`rem-sit-v1:<identity>:<n>`, `n` advancing once per situation change, tagged
   `#HH_<household-id>` unless the household is off), applies the EAM factors and,
   only when this phone reports, the next B04 record.
3. The situation state (metadata key `household_situation_v1`), settings,
   EAM and both events are written in one AppState transaction.
4. After the lock is released, replication is queued without waiting for
   delivery: B04 with the `CommunityStatus` class to all saved peers, the event
   with `Event` and the EAM with `Eam` to the team.
5. The returned `HouseholdSituationRecord` lists each message's outcome:
   `queued`, `held_by_power_saver`, `skipped_unchanged`,
   `skipped_household_off`, `skipped_another_phone_reports`, `failed` or
   `waiting_for_sos_countdown`.

SOS cancellation PINs use Argon2id v19 (19 MiB, two iterations, one lane)
with a fresh 16-byte OS-random salt. The stored hash is a versioned PHC string.
Legacy SHA-256 PIN records are verified with constant-time equality and upgraded
only after successful cancellation PIN verification; invalid PINs leave settings
unchanged. Existing records remain usable without resetting the PIN.

Choosing the current situation again sends nothing, except `sos`. A different
`detail` (another supply kind, medical code or destination) counts as a change.
Situations without a follow-up ignore `detail`; an unknown supply kind or
medical code is rejected.

EAM bookkeeping: the state remembers which factors the situation set and their
earlier values. On the next change Rust restores a factor only if it still holds
the value the situation set, so a hand edit wins. A situation never lowers a
factor (a hand-set Red security stays Red under *Sheltering*).

Power saver: a situation's B04 is always admitted (`CommunityStatus`), even after
saver's single automatic transition publish. The event and EAM are stored and
held; a newer situation replaces the held event, so the team never receives an
outdated sequence. Every `update_battery_state` outside saver (not only the
saver-to-normal transition, so holds stored before a restart are covered)
releases the newest held event and the current EAM through the normal queued
paths. Each hold marker is cleared only after the runtime queue accepted its
sends; a refused send stays held for the next battery update.

Household mode (`off`, `this_phone_reports` (default), `another_phone_reports`)
is stored with the situation, outside `CommunitySettingsRecord`, so a Block Code
import never changes it. Only `this_phone_reports` sends B04:
`publish_community_status` refuses in the other modes. With
`another_phone_reports` the event still carries the household tag; with `off` it
carries none and reaches only the team. Changing the mode sends nothing. While
this phone reports, `get_household_situation` returns `duplicate_reporter` when a
B04 from another identity claims the same household ID; the runtime never
resolves this by itself.

### Inner and Outer circles

The runtime derives `circle_tier` from membership in any local team: members
project `inner`, other saved peers project `outer`. The field remains in the
UniFFI/JNI contract for phase 1; explicit values that disagree with membership
are ignored with a deprecation warning. Matching projections and omitted tiers
do not warn. Phase 3 removes this compatibility field after the UI cutover.

Chat send and retry accept any destination, including unsaved discovered peers,
contacts, and RCH roster members. Connected mode routes a roster-only peer via
the configured hub only when the caller belongs to that active team; peers with
their own route keep that route. Power saver still pauses chat. Events, missions, checklists, EAM, and telemetry use the active
team roster. Household status (B04) and SOS reach all saved peers regardless of
team. Maintained links follow membership in any local team or an open chat
conversation; saving a contact alone does not request background links.

On upgrade, legacy Inner peers outside all local teams join Yellow once; Outer
contacts are not enrolled. The migration reads legacy values before deriving
projections and commits settings, peers, and its completion marker together.
The marker lives in SQLite metadata to keep the UniFFI dictionary unchanged.
Normal reads do not reserve a writer lock. Importing legacy settings with
uninitialized teams reruns initialization even if that marker already exists;
intentional removals from initialized teams remain intact.

### Signed Block Codes

A Block Code is a `REMBC1` envelope whose canonical JSON content and Reticulum
identity signature are created and verified in Rust. The signed allowlist is
limited to TCP client endpoints, broadcast mode, Hub mode/identity/base URL and
refresh interval, an optional validated RNode region/profile/frequency, trusted
destination hashes, preferred map layer, issue time, and expiry. It excludes
the Reticulum private key, Hub API key, household profile, and circle tiers.
Endpoints, URLs, hashes, radio values, duplicate entries, expiry, issuer-derived
destinations, signature, and the 1,999-byte encoded limit (the largest
representable `REMBC1:` URL-safe-unpadded-Base64 envelope below the 2,000-byte
product ceiling) are validated before
review. The importer requires the operator to confirm the displayed signer
fingerprint and provide the legacy complete peer-tier list. During phase 1,
Inner selections join the active local team (falling back to Yellow when unavailable); Outer
selections remain contacts unless already enrolled. Network settings, household
profile, team enrollment, and peers commit in one AppState transaction. A failed
validation or persistence step commits nothing. Legacy team QR codes remain
import-only and do not become trusted Block Codes.

### Android service lifecycle and boot restore

The Android node runs in `ReticulumNodeService` as a `connectedDevice`
foreground service. Android 15+ forbids `dataSync` foreground services started
from `BOOT_COMPLETED`, and also caps them at six hours a day. `CHANGE_NETWORK_STATE`
satisfies the `connectedDevice` prerequisite even when Bluetooth permissions are
denied. A running node persists its desired state and last config. After a
reboot, `BootReceiver` starts the service only when both are present, and the
restore ignores the boot-count match that same-boot sticky restarts still
require. Location access remains while-in-use, so a boot-restored node gets
location only after the UI is opened.

`More` → `Quit` confirms the operator's intent, then awaits the existing
native stop operation before closing the Android activity. Stop disables plugins,
stops the runtime, clears the desired-running flag used by boot/sticky restore,
and removes the foreground notification. Closing the activity releases the UI's
service binding so Android can destroy the stopped service and its resources.
Stop failures leave the app open with a retryable error. Settings and history
remain intact; reopening REM uses normal startup. In a browser, shutdown stops
the runtime and leaves the tab open.

### Battery saver

The Android foreground service observes battery percentage and charging state
and sends each update directly through JNI, even when no WebView is attached.
Rust activates saver mode at or below the configured 10, 20, or 30 percent
threshold, keeps it active until the battery reaches threshold plus three
percentage points, and disables it while charging. The native
`PowerStateChanged` event is the UI source of truth.

Automatic community status replication stores the event and queues its sends;
battery callbacks never wait for radio delivery. Byte-send queue admission is
nonblocking and reports `Timeout` when full, preserving per-recipient failure
events instead of blocking Android's main thread.
Deferred capability updates also enqueue without awaiting a response; rejected
admission retains the latest value for the next battery update outside saver.
On WebView reattachment the service replays the current native power state, so
battery changes made in the background replace the dashboard's previous badge.

Saver mode admits only SOS, team telemetry, one community
status transition publish and a household situation's B04 (the situation's MECP
event and EAM are held until saver ends). It rejects chat (including retry), EAM, ordinary
events, checklists, plugins, raw packets, and control traffic at native command
admission. Announce and telemetry cadence becomes
`max(configured_seconds, 300)`; capability changes are deferred until saver
mode ends. The outbound traffic class is persisted with each message so a
retry cannot be reclassified into a more permissive lane.

### Background cadence and heartbeat

Battery saver restricts what REM sends. This section covers what REM does at any battery
level while its activity is not on screen; it blocks nothing. The service reports
visibility through `ReticulumBridge.setAppForeground`, and in the background the runtime:

- polls the propagation relay every 5 minutes instead of every 30 seconds;
- re-requests routes to saved peers that have none every 15 minutes instead of every
  minute, and lets a failing peer Link back off to 15 minutes instead of 1. An announce
  from the peer clears its backoff and reconnects at once, sends still resolve routes
  themselves, and returning to the foreground clears every backoff.

Tokio timers stop while Android suspends the CPU, so background cadences use wall time and
the service adds a heartbeat: an `AlarmManager` alarm that is allowed in Doze, set for 10
minutes ahead while the node should be running. The alarm is inexact, and Android may
deliver it up to about 17 minutes after it was set. It holds a wake lock while
`runBackgroundHeartbeat` sends an announce and polls the relay if either is due. That is
normally about 2 seconds, and never more than 35. A message that reaches the phone directly
still wakes it immediately; one that waits on a relay can take about 5 minutes while the
phone is awake, or 10 to 17 while it sleeps.

An open TCP interface counts as proof that the data path is up, so the readiness check
connects to a server only while no TCP interface is connected. `TCP_USER_TIMEOUT` (24 s)
closes a connection whose data goes unacknowledged, and the interface manager redials.

The foreground notification shows the node name only: text that follows each sync would
repost it, and wake the system, on every poll. The transport's per-packet `Info` lines are
treated as `Debug`, so they need the `Debug` log level to appear in logcat.

## Local And RCH Multi-Team Routing

RCH owns shared TEAM membership. Its version 2 `rem.registry.team_peers.list`
response carries canonical team records, the caller's team/member linkages, a
durable REM-member roster, and the unchanged legacy `items` list. REM accepts
only the 13 canonical color-team UIDs. Yellow is always available and is the
default; legacy flat responses are interpreted as Yellow.

REM persists the last valid RCH directory under the selected hub identity. A hub
change cannot reuse another hub's cache, and a refresh failure does not erase a
valid cache. If an authoritative refresh removes the selected team, REM returns
to Yellow and emits an operational notice unless the same color exists locally.
RCH membership remains read-only in REM. Local membership, the active team, and
optional aliases are editable; aliases are never placed in LXMF fields, mission
command arguments, or exported team data.

The active team scopes team traffic while all local timelines
remain shared. REM can create any of the 13 canonical color teams and assign a
saved peer to several local colors. Legacy Inner peers outside any local team
migrate once to Yellow. Contacts receive no team traffic, even without a roster. A local roster and an RCH roster with the same canonical UID appear as
one merged section and one deduplicated recipient set. Autonomous and
Semi-autonomous modes intersect the selected roster with local announce/link
state. Connected mode sends local members directly and sends the RCH-owned
portion through the configured hub after validating caller membership. An
empty merged roster fails closed. Telemetry follows the same roster and route
availability, including propagation, with no recipient tier policy. Connected
mode excludes exact positions sent to the hub until RCH defines a recipient
policy; local team peers remain eligible.

Legacy versioned local-team JSON and QR records remain import-only. Import
merges membership by canonical color UID, creates saved peer records as needed,
and never overwrites the receiving device's local alias. New onboarding exports
use a Rust-signed Block Code after native allowlist validation; the receiving
client reviews and verifies that envelope before its atomic import. Android QR
scanning uses the offline ZXing backend and requires API 26 or newer.

Every team-scoped mission, checklist, telemetry, chat, EAM, and SOS send carries
the canonical team UID in LXMF `FIELD_GROUP (0x0B)`. RCH validates the caller's
membership and constrains Connected-mode fanout to that team. Switching teams
tombstones the local EAM in the previous team and republishes its retained
status values with the new linkage; local switching and persistence still work
while the transport is offline.

```mermaid
sequenceDiagram
    autonumber
    actor User as "User on S8"
    participant S8UI as "Events UI / eventsStore (S8)"
    participant S8Node as "nodeStore (S8)"
    participant S8RT as "Rust runtime + LXMF-rs (S8)"
    participant RNS as "Reticulum Network"
    participant PRT as "Rust runtime + LXMF-rs (Pixel/Poco)"
    participant PNode as "nodeStore (Pixel/Poco)"
    participant PUI as "Events UI / eventsStore (Pixel/Poco)"

    Note over S8Node,PNode: Peer discovery uses REM-capable lxmf.delivery announces. Legacy app destinations are aliases only.

    User->>S8UI: Create Event(type, summary)
    S8UI->>S8UI: Normalize EventRecord\nassign uid / entryUid / timestamps
    S8UI->>S8UI: Persist locally

    S8UI->>S8RT: upsert_event native command
    S8RT->>S8RT: Build replication target set\nactive links direct\nsaved known routes via propagation relay
    alt No eligible saved targets
        S8RT-->>S8UI: Event stored locally\nno eligible replication target
    else Eligible saved targets found
        loop For each direct or propagation target
            alt No tracked LXMF delivery destination
                S8UI->>S8Node: Log warning\n"skipped peer, no LXMF delivery destination"
            else LXMF delivery destination available
                S8UI->>S8Node: sendBytes(destination=lxmf/delivery,\nfieldsBase64=mission.registry.*,\nbytes=EMPTY)
                S8Node->>S8RT: Native send request
                S8RT->>S8RT: Build LXMF message\nmission.registry.mission.upsert (ensure mission)\nmission.registry.log_entry.upsert (event payload)\nextract commandId / correlationId / eventUid
                S8RT->>RNS: Send LXMF wire message

                alt Transport send failed
                    RNS-->>S8RT: Send outcome failure
                    S8RT-->>S8Node: packetSent + lxmfDelivery(Failed)
                    S8Node-->>S8UI: UI log\n"delivery failed"
                else Transport send succeeded
                    RNS-->>PRT: Deliver LXMF message
                    S8RT-->>S8Node: lxmfDelivery(Sent)
                    S8Node-->>S8UI: UI log\n"event sent"

                    PRT->>PRT: Decode LXMF fields\nparse mission.registry.log_entry.upsert
                    PRT-->>PNode: packetReceived(fieldsBase64)
                    PNode-->>PUI: Deliver mission payload to eventsStore
                    PUI->>PUI: Normalize EventRecord
                    PUI->>PUI: Upsert event locally
                    PUI->>PNode: UI log\n"event received via LXMF"
                    PUI-->>User: Event appears on receiver

                    PUI->>PNode: Send accepted/result response
                    PNode->>PRT: Native send response
                    PRT->>RNS: Send LXMF response with same correlation
                    RNS-->>S8RT: Deliver accepted/result response
                    S8RT->>S8RT: Match pending delivery by correlationId / commandId

                    alt Acknowledgement matched
                        S8RT-->>S8Node: lxmfDelivery(Acknowledged)
                        S8Node-->>S8UI: UI log\n"event acknowledged"
                    else Response missing or timeout
                        S8RT-->>S8Node: lxmfDelivery(TimedOut)
                        S8Node-->>S8UI: UI log\n"acknowledgement timed out"
                    end
                end
            end
        end
    end
```

This diagram shows the historical shape of the end-to-end mobile telemetry
flow. The current recipient decision is native: Autonomous and
Semi-autonomous modes use the active local and hub roster with available direct
or propagation routes. Connected mode keeps local roster targets and excludes
the hub from exact-position sends. The UI no longer selects a hub or propagation target
for exact telemetry.

```mermaid
sequenceDiagram
    autonumber
    actor User as "User / GPS on S8"
    participant TUI as "Telemetry UI / telemetryStore (S8)"
    participant TNode as "nodeStore (S8)"
    participant TRT as "Rust runtime + transport (S8)"
    participant RNS as "Reticulum Network"
    participant RRT as "Rust runtime + transport (Pixel/Poco)"
    participant RNode as "nodeStore (Pixel/Poco)"
    participant RUI as "Telemetry UI / telemetryStore (Pixel/Poco)"

    Note over TNode,RNode: Telemetry peers are selected from REM-capable lxmf.delivery announces that include the Telemetry capability.

    User->>TUI: Enable telemetry or publish local position
    TUI->>TUI: Read GPS fix\nnormalize TelemetryPosition
    TUI->>TUI: Apply locally

    TUI->>TNode: Read telemetryDestinations
    alt No telemetry-capable peers
        TUI->>TUI: Keep local position only
    else Telemetry peers available
        loop For each telemetry destination
            TUI->>TNode: sendBytes(destination=lxmf delivery peer,\nfieldsBase64=telemetry payload,\nbytes=EMPTY)
            TNode->>TRT: Native send request
            TRT->>RNS: Send transport packet to canonical LXMF delivery destination
            RNS-->>RRT: Deliver packet
            RRT-->>RNode: packetReceived(fieldsBase64)
            RNode-->>RUI: Parse telemetry field
            RUI->>RUI: Upsert remote position
            RUI-->>User: Telemetry marker/list updates
        end
    end

    Note over TUI,RUI: Snapshot sync also targets canonical LXMF delivery destinations.
    TUI->>TNode: Watch for newly seen telemetryDestinations
    TNode->>TRT: sendBytes(destination=lxmf delivery peer,\nfieldsBase64=telemetry snapshot request,\nbytes=EMPTY)
    TRT->>RNS: Send snapshot request
    RNS-->>RRT: Deliver request
    RRT-->>RNode: packetReceived(fieldsBase64)
    RNode-->>RUI: Parse telemetry_snapshot_request
    RUI->>RNode: sendBytes(sourceHex,\nfieldsBase64=telemetry stream snapshot,\nbytes=EMPTY)
    RNode->>RRT: Native send response
    RRT->>RNS: Send telemetry stream snapshot
    RNS-->>TRT: Deliver snapshot
    TRT-->>TNode: packetReceived(fieldsBase64)
    TNode-->>TUI: Parse telemetry stream
    TUI->>TUI: Upsert snapshot positions
```

## Flow Differences

- `telemetryDestinations` is a native projection of eligible active-team routes.
  Connected mode excludes exact-position sends to the hub; propagation to
  eligible team peers is permitted.
- Event direct sends can be local-peer fanout (`Autonomous`), hub-directory fanout (`SemiAutonomous`), or single-hop-to-RCH (`Connected`).
- Telemetry sends compact telemetry fields directly and the receiver parses them immediately from `packetReceived`; events send Community Hub-style `mission.registry.log_entry.*` LXMF messages.
- Standard LXMF transport proofs transition direct packet deliveries to `Delivered`. Telemetry has no additional application acknowledgement requirement; event and mission commands still depend on a `FIELD_RESULTS (0x0A)` result/event reply to transition from transport-delivered to application `Acknowledged`.
- Telemetry snapshot sync uses a lightweight `telemetry_snapshot_request` / stream response over canonical LXMF delivery destinations; event sync uses `mission.registry.log_entry.list` / `listed` style command-response semantics.
- Telemetry and events require the peer's REM-capable `lxmf.delivery` destination to be announced, tracked, routable, and correlation replies to come back correctly. Legacy app destinations are inbound compatibility aliases, not routing targets.
- REM capability parsing is centralized in the native runtime. New REM versions emit the standard LXMF delivery announce array (`display_name`, `stamp_cost`) with optional capability metadata in a third extension slot, and accept both that structured form and legacy REM text app data (`R3AKT,EMergencyMessages,Telemetry;name=...`). The app must not infer an LXMF route from a generic app destination.
- The structured capability metadata advertises `rem.standard_lxmf_receipts.v1`. A new REM sends the old `REM_DELIVERY_ACK:<message-id>` compatibility message only to a peer positively identified by a legacy text REM announce; it always continues to recognize that legacy response from current deployed REM versions.
- Telemetry failures are mostly silent transport misses unless packet send throws; events now surface explicit `Sent`, `Delivered`, `Acknowledged`, `Failed`, and `TimedOut` lifecycle states in the UI log.

## Checklist / Excheck Flow

Checklist state is Rust-authoritative. The Vue screens call the node-client checklist API, the Android bridge forwards those calls to the native service, and `crates/reticulum_mobile` persists checklist records before emitting projection invalidations. The UI refreshes `Checklists` and keyed `ChecklistDetail` projections instead of caching checklist state in the browser layer.

Inbound checklist commands and merged snapshots reject invalid version timestamps
or version timestamps more than 15 minutes ahead of the receiver's wall clock.
The bound covers checklist creation/update/upload/deletion, task update/deletion/
completion, cell updates, and feed publication timestamps. Scheduled start/due
times remain unrestricted. Rejection emits an InvalidConfig runtime event and
leaves stored checklist state unchanged; the sender must correct its clock and
retry. This protects new inbound state only.

Records stored before that check (pre-1.6.1) are recovered once per database
when the node starts (#336). Every version timestamp listed above that is more
than 15 minutes ahead is reset to the newest trustworthy version timestamp already
in the same record (or `1970-01-01T00:00:00Z` if none is). The anchor comes from
the record, not the local clock, so peers holding the same poisoned copy repair it
to the same value and later real edits win normally. Tombstones keep their
`deleted_at` (deletion intent is kept); start/due times and all task, column and
cell data are untouched. The repair runs in one SQLite transaction together with
the `checklist_clock_repair_v1` metadata marker, so an interrupted run leaves no
partial state and a completed one never runs again. Each repaired record's
original JSON is kept in `checklist_clock_repairs` as the backup; there is no
automatic rollback, an operator restores it by hand. Each repair or refusal is
emitted as an operational notice. A record that has both future and unparseable
version timestamps is left as is and reported. The repair is skipped (and retried
on the next start) while the device clock reads earlier than 2026-11-05, because
such a clock would make every record look future-dated. An old poisoned copy
replayed later is still rejected by the ingress check. Limits: peers on builds
older than 1.6.1 keep their poisoned copies and reject repaired edits until they
upgrade, and a poisoned timestamp only modestly in the future becomes acceptable
again once real time passes it.

Checklist templates can be built in or imported from CSV. CSV import is handled in Rust. The importer accepts arbitrary normal columns and treats `CompletedDTG`, `Completed DTG`, `Due`, `DueRelativeDTG`, `Due Relative DTG`, `Due Relative Minutes`, or `Due Minutes` as the deadline column. REM stores that column as the pinned system column `DUE_RELATIVE_DTG` with relative task deadlines in `due_relative_minutes`. If the CSV does not include a deadline column, Rust creates one and applies the configured default deadline step, currently 30 minutes per row.

Bundled templates are seeded through the same Rust store and include the same pinned deadline column. Template seeding is an upsert so existing installs can receive updated built-in template definitions without deleting user-imported templates.

Live checklist deadlines are calculated from the checklist start DTG plus each task's `due_relative_minutes`. A pending task becomes late when the current time is after that due DTG. A completed task is `Complete Late` only when its `completed_at` timestamp is after the calculated due DTG. `CompletedDTG` is therefore a required-by deadline, not the actual completion timestamp.

Initial sharing sends one complete snapshot:

- Creating a checklist from a template stores it as `UPLOAD_PENDING` and sends `checklist.upload` with command id `cmd-{checklist_uid}-upload`. Its content uses `rem.checklist.snapshot.v2` with a `zlib+msgpack` snapshot body (receivers also accept the older uncompressed `rem.checklist.snapshot.v1`), so every column, cell, note, due time, style and participant travels together. Receivers never need a matching local template.
- The receiver merges and persists the snapshot, then returns a correlated `accepted` result. The sender tracks every destination of the upload separately (`checklist_upload_targets`: `pending`, `accepted`, `rejected`). A destination settles only on its own application result; transport delivery or a timeout leave it `pending`, and one peer's rejection never undoes another peer's acceptance. The checklist becomes `SYNCED` once no destination is pending and at least one accepted.
- **Sync** on the checklist re-sends the current snapshot to every destination. About 30 seconds after the node starts, uploads left `UPLOAD_PENDING` by a previous run are re-sent once, only to destinations without a result. While the node runs, the outbound ack/retry path owns each send, so there is no second retry loop.
- Task commands that arrive before the snapshot (`status.set`, `cell.set`, `row.style.set`, `row.add`, `row.delete`) are parked on a hidden placeholder that the checklist list does not show. When the snapshot arrives it becomes the base, and the parked changes that are newer are replayed on top of it: completions, cell values, row styles, tombstones and full rows. A parked untick cannot be told apart from a placeholder's default status, so only parked completions are replayed.
- `checklist.create.online` remains for RCH-compatible online creation. Its positional packet form has no room for ids, so sender and receiver both derive the tracking id `cmd-{checklist_uid}` from it.

Incremental collaboration keeps using the specific task commands:

- `checklist.task.row.add`
- `checklist.task.row.delete`
- `checklist.task.row.style.set`
- `checklist.task.cell.set`
- `checklist.task.status.set`

Packet-sized `checklist.task.status.set` and `checklist.task.row.add` commands also carry no explicit id. Both sides derive one from the content (`st-{checklist}-{row}-{0|1}` and `ra-{checklist}-{row}`), so the receiver can acknowledge after persistence and the sender's retry and timeout tracking applies without growing the packet.

Checklist templates (#170) are owned by the Rust runtime. From a template's detail view an operator can edit its name and description, clone it, or delete it; CSV import remains the way to create one.

- Built-in templates are seeded again on every start, so they are read-only; clone one to change it. The native error is shown in the UI.
- Every local edit bumps the template `version` and `updated_at`. A clone gets a new uid, `version` 1 and origin `EXISTING_TEMPLATE_CLONE`.
- Template changes invalidate the `Checklists` projection with key `templates`; the checklist store then refreshes the template list.
- With a configured RCH (not autonomous), each change is mirrored over the LXMF command channel (field 9 → field 10) with command ids prefixed `checklist-template-`: CSV import and clone send `checklist.template.create` carrying REM's uid (so REM and RCH share one id, and a clone also carries `source_template_uid`); edits send `checklist.template.update` with a `template_name`/`description` patch; deletes send `checklist.template.delete`. The local change stands even if the hub is unreachable or rejects it.
- About 30 seconds after start, REM sends `checklist.template.list` to the hub once. Answers from the configured hub only are merged: the newer `updated_at` wins for name and description, hub-only templates are added with origin `RCH_TEMPLATE` and their columns (RCH templates have no tasks), and hub-origin templates missing from a full list are removed. Hub data never replaces a local template's tasks, and built-ins are never touched.

Large checklist snapshots use the existing LXMF resource-capable delivery path rather than a separate transport, but they are compressed before being placed in resource content. Smaller task edits send only the changed data. Incoming checklist commands update the Rust aggregate, emit `Checklists` and `ChecklistDetail` invalidations, and Android posts inbound checklist notifications through the same service notification path used by other operational updates.

## Payloads And Transport

### EmergencyMessage

Primary payload:

```json
{
  "kind": "message_upsert",
  "message": {
    "callsign": "emergency-ops-S8",
    "groupName": "Red",
    "securityStatus": "Green",
    "capabilityStatus": "Yellow",
    "preparednessStatus": "Unknown",
    "medicalStatus": "Green",
    "mobilityStatus": "Green",
    "commsStatus": "Green",
    "notes": "optional",
    "updatedAt": 1741891234567
  }
}
```

Additional message forms:
- `{"kind":"message_delete","callsign":"...","deletedAt":<ms>}`
- `{"kind":"snapshot_request","requestedAt":<ms>}`
- `{"kind":"snapshot_response","requestedAt":<ms>,"messages":[ActionMessage,...]}`

Transport:
- Sent with `nodeStore.broadcastJson(...)` for live upserts and deletes.
- Sent with `nodeStore.sendJson(destination, ...)` for snapshot request/response.
- This is **not LXMF**.
- The runtime sends a raw Reticulum transport packet because `sendJson` and `broadcastJson` only provide UTF-8 JSON bytes and no `fieldsBase64`.
- On the wire the payload is a UTF-8 JSON body parsed by `parseReplicationEnvelope(...)`.
- LXMF fields used: none.

Routing:
- Native `upsert_event()` fanout never includes merely discovered peers.
- Event direct sends are scoped to saved or explicitly managed peers that are mission-ready and have a live direct link (`active_link=true` and native `state=Connected`).
- Saved peers that are seen recently or have stored LXMF routes but no live direct link are sent via propagation when an active relay is available; the stored route can come from a persisted saved-peer profile even when no current peer record is available. Merely discovered peers are never used as relay targets.
- Each event target is attempted independently. One target timing out or returning a network error does not cancel the other target attempts.
- Broadcast or direct send over the peer's canonical **`lxmf.delivery` destination** (`r3akt/emergency` payload path).

### Event

Primary payload:
- Local `EventRecord` is normalized into a Community Hub-compatible `mission.registry.log_entry.upsert` command.
- The command is placed inside an array carried in LXMF `FIELD_COMMANDS (0x09)`.
- This matches the Hub model documented in `Reticulum-Telemetry-Hub/docs/architecture/LXMFfields.md`, where `FIELD_COMMANDS` contains command structures.

Hub-compatible command array shape, expanded for readability:

```json
[
  {
    "command_id": "cmd-123",
    "source": {
      "rns_identity": "<sender-identity>"
    },
    "timestamp": "2026-03-13T12:00:00Z",
    "command_type": "mission.registry.log_entry.upsert",
    "args": {
      "mission_uid": "mission-1",
      "content": "Operator note",
      "callsign": "EAGLE-1"
    },
    "correlation_id": "ui-save-42",
    "topics": ["mission-1", "audit"]
  }
]
```

Field placement:
- LXMF `0x09` (`FIELD_COMMANDS`): array of command envelopes like the example above
- LXMF `0x0A` (`FIELD_RESULTS`): accepted/result/rejected response payload
- LXMF `0x0D` (`FIELD_EVENT`): emitted event envelope such as `mission.registry.log_entry.upserted`

Mobile-specific note:
- The mobile app currently often includes additional event args such as `entry_uid`, `server_time`, `client_time`, `keywords`, `content_hashes`, and may include `source.display_name`.
- Those are extra fields inside the same Hub command structure; the core transport contract is still an array of commands inside `FIELD_COMMANDS`.
- Native REM peer-to-peer replication uses compact aliases for small LXMF packets:
  - `i` = `command_id`
  - `c` = `correlation_id`
  - `t` = `command_type`
  - `s.r` = `source.rns_identity` (hex string or 16-byte binary identity)
  - `s.n` = `source.display_name`
  - `ts` = `timestamp` (RFC3339 string or millisecond epoch integer)
  - `a` = `args`
  - `to` = `topics`
- Parsers accept both the expanded names and compact aliases. TypeScript hub bootstrap may still emit expanded names for hub compatibility.
- Known command types use alphanumeric wire codes in native compact packets:
  - `E1` = `mission.registry.log_entry.upsert`
  - `E2` = `mission.registry.log_entry.upserted`
  - `M1` = `mission.registry.eam.upsert`
  - `M2` = `mission.registry.eam.delete`
  - `M3` = `mission.registry.eam.upserted`
  - `T1` = `mission.registry.telemetry.upsert`
  - `S1` = `sos.status`
  - `C1`..`CA` = checklist create/upload/update/delete/join/task commands
- Checklist command args also use compact aliases in native peer-to-peer packets. Common examples are `cl` = `checklist_uid`, `m` = `mission_uid`, `tp` = `template_uid`, `tsk` = `task_uid`, `col` = `column_uid`, `v` = `value`, `us` = `user_status`, `pa` = `patch`, and `sn` / `sj` = snapshot payload fields. Parsers accept both the compact and expanded arg names. Full checklist snapshots are serialized as MsgPack and then zlib-compressed inside `rem.checklist.snapshot.v2`; older uncompressed snapshot content remains readable.

Implementation mapping:
- `apps/mobile/src/stores/eventsStore.ts` persists events in the same RCH envelope shape used on the wire.
- `apps/mobile/src/utils/missionSync.ts` serializes TypeScript-originated command arrays with `msgpackr.pack(new Map([[0x09, commands]]))`, then base64-encodes the raw MsgPack bytes. It parses both expanded and compact command envelopes.
- `packages/node-client/src/index.ts` forwards `fieldsBase64` unchanged to the Capacitor plugin in `sendBytes(...)`.
- `crates/reticulum_mobile/src/jni_bridge.rs` base64-decodes `fields_base64` into `Vec<u8>` and passes those raw bytes to `node.send_bytes(...)`.
- `crates/reticulum_mobile/src/node.rs` builds native REM replication packets directly and uses compact command aliases/codes for event, EAM, telemetry, checklist, and SOS traffic.
- `crates/reticulum_mobile/src/runtime.rs` deserializes raw MsgPack bytes into `message.fields` and separately reads metadata from the same byte slice using `parse_mission_sync_metadata(...)`.

MECP event body contract:
- REM event content uses compact MECP text in `args.content`, for example `MECP/2/P01 #A1`.
- Packet-efficient event replication may omit the `MECP/2/` prefix on the wire. Receivers restore it before native persistence, and the timeline accepts legacy stored compact bodies such as `H01 water cache` so the code and trailing details remain parseable.
- Rust reads and writes MECP with the `mecp` crate from `FreeTAKTeam/R3AKT`, which RCH shares and which runs the official conformance suite. `mecp_events.rs` maps its result for the app. TypeScript has no MECP codec: `utils/mecpCodes.ts` only lists the choices of the event form, and a Rust test checks that list against the crate's codebook (plus REM's own `B04`).
- `getEvents` returns each event with a derived `mecp` object (absent for text that is not MECP), so nothing decoded is stored. The events list, HUD and map show its values as labels and the rest as details. A message whose only fault is a line break or a space before its codes is not valid MECP, but it keeps its severity, codes and values and shows a warning, so a badly typed Mayday stays a Mayday. Rust stores and relays the text unchanged.
- `encodeMecp` builds the text of a new event from severity, code and details, for the preview and for sending. It rejects a message over 200 bytes, a line break, and details that start like a code. The form keeps its input and shows the reason. Browser mode has no runtime, so it cannot build MECP events or decode stored ones.
- The event type keyword remains the MECP category selector, stored as `r3akt:event-type:<category>`.
- Sender and time remain canonical in the REM envelope through `args.callsign`, `args.server_time`, `args.client_time`, and projection timestamps. Outbound REM events must not duplicate callsign or timestamp tokens inside the MECP body.
- The MECP codec may decode portable external callsign or timestamp tokens when they are received, but timeline display still prefers the REM envelope for callsign and time.

Event position (map layer):
- RCH adds `args.latitude` and `args.longitude` to a relayed `mission.registry.log_entry.upsert` when the event arrived with telemetry. Rust keeps them only when both are present and in range, stores them on `EventProjectionRecord`, and an update without a position keeps the stored one.
- The map draws each non-deleted event at that position, or at the MECP coordinates in its text (`MECP/1/S02 40.000000,-75.000000`) when there is none, coloured by MECP severity. Events with neither are not drawn.
- REM does not yet send a position on events it creates.

Additional event forms:
- Mission bootstrap command:
  - `command_type: "mission.registry.mission.upsert"`
- Event list request:
  - `command_type: "mission.registry.log_entry.list"`
- Accepted/result response:
  - `status: "accepted" | "result" | "rejected"`
- Receiver-side event envelope:
  - `event_type: "mission.registry.log_entry.upserted" | "mission.registry.log_entry.listed"`

Transport:
- Sent with `nodeStore.sendBytes(destination, EMPTY_BYTES, { fieldsBase64 })`.
- This **is LXMF**.
- In the runtime, any `sendBytes(...)` call that includes `fieldsBase64` is wrapped into an LXMF message and sent to the peer's **`lxmf/delivery` destination**.
- The body bytes are empty for the mission-sync event path; the meaningful data is in the LXMF fields map.
- On Android, the Capacitor `send` bridge is enqueue-only for mission/LXMF sends. The plugin resolves as soon as Rust accepts the work, and later `lxmfDelivery` / `messageUpdated` / `error` events from Rust own timeout and failure reporting. TypeScript does not run a separate transport timeout for Event or EAM sends.
- Scheduler capacity is separated by delivery intent. Direct and Auto SOS status traffic uses the reserved recovery lane; propagation-only SOS recipients use the propagation lane. A slow or stale propagation fanout therefore cannot occupy every permit needed by a reachable direct emergency peer.

Verification:
- `npm --workspace apps/mobile run typecheck`
- `npm --workspace apps/mobile run build:web`
- `npx playwright test e2e/events.spec.ts`
- `cargo test --manifest-path crates/reticulum_mobile/Cargo.toml parse_mission_sync_metadata`
- The Rust test suite now includes a full-RCH-envelope case that exercises `source`, `timestamp`, `args`, `correlation_id`, and `topics` through `parse_mission_sync_metadata(...)`.

Routing:
- Direct LXMF send to the peer's separately announced **`lxmf/delivery` destination**.
- Chat uses `Auto` for saved peers with a known LXMF route and an active propagation relay, so Reticulum can try direct delivery when available and fall back to propagation instead of failing at the UI direct-link gate. Without a relay-backed saved route, chat keeps the direct connection flow and sends `DirectOnly`.
- Generic peer chat keeps the selected peer as the LXMF destination in Connected RCH mode. Hub routing is reserved for mission, event, and telemetry replication payloads that are explicitly hub-scoped.
- If the peer is known but is not currently direct-deliverable and an active propagation relay is available, the sender skips direct retries and hands the LXMF message to propagation immediately.
- If the sender starts on a direct-capable route, the runtime still performs up to 3 direct attempts before falling back to propagation.

Acknowledgement:
- Direct packet delivery is tracked with the regular Reticulum/LXMF proof lifecycle. A valid proof marks transport state `Delivered`; completed direct resource transfer is also transport-delivered. Handoff to a propagation node remains `SentToPropagation`, since a relay receipt is not proof of final-recipient delivery.
- A chat packet without a proof stays `SentDirect` (shown as "Sent"). RNS keeps a link `Active` for up to two keepalive intervals (12 minutes at most) after the peer process dies, and an announce does not prove that the peer still holds the link. So after 30 seconds without a proof (75 seconds on an RNode route) the runtime closes the link that carried the message. An `Auto` message then moves to local custody, which resends the same signed wire under the same message ID; a `DirectOnly` message, or one custody refuses, becomes `TimedOut` and can be retried by hand.
- The runtime marks application state `Acknowledged` when it receives a matching standard LXMF `FIELD_RESULTS (0x0A)` response/event on the same `correlation_id` or `command_id`.
- A mission or telemetry command without an application result after 30 seconds is retried directly once. RNS can keep a link `Active` for minutes after the peer process dies, so if the packet's transport proof is missing too, the runtime first closes the link that carried it and the retry opens a fresh one. A proven packet keeps its link: a missing application result alone does not mean the link is dead.
- Before each direct LXMF send the runtime closes its own outbound link to that peer if RNS already marks it `Stale`, so the send opens a fresh one. Otherwise the send, including an application result to a peer that just restarted, waits out the whole connect timeout (75 seconds on an RNode route), even after the old link is `Closed`.
- Plain chat does not require an application result. Current deployed REM clients still interoperate through the legacy text announce and `REM_DELIVERY_ACK` compatibility branch described above.

### LXMF Command Field Compatibility

The current REM mobile wire contract intentionally shares the same numeric command field across multiple payload families:

- `crates/reticulum_mobile/src/lxmf_fields.rs` is the Rust source of truth for:
  - `FIELD_COMMANDS = 0x09`
  - `FIELD_RESULTS = 0x0A`
  - `FIELD_EVENT = 0x0D`
- RCH-compatible mission/Event/EAM envelopes use `FIELD_COMMANDS (0x09)` with expanded keys such as `command_id`, `correlation_id`, `command_type`, and `args`, or compact aliases such as `i`, `c`, `t`, and `a`.
- SOS uses that same `FIELD_COMMANDS (0x09)` slot. Native REM emits the compact command code `S1` and compact SOS keys (`ss`, `ii`, `tr`, `sm`, optional `au`), while the parser still accepts legacy expanded keys.
- Telemetry snapshot requests also reuse `FIELD_COMMANDS (0x09)` as a small command list sent over the canonical LXMF delivery destination.

Parser separation is deliberate and happens by envelope shape, not by allocating different numeric field IDs:

- `crates/reticulum_mobile/src/mission_sync.rs` now treats a `0x09` entry as mission-sync only when a command envelope exposes mission markers such as `command_id`/`i`, `correlation_id`/`c`, or `command_type`/`t`.
- `crates/reticulum_mobile/src/sos_fields.rs` now treats a `0x09` entry as SOS only when it can actually decode an SOS command map or SOS telemetry payload.
- Targeted Rust tests cover both directions:
  - mission-sync ignores a pure SOS command envelope
  - SOS parsing ignores an RCH-style command envelope

This is a parser-boundary clarification, not a wire-format migration:

- Existing mission/Event/EAM traffic remains on `0x09` / `0x0A` / `0x0D`.
- Existing SOS command traffic remains on `0x09`.
- The earlier SOS requirement that said `FIELD_COMMANDS (0x06)` does not match the current REM/RCH implementation and should be treated as stale for this repository.

### Telemetry

The authoritative codec is RCH's shared `r3akt-map-core`, with Sideband as
reference. See [Telemeter interoperability](telemetry-interoperability.md) for
source pins, permissions, synthetic evidence and migration limits.

- Native ordinary position publication emits binary `FIELD_TELEMETRY` (`0x02`)
  and retains REM's compact `T1` command in field `0x09` during migration.
- Native receipt decodes field 2 through the shared checked codec. T1-only
  messages remain supported. When both exist, field 2 owns the readings and
  T1 supplies the REM callsign; otherwise the full source LXMF destination
  identifies the position. Receiving a sample never resets its source age.
- SOS uses the same standard encoder and decoder. Location readings are
  big-endian binary values: signed latitude/longitude in microdegrees, signed
  altitude in centimetres, unsigned speed in hundredths of km/h, signed bearing
  in hundredths of degrees, unsigned accuracy in centimetres, then fix time in
  epoch seconds. Sensor time and fix time are distinct. Battery is percent.
- REM stores GPS speed in m/s and converts at its native adapter. Explicit
  Columba 2.2.6 contact profiles accommodate that client's m/s wire exception.
- Active-team recipients retain existing native authorization. Additional
  LXMF contacts require explicit settings grants, enabled sharing, a current
  fix and a saved delivery identity. Enqueue and retry admission recheck these
  permissions; discovery and a known route do not grant location access.
- RCH collector queries use numeric command `1`, never `T1`. Responses carry a
  plain field `0x03` list of `[sourceBytes, seconds, packedTelemeter, appearance]`.
  REM's ordinary receive path does not ingest collector stream history.
- Stores/UI project native delivery outcomes; protocol encoding, persistence,
  route authorization and unit translation remain native responsibilities.

### LXMF SDK Bridge

`crates/reticulum_mobile/src/sdk_bridge.rs` is now the single SDK-facing boundary for the Rust node runtime.

Current wiring:
- `runtime.rs` still owns the transport lifecycle, peer discovery, and UniFFI event emission.
- Outbound LXMF sends go through `RuntimeLxmfSdk`, which wraps `lxmf-sdk`'s `Client<InProcessBackend>` from the reusable LXMF-rs `lxmf-runtime` crate.
- `InProcessBackend` owns representation selection, direct-link activation, packet/resource transfer, propagation delivery, delivery snapshots, and SDK event/status state over the in-process `reticulum-rs` transport. REM no longer carries a second compatibility send runtime.
- REM retains propagation-node fetch and remote-control orchestration in `sdk_bridge.rs`; that receive/control surface is not yet part of the first reusable `lxmf-runtime` slice.
- Inbound packet reception, announce ingestion, peer state changes, hub-directory refreshes, and delivery-status transitions are mirrored into the SDK event/status model so send, receive, and delivery tracking share one internal SDK layer.

Payload mapping:
- `SendRequest.payload` carries the outbound content as base64 JSON.
- `SendRequest.extensions["reticulum.raw_bytes_base64"]` preserves the raw message bytes used to build the LXMF message body.
- `SendRequest.extensions["reticulum.fields_base64"]` preserves the original MsgPack LXMF fields without changing field names or structure.
- Delivery tracking maps app-visible states onto SDK states:
  - `Sent` -> `DeliveryState::Sent`
  - `Acknowledged` -> `DeliveryState::Delivered`
  - `Failed` -> `DeliveryState::Failed`
  - `TimedOut` -> `DeliveryState::Expired`

Rollback gate:
- The default build uses the SDK-backed path.
- `cargo test -p reticulum_mobile --features legacy-lxmf-runtime` keeps the previous direct send implementation available for one release cycle.

### RNode Bluetooth LoRa Interface

REM can run an Android-paired RNode as an additional Reticulum LoRa interface. RNode Bluetooth LE, RNode Bluetooth Classic/SPP, RNode USB serial, and RNode TCP are tracked as explicit connection modes instead of treating every Bluetooth path as BLE.

Ownership split:
- REM Rust owns bearer selection, cancellation, retry/backoff, readiness, and status publication. Each attempt creates a fresh `AndroidRnodeBackend` generation and a single-attempt LXMF-rs `RnodeBearerKissInterface`.
- Android owns platform permissions, adapter state, discovery, bonding, BLE GATT, Classic RFCOMM, operation deadlines, and deterministic resource closure. `RNodeAndroidTransportManager` is service-owned and rejects callbacks from superseded generations.
- TypeScript owns only setup/settings drafts and persists the selected RNode connection mode, identifier, display name, region, and profile.
- LXMF-rs owns KISS framing, RNode probe/configuration, radio state, flow control, MTU validation, and packet validation through `RnodeBearerBackend` and the shared bearer KISS runtime. Daemon-native btleplug BLE remains behind `rnode-ble`; REM does not compile or invoke it.
- A bearer read owns its complete bounded wait. The REM Android backend waits on the generation-scoped Java notification queue, and the LXMF-rs interface does not wrap that wait in a shorter timeout that could leave a second native reader competing for the next notification.
- Android RNode payload writes use host-polled firmware queue admission: LXMF-rs sends one KISS data frame, queries `CMD_READY`, and admits the next frame only after the firmware reports available queue capacity. A bounded re-probe handles a full queue because RNode firmware does not emit an unsolicited ready event when the queue drains.

Mode behavior:
- `ble` is the legacy-compatible default. Android opens Nordic UART GATT, enables notifications with bounded deadlines, and treats MTU negotiation as best effort after the default data path is ready.
- BLE KISS chunks use Nordic UART write-without-response semantics, matching the native bearer and keeping outbound chunk writes from serializing on write callbacks that are unrelated to inbound notifications.
- A missing legacy connection-mode field migrates to `ble`; an explicitly unknown value is rejected as `InvalidConfig` at the node-client/JNI/Rust boundary instead of being silently converted to BLE.
- `bluetooth_classic` uses bonded devices plus active Classic discovery and the standard SPP RFCOMM UUID. Closing the socket unblocks reads; Java never reconnects autonomously.
- `usb` is carried through settings and rejected with an explicit backend-not-wired error until the Android USB serial backend is connected.
- `tcp` is treated as a TCP-mode RNode setting and does not cause REM to spawn or readiness-count a non-TCP RNode Bluetooth interface.

Phone-to-phone BLE mesh remains separate from RNode BLE. RNode BLE is a phone-to-radio peripheral path; phone-to-phone BLE mesh should be modeled as its own Reticulum/LXMF bearer with Android discovery, permissions, and lifecycle separate from RNode pairing and LoRa profile settings.

REM profile mapping:
- `REM-MF-URBAN-v1`: `bandwidth = 250000`, `spreadingfactor = 9`, `codingrate = 5`
- `REM-LF-RURAL-v1`: `bandwidth = 250000`, `spreadingfactor = 11`, `codingrate = 5`
- `REM-LM-EXTREME-v1`: `bandwidth = 125000`, `spreadingfactor = 11`, `codingrate = 8`

Region mapping is `US915` -> `915000000` Hz and `EU868` -> `868000000` Hz. REM defaults to `US915` with `REM-LF-RURAL-v1`; setup may infer `EU868` from location or timezone before saving.

Mixed TCP and LoRa behavior for the 1.2 release:
- REM does not force a TCP-first or LoRa-first route when both interface types are active. The runtime registers both interfaces and lets Reticulum resolve the outbound interface from its routing state.
- TCP-only, LoRa-only, and mixed TCP+LoRa are all supported configurations. Configured interfaces are managed independently and retry in the background; an unavailable interface does not prevent the local REM runtime from starting, even when it is the only configured network interface.
- `NodeStatus.readiness` is the authoritative startup contract. The aggregate becomes `Ready` when the local Rust runtime is running. Rust also reports one record per configured interface as `Pending`, `Ready`, `Failed`, `Unsupported`, or `Disabled`, so Vue can show degraded network access without converting it into a fatal runtime failure or waiting for packet traffic. Browser and mock clients publish a ready local-runtime record without native interface telemetry.
- Creating an RNode transport context is not a readiness signal. The native RNode record remains `connecting` and LoRa remains `Pending` until the startup probe detects the device and reports the radio online; validated command failures remain attached to the interface. If startup does not validate within 30 seconds, the interface becomes `failed` with an actionable timeout while REM creates a fresh Android generation for the next retry. A powered-off or unavailable paired radio therefore cannot appear ready while its Bluetooth/KISS session retries.
- REM acts as a Reticulum transport node by default by enabling Reticulum packet retransmit on the runtime transport. Operators can turn off transport-node forwarding in Settings without changing broadcast discovery.
- Restart-free interface reconfiguration is not a 1.2 release requirement. After changing TCP endpoints or RNode LoRa settings, operators should save the configuration and restart REM before validating traffic.
- Mixed-interface duplicate packets can occur when TCP and LoRa are active at the same time. Reticulum transport owns packet-level duplicate filtering through its packet cache before REM workflow handlers receive payloads; REM must not implement a TCP-first, LoRa-first, or UI-level duplicate cleanup policy for this release gate.

1.2.7 release gate:
- The manual validation procedure is `docs/rem-1.2-manual-release-gate.md`.
- For each workflow, the manual test sequence is announce, connect to the peer, then test the workflow payload.
- The supported TCP matrix confirms announce visibility, peer connection, chat,
  events, EAM/preparedness, checklists, telemetry, SOS, restart recovery, and
  reconnect behavior on two physical phones.
- LoRa-only and mixed TCP+LoRa use the same workflow matrix as preview
  validation, but incomplete rows are not promoted to release evidence.
- Mixed mode allows Reticulum to choose the interface, with no REM-side forced preference.
- Duplicate delivery across TCP+LoRa is deduped cleanly by Reticulum transport, not by REM workflow or UI cleanup.
- Settings clearly document that REM must be restarted after interface configuration changes for this release.
- The two-phone TCP matrix is release-gated. The remaining LoRa-only and mixed
  physical-radio rows in issue #168 remain documented preview scope and are not
  represented as completed by the 1.2.7 release.

## Mobile Runtime Ownership Status

The mobile runtime is now moving toward a Rust-authoritative projection model on device:

- Rust owns the native app-state store, projection versioning, and `ProjectionInvalidated` events.
- Mobile settings, saved peers, EAMs, events, telemetry positions, and conversation/message projections are queried from native state on mobile builds.
- Peer availability on mobile now follows the configured stale window instead of a short announce-freshness heuristic. A peer can remain `Ready` without a fresh announce while its REM-capable LXMF delivery destination is still known and the configured stale window has not expired; `active_link` is tracked separately from availability.
- Native `connectPeer()` now does more than request a route: it resolves the saved peer destination, opens an output link, and waits for `LinkEvent::Activated` before the runtime treats that peer as having a direct active link.
- Explicit reconnect, and saving a peer, clear the verified app, LXMF, and identity aliases of the peer from the ignored set, because removal ignores all of them and one left over refuses local custody for that peer. Reconnect uses its known LXMF delivery destination. RNode-only routing still avoids proactive warm sessions. The native connect caller waits up to 120 seconds for identity/link activation; chat callers wait up to 240 seconds so the existing 180-second LoRa Auto attempt can return delivery or durable custody before the caller times out.
- Relay retrieval snapshots its interface limits before network I/O and releases the interface registry lock. Radio readiness, peer connections, and receive acknowledgements continue while a relay is unavailable.
- Automatic LoRa retrieval polls only propagation candidates with a current Reticulum path, including routed alternatives; cached unreachable announces cannot occupy the shared transfer slot. Deferral still triggers local custody recovery. Manual Sync retains bounded path discovery, and TCP polling keeps its existing behavior.
- Native `disconnectPeer()` clears desired managed-link state and closes live links, but it preserves the saved peer record. Removing/unsaving a peer remains a separate operation.
- UI labels reserve `Connected` for live links and use `Reachable` for recently heard REM-capable LXMF delivery announces or propagation-eligible saved routes.
- TypeScript stores on mobile are being reduced to:
  - view filters and drafts
  - command dispatch
  - query refresh after projection invalidation
  - platform-only concerns such as geolocation permission UX
- UI-only preferences such as `clientMode` and `showOnlyCapabilityVerified` remain in TypeScript storage and are not part of the native `AppSettingsRecord`.
- Fresh installs and empty legacy TCP selections normalize to the first entry in `TCP_COMMUNITY_SERVERS`, currently `R3AKT Server` at `134.122.46.48:37428`, so mobile starts with an active TCP community server selected by default.
- `rmap.world:4242` is an available community TCP server and is preserved when selected or loaded from persisted settings.
- Pre-start app-state/projection queries are valid through the JNI bridge; only runtime transport commands still require an initialized node.
- Route-level views no longer own startup orchestration. `App.vue` coordinates node startup before store refreshes that depend on runtime state.
- Saved peers are rehydrated into the Rust managed-peer set during runtime startup, so the app does not depend on a later UI-driven connect pass before EAM/Event/message sends can target intentional peers.

Telemetry permission and fix acquisition intentionally originate in TypeScript
because they are platform UX concerns; persisted operational state and mesh
delivery remain Rust-owned.

## Error And Native Boundary Contract

`NodeError` remains the stable UniFFI category enum. First-party Rust records an
internal failure alongside the category whenever an I/O, database,
serialization, channel, network, SDK, or lock operation fails. The record has a
stable `code`, useful `message`, boundary `operation`, retry classification, and
causal diagnostic text.

The internal record does not change LXMF payloads, persisted records, or the
UniFFI enum. At JNI, `takeLastErrorJson()` returns camel-case JSON. `operation`
and `cause` are optional for compatibility; `retryable` is always a boolean.
JNI integer operations keep `0` for success and `1` for failure. Object
operations return null on failure.

Every Java JNI export is wrapped in `catch_unwind`. A Rust panic becomes a
non-retryable `InternalError` and the compatible failure value; it never
unwinds into the JVM. Java passes the envelope through Capacitor rejection data,
and `@reticulum/node-client` exposes `ReticulumNodeError` and
`classifyNodeError()` so callers do not parse message text.

Retry is appropriate only for bounded transient categories (`IoError`,
`NetworkError`, `ReticulumError`, `Timeout`, and `EventStreamClosed`). Invalid
configuration, wire construction, oversize packets, and internal errors require
correction or operator attention. See `docs/developer-examples.md`.

## UniFFI Code Generation

The repo now carries a local workspace runner for UniFFI CLI generation:

- package: `tools/uniffi-bindgen`
- binary: `reticulum_mobile_uniffi_bindgen`

Both codegen scripts use the locked workspace runner, keeping the generated
bindings on the same UniFFI version as the native library. A globally installed
`uniffi-bindgen` is not used.

## Networking and shared map dependencies

The compiled networking stack is pinned to LXMF-rs `0.16.1` source revision
`8c27a200939495e7d412a92ee171329d0c458d28`. REM logs the upstream
`OutboundRejected` Resource event distinctly from local cancellation and
transfer failure. Delivery outcome handling remains in the compiled LXMF runtime.

Map objects (point markers, the symbol catalog and the Telemeter send/receive
contract) come from the shared RCH crate `r3akt-map-core`, pinned to RCH
`82f72e97326e7a6d341456c4ce88ca94240369ca` with its `sqlite` feature
([REM #280](https://github.com/FreeTAKTeam/reticulum_mobile_emergency_management/issues/280),
[RCH #259](https://github.com/FreeTAKTeam/Reticulum-Community-Hub/issues/259)).
REM must not re-implement marker validation, symbols, idempotency or marker
SQL; update the pin deliberately and together with RCH. Because the crate and
LXMF-rs both bundle SQLite through `libsqlite3-sys`, REM, LXMF-rs and the
pinned RCH revision must agree on one `rusqlite` minor version (currently
0.41). The crate is EPL-2.0.

### Map markers (native service)

Markers live in the shared `rch_markers` / `rch_command_results` tables inside
`app_state.db`, created by `r3akt_map_core::sqlite::ensure_schema`. The native
service (`app_state/map_markers.rs`, `node/map_markers.rs`) is a thin adapter:

- create follows the RCH HTTP route rules (type and symbol must be catalog
  keys after alias normalization, the category defaults to the symbol, the
  name to "Marker"); an optional idempotency key uses the shared
  `create_once` replay/conflict rules;
- rename, move and delete use the shared record operations and SQL;
- every change bumps the `MapMarkers` projection scope, which reaches the UI
  as a `projectionInvalidated` event;
- validation messages are the shared crate's RCH strings, carried as the
  `InvalidConfig` error cause.

Telemetry positions, SOS locations and markers remain separate models. The
JNI surface is `listMapMarkerSymbolsJson`, `listMapMarkersJson`,
`createMapMarkerJson`, `renameMapMarkerJson`, `moveMapMarkerJson` and
`deleteMapMarkerJson` (camelCase JSON).

### Map marker replication

Every local create, rename, move or delete (`node/map_marker_replication.rs`)
sends one LXMF message to the same targets as mission events: the hub in
Connected mode (with the active TEAM in `FIELD_GROUP`, so RCH relays to the
TEAM), and saved and TEAM peers in Autonomous and Semi-autonomous modes. The
message uses the shared `r3akt_map_core::marker_wire` encoder and carries:

- `FIELD_COMMANDS`: the RCH mission command (`mission.marker.create` with
  REM's `object_destination_hash`, `mission.marker.patch`,
  `mission.marker.position.patch`, `mission.marker.delete`);
- `FIELD_TELEMETRY_STREAM` (`0x03`), for upserts: the independent object hash,
  source time, packed Sideband Telemeter and icon appearance. The sender GPS
  field (`0x02`) is absent. Standard streams have no delete operation;
- `FIELD_EVENT`: the replica event (`mission.marker.created`, `updated`,
  `position.updated`, `deleted`) whose payload is the shared marker API
  representation.

Replication is queued, not awaited: the create, rename, move or delete call
returns as soon as the local change is committed and the sends are handed to
the runtime command queue. Delivery outcomes surface through the compiled LXMF
runtime's own events. (REM 1.5.0 awaited each send with the 120 s command
timeout, which held the UI for minutes per unreachable saved peer.)

Inside the runtime, outbound sends (`SendBytes`, `SendLxmf`, chat retries) run
as detached tasks (`RuntimeCommandExecutor::spawn_send`) rather than on the
bounded `Work` worker pool. Each send is admitted by its own class permit
(`SendTaskPermits`: for example one concurrent propagation send), so a send
waiting for its slot must not also hold a worker. Before this, propagation
sends to unreachable saved peers filled the 16 `Work` workers while blocked on
the single propagation slot, and a direct marker edit to a reachable peer sat
in the FIFO behind them for hours (observed on the Poco, 2026-10-16).

Saved peers are keyed by their LXMF delivery hash, while a live peer record
carries the app destination once its identity is known; the planners match a
saved peer on either hash, so a linked Inner peer is sent to directly instead
of falling back to a relay-only send.

Receivers (`runtime/map_marker_receive.rs`) apply only the event, through
`r3akt_map_core::replica`: the same validation as local input and
last-writer-wins on `updated_at`. Received replicas are never re-sent, and
replayed idempotent creates are not replicated again. RCH's legacy
marker-as-telemetry command is ignored so markers stay out of the telemetry
layer. Hub sync requires `mission.content.write` for the REM user on RCH.
Deletes have no tombstones. The wire contract is documented in RCH's
`docs/rem-southbound-interface.md`.

### Picture markers

Picture markers ([r3akt-uas #19](https://github.com/FreeTAKTeam/r3akt-uas/issues/19),
[RCH #343](https://github.com/FreeTAKTeam/Reticulum-Community-Hub/pull/343))
come from a drone camera through RCH; REM never creates them. Their picture
metadata travels on the shared marker record (`MarkerRecord.picture`, stored
with the marker). The picture ID is the LXMF message ID of the drone's marker
message, which RCH records as `picture.message_id`.

- **Thumbnail.** RCH's `mission.marker.created` relay carries a 160 x 120 JPEG
  in standard LXMF field 6. `runtime/marker_picture_receive.rs` reads it with
  `r3akt_map_core::marker_picture::decode_relay`, which drops a thumbnail whose
  SHA-256 does not match `picture.thumbnail.sha256`. The marker is applied
  either way; REM keeps the thumbnail bytes in `rem_marker_pictures`, keyed by
  picture ID, and the map draws a picture fallback marker when there is none.
- **Full image.** Only on the operator's request, `node/marker_pictures.rs`
  queues `mission.marker.picture.get {message_id}` (built with
  `r3akt_profile_rch::encode_commands`, the picture ID also in
  `correlation_id`) to the configured hub. It is not awaited: a request that
  cannot be sent becomes `failed` at once, and one without an answer after two
  minutes shows as `no_reply` (`imageRetryAtMs` says when), also after a
  restart. The user can ask again in both cases. Answers are matched on the
  command ID. An image is stored however late it comes; any other answer counts
  only for the latest request. In autonomous
  mode REM never asks RCH: the request fails with `InvalidConfig` and the map
  hides the action. In semi-autonomous and connected mode the command is sent
  `DirectOnly`, i.e. LXMF direct delivery over a Reticulum link to RCH (opened
  or reused by the SDK), never by propagation. RCH answers the
  requester only, in field 10: `ok` with the reduced image in field 6,
  `pending`, `unavailable` or `unauthorized`. Answers are accepted only from
  the configured hub, the image only when it matches the announced SHA-256
  (otherwise `invalid`), and each answer bumps the `MapMarkers` projection.
- **JNI.** `listMapMarkersJson` adds a `picture` object to picture markers
  (metadata, `thumbnailDataUrl`, `imageStatus`);
  `requestMapMarkerPictureJson` and `getMapMarkerPictureImageJson` request and
  read the reduced image.
- **Display.** The map draws the thumbnail itself as the marker, bounded in
  size, with a stem whose tip is the marker coordinate. The marker position is
  the camera aim point; the UI never presents it as the position of what the
  picture shows.

### Telemetry publication recovery (1.5.5)

The native Node owns telemetry recipient intent and delivery recovery. Planning
merges current peer observations with persisted saved contacts under the active
local team, capability and hub privacy rules. A current LXMF route can initiate a
direct attempt without an active link. A stored route remains an intended target
while discovery catches up; Connected mode never redirects exact positions to the
hub. Current capability evidence overrides older saved capabilities. Send admission
rechecks the selected recipient against current saved/team state.

`record_local_telemetry_fix` persists acquisition separately from network outcome.
A durable native publication contains this device's latest publishable fix and at
most one recipient row per selected destination/callsign. New offline fixes replace
older pending fixes; this is not a position history queue. The lifecycle worker
replans and queues through the existing native send admission and compiled LXMF-rs
path when interfaces/routes become available. It does not subscribe to a second
unbounded event stream or wait for network sends. Existing native cadence and power
policy still apply. Disabled/expired sharing and revoked recipients stop dispatch.

The publication distinguishes local-only, waiting for route, queued, transmitted,
transport delivered, application accepted/rejected, failed and timed-out outcomes.
Transport receipts keep application acknowledgement pending. Existing sender and
command/correlation checks determine application results; stale results cannot
accept a superseding fix. Command identity is stable for one fix and destination.
On restart, an uncertain in-flight row is retried with that identity; accepted and
rejected rows are retained without replay. Receiver telemetry upserts ignore older
timestamps, so retransmission cannot regress the map or create duplicate positions.
A crash between remote persistence and local acknowledgement remains an uncertain
network result until reconciled.

Inbound telemetry decoding returns typed reasons for missing fields, invalid
numeric types/values, unsupported encoding/version and persistence failure.
Recognized failures emit identifiers and reason codes, retain the latest diagnostic,
and send a correlated rejected result when command metadata permits. Coordinates
and callsigns are excluded from those diagnostics. Unrelated mission messages,
marker telemetry and a plain chat containing `T` remain outside this path.

The existing JNI telemetry projection JSON adds a `publication` snapshot. The
node-client validates/maps it and Vue renders acquisition separately from remote
delivery. Older native bridges without the snapshot explicitly report unavailable
status. UniFFI and LXMF wire contracts are unchanged. Host tests prove the direct
application flow and state transitions; physical RNode/LoRa qualification uses the
exact signed candidate and remains a separate release gate.

### R3S/1 origin sensor extension

The shared `r3akt-map-core` dependency owns checked origin/sensor types, provisional SID 128 codec, optional-extension isolation, canonical marker lifecycle hooks, bounded SQLite state and geodesic display geometry. Native `app_state/sensor_*`, `node/sensor_*` and `runtime/sensor_receive.rs` implement plugin/signer ownership, authenticated source/relay admission, monotonic source times, tombstones and coalesced publication through the existing telemetry delivery/custody lane. Independent object fixes never mutate the controller observer or its ordinary telemetry positions.

Plugin API 1.4 adds separately granted geometry, origin position, geometry sharing and video sharing capabilities. Exact endpoint approval belongs to the operator and binds to plugin/signing identity. Queue/retry/recovered-custody checks regenerate the current authorized snapshot. Delivery receipts confirm static metadata; ordinary movement does not change its revision. Nullable origin fixes and explicit removal events use typed field-13 sidecars alongside unchanged standard Telemeter sensor 2. A received origin fix (newest `fixAtMs` wins) also moves the origin's map marker, so RCH can stop resending `mission.marker.created` after first delivery; the runtime then emits a `MapMarkers` invalidation alongside the sensor-geometry one. Frames from the connected hub relay are admitted whether or not local location sharing is on, because that setting governs only what this device publishes; direct peers still follow the telemetry recipient policy.

`packages/node-client` exposes native sensor projections and explicit operator approval through the existing JNI/UniFFI/Capacitor boundary. `SensorGeometryLayer.vue` and its focused projection store add a source/layers to the existing map. Native TTL, moving-origin skew and near-nadir decisions remain authoritative; UI service failures remove cached coverage. No protocol, geometry, replication authority or video playback engine is added to TypeScript.

The paired RCH implementation supplies authenticated reception, complete collector snapshots, `/Sensors`, map overlays and CoT adapters. See [R3S/1](plans/R3AKT_Sensor_Telemetry_Extension_v1.md) and [evidence and release gates](goals/r3s-telemetry/EVIDENCE.md). The RCH daemon cannot revoke retries it has already admitted; operational release needs that upstream capability and physical route/cadence evidence. No iOS build is part of this work.

## goTenna Mesh plugin bridge

`plugins/gotenna` is a separate Mesh BLE application bridge. API 1.5's explicit
`communicationsRelay` grant covers addressed chat and a bounded ingress feed;
`eventsPublish` additionally gates native event import, and `lxmfSend` gates
forwarding chat to a nonlocal carried recipient. Existing plugin-addressed
`lxmfReceive` semantics remain unchanged.

Every REM1 chat fragment contains its destination hash, reported source and
stable ID. Local admission goes through the internal runtime import command and
existing message/cache/projection path into normal REM conversations. The native
host forces unverified Mesh provenance; the UI shows it. Nonlocal admission uses
the compiled LXMF send path under the gateway identity, preserving the carried
recipient and labeling the report. There is no plugin inbox or fixed recipient.
Radio acceptance is recorded as delivery unconfirmed.

The feed uses actual LXMF wire recipient hashes, not the inbound record's
correspondent field. Event persistence journals canonical MECP codes for local
and received events. Mesh event admission uses gateway attribution and stable
source-scoped `gotenna-` UIDs, retained across native replication and excluded
from re-export. Forwarded chat retains a goTenna origin marker, excluded from
ordinary inbound text relay. Namespace IDs cannot overwrite native messages.

The plugin persists bounded partial assemblies before radio acknowledgement and
keeps a completed native admission in durable pending custody. These are internal
transport records, not another chat store. Position import continues through the
shared native map service. No UniFFI schema/bindings or LXMF protocol are recreated.
See [the plugin contract and limits](../plugins/gotenna/README.md).

Browser operational projection cache policy and plugin hardening are documented in
[Local cache and plugin hardening](security-hardening.md).

## Live video

RCH tells its teams over LXMF that a video started or ended, and passes on the WebRTC offer
and answer of a player. The picture comes from a video server over IP. See
[Live video](architecture/live-video.md).

## Vehicle HUD

The HUD (`/hud`) is a read-only view over the existing marker, event and message
projections plus a display-only position watch. It adds no runtime, protocol or replication
behavior. See [Vehicle HUD](plugins/vehicle-hud.md).

## Essential mode

The setup wizard offers **Essential** or **Full**. Essential is a UI preference
(`reticulum.mobile.appMode.v1` in localStorage, `apps/mobile/src/utils/appMode.ts`); the
runtime, the APK and the wire formats are the same. It is unrelated to the `rem-light.apk`
packaging, which only leaves out the bundled plugin installers.

- **Screens:** chat (home), Peers, and the Identity, SOS, Battery saver, Node and About
  settings pages. A router guard sends every other route to chat, so notification taps and
  old links cannot open a hidden screen.
- **Settings forced when the wizard finishes** (`essentialSettingsPatch`): the R3AKT Server
  as the only TCP client, RNode off, hub mode Autonomous, transport relaying off, location
  sharing off, active team Yellow.
- **Teams and household are hidden, not removed.** The runtime derives a saved peer's
  Inner Circle tier from local team membership and uses that for chat policy and offline SOS
  delivery, so every saved peer stays in the default (Yellow) team. Household defaults are
  filled by the runtime.
- **Data it does not show** (events, checklists, EAM, telemetry, markers) is still received
  and stored, so switching to Full later shows it. Their in-app notifications are skipped;
  native Android notifications for them are not.
- **Switching modes:** Settings → Run setup wizard again. Choosing Essential on an existing
  install replaces custom TCP servers and turns off LoRa, hub routing and location sharing.
