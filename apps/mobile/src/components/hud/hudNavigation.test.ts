import { describe, expect, test } from "vitest";

import {
  bearingDegrees,
  compassTicks,
  distanceMetres,
  etaSeconds,
  fixState,
  formatDistance,
  formatEta,
  formatSpeed,
  markersAhead,
  placeMarkers,
  relativeBearing,
  resolveHeading,
  screenX,
  usableSpeed,
  type HudFix,
  type HudMarkerView,
} from "../../utils/hudNavigation";

const NOW = 1_800_000_000_000;
const fix = (patch: Partial<HudFix> = {}): HudFix =>
  ({ lat: 46.95, lon: 7.44, course: 90, speed: 14, accuracy: 5, timestamp: NOW, ...patch });
const view = (key: string, relative: number, distanceM: number): HudMarkerView =>
  ({ key, name: key, symbol: "marker", lat: 0, lon: 0, distanceM, bearing: 0, relativeBearing: relative });

test("distance and bearing match known values", () => {
  expect(distanceMetres(0, 0, 1, 0)).toBeCloseTo(111_195, -1);
  // Bern to Zurich, about 95 km to the north-east.
  expect(distanceMetres(46.948, 7.4474, 47.3769, 8.5417) / 1000).toBeCloseTo(95.5, 0);
  expect(distanceMetres(10, 179.9, 10, -179.9)).toBeLessThan(22_000);
  expect(bearingDegrees(0, 0, 1, 0)).toBeCloseTo(0);
  expect(bearingDegrees(0, 0, 0, 1)).toBeCloseTo(90);
  expect(bearingDegrees(0, 0, 0, -1)).toBeCloseTo(270);
  expect(bearingDegrees(0, 179.9, 0, -179.9)).toBeCloseTo(90);
});

test("relative bearing takes the short way across north", () => {
  expect(relativeBearing(10, 350)).toBe(20);
  expect(relativeBearing(350, 10)).toBe(-20);
  expect(relativeBearing(180, 0)).toBe(-180);
  expect(relativeBearing(5, 725)).toBe(0);
});

test("compass ribbon stays continuous across 359 and 0 degrees", () => {
  const before = compassTicks(359.5, 90);
  const after = compassTicks(360.5, 90);
  const northBefore = before.find((tick) => tick.label === "N");
  const northAfter = after.find((tick) => tick.label === "N");
  expect(northBefore?.offset).toBeCloseTo(0.5);
  expect(northAfter?.offset).toBeCloseTo(-0.5);
  expect(northAfter?.key).toBe(northBefore?.key);
  expect(before.map((tick) => tick.label)).toEqual(expect.arrayContaining(["NW", "345", "N", "15", "30"]));
  expect(compassTicks(-10, 90).every((tick) => tick.deg >= 0 && tick.deg < 360)).toBe(true);
});

describe("field of view", () => {
  const at = (name: string, lat: number, lon: number) => ({ key: name, name, symbol: "marker", lat, lon });
  const markers = [
    at("ahead", 0.05, 0), at("near", 0.01, 0.002), at("edge", 0.05, 0.0499), at("outside", 0.05, 0.06),
    at("behind", -0.05, 0), at("far", 0.5, 0),
  ];

  test("keeps markers ahead and in range, nearest first", () => {
    const ahead = markersAhead(markers, { lat: 0, lon: 0 }, 0, { fieldOfView: 90, maxDistanceM: 20_000, speedMps: 10 });
    expect(ahead.map((marker) => marker.key)).toEqual(["near", "ahead", "edge"]);
    expect(ahead[1].etaSeconds).toBeCloseTo(ahead[1].distanceM / 10);
  });

  test("follows a turn of the vehicle", () => {
    const ahead = markersAhead(markers, { lat: 0, lon: 0 }, 180, { fieldOfView: 90, maxDistanceM: 20_000 });
    expect(ahead.map((marker) => marker.key)).toEqual(["behind"]);
    expect(ahead[0].etaSeconds).toBeUndefined();
  });
});

