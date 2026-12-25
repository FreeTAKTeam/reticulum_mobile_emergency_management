import type {
  DecodedMecpCode,
  DecodedMecpMessage,
  MecpEncodeExtras,
  MecpSeverity,
  ParsedMecpMessage,
} from "./mecpTypes";
import { findMecpEventCode, isMecpCategoryCode } from "./mecpCodes";
import { decodeMecpFreetext, normalizeMecpReference } from "./mecpFreetext";

export * from "./mecpCodes";
export type * from "./mecpTypes";

const MECP_PREFIX = "MECP/";
/** MECP v1.5.0 §6.1 message pattern: severity, codes, optional free text. */
const MESSAGE_PATTERN =
  /^MECP\/([0-3])\/([A-Z][0-9]{2}(?: [A-Z][0-9]{2})*)(?: ([^ \t\n\f\r\u0085\u2028\u2029](?:[^\n\f\r\u0085\u2028\u2029]*[^ \t\n\f\r\u0085\u2028\u2029])?))?$/;
/** Body that REM stored without its "MECP/2/" prefix. */
const COMPACT_BODY_PATTERN = /^([A-Z])[0-9]{2}(?: |$)/;
const CODE_PATTERN = /^[A-Z][0-9]{2}$/;
const VALID_SEVERITIES = new Set<number>([0, 1, 2, 3]);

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

export function decodeMecpMessage(input: string): DecodedMecpMessage {
  const raw = input.replace(/(?:\r\n|\n|\r)$/, "");
  const validMatch = withPrefix(raw).match(MESSAGE_PATTERN);
  const match = validMatch ?? withPrefix(repairSpacing(raw)).match(MESSAGE_PATTERN);
  const codes = match ? match[2].split(" ") : [];
  const details = match?.[3] ?? "";
  const codeDetails = codes.map(describeCode);
  const freetext = decodeMecpFreetext(details, codes);
  return {
    valid: Boolean(validMatch),
    readable: Boolean(match),
    severity: match ? Number(match[1]) as MecpSeverity : null,
    codes,
    category: codeDetails.find((detail) => detail.category !== null)?.category ?? null,
    details,
    raw,
    byteLength: new TextEncoder().encode(raw).length,
    codeDetails,
    extras: freetext.extras,
    remainder: freetext.remainder,
    warnings: [
      ...(match && !validMatch ? ["Not valid MECP: it has extra spaces or a line break."] : []),
      ...codeDetails.filter((detail) => !detail.known).map((detail) => unknownCodeWarning(detail.code)),
      ...freetext.warnings,
    ],
  };
}

export function parseMecpMessage(input: string): ParsedMecpMessage {
  return decodeMecpMessage(input);
}
