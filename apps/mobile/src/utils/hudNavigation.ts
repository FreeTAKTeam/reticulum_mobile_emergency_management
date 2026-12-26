/**
 * Pure navigation maths for the Vehicle HUD. No Vue, no stores, no clock: callers pass `now`.
 * Distances are metres, speeds m/s, angles degrees clockwise from true north.
 */
export interface HudFix {
  lat: number;
  lon: number;
  course?: number;
  speed?: number;
  accuracy?: number;
  timestamp: number;
}

export interface HudCompass {
  /** True heading of the direction the display's top edge (flat) or back (upright) points to. */
  heading: number;
  /** False when the sensor is uncalibrated, disturbed, or true north could not be derived. */
  reliable: boolean;
  timestamp: number;
}

export type HudFixState = "missing" | "stale" | "fresh";

export interface HudHeading {
  deg: number;
  source: "gps" | "held" | "compass";
  reliable: boolean;
}

export interface HudCourseMemory {
  deg: number;
  at: number;
}

export interface HudMarkerInput {
  key: string;
  name: string;
  symbol: string;
  lat: number;
  lon: number;
}

export interface HudMarkerView extends HudMarkerInput {
  distanceM: number;
  bearing: number;
  relativeBearing: number;
  /** Absent when speed is too low or unreliable. Straight line, not a road estimate. */
  etaSeconds?: number;
}

export interface HudMarkerPlacement extends HudMarkerView {
  /** Exact horizontal position of the bearing. */
  x: number;
  /** Label centre, kept inside the screen. */
  labelX: number;
  /** 0 is the row nearest to the driver. */
  row: number;
}

const EARTH_RADIUS_M = 6_371_008.8;
export const FIX_FRESH_MS = 5_000;
/** Beyond this a fix is no longer shown at all: at 50 km/h it is over 800 m wrong. */
export const FIX_EXPIRED_MS = 60_000;
export const COMPASS_FRESH_MS = 2_000;
/** 5 km/h: below it GPS course and ETA are noise. */
export const MIN_MOVING_SPEED_MPS = 5 / 3.6;
export const MAX_USABLE_ACCURACY_M = 50;
/** A parked vehicle cannot turn, so its last GPS course beats a magnetometer inside a car body. */
export const COURSE_HOLD_MS = 120_000;

