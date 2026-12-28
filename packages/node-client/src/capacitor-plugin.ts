import type { LibraryQuery } from "./contracts-library";
import { registerPlugin } from "@capacitor/core";
import type { BlockOnboardingDraft, BlockOnboardingImportRequest, ChecklistUserTaskStatus, MapMarkerCreateRequest, LogLevel, PluginCapabilityRecord, RnodeBleDeviceRecord, RnodeBluetoothDeviceRecord, RnodeBluetoothMode, RnodeUsbDeviceRecord, SendMode, SosTriggerSource } from "./contracts";

export type PluginListenerHandle = {
  remove: () => Promise<void>;
};

export interface ReticulumNodePlugin {
  startNode(options: { config: Record<string, unknown> }): Promise<void>;
  stopNode(): Promise<void>;
  restartNode(options: { config: Record<string, unknown> }): Promise<void>;
  getStatus(): Promise<Record<string, unknown>>;
  checkRnodeBluetoothPermissions(): Promise<Record<string, unknown>>;
  requestRnodeBluetoothPermissions(): Promise<Record<string, unknown>>;
  listPairedRnodeBluetoothDevices(): Promise<{ items?: RnodeBleDeviceRecord[] }>;
  scanRnodeBleDevices(options?: { timeoutMs?: number }): Promise<{ items?: RnodeBleDeviceRecord[] }>;
  pairRnodeBleDevice(options: { id: string }): Promise<Record<string, unknown>>;
  scanRnodeBluetoothDevices(options: { mode: RnodeBluetoothMode; timeoutMs?: number }): Promise<{ items?: RnodeBluetoothDeviceRecord[] }>;
  pairRnodeBluetoothDevice(options: { id: string; mode: RnodeBluetoothMode }): Promise<Record<string, unknown>>;
  listRnodeUsbDevices(): Promise<{ items?: RnodeUsbDeviceRecord[] }>;
  requestRnodeUsbPermission(options: { deviceId: number }): Promise<Record<string, unknown>>;
  startRnodeUsbBluetoothPairing(options: { deviceId: number; bluetoothDeviceId?: string }): Promise<Record<string, unknown>>;
  cancelRnodeUsbBluetoothPairing(options?: { deviceId?: number }): Promise<void>;
  connectPeer(options: { destinationHex: string }): Promise<void>;
  disconnectPeer(options: { destinationHex: string }): Promise<void>;
  announceNow(): Promise<void>;
  requestPeerIdentity(options: { destinationHex: string }): Promise<void>;
  send(options: {
    destinationHex: string;
    bytesBase64: string;
    fieldsBase64?: string;
    sendMode?: SendMode;
  }): Promise<void>;
  sendLxmf(options: {
    destinationHex: string;
    bodyUtf8: string;
    title?: string;
    sendMode?: SendMode;
  }): Promise<{ messageIdHex: string }>;
  retryLxmf(options: { messageIdHex: string }): Promise<void>;
  cancelLxmf(options: { messageIdHex: string }): Promise<void>;
  broadcast(options: {
    bytesBase64: string;
    fieldsBase64?: string;
  }): Promise<void>;
  setActivePropagationNode(options: { destinationHex?: string }): Promise<void>;
  requestLxmfSync(options: { limit?: number }): Promise<void>;
  listAnnounces(): Promise<{ items: Record<string, unknown>[] }>;
  refreshPlugins(): Promise<{ items: Record<string, unknown>[] }>;
  listPlugins(): Promise<{ items: Record<string, unknown>[] }>;
  approvePluginPublisher(options: { pluginId: string; displayName?: string }): Promise<void>;
  revokePluginPublisher(options: { fingerprint: string }): Promise<void>;
  setPluginEnabled(options: { pluginId: string; enabled: boolean }): Promise<void>;
  grantPluginCapabilities(options: {
    pluginId: string;
    capabilities: PluginCapabilityRecord;
  }): Promise<void>;
  openPluginConfiguration(options: { pluginId: string }): Promise<void>;
  listBundledPlugins(): Promise<{ items: Record<string, unknown>[] }>;
  installBundledPlugin(options: { pluginId: string }): Promise<{ installed: boolean }>;
  applyBundledPluginDefaults(options: { pluginId: string; consents: string[] }): Promise<void>;
  checkBundledPluginHealth(options: { pluginId: string }): Promise<Record<string, unknown>>;
  uninstallPlugin(options: { packageName: string }): Promise<{ uninstalled: boolean }>;
  listPluginSensors(): Promise<{ items: Record<string, unknown>[] }>;
  listMapMarkerSymbols(): Promise<{ items?: unknown }>;
  getSensorOrigins(): Promise<unknown>;
  setSensorVideoSharing(input: {request: {originId: string; sensorId: string; approved: boolean}}): Promise<unknown>;
  listMapMarkers(): Promise<{ items?: unknown }>;
  createMapMarker(options: { request: MapMarkerCreateRequest }): Promise<Record<string, unknown>>;
  renameMapMarker(options: {
    request: { objectDestinationHash: string; name: string };
  }): Promise<Record<string, unknown>>;
  moveMapMarker(options: {
    request: { objectDestinationHash: string; lat: number; lon: number };
  }): Promise<Record<string, unknown>>;
  deleteMapMarker(options: { objectDestinationHash: string }): Promise<{ deleted?: boolean }>;
  requestMapMarkerPicture(options: { objectDestinationHash: string }): Promise<{ requested?: boolean }>;
  getMapMarkerPictureImage(options: { objectDestinationHash: string }): Promise<{ dataUrl?: unknown }>;
  listLibraryItems(options: { query: LibraryQuery }): Promise<{ page?: unknown; missions?: unknown[]; hubStatus?: unknown }>;
  importLibraryFile(options: { kind: string }): Promise<{ cancelled?: boolean; item?: unknown }>;
  deleteLibraryItem(options: { itemId: string }): Promise<{ removed?: boolean }>;
  setLibraryItemMissions(options: { itemId: string; missionUids: string[] }): Promise<{ item?: unknown }>;
  openLibraryItem(options: { itemId: string }): Promise<unknown>;
  getLibraryThumbnail(options: { itemId: string }): Promise<{ dataUrl?: unknown }>;
  shareLibraryItem(options: { itemId: string; destinationHex: string }): Promise<unknown>;
  downloadLibraryItem(options: { itemId: string }): Promise<unknown>;
  refreshLibraryHub(options: { query: LibraryQuery }): Promise<unknown>;
  listVideos(): Promise<Record<string, unknown>>;
  refreshVideos(): Promise<unknown>;
  requestVideoPlay(options: { streamId: string; offer: string }): Promise<{ requestId?: unknown }>;
  takeVideoPlay(options: { requestId: string }): Promise<Record<string, unknown>>;
  openVideoPlugin(options: { pluginId: string }): Promise<void>;
  listPluginMapSessions(): Promise<{ items?: unknown }>;
  startPluginMapSession(options: {
    pluginId: string;
    objectDestinationHashes: string[];
  }): Promise<Record<string, unknown>>;
  stopPluginMapSession(options: { sessionId: string }): Promise<{ stopped?: boolean }>;
  listPeers(): Promise<{ items: Record<string, unknown>[] }>;
  listConversations(): Promise<{ items: Record<string, unknown>[] }>;
  listMessages(options: { conversationId?: string }): Promise<{ items: Record<string, unknown>[] }>;
  deleteConversation(options: { conversationId: string }): Promise<void>;
  getLxmfSyncStatus(): Promise<Record<string, unknown>>;
  listLocalPropagation(): Promise<{ items: Record<string, unknown>[] }>;
  getLocalPropagationConfig(): Promise<Record<string, unknown>>;
  listTelemetryDestinations(): Promise<{ items: string[] }>;
  legacyImportCompleted(): Promise<{ completed: boolean }>;
  importLegacyState(options: { payload: Record<string, unknown> }): Promise<void>;
  getAppSettings(): Promise<Record<string, unknown>>;
  setAppSettings(options: { settings: Record<string, unknown> }): Promise<void>;
  getPowerState(): Promise<Record<string, unknown>>;
  publishCommunityStatus(): Promise<Record<string, unknown>>;
  setSituation(options: { situation: string; detail?: string }): Promise<Record<string, unknown>>;
  getHouseholdSituation(): Promise<Record<string, unknown>>;
  setHouseholdMode(options: { mode: string }): Promise<Record<string, unknown>>;
  createBlockOnboardingCode(options: { draft: BlockOnboardingDraft }): Promise<Record<string, unknown>>;
  inspectBlockOnboardingCode(options: { encodedText: string }): Promise<Record<string, unknown>>;
  importBlockOnboardingCode(options: { request: BlockOnboardingImportRequest }): Promise<Record<string, unknown>>;
  getSavedPeers(): Promise<{ items: Record<string, unknown>[] }>;
  setSavedPeers(options: { savedPeers: Record<string, unknown>[] }): Promise<void>;
  getOperationalSummary(): Promise<Record<string, unknown>>;
  getChecklists(options: { search?: string; sortBy?: string }): Promise<{ items: Record<string, unknown>[] }>;
  getChecklist(options: { checklistUid: string }): Promise<Record<string, unknown>>;
  getChecklistTemplates(options: { search?: string; sortBy?: string }): Promise<{ items: Record<string, unknown>[] }>;
  importChecklistTemplateCsv(options: {
    templateUid?: string;
    name: string;
    description?: string;
    csvText: string;
    sourceFilename?: string;
  }): Promise<Record<string, unknown>>;
  updateChecklistTemplate(options: { templateUid: string; name?: string; description?: string }): Promise<Record<string, unknown>>;
  cloneChecklistTemplate(options: { sourceTemplateUid: string; name: string; description?: string }): Promise<Record<string, unknown>>;
  deleteChecklistTemplate(options: { templateUid: string }): Promise<Record<string, unknown>>;
  createChecklistFromTemplate(options: {
    checklistUid?: string;
    missionUid?: string;
    templateUid: string;
    name: string;
    description: string;
    startTime: string;
    createdByTeamMemberRnsIdentity?: string;
    createdByTeamMemberDisplayName?: string;
  }): Promise<void>;
  createOnlineChecklist(options: {
    checklistUid?: string;
    missionUid?: string;
    templateUid: string;
    name: string;
    description: string;
    startTime: string;
    createdByTeamMemberRnsIdentity?: string;
    createdByTeamMemberDisplayName?: string;
  }): Promise<void>;
  updateChecklist(options: {
    checklistUid: string;
    patch: Record<string, unknown>;
  }): Promise<void>;
  deleteChecklist(options: { checklistUid: string; deleteRemote?: boolean }): Promise<void>;
  joinChecklist(options: { checklistUid: string }): Promise<void>;
  uploadChecklist(options: { checklistUid: string }): Promise<void>;
  setChecklistTaskStatus(options: {
    checklistUid: string;
    taskUid: string;
    userStatus: ChecklistUserTaskStatus;
    changedByTeamMemberRnsIdentity?: string;
  }): Promise<void>;
  addChecklistTaskRow(options: {
    checklistUid: string;
    taskUid?: string;
    number: number;
    dueRelativeMinutes?: number;
    legacyValue?: string;
    changedByTeamMemberRnsIdentity?: string;
  }): Promise<void>;
  deleteChecklistTaskRow(options: {
    checklistUid: string;
    taskUid: string;
    changedByTeamMemberRnsIdentity?: string;
  }): Promise<void>;
  setChecklistTaskRowStyle(options: {
    checklistUid: string;
    taskUid: string;
    rowBackgroundColor?: string;
    lineBreakEnabled?: boolean;
    changedByTeamMemberRnsIdentity?: string;
  }): Promise<void>;
  setChecklistTaskCell(options: {
    checklistUid: string;
    taskUid: string;
    columnUid: string;
    value?: string;
    updatedByTeamMemberRnsIdentity?: string;
  }): Promise<void>;
  getEams(): Promise<{ items: Record<string, unknown>[] }>;
  upsertEam(options: { eam: Record<string, unknown> }): Promise<void>;
  deleteEam(options: { callsign: string; deletedAtMs?: number }): Promise<void>;
  deleteLocalEam(options: { callsign: string; deletedAtMs?: number }): Promise<void>;
  getEamTeamSummary(options: { teamUid: string }): Promise<Record<string, unknown>>;
  getEamReadinessSummary(): Promise<Record<string, unknown>>;
  getEvents(): Promise<{ items: Record<string, unknown>[] }>;
  getCommunityStatuses(): Promise<{ items: Record<string, unknown>[] }>;
  encodeMecp(options: { severity: number; code: string; details: string }): Promise<{ content: string }>;
  upsertEvent(options: { event: Record<string, unknown> }): Promise<void>;
  deleteEvent(options: { uid: string; deletedAtMs?: number }): Promise<void>;
  getTelemetryPositions(): Promise<{ items: Record<string, unknown>[]; publication?: unknown }>;
  recordLocalTelemetryFix(options: { position: Record<string, unknown> }): Promise<void>;
  deleteLocalTelemetry(options: { callsign: string }): Promise<void>;
  getSosSettings(): Promise<Record<string, unknown>>;
  setSosSettings(options: { settings: Record<string, unknown> }): Promise<void>;
  setSosPin(options: { pin?: string }): Promise<void>;
  getSosStatus(): Promise<Record<string, unknown>>;
  triggerSos(options: { source?: SosTriggerSource }): Promise<Record<string, unknown>>;
  deactivateSos(options: { pin?: string }): Promise<Record<string, unknown>>;
  submitSosTelemetry(options: { telemetry: Record<string, unknown> }): Promise<void>;
  listSosAlerts(): Promise<{ items: Record<string, unknown>[] }>;
  listSosLocations(): Promise<{ items: Record<string, unknown>[] }>;
  listSosAudio(): Promise<{ items: Record<string, unknown>[] }>;
  recordSosAudio(options: Record<string, unknown>): Promise<void>;
  setAnnounceCapabilities(options: { capabilityString: string }): Promise<void>;
  setLogLevel(options: { level: LogLevel }): Promise<void>;
  logMessage(options: { level: LogLevel; message: string }): Promise<void>;
  refreshHubDirectory(): Promise<void>;
  getHubDirectorySnapshot(): Promise<Record<string, unknown>>;
  setActiveTeam(options: { teamUid: string }): Promise<void>;
  addListener(
    eventName: string,
    listener: (event: unknown) => void,
  ): PluginListenerHandle | Promise<PluginListenerHandle>;
  removeAllListeners?(): Promise<void>;
}

export const ReticulumNodePluginInstance = registerPlugin<ReticulumNodePlugin>(
  "ReticulumNode",
);
