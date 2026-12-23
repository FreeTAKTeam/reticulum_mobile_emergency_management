import type {
  BundledPluginHealth,
  BundledPluginRecord,
  InstalledPluginRecord,
} from "@reticulum/node-client";

export type PluginCatalogueStatus = "Available" | "Installing" | "Inactive" | "Running" | "Failed";

/** One plugin as the operator sees it, whether it is bundled with REM, installed, or both. */
export interface PluginCatalogueEntry {
  pluginId: string;
  displayName: string;
  version: string;
  status: PluginCatalogueStatus;
  /** Why it is in this state and what the operator can do about it. */
  detail: string;
  /** The single next step offered for this state, if any. */
  action?: "activate" | "startNode";
  updateAvailable: boolean;
  bundled?: BundledPluginRecord;
  /** Present only while the plugin app is on this phone. */
  installed?: InstalledPluginRecord;
}

type State = Pick<PluginCatalogueEntry, "status" | "detail" | "action">;

function installedState(
  plugin: InstalledPluginRecord,
  bundled: BundledPluginRecord | undefined,
  nodeRunning: boolean,
  health: BundledPluginHealth | undefined,
): State {
  if (plugin.state === "Incompatible") {
    return { status: "Failed", detail: plugin.diagnostic ?? "This plugin needs a newer version of REM." };
  }
  if (!plugin.trusted && bundled?.install === "signerMismatch") {
    // Never approved silently: the operator either removes it or knowingly trusts another publisher.
    return {
      status: "Failed",
      detail: "The installed app is not the one included with REM: a different publisher signed it. Uninstall it to use the included copy, or activate it only if you trust its source.",
      action: "activate",
    };
  }
  if (!plugin.trusted) {
    return { status: "Inactive", detail: "Installed. Its publisher is not approved yet.", action: "activate" };
  }
  if (!plugin.enabled) {
    return { status: "Inactive", detail: "Turned off. Its settings and pairing are kept.", action: "activate" };
  }
  if (!nodeRunning) {
    return { status: "Inactive", detail: "It starts with the REM node, and the node is stopped.", action: "startNode" };
  }
  if (plugin.state === "Failed") {
    return { status: "Failed", detail: plugin.diagnostic ?? "The plugin stopped unexpectedly. REM retries a few times." };
  }
  if (plugin.state !== "Running") {
    return { status: "Inactive", detail: "Starting…" };
  }
  if (health && !health.enabled) {
    return { status: "Inactive", detail: "Its server is switched off in the plugin's settings." };
  }
  if (health && !health.running) {
    return {
      status: "Failed",
      detail: health.error
        ? `${health.error}. Another app may be using the port; choose another under Advanced in the plugin's settings.`
        : "Its server is not listening yet.",
    };
  }
  return { status: "Running", detail: health ? "Running and listening on this phone." : "Running." };
}

/** Merges the bundled catalogue and the installed plugins into one list, one entry per plugin ID. */
export function pluginCatalogue(
  bundled: BundledPluginRecord[],
  installed: InstalledPluginRecord[],
  nodeRunning: boolean,
  activating: string[] = [],
  health: Record<string, BundledPluginHealth> = {},
): PluginCatalogueEntry[] {
  const bundledById = new Map(bundled.map((entry) => [entry.pluginId, entry]));
  const known = new Map(installed.map((plugin) => [plugin.pluginId, plugin]));
  const ids = new Set([...known.keys(), ...bundledById.keys()]);
  return [...ids].map((pluginId): PluginCatalogueEntry => {
    const offer = bundledById.get(pluginId);
    const record = known.get(pluginId);
    const plugin = record && record.state !== "Missing" ? record : undefined;
    let state: State;
    if (activating.includes(pluginId)) {
      state = { status: "Installing", detail: "Follow the prompts on screen." };
    } else if (plugin) {
      state = installedState(plugin, offer, nodeRunning, health[pluginId]);
    } else if (offer) {
      state = { status: "Available", detail: "Included with this REM edition. Not installed.", action: "activate" };
    } else {
      state = { status: "Failed", detail: "The plugin app was removed from this phone. Install it again to use it." };
    }
    return {
      pluginId,
      displayName: plugin?.displayName ?? offer?.displayName ?? record?.displayName ?? pluginId,
      version: plugin?.version ?? offer?.version ?? record?.version ?? "",
      ...state,
      updateAvailable: Boolean(plugin) && offer?.install === "update",
      bundled: offer,
      installed: plugin,
    };
  }).sort((left, right) => left.displayName.localeCompare(right.displayName));
}
