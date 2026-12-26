import { expect, test, vi } from "vitest";

import { openHudDevice, type VehicleHudPlugin } from "./vehicleHud";

const screen = (brightness: number) => ({ brightness, daylightBoost: true });

function fakeBridge(overrides: Partial<VehicleHudPlugin> = {}) {
  const calls: string[] = [];
  const bridge = {
    addListener: async () => ({ remove: async () => { calls.push("remove"); } }),
    enter: async ({ brightness }: { brightness: number }) => { calls.push(`enter ${brightness}`); },
    exit: async () => { calls.push("exit"); },
    ...overrides,
  } as unknown as VehicleHudPlugin;
  return { bridge, calls };
}

test("leaving the HUD restores the device after everything that was asked before", async () => {
  const { bridge, calls } = fakeBridge();
  const device = openHudDevice(screen(80), () => undefined, () => undefined, bridge);
  device.setScreen(screen(40));
  await device.close();
  device.setScreen(screen(100));
  await Promise.resolve();
  expect(calls).toEqual(["enter 80", "enter 40", "remove", "remove", "exit"]);
});

test("the device is restored even when taking over the screen failed", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const { bridge, calls } = fakeBridge({ enter: async () => { throw new Error("no window"); } });
  await openHudDevice(screen(80), () => undefined, () => undefined, bridge).close();
  expect(calls).toEqual(["remove", "remove", "exit"]);
  expect(warn).toHaveBeenCalled();
  warn.mockRestore();
});
