<script setup lang="ts">
import { computed } from "vue";

import { cardinalLabel, compassTicks, normalizeDegrees, type HudHeading } from "../../utils/hudNavigation";

const props = defineProps<{
  /** Smoothed and unwrapped; null while no heading is known. */
  shown: number | null;
  heading: HudHeading | null;
  fieldOfView: number;
}>();

const SOURCES: Record<HudHeading["source"], string> = { gps: "GPS", held: "GPS, stopped", compass: "Compass" };

const ticks = computed(() => props.shown === null ? [] : compassTicks(props.shown, props.fieldOfView));
const value = computed(() => {
  if (props.shown === null) {
    return "---";
  }
  const deg = Math.round(normalizeDegrees(props.shown)) % 360;
  return `${String(deg).padStart(3, "0")}° ${cardinalLabel(deg)}`;
});
const note = computed(() => {
  if (!props.heading) {
    return "No heading";
  }
  return props.heading.reliable ? SOURCES[props.heading.source] : `${SOURCES[props.heading.source]} unreliable`;
});
</script>

<template>
  <div class="hud-compass" :class="{ unreliable: !heading?.reliable }" role="img" :aria-label="`Heading ${value}, ${note}`">
    <div class="hud-compass-ribbon">
      <span
        v-for="tick in ticks"
        :key="tick.key"
        class="hud-tick"
        :class="{ major: tick.major, labelled: tick.label }"
        :style="{ left: `${50 + (tick.offset / fieldOfView) * 100}%` }"
      ><b v-if="tick.label">{{ tick.label }}</b></span>
    </div>
    <span class="hud-compass-pointer"></span>
    <p class="hud-heading">
      <strong data-testid="hud-heading">{{ value }}</strong>
      <small data-testid="hud-heading-source">{{ note }}</small>
    </p>
  </div>
</template>
