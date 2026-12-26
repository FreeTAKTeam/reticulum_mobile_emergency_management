<script setup lang="ts">
import { formatDistance, formatEta, type HudMarkerPlacement } from "../../utils/hudNavigation";
import { mdiPathFor } from "../../utils/mapMarkerIcons";
import { markerSymbolColor } from "../../utils/mapMarkerPresentation";

defineProps<{
  markers: readonly HudMarkerPlacement[];
  labelWidth: number;
  iconFor: (symbol: string) => string | undefined;
  stale: boolean;
}>();
</script>

<template>
  <ul class="hud-markers" :class="{ stale }" aria-label="Markers ahead">
    <li
      v-for="marker in markers"
      :key="marker.key"
      class="hud-marker"
      :data-row="marker.row"
      :style="{ width: `${labelWidth}px`, transform: `translateX(${marker.labelX - labelWidth / 2}px)` }"
    >
      <!-- The symbol marks the exact bearing; only the text is kept inside the screen. -->
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        :style="{ color: markerSymbolColor(marker.symbol), transform: `translateX(${marker.x - marker.labelX}px)` }"
      ><path :d="mdiPathFor(iconFor(marker.symbol))" fill="currentColor" /></svg>
      <strong>{{ marker.name }}</strong>
      <span>{{ formatDistance(marker.distanceM) }}</span>
      <span v-if="marker.etaSeconds !== undefined" class="hud-eta">{{ formatEta(marker.etaSeconds) }}</span>
    </li>
  </ul>
</template>
