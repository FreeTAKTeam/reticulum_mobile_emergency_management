import { expect, test, vi } from "vitest";

import { createNodeClientEventsController } from "../stores/nodeClientEventsController";

test("an unreachable hub does not fail the startup snapshot", async () => {
  const refreshHubRegistrationState = vi.fn(() => Promise.reject(new Error("timeout")));
  const known: Record<string, unknown> = {
    client: { value: { getStatus: async () => ({ running: true }), getPowerState: async () => null, setLogLevel: async () => undefined } },
    refreshHubRegistrationState,
    settings: { hub: { mode: "SemiAutonomous" } },
  };
  // Every other dependency is a callable stand-in with a `value`, like the store's refs and actions.
  const context = new Proxy(known, {
    get: (target, key: string) => (target[key] ??= Object.assign(vi.fn(async () => undefined), { value: {} })),
  });
  const controller = createNodeClientEventsController(
    context as unknown as Parameters<typeof createNodeClientEventsController>[0],
  );

  await expect(controller.syncRuntimeSnapshot("test")).resolves.toBeUndefined();
  expect(refreshHubRegistrationState).toHaveBeenCalledWith(true);
});
