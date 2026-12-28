import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { effectScope, nextTick, ref, shallowRef } from "vue";

import decodedByRust from "../../../../../packages/node-client/src/fixtures/mecp-events.json";
import { useHudFeed } from "../../composables/useHudFeed";
import { toTimelineRecord, normalizeEvent } from "../../utils/eventProjection";
import { previewText, toHudEvent, type HudEvent, type HudMessage } from "../../utils/hudFeed";
import type { HudMarkerView } from "../../utils/hudNavigation";
import { DEFAULT_HUD_SETTINGS, normalizeHudSettings } from "../../utils/hudSettings";
import {
  MarkerApproach,
  PRIORITY_CRITICAL,
  PRIORITY_MARKER,
  PRIORITY_NORMAL,
  SpeechQueue,
  eventSpeech,
  markerSpeech,
  messageSpeech,
  type SpeakResult,
} from "../../utils/hudSpeech";

const NOW = 1_800_000_000_000;
type Item = { key: string; at: number; critical?: boolean };

beforeEach(() => { vi.useFakeTimers({ now: NOW }); });
afterEach(() => { vi.useRealTimers(); });

const decode = (content: string, callsign = "Bravo"): HudEvent =>
  toHudEvent(toTimelineRecord(normalizeEvent({
    uid: "e1", callsign, content, updatedAt: NOW, mecp: (decodedByRust as Record<string, unknown>)[content],
  })));

function feed(initial: Item[], visibleMs = 60_000, isReady = true) {
  const items = shallowRef(initial);
  const ready = ref(isReady);
  const now = ref(NOW);
  const arrivals: string[] = [];
  const scope = effectScope();
  const { card } = scope.run(() => useHudFeed({
    items, ready, now, visibleMs: () => visibleMs, onArrival: (item) => arrivals.push(item.key),
  }))!;
  const later = async (ms: number, add: Item[] = []): Promise<void> => {
    vi.advanceTimersByTime(ms);
    now.value = Date.now();
    items.value = [...add, ...items.value];
    await nextTick();
  };
  return { card, ready, arrivals, later, scope };
}

describe("card selection", () => {
  test("opens with the newest item, fades it, and announces no history", async () => {
    const hud = feed([{ key: "new", at: NOW - 9_000 }, { key: "old", at: NOW - 90_000 }]);
    expect(hud.card.value?.item.key).toBe("new");
    expect(hud.card.value?.ageMs).toBe(9_000);
    await hud.later(61_000);
    expect(hud.card.value).toBeNull();
    expect(hud.arrivals).toEqual([]);
  });

  test("history that is still loading at opening is not treated as new", async () => {
    const hud = feed([], 60_000, false);
    await hud.later(1_000, [{ key: "stored", at: NOW - 5_000 }]);
    hud.ready.value = true;
    await nextTick();
    expect(hud.arrivals).toEqual([]);
    expect(hud.card.value?.item.key).toBe("stored");
  });

  test("each arrival is reported once and timed by this phone, not the sender's clock", async () => {
    const hud = feed([]);
    await hud.later(1_000, [{ key: "a", at: NOW - 3_600_000 }]);
    await hud.later(4_000);
    expect(hud.arrivals).toEqual(["a"]);
    expect(hud.card.value?.ageMs).toBe(4_000);
  });

  test("a critical event outranks newer routine ones until its time is up", async () => {
    const hud = feed([]);
    await hud.later(1_000, [{ key: "mayday", at: NOW, critical: true }]);
    await hud.later(10_000, [{ key: "routine", at: NOW + 10_000 }]);
    expect(hud.card.value?.item.key).toBe("mayday");
    await hud.later(50_000);
    expect(hud.card.value?.item.key).toBe("routine");
  });

  test("with fading off a critical event still gives way after 15 minutes", async () => {
    const hud = feed([{ key: "mayday", at: NOW, critical: true }], 0);
    await hud.later(60_000, [{ key: "routine", at: NOW + 60_000 }]);
    expect(hud.card.value?.item.key).toBe("mayday");
    await hud.later(15 * 60_000);
    expect(hud.card.value?.item.key).toBe("routine");
  });
});

test("events keep REM's MECP wording and household wire text stays hidden", () => {
  expect(decode("MECP/0/M01 north ramp")).toMatchObject({ severity: "Mayday", critical: true, status: "red", title: "injury" });
  expect(decode("Plain note")).toMatchObject({ severity: "", critical: false, title: "Plain note" });
  const household = toHudEvent(toTimelineRecord(normalizeEvent({
    uid: "rem-community-status-v1:abc", callsign: "Home", content: "MECP/2/B04 REMCS1:secret", updatedAt: NOW,
  })));
  expect(JSON.stringify([household.title, household.details])).not.toContain("REMCS1");
});

