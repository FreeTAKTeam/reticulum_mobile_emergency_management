/**
 * Essential mode: the same app with only chat, SOS, Peers and a few settings pages.
 * A UI preference only. The runtime never sees it; the setup wizard forces the
 * settings that go with it (see essentialSettingsPatch in settingsFormSlices).
 */
export type AppMode = "full" | "essential";

export const APP_MODE_STORAGE_KEY = "reticulum.mobile.appMode.v1";

const HOME_PATHS: Record<AppMode, string> = { full: "/dashboard", essential: "/inbox" };

/** Route names Essential mode can open. Everything else redirects to chat. */
const ESSENTIAL_ROUTE_NAMES: ReadonlySet<string> = new Set([
  "inbox",
  "peers",
  "settings",
  "settings-identity",
  "settings-sos",
  "settings-power",
  "settings-node",
  "settings-about",
  "setup",
]);

export function normalizeAppMode(value: unknown): AppMode {
  return value === "essential" ? "essential" : "full";
}

export function loadAppMode(): AppMode {
  try {
    return normalizeAppMode(localStorage.getItem(APP_MODE_STORAGE_KEY));
  } catch {
    return "full";
  }
}

export function persistAppMode(mode: AppMode): void {
  localStorage.setItem(APP_MODE_STORAGE_KEY, mode);
}

export function homePathFor(mode: AppMode): string {
  return HOME_PATHS[mode];
}

export function isRouteAllowed(mode: AppMode, routeName: unknown): boolean {
  return mode === "full" || (typeof routeName === "string" && ESSENTIAL_ROUTE_NAMES.has(routeName));
}