describe("screen placement", () => {
  const options = { fieldOfView: 90, screenWidth: 900, labelWidth: 180, rows: 2, maxVisible: 5 };

  test("maps bearing to the horizontal position", () => {
    expect(screenX(0, 90, 900)).toBe(450);
    expect(screenX(-45, 90, 900)).toBe(0);
    expect(screenX(45, 90, 900)).toBe(900);
  });

  test("keeps labels on screen while the symbol keeps the exact bearing", () => {
    expect(placeMarkers([view("a", -45, 100)], options)[0]).toMatchObject({ x: 0, labelX: 90, row: 0 });
  });

  test("never overlaps labels and drops the farthest when crowded", () => {
    const placed = placeMarkers([view("a", 0, 100), view("b", 2, 200), view("c", 4, 300), view("d", 40, 400)], options);
    expect(placed.map((marker) => [marker.key, marker.row])).toEqual([["a", 0], ["b", 1], ["d", 0]]);
  });

  test("honours the maximum number of markers", () => {
    const spread = [-40, -15, 10, 35].map((relative, index) => view(String(index), relative, index));
    expect(placeMarkers(spread, { ...options, maxVisible: 2 }).map((marker) => marker.key)).toEqual(["0", "1"]);
  });
});

test("ETA is a marked approximation and disappears below 5 km/h", () => {
  expect(formatEta(etaSeconds(2_500, 60 / 3.6))).toBe("~2m 30s");
  expect(formatEta(etaSeconds(300, 10))).toBe("~30s");
  expect(formatEta(etaSeconds(66_000, 10))).toBe("~1h 50m");
  expect(etaSeconds(2_500, 4.9 / 3.6)).toBeUndefined();
  expect(etaSeconds(2_500, undefined)).toBeUndefined();
  expect(formatEta(undefined)).toBe("");
});

test("distance and speed formats", () => {
  expect(formatDistance(504)).toBe("500 m");
  expect(formatDistance(996)).toBe("1.0 km");
  expect(formatDistance(2_500)).toBe("2.5 km");
  expect(formatDistance(12_400)).toBe("12 km");
  expect(formatSpeed(27.78, "kmh")).toBe("100");
  expect(formatSpeed(27.78, "mph")).toBe("62");
  expect(formatSpeed(undefined, "kmh")).toBe("--");
});

test("missing, invalid, stale and expired fixes are told apart", () => {
  expect(fixState(null, NOW)).toBe("missing");
  expect(fixState(fix({ lat: Number.NaN }), NOW)).toBe("missing");
  expect(fixState(fix({ lon: 200 }), NOW)).toBe("missing");
  expect(fixState(fix(), NOW + 1_000)).toBe("fresh");
  expect(fixState(fix(), NOW + 10_000)).toBe("stale");
  expect(fixState(fix(), NOW + 61_000)).toBe("missing");
});

test("speed is withheld when stale, missing or imprecise", () => {
  expect(usableSpeed(fix(), NOW)).toBe(14);
  expect(usableSpeed(fix({ accuracy: 0 }), NOW)).toBe(14);
  expect(usableSpeed(fix(), NOW + 10_000)).toBeUndefined();
  expect(usableSpeed(fix({ accuracy: 120 }), NOW)).toBeUndefined();
  expect(usableSpeed(fix({ speed: undefined }), NOW)).toBeUndefined();
});

describe("heading source", () => {
  const compass = { heading: 200, reliable: true, timestamp: NOW };

  test("prefers GPS course while moving", () => {
    expect(resolveHeading(fix(), compass, null, NOW)).toEqual({ deg: 90, source: "gps", reliable: true });
  });

  test("a stopped vehicle keeps its last course for a while, then uses the compass", () => {
    const parked = fix({ speed: 0.2, course: 311 });
    expect(resolveHeading(parked, compass, { deg: 88, at: NOW - 30_000 }, NOW)).toMatchObject({ deg: 88, source: "held" });
    expect(resolveHeading(parked, compass, { deg: 88, at: NOW - 200_000 }, NOW)).toMatchObject({ deg: 200, source: "compass" });
    expect(resolveHeading(parked, compass, null, NOW)).toMatchObject({ deg: 200, source: "compass" });
  });

  test("passes on sensor doubt and never invents a heading", () => {
    expect(resolveHeading(null, { ...compass, reliable: false }, null, NOW)).toMatchObject({ reliable: false });
    expect(resolveHeading(null, { ...compass, timestamp: NOW - 5_000 }, null, NOW)).toBeNull();
    expect(resolveHeading(fix({ course: undefined }), null, null, NOW)).toBeNull();
    // Without a fix nobody knows whether the vehicle turned, so the old course is not reused.
    expect(resolveHeading(null, null, { deg: 88, at: NOW }, NOW)).toBeNull();
  });
});
