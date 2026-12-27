import { CapacitorLibraryClient } from "./capacitor-library-client";
import {
  VIDEO_REQUEST_STATES,
  type LiveVideo,
  type VideoListing,
  type VideoPlayRequest,
  type VideosClient,
} from "./contracts-videos";

const text = (value: unknown): string | undefined => typeof value === "string" && value ? value : undefined;

function toLiveVideo(value: unknown): LiveVideo | undefined {
  const video = (value ?? {}) as Record<string, unknown>;
  const streamId = text(video.streamId);
  return streamId ? {
    streamId,
    name: text(video.name),
    objectId: text(video.objectId),
    startedAtMs: Number(video.startedAtMs ?? 0),
    confirmedAtMs: Number(video.confirmedAtMs ?? 0),
    confirmed: video.confirmed === true,
  } : undefined;
}

/** A state that this version does not know can't be waited for. */
export function toVideoPlayRequest(raw: Record<string, unknown>): VideoPlayRequest {
  return {
    state: VIDEO_REQUEST_STATES.find((state) => state === raw.state) ?? "lost",
    reason: text(raw.reason),
    answer: text(raw.answer),
  };
}

export function toVideoListing(raw: Record<string, unknown>): VideoListing {
  const request = raw.request as Record<string, unknown> | null | undefined;
  const { state, reason } = toVideoPlayRequest(request ?? {});
  return {
    hub: raw.hub === true,
    network: raw.network === true,
    items: Array.isArray(raw.items)
      ? raw.items.map(toLiveVideo).filter((video): video is LiveVideo => video !== undefined)
      : [],
    request: request ? { state, reason, askedAtMs: Number(request.askedAtMs ?? 0) } : undefined,
  };
}

/** Native video calls; which videos are live is decided in the runtime. */
export abstract class CapacitorVideosClient extends CapacitorLibraryClient implements VideosClient {
  async listVideos(): Promise<VideoListing> {
    await this.ready();
    return toVideoListing(await this.plugin.listVideos());
  }

  async refreshVideos(): Promise<void> {
    await this.ready();
    await this.plugin.refreshVideos();
  }

  async requestVideoPlay(streamId: string, offer: string): Promise<string> {
    await this.ready();
    const requestId = text((await this.plugin.requestVideoPlay({ streamId, offer })).requestId);
    if (!requestId) {
      throw new Error("The runtime returned no request ID.");
    }
    return requestId;
  }

  async takeVideoPlay(requestId: string): Promise<VideoPlayRequest> {
    await this.ready();
    return toVideoPlayRequest(await this.plugin.takeVideoPlay({ requestId }));
  }

  async openVideoPlugin(pluginId: string): Promise<void> {
    await this.ready();
    await this.plugin.openVideoPlugin({ pluginId });
  }
}
