<script setup lang="ts">
import { computed } from "vue";

import { formatSpeed, type HudFixState } from "../../utils/hudNavigation";

const props = defineProps<{
  speed: number | undefined;
  units: "kmh" | "mph";
  status: HudFixState;
  gpsError: string;
  straightLineEta: boolean;
}>();

const note = computed(() => {
  if (props.status === "missing") {
    return props.gpsError || "Waiting for GPS";
  }
  if (props.status === "stale") {
    return "GPS signal lost";
  }
  return props.straightLineEta ? "~ straight-line time, not by road" : "";
});
</script>

<template>
  <div class="hud-speed">
    <p>
      <strong data-testid="hud-speed">{{ formatSpeed(speed, units) }}</strong>
      <span>{{ units === "mph" ? "mph" : "km/h" }}</span>
    </p>
    <small :class="{ warning: status !== 'fresh' }" data-testid="hud-status">{{ note }}</small>
  </div>
</template>
