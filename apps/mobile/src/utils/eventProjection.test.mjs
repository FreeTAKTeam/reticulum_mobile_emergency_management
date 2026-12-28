import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";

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
  ["./mecpCodes", await transpiledUrl("./mecpCodes.ts")],
  ["./r3akt", r3aktUrl],
]));
const {
  encodeEventTypeKeywords,
  getEventUpdatedAt,
  normalizeEvent,
  toTimelineRecord,
} = await import(eventUrl);

/** What Rust decodes from each text; a Rust test checks this file. */
const decodedByRust = JSON.parse(await readFile(
  new URL("../../../../packages/node-client/src/fixtures/mecp-events.json", import.meta.url), "utf8",
));

function mecpEvent(content, extra = {}) {
  assert.ok(decodedByRust[content], `add ${content} to mecp-events.json`);
  return normalizeEvent({ uid: "e1", content, updatedAt: 1, mecp: decodedByRust[content], ...extra });
}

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

test("timeline projection shows the MECP message that the runtime decoded", () => {
  const timeline = toTimelineRecord(mecpEvent("H01 Bolle", { type: "Incident" }));

  assert.equal(timeline.type, "Have / Offer Resources");
  assert.deepEqual(timeline.mecp, {
    severity: "Safety",
    severityStatus: "green",
    category: "Have / Offer Resources",
    categoryCode: "H",
    codes: ["H01"],
    codeLabels: ["have water available"],
    details: "Bolle",
    extras: [],
    warnings: [],
  });
});

test("timeline projection shows decoded values as labels and the rest as details", () => {
  const timelineOf = (content) => toTimelineRecord(mecpEvent(content)).mecp;

  const report = timelineOf("MECP/1/S01 4 pax #Hut_2, 40.500000,-75.000000 bring blankets");
  assert.deepEqual(report.extras, ["4 pax", "40.50000, -75.00000", "#hut-2"]);
  assert.equal(report.details, "bring blankets");

  assert.deepEqual(timelineOf("MECP/3/L04 hi @zh_CN").extras, ["@zh-cn"]);
  assert.deepEqual(timelineOf("MECP/1/T19 S07 water rising, 12 PAX leaving @6:30.").extras, ["12 pax", "@0630"]);
  assert.deepEqual(timelineOf("MECP/2/R03 45").extras, ["ETA 45 min"]);
  assert.deepEqual(timelineOf("MECP/2/R03 1h30min").extras, ["ETA 1 h 30 min"]);
  assert.deepEqual(timelineOf("MECP/2/R03 48h ~ok1abc").extras, ["ETA 2 d", "~OK1ABC"]);
  assert.deepEqual(timelineOf("MECP/2/U04 rem #site-a").extras, ["App: rem", "#site-a"]);
});

test("timeline projection names a code it does not know by the code itself", () => {
  const timeline = toTimelineRecord(mecpEvent("MECP/3/Z99 hello"));
  assert.equal(timeline.type, "MECP");
  assert.deepEqual(timeline.mecp.codeLabels, ["Z99"]);
  assert.deepEqual(timeline.mecp.warnings, ['Unknown MECP event code "Z99".']);
});

test("event type keywords replace stale tags and remove duplicates", () => {
  assert.deepEqual(
    encodeEventTypeKeywords("Medical", ["ops", "ops", "r3akt:event-type:Old"]),
    ["ops", "r3akt:event-type:Medical"],
  );
});

test("event position prefers the hub position over MECP coordinates", () => {
  const content = "MECP/1/S02 40.000000,-75.000000";
  const positionOf = (args) => toTimelineRecord(mecpEvent(content, { args })).position;
  assert.deepEqual(positionOf({ latitude: 44, longitude: -63 }), { lat: 44, lon: -63 });
  assert.deepEqual(positionOf({}), { lat: 40, lon: -75 });
  assert.deepEqual(positionOf({ latitude: 44 }), { lat: 40, lon: -75 });

  const none = normalizeEvent({ uid: "e2", content: "Field report", updatedAt: 1 });
  assert.equal(toTimelineRecord(none).position, undefined);
});
