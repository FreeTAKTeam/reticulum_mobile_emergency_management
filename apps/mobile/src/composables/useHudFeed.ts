import { computed, shallowRef, triggerRef, watch, type Ref } from "vue";

import { recordArrivals, selectCard } from "../utils/hudFeed";

/** Picks the item one HUD card shows and reports each item that arrives while the HUD is open. */
export function useHudFeed<T extends { key: string; at: number; critical?: boolean }>(options: {
  items: Readonly<Ref<readonly T[]>>;
  ready: Readonly<Ref<boolean>>;
  now: Readonly<Ref<number>>;
  visibleMs: () => number;
  onArrival: (item: T) => void;
}) {
  const arrivals = shallowRef(new Map<string, number>());
  let openedAt: number | undefined;

  watch([options.items, options.ready], () => {
    if (!options.ready.value) {
      return;
    }
    const opening = openedAt === undefined;
    const at = Date.now();
    openedAt ??= at;
    const added = options.items.value.filter((item) => !arrivals.value.has(item.key));
    if (added.length === 0) {
      return;
    }
    recordArrivals(arrivals.value, options.items.value, at, opening);
    triggerRef(arrivals);
    if (!opening) {
      [...added].sort((left, right) => left.at - right.at).forEach(options.onArrival);
    }
  }, { immediate: true });

  const card = computed(() => {
    // `now` ticks twice a second and may trail an arrival by that much.
    const item = selectCard(options.items.value, arrivals.value, options.now.value, options.visibleMs());
    if (!item) {
      return null;
    }
    // Senders' clocks can be wrong, so what arrived here is timed by this phone.
    const arrived = arrivals.value.get(item.key) ?? 0;
    const receivedAt = arrived > (openedAt ?? 0) ? arrived : item.at;
    return { item, ageMs: Math.max(0, options.now.value - receivedAt) };
  });
  return { card };
}
