/** Live videos of the team. The hub tells of them over LXMF; the picture comes from a video server. */
export interface LiveVideo {
  streamId: string;
  name?: string;
  /** Destination hash of the map object that the video belongs to. */
  objectId?: string;
  startedAtMs: number;
  /** When the hub last said that the video is live. */
  confirmedAtMs: number;
  /** False once the hub's word is too old. The video may still be live. */
  confirmed: boolean;
}

export const VIDEO_REQUEST_STATES = ["waiting", "answered", "refused", "unsent", "lost"] as const;

/** `unsent` never left this device; for `lost` no answer came in time. */
export type VideoRequestState = (typeof VIDEO_REQUEST_STATES)[number];

export interface VideoRequest {
  state: VideoRequestState;
  /** The hub's code when it refused, such as `not_live`. */
  reason?: string;
}

export interface VideoListing {
  /** False without a hub: videos only come from one. */
  hub: boolean;
  /** Whether a connection other than a radio is up. The picture needs one. */
  network: boolean;
  items: LiveVideo[];
  /** The newest question to the hub for its list. */
  request?: VideoRequest & { askedAtMs: number };
}

/** `answer` is the video server's WebRTC answer. */
export type VideoPlayRequest = VideoRequest & { answer?: string };

export interface VideosClient {
  listVideos(): Promise<VideoListing>;
  /** Asks the hub for its list. The answer arrives as a `Videos` update. */
  refreshVideos(): Promise<void>;
  /** Passes a WebRTC offer to the hub; returns the ID of the request. */
  requestVideoPlay(streamId: string, offer: string): Promise<string>;
  /** What became of that request. An ended one is given only once. */
  takeVideoPlay(requestId: string): Promise<VideoPlayRequest>;
  /** Opens the screen of a plugin that sends a video from this phone. */
  openVideoPlugin(pluginId: string): Promise<void>;
}

export function isVideosClient(client: unknown): client is VideosClient {
  return typeof (client as Partial<VideosClient> | null)?.listVideos === "function";
}
