import { onMounted, onUnmounted, ref, shallowRef } from "vue";

import { useVideosStore } from "../stores/videosStore";
import { requestProblem } from "../utils/liveVideo";

/** `frozen` means that the last picture is old, so it must not pass for a live one. */
export type LiveVideoState = "asking" | "connecting" | "live" | "frozen" | "failed";

const CHECK_MS = 2000;
const FROZEN_CHECKS = 2;
const LOST_CHECKS = 3;
const FIRST_PICTURE_CHECKS = 5;
const GATHERING_MS = 2000;
/** Every attempt costs a message to the hub and one back. */
const MAX_RETRIES = 3;
const UNREACHABLE = "This phone can't reach the video server. Check that it is on a network that can.";

/** The offer must hold every address of this phone: none can follow later. */
function addressesGathered(peer: RTCPeerConnection): Promise<void> {
  return new Promise((resolve) => {
    const finish = (): void => {
      window.clearTimeout(timer);
      peer.removeEventListener("icegatheringstatechange", check);
      resolve();
    };
    const check = (): void => { if (peer.iceGatheringState === "complete") finish(); };
    const timer = window.setTimeout(finish, GATHERING_MS);
    peer.addEventListener("icegatheringstatechange", check);
    check();
  });
}

async function decodedFrames(peer: RTCPeerConnection): Promise<number> {
  let frames = 0;
  (await peer.getStats()).forEach((entry) => {
    if (entry.type === "inbound-rtp" && entry.kind === "video") frames = entry.framesDecoded ?? 0;
  });
  return frames;
}

/** Plays one video while its component is mounted and the app is on screen. */
export function useLiveVideo(streamId: string) {
  const videos = useVideosStore();
  const media = shallowRef<MediaStream | null>(null);
  const state = ref<LiveVideoState>("asking");
  const problem = ref("");
  let current: { peer: RTCPeerConnection; abort: AbortController } | undefined;
  let retries = 0;
  let retryTimer: number | undefined;
  let checkTimer: number | undefined;

  function disconnect(): void {
    window.clearTimeout(retryTimer);
    window.clearInterval(checkTimer);
    current?.abort.abort();
    // The video server ends its side once this one is gone.
    current?.peer.close();
    current = undefined;
    media.value = null;
  }

  function fail(reason: string): void {
    disconnect();
    problem.value = reason;
    state.value = "failed";
  }

  function lose(): void {
    if (retries >= MAX_RETRIES) {
      fail("The connection was lost.");
      return;
    }
    disconnect();
    problem.value = "The connection was lost. Trying again.";
    state.value = "asking";
    retryTimer = window.setTimeout(() => void connect(), 1000 * 2 ** retries);
    retries += 1;
  }

  function watchPicture(peer: RTCPeerConnection): void {
    let frames = 0;
    let idle = 0;
    let checking = false;
    const check = async (): Promise<void> => {
      const next = await decodedFrames(peer);
      if (current?.peer !== peer) return;
      if (next > frames) {
        frames = next;
        idle = 0;
        retries = 0;
        problem.value = "";
        state.value = "live";
        return;
      }
      idle += 1;
      if (frames > 0) {
        if (idle >= LOST_CHECKS) lose();
        else if (idle >= FROZEN_CHECKS) state.value = "frozen";
      } else if (idle >= FIRST_PICTURE_CHECKS) {
        fail(peer.connectionState === "connected" ? "No picture arrives." : UNREACHABLE);
      }
    };
    checkTimer = window.setInterval(() => {
      if (checking) return;
      checking = true;
      check()
        .catch((error: unknown) => console.warn("Unable to check a live video", error))
        .finally(() => { checking = false; });
    }, CHECK_MS);
    peer.onconnectionstatechange = () => {
      if (current?.peer !== peer || peer.connectionState !== "failed") return;
      if (frames > 0) lose();
      else fail(UNREACHABLE);
    };
  }

  async function connect(): Promise<void> {
    disconnect();
    if (typeof RTCPeerConnection === "undefined") {
      fail("This device can't play live video.");
      return;
    }
    state.value = "asking";
    const peer = new RTCPeerConnection();
    const abort = new AbortController();
    current = { peer, abort };
    peer.addTransceiver("video", { direction: "recvonly" });
    peer.ontrack = ({ track, streams }) => {
      if (!abort.signal.aborted) media.value = streams[0] ?? new MediaStream([track]);
    };
    try {
      await peer.setLocalDescription(await peer.createOffer());
      await addressesGathered(peer);
      if (abort.signal.aborted) return;
      const request = await videos.askToWatch(streamId, peer.localDescription?.sdp ?? "", abort.signal);
      if (abort.signal.aborted) return;
      if (request.state !== "answered" || !request.answer) {
        fail(requestProblem(request) || "The hub's answer can't be used.");
        return;
      }
      state.value = "connecting";
      watchPicture(peer);
      await peer.setRemoteDescription({ type: "answer", sdp: request.answer });
    } catch (error: unknown) {
      if (!abort.signal.aborted) fail(error instanceof Error ? error.message : String(error));
    }
  }

  function retry(): void {
    retries = 0;
    problem.value = "";
    void connect();
  }

  /** A video that nobody sees would only cost data and battery. */
  function followVisibility(): void {
    if (document.visibilityState === "hidden") disconnect();
    else if (!current && state.value !== "failed") retry();
  }

  onMounted(() => {
    document.addEventListener("visibilitychange", followVisibility);
    void connect();
  });
  onUnmounted(() => {
    document.removeEventListener("visibilitychange", followVisibility);
    disconnect();
  });

  return { media, state, problem, retry };
}
