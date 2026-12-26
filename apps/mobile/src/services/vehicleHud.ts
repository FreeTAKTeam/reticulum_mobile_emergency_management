import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";

import type { HudCompass } from "../utils/hudNavigation";
import type { SpeakResult } from "../utils/hudSpeech";

export interface HudVoice {
  name: string;
  language: string;
}

export interface HudScreen {
  brightness: number;
  daylightBoost: boolean;
}

export interface VehicleHudPlugin {
  enter(options: HudScreen): Promise<void>;
  exit(): Promise<void>;
  speak(options: { text: string; rate: number; voice: string }): Promise<{ result: SpeakResult }>;
  stopSpeaking(): Promise<void>;
  listVoices(): Promise<{ voices: HudVoice[] }>;
  addListener(event: "compass", listener: (compass: HudCompass) => void): Promise<PluginListenerHandle>;
  addListener(event: "daylight", listener: (event: { daylight: boolean }) => void): Promise<PluginListenerHandle>;
}

const plugin = registerPlugin<VehicleHudPlugin>("VehicleHud");
/** The screen, compass and speech bridge exists on Android only; elsewhere the HUD is display-only. */
export const hasVehicleHudBridge = Capacitor.getPlatform() === "android";

function warn(error: unknown): void {
  console.warn("[vehicle-hud] device bridge call failed", error);
}

/**
 * Takes over the screen and returns the function that gives it back. Calls are chained, so a
 * quick exit can never overtake the entry and leave the phone locked in landscape.
 */
export function openHudDevice(
  screen: HudScreen,
  onCompass: (compass: HudCompass) => void,
  onDaylight: (daylight: boolean) => void,
  bridge: VehicleHudPlugin | null = hasVehicleHudBridge ? plugin : null,
): { setScreen: (value: HudScreen) => void; close: () => Promise<void> } {
  if (!bridge) {
    return { setScreen: () => undefined, close: async () => undefined };
  }
  let closed = false;
  let listeners: PluginListenerHandle[] = [];
  let chain = Promise.all([
    bridge.addListener("compass", onCompass),
    bridge.addListener("daylight", ({ daylight }) => onDaylight(daylight)),
  ])
    .then((handles) => { listeners = handles; })
    .catch(warn)
    .then(() => bridge.enter(screen))
    .catch(warn);
  return {
    setScreen: (value) => {
      if (!closed) {
        chain = chain.then(() => bridge.enter(value)).catch(warn);
      }
    },
    close: () => {
      closed = true;
      chain = chain.then(() => Promise.all(listeners.map((listener) => listener.remove()))).then(() => undefined).catch(warn).then(() => bridge.exit()).catch(warn);
      return chain;
    },
  };
}

export async function speakOffline(text: string, rate: number, voice: string): Promise<SpeakResult> {
  return hasVehicleHudBridge ? (await plugin.speak({ text, rate, voice })).result : "unavailable";
}

export function stopOfflineSpeech(): void {
  if (hasVehicleHudBridge) {
    void plugin.stopSpeaking().catch(warn);
  }
}

export async function listOfflineVoices(): Promise<HudVoice[]> {
  return hasVehicleHudBridge ? (await plugin.listVoices()).voices : [];
}
