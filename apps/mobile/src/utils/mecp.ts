import { decode, type DecodeResult } from "@mecp/mecp";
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
const CODE_PATTERN = /^[A-Z][0-9]{2}$/;
const VALID_SEVERITIES = new Set<number>([0, 1, 2, 3]);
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

/** Tags that differ only in case or in `_` and `-` runs are the same tag. */
function normalizeMecpReference(tag: string): string | null {
  const id = tag.toLowerCase().replace(/[_-]+/g, "-");
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) ? id : null;
}

function normalizeCodeList(input: { code?: string; codes?: string[] }): string[] {
  const rawCodes = input.codes ?? (input.code ? [input.code] : []);
  return rawCodes
    .map((code) => code.trim().toUpperCase())
    .filter((code) => code.length > 0);
}

/** At most six decimals and at least one, which MECP needs to read a position. */
function formatCoordinate(value: number): string {
  return Number(value.toFixed(6)).toFixed(6).replace(/(\.[0-9]+?)0+$/, "$1");
}

function assertMecp(condition: boolean, field: string): asserts condition {
  if (!condition) throw new TypeError(`Invalid MECP ${field}.`);
}

function encodeExtras(extras: MecpEncodeExtras, portable: boolean): string[] {
  const tokens: string[] = [];
  if (extras.pax !== undefined) {
    assertMecp(Number.isSafeInteger(extras.pax) && extras.pax >= 1, "pax count");
    tokens.push(`${extras.pax}pax`);
  }
  if (extras.coordinates) {
    const { latitude, longitude } = extras.coordinates;
    assertMecp(Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180, "coordinates");
    tokens.push(`${formatCoordinate(latitude)},${formatCoordinate(longitude)}`);
  }
  if (extras.reference) {
    const id = normalizeMecpReference(extras.reference.trim().replace(/^#/, ""));
    assertMecp(id !== null, "reference");
    tokens.push(`#${id}`);
  }
  if (extras.etaMinutes !== undefined) {
    assertMecp(Number.isSafeInteger(extras.etaMinutes) && extras.etaMinutes >= 1, "ETA");
    tokens.push(`${extras.etaMinutes}min`);
  }
  if (extras.language) {
    const language = extras.language.trim().replace(/^@/, "").toLowerCase().replaceAll("_", "-");
    assertMecp(/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(language), "language");
    tokens.push(`@${language}`);
  }
  if (portable && extras.timestamp) {
    const timestamp = extras.timestamp.trim().replace(/^@/, "");
    assertMecp(/^(?:[01][0-9]|2[0-3])[0-5][0-9]$/.test(timestamp), "timestamp");
    tokens.push(`@${timestamp}`);
  }
  if (portable && extras.callsign) {
    const callsign = extras.callsign.trim().replace(/^~/, "").toUpperCase();
    assertMecp(callsign.length <= 12 && /^[A-Z0-9]+(?:\/[A-Z0-9]+)*$/.test(callsign), "callsign");
    tokens.push(`~${callsign}`);
  }
  return tokens;
}

export function encodeMecpMessage(input: {
  severity: MecpSeverity;
  code?: string;
  codes?: string[];
  details?: string;
  extras?: MecpEncodeExtras;
  mode?: "rem" | "portable";
}): string {
  const codes = normalizeCodeList(input);
  assertMecp(VALID_SEVERITIES.has(input.severity), "severity");
  assertMecp(
    codes.length > 0
      && codes.every((code) => CODE_PATTERN.test(code) && isMecpCategoryCode(code.charAt(0))),
    "event code",
  );
  const tokens = [...codes, ...encodeExtras(input.extras ?? {}, input.mode === "portable")];
  const details = input.details?.trim();
  if (details) {
    tokens.push(details);
  }
  return `${MECP_PREFIX}${input.severity}/${tokens.join(" ")}`;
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
