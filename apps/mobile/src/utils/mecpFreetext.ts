import type { MecpCoordinates, MecpDecodedExtras, MecpReference } from "./mecpTypes";

// Reads the free text of an MECP message as MECP v1.5.0 §6.1 describes it: each convention is
// searched in a fixed order, its first valid match claims its characters, and a later
// convention cannot read characters that are already claimed.

/** §6.1 rule 4: the characters that may stand next to a convention. */
const BOUNDARY = "[\\t\\n\\f\\r ,.;:!?'\"()\\[\\]{}"
  + "\\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000\\u060C\\u061B\\u061F\\u06D4"
  + "\\u00AB\\u00BB\\u2013\\u2014\\u2018-\\u201D\\u2026\\u3001\\u3002\\u300C-\\u300F\\u3010\\u3011"
  + "\\uFF01\\uFF08\\uFF09\\uFF0C\\uFF0E\\uFF1A\\uFF1B\\uFF1F]";
const ONLY_BOUNDARIES = new RegExp(`^${BOUNDARY}*$`);

const APP_DESIGNATOR = tokenPattern("^[a-z][a-z0-9-]{0,31}");
const COORDINATES = tokenPattern("([+-]?[0-9]+\\.[0-9]+), ?([+-]?[0-9]+\\.[0-9]+)");
const TIMESTAMP = tokenPattern("@([01]?[0-9]|2[0-3]):?([0-5][0-9])");
const LANGUAGE = tokenPattern("@([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})*)");
const CALLSIGN = tokenPattern("~([A-Za-z0-9]+(?:/[A-Za-z0-9]+)*)");
const REFERENCE = tokenPattern("#([A-Za-z0-9_-]+)");
const PERSON_COUNT = tokenPattern("(0*[1-9][0-9]*) ?[Pp][Aa][Xx]");

const ETA_PREFIX = "(?:[Ee][Tt][Aa] ?)?";
/** Durations with a unit, in the order that breaks a tie at the same position. */
const UNIT_DURATIONS = [
  { pattern: tokenPattern(`${ETA_PREFIX}([0-9]+) ?[Hh] ?([0-9]+) ?[Mm][Ii][Nn]`), minutes: 60 },
  { pattern: tokenPattern(`${ETA_PREFIX}([0-9]+) ?[Hh]`), minutes: 60 },
  { pattern: tokenPattern(`${ETA_PREFIX}([0-9]+) ?[Mm][Ii][Nn]`), minutes: 1 },
  { pattern: tokenPattern(`${ETA_PREFIX}([0-9]+) ?[Dd]`), minutes: 1440 },
];
const BARE_DURATION = tokenPattern(`^${ETA_PREFIX}([0-9]+)([.,][0-9]+)?`);

const MAX_CALLSIGN_LENGTH = 12;

interface Span {
  start: number;
  end: number;
}

interface Token extends Span {
  text: string;
  /** Capture groups of the convention's own pattern. */
  groups: Array<string | undefined>;
}

interface Match<Value> {
  span: Span;
  value: Value;
}

export interface DecodedMecpFreetext {
  extras: MecpDecodedExtras;
  /** The free text without the claimed characters, tidied for display. */
  remainder: string;
  warnings: string[];
}

function tokenPattern(source: string): RegExp {
  return new RegExp(`(^|${BOUNDARY})(${source})(?:${BOUNDARY}|$)`, "g");
}

/** First token that is unclaimed and that `read` accepts; `read` returns null to reject one. */
function findFirst<Value>(
  freetext: string,
  claimed: readonly Span[],
  pattern: RegExp,
  read: (token: Token) => Value | null,
): Match<Value> | null {
  pattern.lastIndex = 0;
  for (let match = pattern.exec(freetext); match; match = pattern.exec(freetext)) {
    const [, boundary, text, ...groups] = match;
    const start = match.index + boundary.length;
    const end = start + text.length;
    // The boundary after this token may also be the one before the next.
    pattern.lastIndex = end;
    if (claimed.some((span) => start < span.end && span.start < end)) continue;
    const value = read({ start, end, text, groups });
    if (value !== null) return { span: { start, end }, value };
  }
  return null;
}

/** §6.1 rule 6: a number is not a count when it is a decimal fraction or the minutes of a clock. */
function isPartOfLargerNumber(freetext: string, start: number, digits: string): boolean {
  const before = freetext.slice(0, start);
  return /[0-9][.,]$/.test(before)
    || (/^[0-5][0-9]$/.test(digits) && /(?:^|[^0-9])(?:[01]?[0-9]|2[0-3]):$/.test(before));
}

