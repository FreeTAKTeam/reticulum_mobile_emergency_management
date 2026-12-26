<script setup lang="ts">
import { formatAge } from "../../utils/hudNavigation";
import type { HudEvent } from "../../utils/hudFeed";
import { mecpCategoryIconBody } from "../../utils/mecpCategoryIcons";

defineProps<{ event: HudEvent; ageMs: number }>();
</script>

<template>
  <article class="hud-card hud-event" :class="[`severity-${event.status}`, { critical: event.critical }]" aria-label="Latest event">
    <p class="hud-card-head">
      <!-- eslint-disable-next-line vue/no-v-html -- static icon markup shared with the map -->
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" v-html="mecpCategoryIconBody(event.categoryCode)"></svg>
      <span>{{ event.severity || event.category }}</span>
      <time>{{ formatAge(ageMs) }}</time>
    </p>
    <h2>{{ event.title }}</h2>
    <p v-if="event.details" class="hud-card-text">{{ event.details }}</p>
    <p class="hud-card-from">{{ event.callsign }}<template v-if="event.severity"> · {{ event.category }}</template></p>
  </article>
</template>