const radians = (deg: number): number => (deg * Math.PI) / 180;
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export function normalizeDegrees(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/** Signed shortest turn from `heading` to `bearing`, in [-180, 180). */
export function relativeBearing(bearing: number, heading: number): number {
  return normalizeDegrees(bearing - heading + 180) - 180;
}

export function distanceMetres(fromLat: number, fromLon: number, toLat: number, toLon: number): number {
  const dLat = radians(toLat - fromLat);
  const dLon = radians(toLon - fromLon);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(radians(fromLat)) * Math.cos(radians(toLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function bearingDegrees(fromLat: number, fromLon: number, toLat: number, toLon: number): number {
  const dLon = radians(toLon - fromLon);
  const y = Math.sin(dLon) * Math.cos(radians(toLat));
  const x = Math.cos(radians(fromLat)) * Math.sin(radians(toLat))
    - Math.sin(radians(fromLat)) * Math.cos(radians(toLat)) * Math.cos(dLon);
  return normalizeDegrees((Math.atan2(y, x) * 180) / Math.PI);
}

export function fixState(fix: HudFix | null, now: number): HudFixState {
  if (!fix || !isNumber(fix.lat) || !isNumber(fix.lon) || Math.abs(fix.lat) > 90 || Math.abs(fix.lon) > 180) {
    return "missing";
  }
  const age = now - fix.timestamp;
  if (!isNumber(age) || age > FIX_EXPIRED_MS) {
    return "missing";
  }
  return age > FIX_FRESH_MS ? "stale" : "fresh";
}

/** The one validated speed used by the speedometer, heading choice and ETA. */
export function usableSpeed(fix: HudFix | null, now: number): number | undefined {
  if (fixState(fix, now) !== "fresh" || !isNumber(fix?.speed) || fix.speed < 0) {
    return undefined;
  }
  // Accuracy 0 means "not reported" in REM's location bridge.
  return isNumber(fix.accuracy) && fix.accuracy > MAX_USABLE_ACCURACY_M ? undefined : fix.speed;
}

/** GPS course when it can be trusted, i.e. while actually moving. */
export function movingCourse(fix: HudFix | null, now: number): number | undefined {
  const speed = usableSpeed(fix, now);
  return speed !== undefined && speed >= MIN_MOVING_SPEED_MPS && isNumber(fix?.course)
    ? normalizeDegrees(fix.course)
    : undefined;
}

export function resolveHeading(
  fix: HudFix | null,
  compass: HudCompass | null,
  lastCourse: HudCourseMemory | null,
  now: number,
): HudHeading | null {
  const course = movingCourse(fix, now);
  if (course !== undefined) {
    return { deg: course, source: "gps", reliable: true };
  }
  const speed = usableSpeed(fix, now);
  const parked = speed !== undefined && speed < MIN_MOVING_SPEED_MPS;
  if (parked && lastCourse && now - lastCourse.at <= COURSE_HOLD_MS) {
    return { deg: lastCourse.deg, source: "held", reliable: true };
  }
  if (compass && isNumber(compass.heading) && now - compass.timestamp <= COMPASS_FRESH_MS) {
    return { deg: normalizeDegrees(compass.heading), source: "compass", reliable: compass.reliable };
  }
  return null;
}

export function etaSeconds(distanceM: number, speedMps: number | undefined): number | undefined {
  return speedMps !== undefined && speedMps >= MIN_MOVING_SPEED_MPS ? distanceM / speedMps : undefined;
}

/** Markers inside the forward field of view and range, nearest first. */
export function markersAhead(
  markers: readonly HudMarkerInput[],
  position: { lat: number; lon: number },
  heading: number,
  options: { fieldOfView: number; maxDistanceM: number; speedMps?: number },
): HudMarkerView[] {
  return markers
    .map(({ key, name, symbol, lat, lon }) => {
      const distanceM = distanceMetres(position.lat, position.lon, lat, lon);
      const bearing = bearingDegrees(position.lat, position.lon, lat, lon);
      return {
        key, name, symbol, lat, lon, distanceM, bearing,
        relativeBearing: relativeBearing(bearing, heading),
        etaSeconds: etaSeconds(distanceM, options.speedMps),
      };
    })
    .filter((marker) => marker.distanceM <= options.maxDistanceM
      && Math.abs(marker.relativeBearing) <= options.fieldOfView / 2)
    .sort((left, right) => left.distanceM - right.distanceM);
}

export function screenX(relative: number, fieldOfView: number, screenWidth: number): number {
  return screenWidth / 2 + (relative / fieldOfView) * screenWidth;
}

/** Nearest markers claim a free row first; a marker that fits in no row is left out. */
export function placeMarkers(
  ahead: readonly HudMarkerView[],
  options: { fieldOfView: number; screenWidth: number; labelWidth: number; rows: number; maxVisible: number },
): HudMarkerPlacement[] {
  const { screenWidth, labelWidth } = options;
  const placed: HudMarkerPlacement[] = [];
  for (const marker of ahead) {
    if (placed.length >= options.maxVisible) {
      break;
    }
    const x = screenX(marker.relativeBearing, options.fieldOfView, screenWidth);
    const labelX = Math.min(Math.max(x, labelWidth / 2), screenWidth - labelWidth / 2);
    for (let row = 0; row < options.rows; row += 1) {
      if (placed.every((other) => other.row !== row || Math.abs(other.labelX - labelX) >= labelWidth)) {
        placed.push({ ...marker, x, labelX, row });
        break;
      }
    }
  }
  return placed;
}

const CARDINALS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

export function cardinalLabel(deg: number): string {
  return CARDINALS[Math.round(normalizeDegrees(deg) / 45) % 8];
}

export interface HudCompassTick {
  /** Unwrapped degree: stable while the ribbon crosses north, so it is safe as a render key. */
  key: number;
  deg: number;
  offset: number;
  label: string;
  major: boolean;
}

/** Ribbon graduations every 5 degrees around `heading`; `offset` is degrees from the centre. */
export function compassTicks(heading: number, fieldOfView: number, step = 5): HudCompassTick[] {
  const ticks: HudCompassTick[] = [];
  const half = fieldOfView / 2;
  for (let value = Math.ceil((heading - half) / step) * step; value <= heading + half; value += step) {
    const deg = normalizeDegrees(value);
    const cardinal = deg % 45 === 0;
    ticks.push({
      key: value,
      deg,
      offset: value - heading,
      label: cardinal ? cardinalLabel(deg) : deg % 15 === 0 ? String(deg) : "",
      major: cardinal,
    });
  }
  return ticks;
}

export function formatDistance(metres: number): string {
  if (metres < 995) {
    return `${Math.round(metres / 10) * 10} m`;
  }
  const kilometres = metres / 1000;
  return kilometres < 9.95 ? `${kilometres.toFixed(1)} km` : `${Math.round(kilometres)} km`;
}

/** The tilde marks a straight-line approximation, never a road estimate. */
export function formatEta(seconds: number | undefined): string {
  if (seconds === undefined) {
    return "";
  }
  const total = Math.round(seconds);
  if (total < 60) {
    return `~${total}s`;
  }
  const minutes = Math.floor(total / 60);
  return minutes < 60
    ? `~${minutes}m ${String(total % 60).padStart(2, "0")}s`
    : `~${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export function formatSpeed(speedMps: number | undefined, units: "kmh" | "mph"): string {
  return speedMps === undefined ? "--" : String(Math.round(speedMps * (units === "mph" ? 2.236936 : 3.6)));
}

export function formatAge(ageMs: number): string {
  const seconds = Math.max(0, Math.floor(ageMs / 1000));
  if (seconds < 60) {
    return seconds < 5 ? "now" : `${seconds}s ago`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  return minutes < 48 * 60 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`;
}
