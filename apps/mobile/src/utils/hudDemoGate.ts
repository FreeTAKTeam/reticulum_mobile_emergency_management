/** Constant in every build, so a normal release contains neither the demonstration nor its data. */
export const HUD_DEMO_AVAILABLE = import.meta.env.DEV || import.meta.env.VITE_HUD_DEMO === "1";

export function isHudDemoRoute(query: Record<string, unknown>): boolean {
  return HUD_DEMO_AVAILABLE && query.demo === "1";
}
