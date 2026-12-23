import type { BundledPluginRecord, InstalledPluginRecord } from "@reticulum/node-client";
import { describe, expect, it } from "vitest";

import { pluginCatalogue } from "./pluginCatalogue";

const WATCH = "org.freetakteam.rem.plugin.watch_status";

function bundled(overrides: Partial<BundledPluginRecord> = {}): BundledPluginRecord {
  return {
    pluginId: WATCH, packageName: "org.example.watch", displayName: "Watch Status Server", version: "1.2.0",
    signerFingerprint: "aa", install: "install", defaultsPending: false,
    access: [], consents: [], hasHealthCheck: true, ...overrides,
  };
}

function installed(overrides: Partial<InstalledPluginRecord> = {}): InstalledPluginRecord {
  return {
    pluginId: WATCH, displayName: "Watch Status Server", version: "1.1.5", state: "Running",
    trusted: true, enabled: true, ...overrides,
  } as InstalledPluginRecord;
}

function only(...args: Parameters<typeof pluginCatalogue>) {
  const entries = pluginCatalogue(...args);
  expect(entries).toHaveLength(1);
  return entries[0];
}

describe("pluginCatalogue", () => {
  it("lists a bundled and installed plugin once", () => {
    const entry = only([bundled({ install: "update" })], [installed()], true);
    expect(entry).toMatchObject({ status: "Running", version: "1.1.5", updateAvailable: true });
  });

  it("offers a bundled plugin that is not installed, also after it was uninstalled", () => {
    expect(only([bundled()], [], false)).toMatchObject({ status: "Available", action: "activate" });
    const removed = only([bundled()], [installed({ state: "Missing" })], true);
    expect(removed).toMatchObject({ status: "Available", installed: undefined });
  });

  it("keeps external plugins and editions without bundled installers", () => {
    const entry = only([], [installed({ pluginId: "org.example.other", displayName: "Other" })], true);
    expect(entry).toMatchObject({ status: "Running", bundled: undefined, updateAvailable: false });
    expect(only([], [installed({ state: "Missing" })], true).status).toBe("Failed");
  });

  it("shows Installing while an activation is in progress", () => {
    expect(only([bundled()], [], true, [WATCH]).status).toBe("Installing");
  });

  it("tells node stopped, plugin disabled and bind failure apart", () => {
    expect(only([bundled()], [installed()], false)).toMatchObject({ status: "Inactive", action: "startNode" });
    expect(only([bundled()], [installed({ enabled: false })], true)).toMatchObject({ status: "Inactive", action: "activate" });
    expect(only([bundled()], [installed({ trusted: false })], true)).toMatchObject({ status: "Inactive", action: "activate" });
    const bindFailure = only([bundled()], [installed()], true, [], {
      [WATCH]: { enabled: true, running: false, error: "Loopback bind failed" },
    });
    expect(bindFailure.status).toBe("Failed");
    expect(bindFailure.detail).toContain("Loopback bind failed");
    const serverOff = only([bundled()], [installed()], true, [], { [WATCH]: { enabled: false, running: false, error: "" } });
    expect(serverOff.status).toBe("Inactive");
  });

  it("reports ready only when the listener is healthy", () => {
    const entry = only([bundled()], [installed()], true, [], { [WATCH]: { enabled: true, running: true, error: "" } });
    expect(entry).toMatchObject({ status: "Running", detail: "Running and listening on this phone." });
  });

  it("flags an installed copy from another publisher and never offers the bundled update over it", () => {
    const entry = only([bundled({ install: "signerMismatch" })], [installed({ trusted: false })], true);
    expect(entry).toMatchObject({ status: "Failed", updateAvailable: false });
    expect(entry.detail).toContain("different publisher");
    const approved = only([bundled({ install: "signerMismatch" })], [installed()], true);
    expect(approved.status).toBe("Running");
  });
});
