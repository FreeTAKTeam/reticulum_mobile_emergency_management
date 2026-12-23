import type { PluginCapabilityRecord } from "./contracts-core";

/** What activating a bundled plugin would do on this device, decided by the native host. */
export type BundledPluginInstallPlan = "install" | "update" | "current" | "signerMismatch";

export type PluginCapabilityKey = keyof PluginCapabilityRecord;

/** A plugin installer shipped inside this REM edition, from its trusted catalogue. */
export interface BundledPluginRecord {
  pluginId: string;
  packageName: string;
  displayName: string;
  version: string;
  signerFingerprint: string;
  install: BundledPluginInstallPlan;
  /** True after a fresh installation until the first-activation defaults were applied. */
  defaultsPending: boolean;
  summary?: string;
  /** Access the plugin needs to work at all, in plain language. */
  access: Array<{ capability: PluginCapabilityKey; label: string; description: string }>;
  /** Optional access the operator may allow at activation. */
  consents: Array<{ key: string; label: string; description: string; capabilities: PluginCapabilityKey[] }>;
  hasHealthCheck: boolean;
}

export interface BundledPluginHealth {
  enabled: boolean;
  running: boolean;
  error: string;
}

export interface BundledPluginClient {
  listBundledPlugins(): Promise<BundledPluginRecord[]>;
  /** Opens Android's installer for the bundled APK; false when the user cancelled or it failed. */
  installBundledPlugin(pluginId: string): Promise<boolean>;
  /** Applies the catalogue defaults once, after the first installation; a no-op afterwards. */
  applyBundledPluginDefaults(pluginId: string, consents: string[]): Promise<void>;
  checkBundledPluginHealth(pluginId: string): Promise<BundledPluginHealth>;
  /** Opens Android's uninstall confirmation; true when the package is gone. */
  uninstallPlugin(packageName: string): Promise<boolean>;
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null)
    : [];
}

export function toBundledPlugin(raw: Record<string, unknown>): BundledPluginRecord {
  return {
    pluginId: String(raw.pluginId ?? ""),
    packageName: String(raw.packageName ?? ""),
    displayName: String(raw.displayName ?? ""),
    version: String(raw.version ?? ""),
    signerFingerprint: String(raw.signerFingerprint ?? "").toLowerCase(),
    install: String(raw.install ?? "install") as BundledPluginInstallPlan,
    defaultsPending: raw.defaultsPending === true,
    summary: typeof raw.summary === "string" ? raw.summary : undefined,
    access: records(raw.access).map((entry) => ({
      capability: String(entry.capability ?? "") as PluginCapabilityKey,
      label: String(entry.label ?? ""),
      description: String(entry.description ?? ""),
    })),
    consents: records(raw.consents).map((entry) => ({
      key: String(entry.key ?? ""),
      label: String(entry.label ?? ""),
      description: String(entry.description ?? ""),
      capabilities: Array.isArray(entry.capabilities)
        ? entry.capabilities.map((capability) => String(capability) as PluginCapabilityKey)
        : [],
    })),
    hasHealthCheck: typeof raw.health === "object" && raw.health !== null,
  };
}
