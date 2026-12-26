import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch, type Ref } from "vue";

import type { HudSettings } from "../utils/hudSettings";
import {
  distanceMetres,
  fixState,
  markersAhead,
  movingCourse,
  placeMarkers,
  relativeBearing,
  resolveHeading,
  usableSpeed,
  type HudCourseMemory,
} from "../utils/hudNavigation";
import type { HudSource } from "./useHudSource";

const SMOOTHING_MS = 250;
/** Below this the eye sees no movement, so skip the render. */
const MIN_TURN_DEG = 0.02;
const MIN_MOVE_M = 0.05;
/** A jump this large is a new position, not a movement to animate. */
const SNAP_DISTANCE_M = 200;
const LABEL_ROWS = 2;

/** Turns raw readings into what the HUD draws, gliding between the once-a-second fixes. */
export function useHudNavigation(source: HudSource, settings: Readonly<Ref<HudSettings>>) {
  const now = ref(Date.now());
  const screenWidth = ref(typeof window === "undefined" ? 800 : window.innerWidth);
  const lastCourse = shallowRef<HudCourseMemory | null>(null);
  /** Unwrapped, so it glides through north instead of spinning back. */
  const shownHeading = ref<number | null>(null);
  const shownPosition = shallowRef<{ lat: number; lon: number } | null>(null);
  let clock: number | undefined;
  let frameId: number | undefined;
  let previousFrame = 0;

  const status = computed(() => fixState(source.fix.value, now.value));
  const speed = computed(() => usableSpeed(source.fix.value, now.value));
  const heading = computed(() => resolveHeading(source.fix.value, source.compass.value, lastCourse.value, now.value));

  watch(source.fix, (fix) => {
    now.value = Date.now();
    const deg = movingCourse(fix, now.value);
    if (deg !== undefined) {
      lastCourse.value = { deg, at: now.value };
    }
  }, { immediate: true });

  function glide(share: number): void {
    const target = heading.value?.deg;
    if (target === undefined) {
      shownHeading.value = null;
    } else if (shownHeading.value === null) {
      shownHeading.value = target;
    } else {
      const turn = relativeBearing(target, shownHeading.value) * share;
      if (Math.abs(turn) > MIN_TURN_DEG) {
        shownHeading.value += turn;
      }
    }
    const fix = status.value === "missing" ? null : source.fix.value;
    const from = shownPosition.value;
    if (!fix || !from) {
      shownPosition.value = fix && { lat: fix.lat, lon: fix.lon };
      return;
    }
    const gap = distanceMetres(from.lat, from.lon, fix.lat, fix.lon);
    if (gap > MIN_MOVE_M) {
      const step = gap > SNAP_DISTANCE_M ? 1 : share;
      shownPosition.value = {
        lat: from.lat + (fix.lat - from.lat) * step,
        lon: from.lon + (fix.lon - from.lon) * step,
      };
    }
  }

  function animate(at: number): void {
    glide(1 - Math.exp(-(at - previousFrame) / SMOOTHING_MS));
    previousFrame = at;
    frameId = window.requestAnimationFrame(animate);
  }

  function resize(): void {
    screenWidth.value = window.innerWidth;
  }

  glide(1);
  onMounted(() => {
    clock = window.setInterval(() => { now.value = Date.now(); }, 500);
    window.addEventListener("resize", resize);
    resize();
    previousFrame = performance.now();
    frameId = window.requestAnimationFrame(animate);
  });
  onBeforeUnmount(() => {
    window.clearInterval(clock);
    window.removeEventListener("resize", resize);
    if (frameId !== undefined) {
      window.cancelAnimationFrame(frameId);
    }
  });

  const ahead = computed(() => shownPosition.value && shownHeading.value !== null
    ? markersAhead(source.markers.value, shownPosition.value, shownHeading.value, {
        fieldOfView: settings.value.fieldOfView,
        maxDistanceM: settings.value.maxDistanceKm * 1000,
        speedMps: speed.value,
      })
    : []);
  const labelWidth = computed(() => Math.max(120, screenWidth.value * 0.19));
  const placed = computed(() => placeMarkers(ahead.value, {
    fieldOfView: settings.value.fieldOfView,
    screenWidth: screenWidth.value,
    labelWidth: labelWidth.value,
    rows: LABEL_ROWS,
    maxVisible: settings.value.maxMarkers,
  }));

  return { now, status, speed, heading, shownHeading, ahead, placed, labelWidth };
}
