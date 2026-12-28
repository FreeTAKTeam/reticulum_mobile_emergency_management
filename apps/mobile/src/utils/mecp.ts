import { decode, encode, type DecodeResult, type EncodeResult } from "@mecp/mecp";
import type {
  DecodedMecpCode,
  DecodedMecpMessage,
  MecpDecodedExtras,
  MecpEncodeExtras,
  MecpSeverity,
  ParsedMecpMessage,
} from "./mecpTypes";
import { findMecpEventCode, isMecpCategoryCode } from "./mecpCodes";

export * from "./mecpCodes";
export type * from "./mecpTypes";

const MECP_PREFIX = "MECP/";
/** Body that REM stored without its "MECP/2/" prefix. */
const COMPACT_BODY_PATTERN = /^([A-Z])[0-9]{2}(?: |$)/;
/** A position the decoder did not read, found only to warn that it is out of range. */
const COORDINATE_TEXT = /[+-]?[0-9]+\.[0-9]+, ?[+-]?[0-9]+\.[0-9]+/g;
const ONLY_PUNCTUATION = /^[\p{P}\s]*$/u;
const NO_EXTRAS: MecpDecodedExtras = {
  appDesignator: null,
  callsign: null,
  etaMinutes: null,
  language: null,
  pax: null,
  reference: null,
  coordinates: null,
  timestamp: null,
};

function normalizeCodeList(input: { code?: string; codes?: string[] }): string[] {
  const rawCodes = input.codes ?? (input.code ? [input.code] : []);
  return rawCodes
    .map((code) => code.trim().toUpperCase())
    .filter((code) => code.length > 0);
}

export function encodeMecpMessage(input: {
  severity: MecpSeverity;
  code?: string;
  codes?: string[];
  details?: string;
  extras?: MecpEncodeExtras;
  mode?: "rem" | "portable";
}): EncodeResult {
  const codes = normalizeCodeList(input);
  if (!codes.every((code) => isMecpCategoryCode(code.charAt(0)))) {
    return { ok: false, error: "Each code must start with a MECP category letter." };
  }
  const extras = input.extras ?? {};
  const portable = input.mode === "portable";
  return encode({
    severity: input.severity,
    codes,
    pax: extras.pax,
    gps: extras.coordinates && { lat: extras.coordinates.latitude, lon: extras.coordinates.longitude },
    reference: extras.reference,
    duration: extras.etaMinutes,
    language: extras.language,
    timestamp: portable ? extras.timestamp : undefined,
    callsign: portable ? extras.callsign : undefined,
    freetext: input.details?.trim(),
  });
}

function describeCode(code: string): DecodedMecpCode {
  const category = code.charAt(0);
  const eventCode = findMecpEventCode(code);
  return {
    code,
    category: isMecpCategoryCode(category) ? category : null,
    label: eventCode?.label ?? code,
    known: Boolean(eventCode),
  };
}

function unknownCodeWarning(code: string): string {
  return code.startsWith("U")
    ? `"${code}" is a private-use code: only the app that sent it knows its meaning.`
    : `Unknown MECP event code "${code}".`;
}

function withPrefix(raw: string): string {
  const compact = raw.match(COMPACT_BODY_PATTERN);
  return compact && isMecpCategoryCode(compact[1]) ? `${MECP_PREFIX}2/${raw}` : raw;
}

/** Wrong spacing must not hide a Mayday: the same text with its spaces and line breaks put right. */
function repairSpacing(raw: string): string {
  return raw.replace(/[\s\u0085]+/g, " ").trim().replace(/^(MECP\/[0-3]\/) /, "$1");
}

function decodedExtras({ conventions, claims, freetext }: DecodeResult): MecpDecodedExtras {
  const referenceClaim = claims.find((claim) => claim.name === "reference");
  return {
    appDesignator: conventions.appDesignator ?? null,
    callsign: conventions.callsign ?? null,
    etaMinutes: conventions.duration ?? null,
    language: conventions.language ?? null,
    pax: conventions.pax ?? null,
    reference: conventions.reference && referenceClaim
      ? { id: conventions.reference, text: freetext.slice(referenceClaim.start, referenceClaim.end) }
      : null,
    coordinates: conventions.gps ? { latitude: conventions.gps.lat, longitude: conventions.gps.lon } : null,
    timestamp: conventions.timestamp?.replace(":", "") ?? null,
  };
}

/** The free text without the claimed characters, tidied for display. */
function tidyRemainder({ remainder, claims }: DecodeResult): string {
  const tidy = remainder.replace(/\s+/g, " ").trim();
  if (claims.length === 0) return tidy;
  // Punctuation that only separated a claimed value ("#hut, bring water", "(4pax)") says nothing now.
  return ONLY_PUNCTUATION.test(tidy) ? "" : tidy.replace(/^[ ,;:]+|[ ,;:]+$/g, "");
}

function outOfRangeCoordinateWarnings(remainder: string): string[] {
  return [...remainder.matchAll(COORDINATE_TEXT)]
    .filter(([text]) => {
      const [latitude, longitude] = text.split(",").map(Number);
      return Math.abs(latitude) > 90 || Math.abs(longitude) > 180;
    })
    .map(([text]) => `Coordinates outside valid range: "${text}".`);
}

export function decodeMecpMessage(input: string): DecodedMecpMessage {
  const raw = input.replace(/(?:\r\n|\n|\r)$/, "");
  const validResult = decode(withPrefix(raw));
  const result = validResult ?? decode(withPrefix(repairSpacing(raw)));
  const codes = result?.codes ?? [];
  const codeDetails = codes.map(describeCode);
  const remainder = result ? tidyRemainder(result) : "";
  return {
    valid: Boolean(validResult),
    readable: Boolean(result),
    severity: result?.severity ?? null,
    codes,
    category: codeDetails.find((detail) => detail.category !== null)?.category ?? null,
    details: result?.freetext ?? "",
    raw,
    byteLength: new TextEncoder().encode(raw).length,
    codeDetails,
    extras: result ? decodedExtras(result) : { ...NO_EXTRAS },
    remainder,
    warnings: [
      ...(result && !validResult ? ["Not valid MECP: it has extra spaces or a line break."] : []),
      ...codeDetails.filter((detail) => !detail.known).map((detail) => unknownCodeWarning(detail.code)),
      ...outOfRangeCoordinateWarnings(remainder),
    ],
  };
}

export function parseMecpMessage(input: string): ParsedMecpMessage {
  return decodeMecpMessage(input);
}
