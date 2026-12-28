import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";
import { mecpModuleUrl } from "./mecpTestModule.mjs";

async function transpiledUrl(relativeUrl, replacements = new Map()) {
  const source = (await readFile(new URL(relativeUrl, import.meta.url), "utf8"))
    .replace(/import \{ operationalStorage \} from [^;]+;/, "const operationalStorage = {};");
  let output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  for (const [specifier, replacement] of replacements) {
    output = output.replaceAll(`"${specifier}"`, `"${replacement}"`);
  }
  return `data:text/javascript;base64,${Buffer.from(output).toString("base64")}`;
}

const r3aktUrl = await transpiledUrl("./r3akt.ts");
const eventUrl = await transpiledUrl("./eventProjection.ts", new Map([
  ["./mecp", mecpModuleUrl],
  ["./r3akt", r3aktUrl],
]));
const {
  encodeEventTypeKeywords,
  getEventUpdatedAt,
  normalizeEvent,
  toTimelineRecord,
} = await import(eventUrl);

test("legacy event shapes normalize into the native projection contract", () => {
  const event = normalizeEvent({
    uid: " event-1 ",
    type: "Medical",
    summary: " Field report ",
    callsign: " Alpha ",
    sourceIdentity: " identity ",
    updatedAt: 1_700_000_000,
    keywords: ["duplicate", "duplicate"],
  });

  assert.equal(event.args.entry_uid, "event-1");
  assert.equal(event.args.mission_uid, "r3akt-default-mission");
  assert.equal(event.args.content, "Field report");
  assert.equal(event.args.callsign, "Alpha");
  assert.equal(event.source.rns_identity, "identity");
  assert.deepEqual(event.args.keywords, ["duplicate", "r3akt:event-type:Medical"]);
  assert.equal(getEventUpdatedAt(event), 1_700_000_000_000);
});

test("timeline projection retains plain event summaries and type tags", () => {
  const event = normalizeEvent({
    uid: "event-2",
    type: "Logistics",
    summary: "Supply cache established",
    callsign: "Bravo",
    updatedAt: 1_700_000_000_000,
  });

  assert.deepEqual(toTimelineRecord(event), {
    uid: "event-2",
    type: "Logistics",
    summary: "Supply cache established",
    callsign: "Bravo",
    updatedAt: 1_700_000_000_000,
    mecp: undefined,
  });
});

test("timeline projection parses received compact MECP bodies with details", () => {
  const event = normalizeEvent({
    uid: "event-h01-bolle",
    type: "Incident",
    summary: "H01 Bolle",
    callsign: "Poco",
    updatedAt: 1_784_564_964_000,
  });
  const timeline = toTimelineRecord(event);

  assert.equal(timeline.type, "Have / Offer Resources");
  assert.equal(timeline.mecp?.severity, "Safety");
  assert.deepEqual(timeline.mecp?.codeLabels, ["have water available"]);
  assert.equal(timeline.mecp?.details, "Bolle");
});

test("timeline projection removes an underscore language hint from details", () => {
  const event = normalizeEvent({ uid: "e1", content: "MECP/3/L04 hi @zh_CN", updatedAt: 1 });
  const timeline = toTimelineRecord(event);

  assert.equal(timeline.mecp?.details, "hi");
  assert.ok(timeline.mecp?.extras.includes("@zh-cn"));
});

test("timeline projection shows decoded values as labels and the rest as details", () => {
  const timelineOf = (content) => toTimelineRecord(normalizeEvent({ uid: "e1", content, updatedAt: 1 })).mecp;

  const report = timelineOf("MECP/1/S01 4 pax #Hut_2, 40.500000,-75.000000 bring blankets");
  assert.deepEqual(report.extras, ["4 pax", "40.50000, -75.00000", "#Hut_2"]);
  assert.equal(report.details, "bring blankets");

  assert.deepEqual(timelineOf("MECP/2/R03 45").extras, ["ETA 45 min"]);
  assert.deepEqual(timelineOf("MECP/2/R03 1h30min").extras, ["ETA 1 h 30 min"]);
  assert.deepEqual(timelineOf("MECP/2/R03 48h").extras, ["ETA 2 d"]);
  assert.deepEqual(timelineOf("MECP/2/U04 rem #site-a").extras, ["App: rem", "#site-a"]);
});

test("timeline projection keeps severity, category and position when the spacing is wrong", () => {
  for (const [content, warnings] of [
    // MECP 1.6.0 (ADR 0008): trailing whitespace and runs of spaces are valid.
    ["MECP/0/M01 40.5,-75.5 trapped ", 0],
    ["MECP/0/M01  40.5,-75.5 trapped", 0],
    ["MECP/0/M01 40.5,-75.5\ntrapped", 1],
  ]) {
    // Not normalized, so the decoder sees the text exactly as sent.
    const record = { ...normalizeEvent({ uid: "e1", updatedAt: 1 }) };
    record.args = { ...record.args, content };
    const timeline = toTimelineRecord(record);
    assert.equal(timeline.type, "Medical", content);
    assert.equal(timeline.mecp.severity, "Mayday", content);
    assert.equal(timeline.mecp.severityStatus, "red", content);
    assert.equal(timeline.mecp.categoryCode, "M", content);
    assert.equal(timeline.mecp.details, "trapped", content);
    assert.deepEqual(timeline.position, { lat: 40.5, lon: -75.5 }, content);
    assert.equal(timeline.mecp.warnings.filter((warning) => /^Not valid MECP/.test(warning)).length, warnings, content);
  }
});

test("event type keywords replace stale tags and remove duplicates", () => {
  assert.deepEqual(
    encodeEventTypeKeywords("Medical", ["ops", "ops", "r3akt:event-type:Old"]),
    ["ops", "r3akt:event-type:Medical"],
  );
});

test("event position prefers the hub position over MECP coordinates", () => {
  const base = { uid: "e1", content: "MECP/1/S02 40.000000,-75.000000", updatedAt: 1 };
  const withBoth = normalizeEvent({ ...base, args: { latitude: 44, longitude: -63 } });
  assert.deepEqual(toTimelineRecord(withBoth).position, { lat: 44, lon: -63 });

  const mecpOnly = normalizeEvent(base);
  assert.deepEqual(toTimelineRecord(mecpOnly).position, { lat: 40, lon: -75 });

  const halfPosition = normalizeEvent({ ...base, args: { latitude: 44 } });
  assert.deepEqual(toTimelineRecord(halfPosition).position, { lat: 40, lon: -75 });

  const none = normalizeEvent({ uid: "e2", content: "Field report", updatedAt: 1 });
  assert.equal(toTimelineRecord(none).position, undefined);
});
