import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";

import { DEMO_MARKERS, DEMO_SYMBOL_ICONS, demoFrame } from "../utils/hudDemo";
import type { HudSource } from "./useHudSource";

/** Developer-only. Never touches a store, the runtime client or storage. */
export function useHudDemoSource(): HudSource {
  const startedAt = Date.now();
  const frame = shallowRef(demoFrame(startedAt, startedAt));
  let timer: number | undefined;
  onMounted(() => {
    timer = window.setInterval(() => { frame.value = demoFrame(startedAt, Date.now()); }, 250);
  });
  onBeforeUnmount(() => window.clearInterval(timer));
  return {
    fix: computed(() => frame.value.fix),
    // Writable so the view can hand it to the device bridge; real sensor values are dropped.
    compass: computed({ get: () => frame.value.compass, set: () => undefined }),
    gpsError: ref(""),
    markers: ref(DEMO_MARKERS),
    iconFor: (symbol) => DEMO_SYMBOL_ICONS[symbol],
    messages: computed(() => frame.value.messages),
    events: computed(() => frame.value.events),
    messagesReady: ref(true),
    eventsReady: ref(true),
  };
}
