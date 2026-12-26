<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { PhVideoCamera as VideoCamera } from "@phosphor-icons/vue";
import type { LiveVideo } from "@reticulum/node-client";

import LiveVideoPlayer from "../components/video/LiveVideoPlayer.vue";
import { useNodeStore } from "../stores/nodeStore";
import { useVideosStore } from "../stores/videosStore";
import { listNotice, videoFacts, videoName } from "../utils/liveVideo";

/** Often enough for "Not confirmed since" to appear in time. */
const RELOAD_MS = 60_000;

const nodeStore = useNodeStore();
const videos = useVideosStore();
const watching = ref<LiveVideo>();
const ended = ref("");
const items = computed(() => videos.listing.items);
const notice = computed(() => videos.lastError || (videos.loaded ? listNotice(videos.listing, nodeStore.status.running) : ""));
const asking = computed(() => videos.listing.request?.state === "waiting");

function watchVideo(video: LiveVideo): void {
  ended.value = "";
  watching.value = video;
}

// The hub said that the video on screen has ended, or its details changed.
watch(items, (next) => {
  const open = watching.value;
  if (!open) return;
  watching.value = next.find((video) => video.streamId === open.streamId);
  if (!watching.value) ended.value = `${videoName(open)} has ended.`;
});

/** A radio is spared: there the hub is asked only when the person wants it. */
async function reload(): Promise<void> {
  const old = videos.listing.network && items.value.some((video) => !video.confirmed);
  await (old ? videos.askHub() : videos.load());
}

let timer: number | undefined;
onMounted(() => {
  videos.init();
  void videos.askHub();
  timer = window.setInterval(() => { if (document.visibilityState === "visible") void reload(); }, RELOAD_MS);
});
onUnmounted(() => window.clearInterval(timer));
</script>

<template>
  <section class="view">
    <LiveVideoPlayer v-if="watching" :key="watching.streamId" :video="watching" @close="watching = undefined" />

    <section class="panel">
      <div class="panel-head">
        <h2>Live videos</h2>
        <button type="button" class="pill" :disabled="asking || !videos.listing.hub" @click="videos.askHub()">Refresh</button>
      </div>
      <p v-if="ended" class="copy" role="status">{{ ended }}</p>
      <p v-if="notice" class="copy" role="status">{{ notice }}</p>
      <p v-if="items.length > 0 && !videos.listing.network" class="copy">
        Needs a network connection to the video server. Over the radio alone, REM can only list videos.
      </p>
      <ul v-if="items.length > 0" class="list">
        <li v-for="video in items" :key="video.streamId" class="item">
          <VideoCamera :size="28" aria-hidden="true" />
          <div class="item-copy">
            <strong>{{ videoName(video) }}</strong>
            <span :class="{ old: !video.confirmed }">{{ videoFacts(video) }}</span>
          </div>
          <span v-if="watching?.streamId === video.streamId" class="now">Watching</span>
          <button
            v-else
            type="button"
            class="pill"
            :aria-label="`Watch ${videoName(video)}`"
            :disabled="!videos.listing.network"
            @click="watchVideo(video)"
          >
            Watch
          </button>
        </li>
      </ul>
    </section>
  </section>
</template>

<style scoped src="./VideosView.css"></style>