function readCoordinates({ groups: [latitudeText, longitudeText] }: Token): MecpCoordinates | null {
  const latitude = Number(latitudeText);
  const longitude = Number(longitudeText);
  return Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 ? { latitude, longitude } : null;
}

/** Tags that differ only in case or in `_` and `-` runs are the same tag. */
export function normalizeMecpReference(tag: string): string | null {
  const id = tag.toLowerCase().replace(/[_-]+/g, "-");
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) ? id : null;
}

function readReference({ text, groups: [tag = ""] }: Token): MecpReference | null {
  const id = normalizeMecpReference(tag);
  return id ? { id, text } : null;
}

function readCallsign({ groups: [callsign = ""] }: Token): string | null {
  return callsign.length <= MAX_CALLSIGN_LENGTH ? callsign.toUpperCase() : null;
}

function findDuration(freetext: string, claimed: readonly Span[]): Match<number> | null {
  const numberStart = (token: Token): number => token.start + token.text.search(/[0-9]/);
  const [first] = UNIT_DURATIONS
    .map(({ pattern, minutes }) => findFirst(freetext, claimed, pattern, (token) => {
      const [amount = "", extraMinutes = "0"] = token.groups;
      const total = Number(amount) * minutes + Number(extraMinutes);
      return total > 0 && !isPartOfLargerNumber(freetext, numberStart(token), amount) ? total : null;
    }))
    .filter((match) => match !== null)
    .sort((left, right) => left.span.start - right.span.start);
  return first ?? findFirst(freetext, claimed, BARE_DURATION, (token) => {
    const [amount = "", fraction] = token.groups;
    const after = freetext.slice(token.end);
    const isDecimalOrClock = fraction !== undefined || /^(?:[.,][0-9]|:[0-5][0-9])/.test(after);
    return Number(amount) > 0 && !isDecimalOrClock ? Number(amount) : null;
  });
}

function removeClaimed(freetext: string, claimed: readonly Span[]): string {
  let remainder = "";
  let position = 0;
  for (const span of [...claimed].sort((left, right) => left.start - right.start)) {
    remainder += freetext.slice(position, span.start);
    position = span.end;
  }
  remainder = (remainder + freetext.slice(position)).replace(/\s+/g, " ").trim();
  if (claimed.length === 0) return remainder;
  // Punctuation that only separated a claimed value ("#hut, bring water", "(4pax)") says nothing now.
  return ONLY_BOUNDARIES.test(remainder) ? "" : remainder.replace(/^[ ,;:]+|[ ,;:]+$/g, "");
}

export function decodeMecpFreetext(freetext: string, codes: readonly string[]): DecodedMecpFreetext {
  const claimed: Span[] = [];
  const warnings: string[] = [];
  const claim = <Value>(match: Match<Value> | null): Value | null => {
    if (!match) return null;
    claimed.push(match.span);
    return match.value;
  };
  const take = <Value>(pattern: RegExp, read: (token: Token) => Value | null): Value | null =>
    claim(findFirst(freetext, claimed, pattern, read));

  // The order of these calls is the §6.1 rule 5 decode order.
  const appDesignator = codes.some((code) => code.startsWith("U"))
    ? take(APP_DESIGNATOR, ({ text }) => text)
    : null;
  const coordinates = take(COORDINATES, (token) => {
    const position = readCoordinates(token);
    if (!position) warnings.push(`Coordinates outside valid range: "${token.text}".`);
    return position;
  });
  const timestamp = take(TIMESTAMP, ({ groups: [hour = "", minute = ""] }) => `${hour.padStart(2, "0")}${minute}`);
  const language = take(LANGUAGE, ({ groups: [tag = ""] }) => tag.toLowerCase().replaceAll("_", "-"));
  const callsign = take(CALLSIGN, readCallsign);
  const reference = take(REFERENCE, readReference);
  const pax = take(PERSON_COUNT, ({ start, groups: [count = ""] }) =>
    isPartOfLargerNumber(freetext, start, count) ? null : Number(count));
  const etaMinutes = codes.includes("R03") ? claim(findDuration(freetext, claimed)) : null;

  return {
    extras: { appDesignator, coordinates, timestamp, language, callsign, reference, pax, etaMinutes },
    remainder: removeClaimed(freetext, claimed),
    warnings,
  };
}
