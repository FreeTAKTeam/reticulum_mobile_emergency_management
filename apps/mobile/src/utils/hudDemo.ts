import type { HudEvent, HudMessage } from "./hudFeed";
import type { HudCompass, HudFix, HudMarkerInput } from "./hudNavigation";

/**
 * Synthetic drive for developers. Pure functions of elapsed time: no store, no storage and no
 * runtime client is imported here, so nothing can reach the mesh or REM's own records.
 */
export const DEMO_CYCLE_S = 120;
/** No fixes arrive between these seconds: the HUD must go stale, then recover. */
export const DEMO_GPS_LOSS_S = [45, 57] as const;
const DEMO_PARKED_FROM_S = 100;
const SPEED_MPS = 60 / 3.6;
const START = { lat: 46.95, lon: 7.44 };
const METRES_PER_DEGREE = 111_195;

/** Swings through north so the compass wrap is always on show. */
function courseAt(second: number): number {
  return (360 + 35 * Math.sin(second / 14)) % 360;
}

function speedAt(second: number): number {
  return second >= DEMO_PARKED_FROM_S ? 0 : SPEED_MPS;
}

function offset(from: { lat: number; lon: number }, bearing: number, metres: number): { lat: number; lon: number } {
  const angle = (bearing * Math.PI) / 180;
  return {
    lat: from.lat + (Math.cos(angle) * metres) / METRES_PER_DEGREE,
    lon: from.lon + (Math.sin(angle) * metres) / (METRES_PER_DEGREE * Math.cos((from.lat * Math.PI) / 180)),
  };
}

function buildTrack(): Array<{ lat: number; lon: number }> {
  const track = [START];
  for (let second = 1; second <= DEMO_CYCLE_S; second += 1) {
    track.push(offset(track[second - 1], courseAt(second - 1), speedAt(second - 1)));
  }
  return track;
}

// "Pure" lets release builds, where the demonstration is unreachable, drop all of this.
const TRACK = /* @__PURE__ */ buildTrack();

function demoMarker(symbol: string, name: string, at: { lat: number; lon: number }): HudMarkerInput {
  return { key: `demo-${symbol}`, name, symbol, ...at };
}

function buildMarkers(): readonly HudMarkerInput[] {
  return [
    demoMarker("infrastructure", "Bridge", offset(TRACK[40], 90, 15)),
    demoMarker("fire", "Ridge fire", offset(TRACK[90], 60, 700)),
    demoMarker("medic", "Field hospital", offset(START, 335, 4_200)),
    demoMarker("group", "Assembly point", offset(START, 12, 7_800)),
    demoMarker("vehicle", "Convoy Delta", offset(START, 352, 12_500)),
    demoMarker("antenna", "Relay mast", offset(START, 200, 3_000)),
  ];
}

export const DEMO_MARKERS = /* @__PURE__ */ buildMarkers();

export const DEMO_SYMBOL_ICONS: Readonly<Record<string, string>> = {
  infrastructure: "office-building",
  fire: "fire",
  medic: "hospital",
  group: "account-group",
  vehicle: "car",
  antenna: "antenna",
};

const MESSAGES = [
  { at: 6, sender: "Charlie", text: "We have arrived at the assembly point." },
  { at: 66, sender: "Delta", text: "Road is clear up to the river. Two vehicles are waiting on the east side, call before you cross because the surface is wet." },
];

const EVENTS: Array<Omit<HudEvent, "key">> = [
  { at: 12, callsign: "Bravo", severity: "Safety", status: "green", category: "Position / Movement", categoryCode: "P", title: "stranded", details: "2 people, vehicle", critical: false },
  { at: 28, callsign: "Echo", severity: "Mayday", status: "red", category: "Medical", categoryCode: "M", title: "severe bleeding", details: "north ramp", critical: true },
  { at: 34, callsign: "Foxtrot", severity: "Routine", status: "unknown", category: "Response", categoryCode: "R", title: "on scene", details: "", critical: false },
];

export interface DemoFrame {
  fix: HudFix;
  compass: HudCompass;
  messages: HudMessage[];
  events: HudEvent[];
}

export function demoFrame(startedAt: number, now: number): DemoFrame {
  const elapsed = Math.max(0, Math.floor((now - startedAt) / 1000));
  const cycle = Math.floor(elapsed / DEMO_CYCLE_S);
  const second = elapsed % DEMO_CYCLE_S;
  const cycleStart = startedAt + cycle * DEMO_CYCLE_S * 1000;
  const [lossFrom, lossTo] = DEMO_GPS_LOSS_S;
  const fixSecond = second >= lossFrom && second < lossTo ? lossFrom - 1 : second;
  const arrived = <T extends { at: number }>(items: readonly T[]): Array<T & { key: string }> => items
    .filter((item) => item.at <= second)
    .map((item) => ({ ...item, key: `demo-${cycle}-${item.at}`, at: cycleStart + item.at * 1000 }));
  return {
    fix: {
      ...TRACK[fixSecond],
      course: courseAt(fixSecond),
      speed: speedAt(fixSecond),
      accuracy: 4,
      timestamp: cycleStart + fixSecond * 1000,
    },
    compass: { heading: courseAt(second), reliable: false, timestamp: now },
    messages: arrived(MESSAGES),
    events: arrived(EVENTS),
  };
}
