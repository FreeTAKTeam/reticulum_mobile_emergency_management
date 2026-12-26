import { asRecord, readJson } from "./legacyStorage";

export const HUD_SETTINGS_STORAGE_KEY = "reticulum.mobile.vehicleHud.v1";

/** Primaries that stay bright and saturated when reflected by glass. */
export const HUD_COLORS = [
  { value: "#55ff8c", label: "Green" },
  { value: "#3debff", label: "Cyan" },
  { value: "#ffc533", label: "Amber" },
  { value: "#ffffff", label: "White" },
] as const;

export interface HudSettings {
  /** The built-in plugin's own switch; the HUD is hidden from the menu until it is on. */
  enabled: boolean;
  mirrored: boolean;
  color: string;
  /** Percent of the screen's maximum. */
  brightness: number;
  /** In daylight, override colour and brightness with the most visible ones. */
  daylightBoost: boolean;
  fieldOfView: number;
  maxDistanceKm: number;
  maxMarkers: number;
  showEventCard: boolean;
  showChatCard: boolean;
  /** 0 keeps the cards until something newer arrives. */
  cardSeconds: number;
  chatPreviewLength: number;
  hideMessageContent: boolean;
  speedUnits: "kmh" | "mph";
  speakChat: boolean;
  speakEvents: boolean;
  speakCritical: boolean;
  speakMarkers: boolean;
  speechRate: number;
  /** Android voice name; empty uses the device language. */
  speechVoice: string;
  markerAnnounceM: number;
}

export const DEFAULT_HUD_SETTINGS: HudSettings = {
  enabled: false,
  mirrored: false,
  color: HUD_COLORS[0].value,
  brightness: 100,
  daylightBoost: true,
  fieldOfView: 90,
  maxDistanceKm: 20,
  maxMarkers: 5,
  showEventCard: true,
  showChatCard: true,
  cardSeconds: 60,
  chatPreviewLength: 80,
  hideMessageContent: false,
  speedUnits: "kmh",
  speakChat: false,
  speakEvents: false,
  speakCritical: false,
  speakMarkers: false,
  speechRate: 1,
  speechVoice: "",
  markerAnnounceM: 500,
};

export const HUD_LIMITS = {
  brightness: [10, 100],
  fieldOfView: [30, 180],
  maxDistanceKm: [1, 100],
  maxMarkers: [1, 10],
  cardSeconds: [0, 600],
  chatPreviewLength: [20, 200],
  speechRate: [0.5, 2],
  markerAnnounceM: [100, 5000],
} as const satisfies Partial<Record<keyof HudSettings, readonly [number, number]>>;

/** Stored preferences may be old or damaged: keep valid fields, default the rest. */
export function normalizeHudSettings(value: unknown): HudSettings {
  const raw = asRecord(value) ?? {};
  const settings = Object.fromEntries(Object.entries(DEFAULT_HUD_SETTINGS).map(([key, fallback]) => {
    const candidate = raw[key];
    if (typeof candidate !== typeof fallback || Number.isNaN(candidate)) {
      return [key, fallback];
    }
    const limits = HUD_LIMITS[key as keyof typeof HUD_LIMITS];
    return [key, limits ? Math.min(limits[1], Math.max(limits[0], candidate as number)) : candidate];
  })) as unknown as HudSettings;
  if (!HUD_COLORS.some((color) => color.value === settings.color)) {
    settings.color = DEFAULT_HUD_SETTINGS.color;
  }
  if (settings.speedUnits !== "mph") {
    settings.speedUnits = "kmh";
  }
  return settings;
}

export function loadHudSettings(): HudSettings {
  return normalizeHudSettings(readJson(HUD_SETTINGS_STORAGE_KEY));
}

export function persistHudSettings(settings: HudSettings): void {
  localStorage.setItem(HUD_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
}
