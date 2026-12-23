import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { usePluginCatalogueStore } from "../../stores/pluginCatalogueStore";

const ID = "org.example.watch";

const { client, nodeStore } = vi.hoisted(() => {
  const client = {
    listBundledPlugins: vi.fn(),
    installBundledPlugin: vi.fn(),
    applyBundledPluginDefaults: vi.fn(),
    checkBundledPluginHealth: vi.fn(),
  };
  const nodeStore = {
    plugins: [] as unknown[],
    status: { running: false },
    approvePluginPublisher: vi.fn(),
    grantPluginCapabilities: vi.fn(),
    setPluginEnabled: vi.fn(),
    refreshPluginProjection: vi.fn(),
    bundledPluginClient: async () => client,
  };
  return { client, nodeStore };
});

vi.mock("../../stores/nodeStore", () => ({ useNodeStore: () => nodeStore }));

async function catalogueWith(plugin: { trusted: boolean; publisherFingerprint: string }) {
  nodeStore.plugins = [{
    pluginId: ID, displayName: "Watch", version: "1.0.0", state: "Installed", enabled: false,
    declaredCapabilities: { operationalRead: true, mapNearbyRead: true, mapObserverRead: true },
    grantedCapabilities: {}, ...plugin,
  }];
  const catalogue = usePluginCatalogueStore();
  await catalogue.refresh();
  return catalogue;
}

describe("plugin activation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActivePinia(createPinia());
    client.listBundledPlugins.mockResolvedValue([{
      pluginId: ID, displayName: "Watch", version: "1.0.0", signerFingerprint: "aa", install: "current",
      defaultsPending: true, hasHealthCheck: true,
      access: [{ capability: "operationalRead", label: "", description: "" }],
      consents: [
        { key: "nearby", label: "", description: "", capabilities: ["mapNearbyRead"] },
        { key: "observer", label: "", description: "", capabilities: ["mapObserverRead"] },
      ],
    }]);
  });

  it("grants the required access and only the ticked consents", async () => {
    const catalogue = await catalogueWith({ trusted: false, publisherFingerprint: "aa" });
    await catalogue.activate(ID, ["nearby"]);
    expect(nodeStore.approvePluginPublisher).toHaveBeenCalledWith(ID);
    expect(nodeStore.grantPluginCapabilities).toHaveBeenCalledWith(ID, { operationalRead: true, mapNearbyRead: true });
    expect(client.applyBundledPluginDefaults).toHaveBeenCalledWith(ID, ["nearby"]);
  });

  it("never applies the bundled grants to an app from another publisher", async () => {
    const catalogue = await catalogueWith({ trusted: false, publisherFingerprint: "bb" });
    await catalogue.activate(ID, ["nearby"]);
    expect(nodeStore.approvePluginPublisher).toHaveBeenCalledWith(ID);
    expect(nodeStore.grantPluginCapabilities).not.toHaveBeenCalled();
  });

  it("keeps looking for a plugin that Android installed but discovery missed", async () => {
    vi.useFakeTimers();
    nodeStore.plugins = [];
    // The mocked node store is not reactive, so each listing returns a new array to recompute the catalogue.
    const offer = await client.listBundledPlugins();
    client.listBundledPlugins.mockImplementation(async () => [...offer]);
    const catalogue = usePluginCatalogueStore();
    client.installBundledPlugin.mockResolvedValue(true);
    nodeStore.refreshPluginProjection.mockImplementation(async () => {
      if (nodeStore.refreshPluginProjection.mock.calls.length < 3) return;
      nodeStore.plugins = [{ pluginId: ID, displayName: "Watch", version: "1.0.0", state: "Untrusted" }];
    });
    const installed = catalogue.install(ID);
    await vi.runAllTimersAsync();
    expect(await installed).toBe(true);
    expect(nodeStore.refreshPluginProjection).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it("leaves trust and grants alone when no decision was shown", async () => {
    const catalogue = await catalogueWith({ trusted: true, publisherFingerprint: "aa" });
    await catalogue.activate(ID, undefined);
    expect(nodeStore.approvePluginPublisher).not.toHaveBeenCalled();
    expect(nodeStore.grantPluginCapabilities).not.toHaveBeenCalled();
    expect(nodeStore.setPluginEnabled).toHaveBeenCalledWith(ID, true);
  });
});
