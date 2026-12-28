export interface EventProjectionRecord {
  command_id: string;
  source: {
    rns_identity: string;
    display_name?: string;
  };
  timestamp: string;
  command_type: string;
  args: {
    entry_uid: string;
    mission_uid: string;
    content: string;
    callsign: string;
    server_time?: string;
    client_time?: string;
    keywords: string[];
    content_hashes: string[];
    source_identity?: string;
    source_display_name?: string;
    latitude?: number;
    longitude?: number;
  };
  correlation_id?: string;
  topics: string[];
  deleted_at?: number;
  updatedAt: number;
  /** The MECP message in `args.content`, decoded by the runtime. Absent when the text is not MECP. */
  mecp?: DecodedMecpEvent;
}

export type MecpSeverity = 0 | 1 | 2 | 3;

export interface MecpEventDraft {
  severity: MecpSeverity;
  code: string;
  details: string;
}

export interface DecodedMecpEvent {
  severity: MecpSeverity;
  category: string | null;
  /** `label` is null for a code that is not known. */
  codes: Array<{ code: string; label: string | null }>;
  appDesignator: string | null;
  position: { latitude: number; longitude: number } | null;
  /** `HH:MM` in the sender's local time. */
  timestamp: string | null;
  language: string | null;
  callsign: string | null;
  reference: string | null;
  pax: number | null;
  etaMinutes: number | null;
  /** The free text without the values above. */
  details: string;
  warnings: string[];
}
