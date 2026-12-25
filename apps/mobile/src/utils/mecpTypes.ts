export type MecpSeverity = 0 | 1 | 2 | 3;
export type MecpCategoryCode =
  | "M"
  | "T"
  | "W"
  | "S"
  | "P"
  | "C"
  | "R"
  | "D"
  | "L"
  | "X"
  | "H"
  | "B";

export interface MecpSeverityOption {
  value: MecpSeverity;
  label: string;
  meaning: string;
  status: "Red" | "Yellow" | "Green" | "Unknown";
}

export interface MecpCategoryOption {
  code: MecpCategoryCode;
  label: string;
  icon: "medical" | "terrain" | "weather" | "supplies" | "position" | "coordination" | "response" | "drill" | "leisure" | "threat" | "resources" | "beacon";
}

export interface MecpEventCode {
  code: string;
  label: string;
}

export interface ParsedMecpMessage {
  /** The text follows the MECP message pattern exactly. */
  valid: boolean;
  /** Severity and codes could be read. Also true for a message that only has wrong spacing. */
  readable: boolean;
  severity: MecpSeverity | null;
  codes: string[];
  category: MecpCategoryCode | null;
  /** The whole free text, as sent. */
  details: string;
  raw: string;
}

export interface MecpCoordinates {
  latitude: number;
  longitude: number;
}

export interface MecpReference {
  /** Comparable form: "base-camp" for both #Base_Camp and #base-camp. */
  id: string;
  /** As the sender wrote it, with the "#". */
  text: string;
}

export interface MecpDecodedExtras {
  /** App that defines the message's private-use U codes. */
  appDesignator: string | null;
  callsign: string | null;
  etaMinutes: number | null;
  language: string | null;
  pax: number | null;
  reference: MecpReference | null;
  coordinates: MecpCoordinates | null;
  timestamp: string | null;
}

export interface DecodedMecpCode {
  code: string;
  category: MecpCategoryCode | null;
  label: string;
  known: boolean;
}

export interface DecodedMecpMessage extends ParsedMecpMessage {
  byteLength: number;
  codeDetails: DecodedMecpCode[];
  extras: MecpDecodedExtras;
  /** The free text left after the values in `extras` are taken out. */
  remainder: string;
  warnings: string[];
}

export interface MecpEncodeExtras {
  callsign?: string;
  coordinates?: MecpCoordinates;
  etaMinutes?: number;
  language?: string;
  pax?: number;
  reference?: string;
  timestamp?: string;
}
