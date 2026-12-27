import type { InstalledPluginRecord, LiveVideo, VideoListing, VideoRequest } from "@reticulum/node-client";

export const videoName = (video: Pick<LiveVideo, "name">): string => video.name || "Unnamed video";

/** The hub's refusals in plain words. */
const REFUSALS: Record<string, string> = {
  busy: "The hub is busy. Try again in a moment.",
  not_live: "This video has ended.",
  playback_off: "Watching is switched off on the hub's video server.",
  stopped: "This video was stopped on the hub.",
  unauthorized: "The hub does not allow this.",
  unknown_command: "This hub has no live video yet. It needs a newer RCH.",
  unplayable: "This video's format can't be played here.",
  video_off: "This hub has no video server.",
  video_unavailable: "The hub can't reach its video server.",
};

export function requestProblem(request: VideoRequest): string {
  switch (request.state) {
    case "refused": return REFUSALS[request.reason ?? ""] ?? `The hub refused (${request.reason ?? "no reason given"}).`;
    case "unsent": return "The hub can't be reached.";
    case "lost": return "The hub did not answer.";
    default: return "";
  }
}

/** The clock time, with the day when it is not today. */
export function videoTime(atMs: number, now = Date.now()): string {
  const at = new Date(atMs);
  const today = at.toDateString() === new Date(now).toDateString();
  return at.toLocaleString([], { weekday: today ? undefined : "short", hour: "2-digit", minute: "2-digit" });
}

/** An old word of the hub is no sign that a video has ended. */
export function videoFacts(video: LiveVideo, now = Date.now()): string {
  return video.confirmed
    ? `Live since ${videoTime(video.startedAtMs, now)}`
    : `Not confirmed since ${videoTime(video.confirmedAtMs, now)}`;
}

/** What to say about the list itself, or nothing when it speaks for itself. */
export function listNotice(listing: VideoListing, running: boolean): string {
  if (!running) return "REM is stopped. Start it to see your team's videos.";
  if (!listing.hub) return "Live videos come from a hub. Choose an RCH in Settings.";
  if (listing.request?.state === "waiting") return "Asking the hub";
  const problem = listing.request ? requestProblem(listing.request) : "";
  if (problem) return problem;
  return listing.items.length === 0 ? "No live video in your team." : "";
}

/** The plugins that the operator lets send a video from this phone. */
export function videoSenders(plugins: InstalledPluginRecord[]): InstalledPluginRecord[] {
  return plugins.filter((plugin) => plugin.trusted && plugin.enabled && plugin.state !== "Missing" && plugin.grantedCapabilities.videoPublish);
}
