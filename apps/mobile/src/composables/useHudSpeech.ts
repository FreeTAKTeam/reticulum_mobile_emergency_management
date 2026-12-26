import { onBeforeUnmount, watch, type Ref } from "vue";

import { speakOffline, stopOfflineSpeech } from "../services/vehicleHud";
import type { HudEvent, HudMessage } from "../utils/hudFeed";
import { distanceMetres, fixState, type HudMarkerView } from "../utils/hudNavigation";
import type { HudSettings } from "../utils/hudSettings";
import {
  MarkerApproach,
  PRIORITY_CRITICAL,
  PRIORITY_MARKER,
  PRIORITY_NORMAL,
  SpeechQueue,
  eventSpeech,
  markerSpeech,
  messageSpeech,
} from "../utils/hudSpeech";
import type { HudSource } from "./useHudSource";

/** An event synced late from a peer is history, not news. */
const MAX_SPOKEN_EVENT_AGE_MS = 10 * 60_000;

export function useHudSpeech(
  source: HudSource,
  settings: Readonly<Ref<HudSettings>>,
  navigation: { ahead: Readonly<Ref<HudMarkerView[]>>; speed: Readonly<Ref<number | undefined>> },
) {
  const queue = new SpeechQueue(
    (text) => speakOffline(text, settings.value.speechRate, settings.value.speechVoice),
    stopOfflineSpeech,
  );
  const approach = new MarkerApproach();

  watch(source.fix, (fix) => {
    if (!fix || !settings.value.speakMarkers || fixState(fix, Date.now()) !== "fresh") {
      return;
    }
    const distances = source.markers.value.map(({ key, lat, lon }) =>
      ({ key, distanceM: distanceMetres(fix.lat, fix.lon, lat, lon) }));
    for (const marker of approach.update(
      navigation.ahead.value, distances, navigation.speed.value, settings.value.markerAnnounceM,
    )) {
      queue.announce(`marker:${marker.key}`, markerSpeech(marker), PRIORITY_MARKER, true);
    }
  });

  onBeforeUnmount(() => queue.close());

  return {
    announceMessage(message: HudMessage): void {
      if (settings.value.speakChat) {
        queue.announce(`message:${message.key}`, messageSpeech(message, settings.value.hideMessageContent), PRIORITY_NORMAL);
      }
    },
    announceEvent(event: HudEvent): void {
      const enabled = event.critical ? settings.value.speakCritical : settings.value.speakEvents;
      if (enabled && Date.now() - event.at < MAX_SPOKEN_EVENT_AGE_MS) {
        queue.announce(`event:${event.key}`, eventSpeech(event), event.critical ? PRIORITY_CRITICAL : PRIORITY_NORMAL);
      }
    },
  };
}
