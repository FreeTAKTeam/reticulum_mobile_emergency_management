import { readFileSync } from "node:fs";

import { expect, type Page } from "@playwright/test";

import { DEFAULT_TCP_COMMUNITY_ENDPOINT } from "../../apps/mobile/src/utils/tcpCommunityServers";

const STORAGE_KEYS = {
  messages: "reticulum.mobile.messages.v1",
  events: "reticulum.mobile.events.v1",
  telemetry: "reticulum.mobile.telemetry.v1",
  settings: "reticulum.mobile.settings.v1",
  savedPeers: "reticulum.mobile.savedPeers.v1",
  setupWizard: "reticulum.mobile.setupWizard.v1",
  inbox: "reticulum.mobile.inbox.v1",
  notificationActivity: "reticulum.mobile.notificationActivity.v1",
} as const;

export interface ActionMessageSeed {
  callsign: string;
  groupName: string;
  securityStatus: "Red" | "Yellow" | "Green" | "Unknown";
  capabilityStatus: "Red" | "Yellow" | "Green" | "Unknown";
  preparednessStatus: "Red" | "Yellow" | "Green" | "Unknown";
  medicalStatus: "Red" | "Yellow" | "Green" | "Unknown";
  mobilityStatus: "Red" | "Yellow" | "Green" | "Unknown";
  commsStatus: "Red" | "Yellow" | "Green" | "Unknown";
  updatedAt: number;
  deletedAt?: number;
  eamUid?: string;
  teamMemberUid?: string;
  teamUid?: string;
  reportedAt?: string;
  reportedBy?: string;
  overallStatus?: "Red" | "Yellow" | "Green";
  confidence?: number;
  ttlSeconds?: number;
  source?: {
    rns_identity?: string;
    display_name?: string;
  };
  syncState?: "draft" | "syncing" | "synced" | "error";
  syncError?: string;
  draftCreatedAt?: number;
  lastSyncedAt?: number;
}

export interface EventSeed {
  command_id?: string;
  source?: {
    rns_identity?: string;
    display_name?: string;
  };
  timestamp?: string;
  command_type?: string;
  args?: {
    entry_uid?: string;
    mission_uid?: string;
    content?: string;
    callsign?: string;
    server_time?: string;
    client_time?: string;
    keywords?: string[];
    content_hashes?: string[];
    source_identity?: string;
    source_display_name?: string;
    latitude?: number;
    longitude?: number;
  };
  correlation_id?: string;
  topics?: string[];
  deleted_at?: number;
  uid?: string;
  entryUid?: string;
  missionUid?: string;
  callsign?: string;
  sourceIdentity?: string;
  sourceDisplayName?: string;
  type?: string;
  summary?: string;
  content?: string;
  updatedAt?: number;
  serverTime?: number;
  clientTime?: number;
  keywords?: string[];
  deletedAt?: number;
}

export interface TelemetrySeed {
  callsign: string;
  lat: number;
  lon: number;
  alt?: number;
  course?: number;
  speed?: number;
  accuracy?: number;
  updatedAt: number;
}

export interface SettingsSeed {
  displayName: string;
  clientMode: "auto" | "capacitor";
  autoConnectSaved: boolean;
  announceCapabilities: string;
  tcpClients: string[];
  broadcast: boolean;
  transportNodeEnabled: boolean;
  announceIntervalSeconds: number;
  telemetry: {
    enabled: boolean;
    publishIntervalSeconds: number;
    accuracyThresholdMeters?: number;
    staleAfterMinutes: number;
    expireAfterMinutes: number;
  };
  hub: {
    mode: "Autonomous" | "SemiAutonomous" | "Connected";
    identityHash: string;
    apiBaseUrl: string;
    apiKey: string;
    refreshIntervalSeconds: number;
  };
  rnode: {
    enabled: boolean;
    peripheralId: string;
    displayName: string;
    region: "US915" | "EU868";
    profile: "REM-MF-URBAN-v1" | "REM-LF-RURAL-v1" | "REM-LM-EXTREME-v1";
  };
}

export interface SavedPeerSeed {
  destination: string;
  label?: string;
  savedAt: number;
}

interface StorageSeed {
  messages?: ActionMessageSeed[];
  events?: EventSeed[];
  telemetry?: TelemetrySeed[];
  inboxMessages?: Array<Record<string, unknown>>;
  notificationActivities?: Array<Record<string, unknown>>;
  settings?: SettingsSeed;
  savedPeers?: SavedPeerSeed[];
  setupWizardCompleted?: boolean;
  appMode?: "full" | "essential";
}