test("previews are short, single-line and never split a character", () => {
  expect(previewText("one\ntwo", 80)).toBe("one two");
  expect(previewText("abcdefghij", 5)).toBe("abcd…");
  expect(previewText("🚒🚒🚒🚒", 3)).toBe("🚒🚒…");
});

describe("spoken text", () => {
  const message: HudMessage = { key: "m", sender: "Charlie", text: "We have arrived at the assembly point.", at: NOW };

  test("messages respect the privacy setting", () => {
    expect(messageSpeech(message, false)).toBe("Message from Charlie. We have arrived at the assembly point.");
    expect(messageSpeech(message, true)).toBe("Message from Charlie.");
  });

  test("events and markers", () => {
    expect(eventSpeech(decode("MECP/2/P01"))).toMatch(/^Event from Bravo\. Safety\. Position, Movement\. [A-Z]/);
    expect(markerSpeech({ name: "Bridge", distanceM: 507 })).toBe("Approaching Bridge. Distance 500 metres.");
    expect(markerSpeech({ name: "Bridge", distanceM: 2_010 })).toBe("Approaching Bridge. Distance 2.0 kilometres.");
  });
});

describe("speech queue", () => {
  function queue(results: Record<string, SpeakResult> = {}) {
    const spoken: string[] = [];
    let release: (() => void) | undefined;
    const speech = new SpeechQueue((text) => {
      spoken.push(text);
      return new Promise((resolve) => { release = () => resolve(results[text] ?? "done"); });
    }, () => release?.());
    const finish = async (): Promise<void> => { release?.(); await vi.advanceTimersByTimeAsync(0); };
    return { speech, spoken, finish };
  }

  test("each announcement is spoken once", async () => {
    const { speech, spoken, finish } = queue();
    speech.announce("a", "A", PRIORITY_NORMAL);
    speech.announce("a", "A", PRIORITY_NORMAL);
    await finish();
    speech.announce("a", "A", PRIORITY_NORMAL);
    await finish();
    expect(spoken).toEqual(["A"]);
  });

  test("critical speech interrupts, and the rest follows by priority", async () => {
    const { speech, spoken, finish } = queue();
    speech.announce("chat", "chat", PRIORITY_NORMAL);
    speech.announce("marker", "marker", PRIORITY_MARKER);
    speech.announce("event", "event", PRIORITY_NORMAL);
    speech.announce("mayday", "mayday", PRIORITY_CRITICAL);
    await vi.advanceTimersByTimeAsync(0);
    expect(spoken).toEqual(["chat", "mayday"]);
    await finish();
    await finish();
    expect(spoken).toEqual(["chat", "mayday", "event", "marker"]);
  });

  test("during a call routine speech is dropped and critical speech waits", async () => {
    const results: Record<string, SpeakResult> = { chat: "busy", mayday: "busy" };
    const { speech, spoken, finish } = queue(results);
    speech.announce("chat", "chat", PRIORITY_NORMAL);
    await finish();
    speech.announce("mayday", "mayday", PRIORITY_CRITICAL);
    await finish();
    results.mayday = "done";
    await vi.advanceTimersByTimeAsync(5_000);
    await finish();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(spoken).toEqual(["chat", "mayday", "mayday"]);
  });

  test("a missing engine does not block or throw, and closing silences everything", async () => {
    const spoken: string[] = [];
    const speech = new SpeechQueue((text) => { spoken.push(text); return Promise.reject(new Error("none")); }, () => undefined);
    speech.announce("a", "A", PRIORITY_NORMAL);
    await vi.advanceTimersByTimeAsync(0);
    speech.announce("b", "B", PRIORITY_NORMAL);
    await vi.advanceTimersByTimeAsync(0);
    speech.close();
    speech.announce("c", "C", PRIORITY_CRITICAL);
    expect(spoken).toEqual(["A", "B"]);
  });
});

test("a marker is announced once, despite GPS jitter, until the vehicle has really left it", () => {
  const approach = new MarkerApproach();
  const at = (distanceM: number, speed: number | undefined = 14): string[] => {
    const marker: HudMarkerView = { key: "bridge", name: "Bridge", symbol: "marker", lat: 0, lon: 0, bearing: 0, relativeBearing: 0, distanceM };
    return approach.update([marker], [marker], speed, 500).map((item) => item.key);
  };
  expect(at(600)).toEqual([]);
  expect(at(490, 0)).toEqual([]);
  expect(at(490)).toEqual(["bridge"]);
  expect([at(505), at(495), at(700), at(480)].flat()).toEqual([]);
  expect(at(800)).toEqual([]);
  expect(at(499)).toEqual(["bridge"]);
});

test("damaged preferences fall back field by field", () => {
  expect(normalizeHudSettings(null)).toEqual(DEFAULT_HUD_SETTINGS);
  expect(normalizeHudSettings({ mirrored: true, brightness: 900, fieldOfView: "wide", color: "url(x)", speedUnits: "knots" }))
    .toEqual({ ...DEFAULT_HUD_SETTINGS, mirrored: true });
});
