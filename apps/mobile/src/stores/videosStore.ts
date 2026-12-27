import type { LiveVideo, VideoListing, VideoPlayRequest } from "@reticulum/node-client";
import { defineStore } from "pinia";
import { effectScope, ref, shallowRef, watch } from "vue";

import { notifyOperationalUpdateOnce, primeOperationalNotificationScope } from "../services/operationalNotifications";
import { videoName } from "../utils/liveVideo";
import { useNodeStore } from "./nodeStore";

/** An update can be missed, so an answer is also looked for this often. */
const ANSWER_CHECK_MS = 2000;

const notificationKey = (video: LiveVideo): string => `${video.streamId}:${video.startedAtMs}`;

/** The team's live videos, as the native runtime has them. */
export const useVideosStore = defineStore("videos", () => {
  const nodeStore = useNodeStore();
  const listing = shallowRef<VideoListing>({ hub: false, network: false, items: [] });
  const loaded = ref(false);
  const lastError = ref("");
  let initialized = false;
  let primed = false;
  let loadId = 0;

  const report = (error: unknown): void => {
    lastError.value = error instanceof Error ? error.message : String(error);
  };

  function notifyStarted(videos: LiveVideo[]): void {
    // While the app is hidden the Android service notifies.
    if (!primed || document.visibilityState === "hidden") {
      primed = true;
      primeOperationalNotificationScope("video", videos.map(notificationKey));
      return;
    }
    for (const video of videos) {
      if (video.confirmed) {
        void notifyOperationalUpdateOnce("video", notificationKey(video), "Live video", videoName(video), { route: "/library/videos" });
      }
    }
  }

  async function load(): Promise<void> {
    const id = ++loadId;
    try {
      const next = await (await nodeStore.videosClient()).listVideos();
      if (id !== loadId) return;
      listing.value = next;
      loaded.value = true;
      lastError.value = "";
      notifyStarted(next.items);
    } catch (error: unknown) {
      if (id === loadId) report(error);
    }
  }

  function init(): void {
    if (initialized) return;
    initialized = true;
    // The screen may be the first to call this, but its end must not end the subscription.
    effectScope(true).run(() => {
      nodeStore.onProjectionChange("Videos", () => void load());
      watch(() => nodeStore.status.running, () => void load(), { immediate: true });
    });
  }

  /** Reads the list again, then asks the hub unless an answer is on its way. */
  async function askHub(): Promise<void> {
    await load();
    if (!listing.value.hub || listing.value.request?.state === "waiting") return;
    try {
      await (await nodeStore.videosClient()).refreshVideos();
    } catch (error: unknown) {
      report(error);
    }
  }

  /** Passes a WebRTC offer through the hub and waits for what becomes of it. */
  async function askToWatch(streamId: string, offer: string, signal: AbortSignal): Promise<VideoPlayRequest> {
    const client = await nodeStore.videosClient();
    let wake = (): void => undefined;
    const stop = nodeStore.onProjectionChange("Videos", () => wake());
    try {
      const requestId = await client.requestVideoPlay(streamId, offer);
      for (;;) {
        const changed = new Promise<void>((resolve) => { wake = resolve; });
        const request = await client.takeVideoPlay(requestId);
        if (request.state !== "waiting" || signal.aborted) return request;
        const timer = window.setTimeout(() => wake(), ANSWER_CHECK_MS);
        await changed;
        window.clearTimeout(timer);
      }
    } finally {
      stop();
    }
  }

  const openSender = async (pluginId: string): Promise<void> => (await nodeStore.videosClient()).openVideoPlugin(pluginId);

  return { listing, loaded, lastError, init, load, askHub, askToWatch, openSender };
});
