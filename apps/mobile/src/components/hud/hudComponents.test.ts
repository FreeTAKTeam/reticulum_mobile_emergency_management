import { expect, test } from "vitest";
import { createSSRApp, h, type Component } from "vue";
import { renderToString } from "vue/server-renderer";

import { DEMO_GPS_LOSS_S, DEMO_MARKERS, demoFrame } from "../../utils/hudDemo";
import { fixState, markersAhead, resolveHeading } from "../../utils/hudNavigation";
import { navigationFor } from "../appNavigation";
import HudChatCard from "./HudChatCard.vue";
import HudCompass from "./HudCompass.vue";
import HudEventCard from "./HudEventCard.vue";
import HudSpeed from "./HudSpeed.vue";

const render = (component: Component, props: Record<string, unknown>) =>
  renderToString(createSSRApp({ render: () => h(component, props) }));

test("compass names its source and shows no number without a heading", async () => {
  const gps = await render(HudCompass, { shown: 724.6, heading: { deg: 5, source: "gps", reliable: true }, fieldOfView: 90 });
  expect(gps).toContain("005° N");
  const none = await render(HudCompass, { shown: null, heading: null, fieldOfView: 90 });
  expect(none).toContain("---");
  expect(none).toContain("No heading");
  const doubtful = await render(HudCompass, { shown: 90, heading: { deg: 90, source: "compass", reliable: false }, fieldOfView: 90 });
  expect(doubtful).toContain("Compass unreliable");
});

test("chat card truncates, and hides content for privacy", async () => {
  const message = { key: "m", sender: "Charlie", text: "secret meeting point ".repeat(20), at: 0 };
  expect(await render(HudChatCard, { message, ageMs: 9_000, hideContent: false, previewLength: 30 })).toContain("…");
  const hidden = await render(HudChatCard, { message, ageMs: 9_000, hideContent: true, previewLength: 30 });
  expect(hidden).toContain("Charlie");
  expect(hidden).not.toContain("secret");
});

test("event card has severity and origin but no editing controls", async () => {
  const [event] = demoFrame(0, 30_000).events.filter((item) => item.critical);
  const html = await render(HudEventCard, { event, ageMs: 2_000 });
  expect(html).toContain("severity-red");
  expect(html).toContain("Echo");
  expect(html).not.toContain("<button");
});

test("speed shows dashes and the reason when GPS is lost", async () => {
  const html = await render(HudSpeed, { speed: undefined, units: "kmh", status: "stale", gpsError: "", straightLineEta: false });
  expect(html).toContain("--");
  expect(html).toContain("GPS signal lost");
});

test("the menu offers the HUD only while it is active, and never in Essential mode", () => {
  const paths = (mode: "full" | "essential", active: boolean) => navigationFor(mode, active).menu.map((item) => item.path);
  expect(paths("full", false)).not.toContain("/hud");
  expect(paths("full", true)).toContain("/hud");
  expect(paths("essential", true)).not.toContain("/hud");
});

test("the demonstration covers movement, GPS loss, recovery, passing a marker and parking", () => {
  const at = (second: number) => demoFrame(0, second * 1000);
  const state = (second: number) => fixState(at(second).fix, second * 1000);
  const [lost, back] = DEMO_GPS_LOSS_S;
  expect([state(lost - 1), state(lost + 8), state(back)]).toEqual(["fresh", "stale", "fresh"]);
  const visible = (second: number) => markersAhead(DEMO_MARKERS, at(second).fix, at(second).fix.course ?? 0,
    { fieldOfView: 90, maxDistanceM: 20_000 }).map((marker) => marker.name);
  expect(visible(20)).toContain("Bridge");
  expect(visible(44)).not.toContain("Bridge");
  expect(resolveHeading(at(110).fix, null, { deg: 12, at: 99_000 }, 110_000)?.source).toBe("held");
  expect(at(20).messages).toHaveLength(1);
  expect(at(119).events).toHaveLength(3);
});
