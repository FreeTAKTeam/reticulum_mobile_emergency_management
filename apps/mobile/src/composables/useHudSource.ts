import type { MapMarkerRecord } from "@reticulum/node-client";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, type Ref } from "vue";

import { telemetryService } from "../services/telemetry";
import { useEventsStore } from "../stores/eventsStore";
import { useMapMarkersStore } from "../stores/mapMarkersStore";
import { displayNameForDestination, isDestinationHash, messageTimestamp, safeMessageBody } from "../stores/messagingModel";
import { useMessagingStore } from "../stores/messagingStore";
import { useNodeStore } from "../stores/nodeStore";
import { communityEventSourceIdentity } from "../utils/communityStatus";
import { toHudEvent, type HudEvent, type HudMessage } from "../utils/hudFeed";
import type { HudCompass, HudFix, HudMarkerInput } from "../utils/hudNavigation";

type Read<T> = Readonly<Ref<T>>;

/** Everything the HUD shows. The view cannot tell live data from the demonstration. */
export interface HudSource {
  fix: Read<HudFix | null>;
  compass: Ref<HudCompass | null>;
  gpsError: Read<string>;
  markers: Read<readonly HudMarkerInput[]>;
  iconFor: (symbol: string) => string | undefined;
  messages: Read<HudMessage[]>;
  events: Read<HudEvent[]>;
  /** False while stored history is still loading; it must not look like new arrivals. */
  messagesReady: Read<boolean>;
  eventsReady: Read<boolean>;
}

function toMarkerInput(marker: MapMarkerRecord): HudMarkerInput {
  const { objectDestinationHash: key, name, symbol, lat, lon } = marker;
  return { key, name, symbol, lat, lon };
}

export function useHudLiveSource(): HudSource {
  const nodeStore = useNodeStore();
  const messagingStore = useMessagingStore();
  const eventsStore = useEventsStore();
  const markersStore = useMapMarkersStore();
  const fix = shallowRef<HudFix | null>(null);
  const gpsError = ref("");
  let stopWatch: (() => void) | undefined;
  let unmounted = false;

  onMounted(async () => {
    void markersStore.init();
    try {
      const stop = await telemetryService.watchPosition(
        (next) => {
          fix.value = next;
          gpsError.value = "";
        },
        (message) => { gpsError.value = message; },
      );
      if (unmounted) {
        stop();
      } else {
        stopWatch = stop;
      }
    } catch (error: unknown) {
      gpsError.value = error instanceof Error ? error.message : String(error);
    }
  });
  onBeforeUnmount(() => {
    unmounted = true;
    stopWatch?.();
  });

  function senderName(conversationId: string, sourceHex: string): string {
    const listed = messagingStore.conversations.find((item) => item.conversationId === conversationId)?.displayName;
    const name = listed && !isDestinationHash(listed) ? listed : displayNameForDestination(sourceHex, nodeStore);
    return isDestinationHash(name) ? `peer ${name.slice(0, 6)}` : name || "unknown sender";
  }

  return {
    fix,
    compass: shallowRef<HudCompass | null>(null),
    gpsError,
    markers: computed(() => markersStore.markers.map(toMarkerInput)),
    iconFor: (symbol) => markersStore.symbolsById.get(symbol)?.mdi,
    messages: computed(() => messagingStore.inboundMessages.map((message) => ({
      key: message.messageIdHex,
      sender: senderName(message.conversationId, message.sourceHex?.trim() || message.destinationHex),
      text: safeMessageBody(message),
      at: messageTimestamp(message),
    }))),
    events: computed(() => {
      const households = new Map(eventsStore.communityRecords.map((item) => [item.sourceIdentity.toLowerCase(), item]));
      return eventsStore.incomingRecords.map((record) =>
        toHudEvent(record, households.get(communityEventSourceIdentity(record.uid))));
    }),
    messagesReady: computed(() => messagingStore.hydrated),
    eventsReady: computed(() => eventsStore.hydrated),
  };
}
