<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import { PhBroadcast as Broadcast, PhVideoCamera as VideoCamera } from "@phosphor-icons/vue";
import type { LiveVideo } from "@reticulum/node-client";

import LiveVideoPlayer from "../components/video/LiveVideoPlayer.vue";
import { useNodeStore } from "../stores/nodeStore";
import { useVideosStore } from "../stores/videosStore";
import { listNotice, videoFacts, videoName, videoSenders } from "../utils/liveVideo";

/** Often enough for "Not confirmed since" to appear in time. */
const RELOAD_MS = 60_000;

const nodeStore = useNodeStore();
const videos = useVideosStore();
const watching = ref<LiveVideo>();
const ended = ref("");
const items = computed(() => videos.listing.items);
const notice = computed(() => videos.lastError || (videos.loaded ? listNotice(videos.listing, nodeStore.status.running) : ""));
const asking = computed(() => videos.listing.request?.state === "waiting");

const senders = computed(() => videoSenders(nodeStore.plugins));
const sendProblem = ref("");

async function openSender(pluginId: string): Promise<void> {
  sendProblem.value = "";
  try {
    await videos.openSender(pluginId);
  } catch (error: unknown) {
    sendProblem.value = error instanceof Error ? error.message : String(error);
  }
}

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
  void nodeStore.refreshPluginProjection();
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

    <section class="panel" aria-labelledby="send-video">
      <div class="panel-head"><h2 id="send-video">Send a video</h2></div>
      <p v-if="senders.length === 0" class="copy">
        A plugin sends the video, for example Phone Camera. Turn one on in
        <RouterLink :to="{ name: 'settings-plugins' }">Settings &gt; Plugins</RouterLink>.
      </p>
      <p v-if="sendProblem" class="copy" role="alert">{{ sendProblem }}</p>
      <ul v-if="senders.length > 0" class="list" aria-label="Plugins that send video">
        <li v-for="plugin in senders" :key="plugin.pluginId" class="item">
          <Broadcast :size="28" aria-hidden="true" />
          <div class="item-copy">
            <strong>{{ plugin.displayName }}</strong>
            <span>{{ plugin.state === "Running" ? "Opens its own screen. Nothing is sent before you press Send there." : "Not running" }}</span>
          </div>
          <button
            type="button"
            class="pill"
            :aria-label="`Open ${plugin.displayName}`"
            :disabled="plugin.state !== 'Running' || !videos.listing.hub"
            @click="openSender(plugin.pluginId)"
          >
            Open
          </button>
        </li>
      </ul>
    </section>
  </section>
</template>

<style scoped src="./VideosView.css"></style>
