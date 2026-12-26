<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { PhCornersIn as CornersIn, PhCornersOut as CornersOut, PhX as Close } from "@phosphor-icons/vue";
import type { LiveVideo } from "@reticulum/node-client";

import { useLiveVideo, type LiveVideoState } from "../../composables/useLiveVideo";
import { registerBackNavigationHandler } from "../../utils/androidBackNavigation";
import { videoFacts, videoName } from "../../utils/liveVideo";

const props = defineProps<{ video: LiveVideo }>();
const emit = defineEmits<{ close: [] }>();

const LOOKS: Record<LiveVideoState, { word: string; notice: string }> = {
  asking: { word: "Asking", notice: "Asking the hub" },
  connecting: { word: "Connecting", notice: "Connecting to the video server" },
  live: { word: "Live", notice: "" },
  frozen: { word: "Frozen", notice: "The picture stands still" },
  failed: { word: "No picture", notice: "Can't play this video" },
};

// The view keys the player by its stream, so the ID never changes here.
const { media, state, problem, retry } = useLiveVideo(props.video.streamId);
const screen = ref<HTMLVideoElement | null>(null);
const maximized = ref(false);
const look = computed(() => LOOKS[state.value]);

watch([screen, media], ([element, stream]) => {
  if (element) element.srcObject = stream;
});

function restore(): boolean {
  const was = maximized.value;
  maximized.value = false;
  return was;
}

function onKey(event: KeyboardEvent): void {
  if (event.key === "Escape") restore();
}

let stopBack: (() => void) | undefined;
onMounted(() => {
  stopBack = registerBackNavigationHandler(restore);
  window.addEventListener("keydown", onKey);
});
onUnmounted(() => {
  stopBack?.();
  window.removeEventListener("keydown", onKey);
});
</script>

<template>
  <section class="player" :class="{ maximized }" :aria-label="`Video ${videoName(video)}`">
    <div class="screen">
      <video ref="screen" autoplay muted playsinline :aria-label="`Live picture of ${videoName(video)}`"></video>
      <div v-if="look.notice" class="notice" role="status">
        <strong>{{ look.notice }}</strong>
        <span v-if="problem">{{ problem }}</span>
        <button v-if="state === 'failed'" type="button" class="retry" @click="retry">Try again</button>
      </div>
    </div>
    <div class="bar">
      <div class="names">
        <strong>{{ videoName(video) }}</strong>
        <span>{{ videoFacts(video) }}</span>
      </div>
      <span class="state" :class="state">{{ look.word }}</span>
      <button type="button" class="icon" :aria-label="maximized ? 'Make smaller' : 'Maximize'" @click="maximized = !maximized">
        <CornersIn v-if="maximized" :size="22" aria-hidden="true" />
        <CornersOut v-else :size="22" aria-hidden="true" />
      </button>
      <button type="button" class="icon" aria-label="Stop watching" @click="emit('close')">
        <Close :size="22" aria-hidden="true" />
      </button>
    </div>
  </section>
</template>

<style scoped>
.player {
  background: rgb(6 20 45 / 92%);
  border: 1px solid rgb(82 180 255 / 45%);
  border-radius: 15px;
  display: grid;
  grid-template-rows: minmax(0, 1fr) auto;
  overflow: hidden;
}

.player.maximized {
  background: #020710;
  border: 0;
  border-radius: 0;
  inset: 0;
  padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
  position: fixed;
  z-index: 2000;
}

.screen {
  aspect-ratio: 16 / 9;
  background: #000;
  min-height: 0;
  position: relative;
}

.maximized .screen {
  aspect-ratio: auto;
}

.screen video {
  height: 100%;
  inset: 0;
  object-fit: contain;
  position: absolute;
  width: 100%;
}

.notice {
  align-content: center;
  background: rgb(2 7 16 / 72%);
  color: #def1ff;
  display: grid;
  font-family: var(--font-body);
  gap: 0.45rem;
  inset: 0;
  justify-items: center;
  overflow-y: auto;
  padding: 0.8rem;
  position: absolute;
  text-align: center;
}

.notice span {
  color: #b4c9e8;
  font-size: 0.9rem;
}

.bar {
  align-items: center;
  display: flex;
  gap: 0.5rem;
  padding: 0.5rem 0.6rem;
}

.names {
  display: grid;
  flex: 1 1 auto;
  font-family: var(--font-body);
  min-width: 0;
}

.names strong,
.names span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.names strong {
  color: #e2f2ff;
  font-size: 0.98rem;
}

.names span {
  color: #90a9d2;
  font-size: 0.82rem;
}

.state {
  border: 1px solid rgb(78 123 196 / 45%);
  border-radius: 999px;
  color: #a9c4ea;
  font: 700 0.75rem var(--font-ui);
  letter-spacing: 0.06em;
  padding: 0.25rem 0.6rem;
  text-transform: uppercase;
  white-space: nowrap;
}

.state.live {
  border-color: rgb(96 226 160 / 60%);
  color: #8ff0bd;
}

.state.frozen {
  border-color: rgb(255 196 92 / 60%);
  color: #ffd68a;
}

.state.failed {
  border-color: rgb(255 180 171 / 55%);
  color: #ffb4ab;
}

.icon,
.retry {
  background: linear-gradient(180deg, rgb(10 35 72 / 88%), rgb(6 24 54 / 92%));
  border: 1px solid rgb(74 133 207 / 45%);
  color: #8fdbff;
  cursor: pointer;
}

.icon {
  align-items: center;
  border-radius: 12px;
  display: inline-flex;
  flex: none;
  height: 44px;
  justify-content: center;
  width: 44px;
}

.retry {
  border-radius: 999px;
  font: 700 0.8rem var(--font-ui);
  letter-spacing: 0.08em;
  min-height: 44px;
  padding: 0 1.1rem;
  text-transform: uppercase;
}
</style>
