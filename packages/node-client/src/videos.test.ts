import { describe, expect, it } from "vitest";

import { toVideoListing, toVideoPlayRequest } from "./capacitor-videos-client";
import { isVideosClient } from "./contracts-videos";

describe("video converters", () => {
  it("keeps valid videos, drops malformed ones and reads the request", () => {
    const listing = toVideoListing({
      hub: true,
      network: true,
      items: [
        { streamId: "01", name: "Drone 1", objectId: null, startedAtMs: 1, confirmedAtMs: 2, confirmed: true },
        { streamId: "02", name: null, startedAtMs: 1, confirmedAtMs: 2, confirmed: false },
        { name: "no ID" },
        null,
      ],
      request: { askedAtMs: 5, state: "refused", reason: "video_off" },
    });
    expect(listing.items).toEqual([
      { streamId: "01", name: "Drone 1", objectId: undefined, startedAtMs: 1, confirmedAtMs: 2, confirmed: true },
      { streamId: "02", name: undefined, objectId: undefined, startedAtMs: 1, confirmedAtMs: 2, confirmed: false },
    ]);
    expect(listing.request).toEqual({ askedAtMs: 5, state: "refused", reason: "video_off" });
  });

  it("handles an empty listing", () => {
    expect(toVideoListing({ request: null })).toEqual({ hub: false, network: false, items: [], request: undefined });
  });

  it("does not wait for a state that it does not know", () => {
    expect(toVideoPlayRequest({ state: "answered", answer: "v=0" })).toEqual({ state: "answered", reason: undefined, answer: "v=0" });
    expect(toVideoPlayRequest({ state: "waiting" }).state).toBe("waiting");
    expect(toVideoPlayRequest({ state: "later" }).state).toBe("lost");
    expect(toVideoPlayRequest({}).state).toBe("lost");
  });

  it("detects clients that know videos", () => {
    expect(isVideosClient({ listVideos: () => undefined })).toBe(true);
    expect(isVideosClient({})).toBe(false);
    expect(isVideosClient(null)).toBe(false);
  });
});
