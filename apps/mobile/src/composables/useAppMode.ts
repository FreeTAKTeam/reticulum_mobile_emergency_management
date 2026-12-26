import { computed, shallowRef } from "vue";

import { setMutedOperationalNotificationScopes } from "../services/operationalNotifications";
import { loadAppMode, persistAppMode, type AppMode } from "../utils/appMode";

/** App-wide and read by the router guard, so module state rather than a store. */
export const appMode = shallowRef<AppMode>(loadAppMode());
export const isEssentialMode = computed(() => appMode.value === "essential");

// Essential mode has no events, EAM, checklist or video screens; the data is still stored.
function applyNotificationMuting(mode: AppMode): void {
  setMutedOperationalNotificationScopes(mode === "essential" ? ["eam", "event", "checklist", "video"] : []);
}
applyNotificationMuting(appMode.value);

export function setAppMode(mode: AppMode): void {
  persistAppMode(mode);
  appMode.value = mode;
  applyNotificationMuting(mode);
}
