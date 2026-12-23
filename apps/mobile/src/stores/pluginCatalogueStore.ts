import type { BundledPluginHealth, BundledPluginRecord } from "@reticulum/node-client";
import { defineStore } from "pinia";
import { computed, ref, shallowRef } from "vue";

import { pluginCatalogue, type PluginCatalogueEntry } from "../components/settings/pluginCatalogue";
import { useNodeStore } from "./nodeStore";

const HEALTH_ATTEMPTS = 6;
const HEALTH_INTERVAL_MS = 1_000;

/**
 * Bundled and installed plugins as one catalogue, and the steps of activating one. The native host
 * verifies installers, owns trust, grants and first-activation defaults; this store only sequences
 * the operator's requests and mirrors the result.
 */
export const usePluginCatalogueStore = defineStore("pluginCatalogue", () => {
  const nodeStore = useNodeStore();
  const bundled = shallowRef<BundledPluginRecord[]>([]);
  const activating = ref<string[]>([]);
  const health = ref<Record<string, BundledPluginHealth>>({});

  const entries = computed<PluginCatalogueEntry[]>(() =>
    pluginCatalogue(bundled.value, nodeStore.plugins, nodeStore.status.running, activating.value, health.value),
  );

  function entry(pluginId: string): PluginCatalogueEntry | undefined {
    return entries.value.find((candidate) => candidate.pluginId === pluginId);
  }

  async function refresh(): Promise<void> {
    await nodeStore.refreshPluginProjection(true);
    bundled.value = await (await nodeStore.bundledPluginClient()).listBundledPlugins();
  }

  async function busy<T>(pluginId: string, operation: () => Promise<T>): Promise<T> {
    activating.value = [...activating.value, pluginId];
    try {
      return await operation();
    } finally {
      activating.value = activating.value.filter((id) => id !== pluginId);
    }
  }

  /** Asks the plugin whether its listener is up; waits briefly because it starts after the node binds it. */
  async function checkHealth(pluginId: string, attempts = 1): Promise<void> {
    const current = entry(pluginId);
    if (!current?.bundled?.hasHealthCheck || !current.installed?.trusted || !current.installed.enabled) return;
    const client = await nodeStore.bundledPluginClient();
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, HEALTH_INTERVAL_MS));
      const result = await client.checkBundledPluginHealth(pluginId);
      health.value = { ...health.value, [pluginId]: result };
      if (result.running || !result.enabled || !nodeStore.status.running) return;
    }
  }

  /** Hands the bundled installer to Android. False means the user cancelled; nothing was changed. */
  function install(pluginId: string): Promise<boolean> {
    return busy(pluginId, async () => {
      const installed = await (await nodeStore.bundledPluginClient()).installBundledPlugin(pluginId);
      await refresh();
      // Returning from Android's installer sets off a burst of refreshes, and discovery can lose its turn.
      const discovered = () => entry(pluginId)?.installed?.version === entry(pluginId)?.bundled?.version;
      for (let attempt = 1; installed && !discovered() && attempt < HEALTH_ATTEMPTS; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, HEALTH_INTERVAL_MS));
        await refresh();
      }
      return installed;
    });
  }

  /**
   * Turns an installed plugin on. `consents` lists what the operator agreed to on the decision screen;
   * undefined means none was shown, so publisher trust and grants stay as they are.
   */
  function activate(pluginId: string, consents: string[] | undefined): Promise<void> {
    return busy(pluginId, async () => {
      const current = entry(pluginId);
      const plugin = current?.installed;
      if (!plugin) throw new Error("Install the plugin before activating it.");
      if (consents) {
        if (!plugin.trusted) await nodeStore.approvePluginPublisher(pluginId);
        // The bundled profile's grants are only for the app the bundled publisher signed.
        const offer = plugin.publisherFingerprint === current.bundled?.signerFingerprint ? current.bundled : undefined;
        const wanted = [
          ...(offer?.access.map((item) => item.capability) ?? []),
          ...(offer?.consents.filter((item) => consents.includes(item.key)).flatMap((item) => item.capabilities) ?? []),
        ].filter((capability) => plugin.declaredCapabilities[capability]);
        if (wanted.length > 0) {
          await nodeStore.grantPluginCapabilities(pluginId, {
            ...plugin.grantedCapabilities,
            ...Object.fromEntries(wanted.map((capability) => [capability, true])),
          });
        }
      }
      await (await nodeStore.bundledPluginClient()).applyBundledPluginDefaults(pluginId, consents ?? []);
      await nodeStore.setPluginEnabled(pluginId, true);
      await refresh();
      // The plugin is already approved and enabled, so a failed health check is not a failed activation.
      await checkHealth(pluginId, HEALTH_ATTEMPTS).catch(() => undefined);
    });
  }

  async function startNode(pluginId: string): Promise<void> {
    await nodeStore.startNode();
    await nodeStore.refreshPluginProjection();
    await checkHealth(pluginId, HEALTH_ATTEMPTS);
  }

  async function uninstall(pluginId: string): Promise<boolean> {
    const packageName = entry(pluginId)?.installed?.packageName;
    if (!packageName) return false;
    const removed = await (await nodeStore.bundledPluginClient()).uninstallPlugin(packageName);
    await refresh();
    return removed;
  }

  return { entries, entry, refresh, checkHealth, install, activate, startNode, uninstall };
});
