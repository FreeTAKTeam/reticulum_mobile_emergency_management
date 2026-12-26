import { readonly, shallowRef } from "vue";

import { loadHudSettings, normalizeHudSettings, persistHudSettings, type HudSettings } from "../utils/hudSettings";

// Read by the app shell and the router as well as the HUD, so module state like useAppMode.
const current = shallowRef<HudSettings>(loadHudSettings());
export const hudSettings = readonly(current);

export function saveHudSettings(patch: Partial<HudSettings>): void {
  const next = normalizeHudSettings({ ...current.value, ...patch });
  persistHudSettings(next);
  current.value = next;
}
