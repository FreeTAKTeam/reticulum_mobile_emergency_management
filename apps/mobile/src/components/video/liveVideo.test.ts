import { expect, test } from "vitest";
import type { LiveVideo, VideoListing } from "@reticulum/node-client";

import { listNotice, requestProblem, videoFacts, videoName } from "../../utils/liveVideo";

const NOW = new Date("2026-12-26T14:50:00").getTime();
const video: LiveVideo = {
  streamId: "0011223344556677",
  name: "Drone 1",
  startedAtMs: new Date("2026-12-26T14:20:00").getTime(),
  confirmedAtMs: new Date("2026-12-26T14:21:00").getTime(),
  confirmed: true,
};
const listing = (change: Partial<VideoListing> = {}): VideoListing =>
  ({ hub: true, network: true, items: [], ...change });

test("an old word of the hub reads as unconfirmed, not as ended", () => {
  expect(videoFacts(video, NOW)).toMatch(/^Live since .*20/);
  expect(videoFacts({ ...video, confirmed: false }, NOW)).toMatch(/^Not confirmed since .*21/);
  const yesterday = videoFacts({ ...video, startedAtMs: NOW - 24 * 3_600_000 }, NOW);
  expect(yesterday.length).toBeGreaterThan(videoFacts(video, NOW).length);
  expect(videoName({ name: undefined })).toBe("Unnamed video");
});

test("the list says why it is empty or old", () => {
  expect(listNotice(listing(), false)).toContain("REM is stopped");
  expect(listNotice(listing({ hub: false }), true)).toContain("Choose an RCH");
  expect(listNotice(listing(), true)).toBe("No live video in your team.");
  expect(listNotice(listing({ request: { state: "waiting", askedAtMs: 1 } }), true)).toBe("Asking the hub");
  expect(listNotice(listing({ request: { state: "refused", reason: "unknown_command", askedAtMs: 1 } }), true)).toContain("newer RCH");
  expect(listNotice(listing({ items: [video], request: { state: "answered", askedAtMs: 1 } }), true)).toBe("");
  expect(listNotice(listing({ items: [video], request: { state: "lost", askedAtMs: 1 } }), true)).toBe("The hub did not answer.");
});

test("every refusal has words, also one that this version does not know", () => {
  expect(requestProblem({ state: "refused", reason: "not_live" })).toBe("This video has ended.");
  expect(requestProblem({ state: "refused", reason: "too_hot" })).toBe("The hub refused (too_hot).");
  expect(requestProblem({ state: "refused" })).toContain("no reason given");
  expect(requestProblem({ state: "unsent" })).toContain("can't be reached");
  expect(requestProblem({ state: "answered" })).toBe("");
});
