<script setup lang="ts">
import { computed } from "vue";

import { previewText, type HudMessage } from "../../utils/hudFeed";
import { formatAge } from "../../utils/hudNavigation";

const props = defineProps<{ message: HudMessage; ageMs: number; hideContent: boolean; previewLength: number }>();
const text = computed(() => props.hideContent ? "New message" : previewText(props.message.text, props.previewLength));
</script>

<template>
  <article class="hud-card hud-chat" aria-label="Latest chat message">
    <p class="hud-card-head">
      <span>{{ message.sender }}</span>
      <time>{{ formatAge(ageMs) }}</time>
    </p>
    <p class="hud-card-text">{{ text }}</p>
  </article>
</template>