export const defaultSettings: SettingsSeed = {
  displayName: "Omega999",
  clientMode: "auto",
  autoConnectSaved: false,
  announceCapabilities: "R3AKT,EMergencyMessages,Telemetry",
  tcpClients: [DEFAULT_TCP_COMMUNITY_ENDPOINT],
  broadcast: true,
  transportNodeEnabled: true,
  announceIntervalSeconds: 1800,
  telemetry: {
    enabled: false,
    publishIntervalSeconds: 360,
    staleAfterMinutes: 30,
    expireAfterMinutes: 180,
  },
  hub: {
    mode: "Autonomous",
    identityHash: "",
    apiBaseUrl: "",
    apiKey: "",
    refreshIntervalSeconds: 3600,
  },
  rnode: {
    enabled: false,
    peripheralId: "",
    displayName: "",
    region: "US915",
    profile: "REM-LF-RURAL-v1",
  },
};

/** What Rust decodes from each text; a Rust test checks this file. */
const decodedByRust = JSON.parse(
  readFileSync("packages/node-client/src/fixtures/mecp-events.json", "utf8"),
) as Record<string, unknown>;

/** Adds what the native runtime would send with the event: browsers have no decoder. */
function withDecodedMecp(event: EventSeed): EventSeed & { mecp?: unknown } {
  const content = event.args?.content ?? event.content ?? event.summary ?? "";
  const mecp = decodedByRust[content];
  if (!mecp && content.startsWith("MECP/")) throw new Error(`Add ${content} to mecp-events.json`);
  return mecp ? { ...event, mecp } : event;
}

/** Stands in for the runtime's encoder, which browsers do not have. Its text is not MECP on purpose. */
export async function stubNativeMecpEncoder(page: Page): Promise<void> {
  await page.route("**/in-memory-projection-client.ts*", async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    const body = source.replace(
      'throw new Error("MECP events need the Android app.")',
      "return `runtime text for ${_draft.code} ${_draft.details}`",
    );
    if (body === source) throw new Error("The browser client's encodeMecp has changed; update this stub.");
    await route.fulfill({ response, body });
  });
}

export async function seedAppStorage(page: Page, seed: StorageSeed = {}): Promise<void> {
  const operationalSeed = [
    [STORAGE_KEYS.messages, seed.messages], [STORAGE_KEYS.events, seed.events?.map(withDecodedMecp)],
    [STORAGE_KEYS.telemetry, seed.telemetry], [STORAGE_KEYS.inbox, seed.inboxMessages],
    [STORAGE_KEYS.notificationActivity, seed.notificationActivities], [STORAGE_KEYS.savedPeers, seed.savedPeers],
  ].filter(([, value]) => value !== undefined).map(([key, value]) => [key, JSON.stringify(value)]);
  let seededOperationalState = false;
  await page.route("**/src/services/operationalStorage.ts", async (route) => {
    const response = await route.fetch();
    const initialization = seededOperationalState ? "" :
      `\nfor (const [key, value] of ${JSON.stringify(operationalSeed)}) operationalStorage.setItem(key, value);`;
    seededOperationalState = true;
    await route.fulfill({ response, body: await response.text() + initialization });
  });
  await page.addInitScript(
    ({ keys, payload }) => {
      const seedMarker = "reticulum.mobile.e2e.seeded";
      if (window.localStorage.getItem(seedMarker) === "1") {
        return;
      }
      window.localStorage.clear();
      window.localStorage.setItem(seedMarker, "1");

      if (payload.settings) {
        window.localStorage.setItem(keys.settings, JSON.stringify(payload.settings));
      }

      if (payload.appMode) {
        window.localStorage.setItem("reticulum.mobile.appMode.v1", payload.appMode);
      }
      window.localStorage.setItem(
        keys.setupWizard,
        JSON.stringify({
          completed: payload.setupWizardCompleted,
          completedAt: payload.setupWizardCompleted ? Date.now() : undefined,
          lastOpenedAt: payload.setupWizardCompleted ? Date.now() : undefined,
        }),
      );
    },
    {
      keys: STORAGE_KEYS,
      payload: {
        messages: seed.messages,
        events: seed.events,
        telemetry: seed.telemetry,
        inboxMessages: seed.inboxMessages,
        notificationActivities: seed.notificationActivities,
        settings: seed.settings,
        savedPeers: seed.savedPeers,
        setupWizardCompleted: seed.setupWizardCompleted ?? true,
        appMode: seed.appMode,
      },
    },
  );
}

export async function gotoApp(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.locator("main h1, header h1").first()).toBeVisible();
}
