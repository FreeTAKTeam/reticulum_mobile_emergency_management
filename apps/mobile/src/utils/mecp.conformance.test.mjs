import assert from "node:assert/strict";
import { test } from "node:test";
import { mecpModuleUrl } from "./mecpTestModule.mjs";

// MECP conformance suite from mecp-org/MECP, pinned to a release tag.
const SUITE_URL = "https://raw.githubusercontent.com/mecp-org/MECP/v1.5.0";
/** Codes that REM sends and reads but MECP does not define (docs/adr/0006 there, #417 here). */
const REM_CODES = ["B04"];

const { decodeMecpMessage, MECP_EVENT_CODES } = await import(mecpModuleUrl);

async function getJson(path) {
  const response = await fetch(`${SUITE_URL}/${path}`);
  assert.ok(response.ok, `GET ${path} failed: ${response.status}`);
  return response.json();
}

const [manifest, cases, codebook] = await Promise.all([
  getJson("freetext/manifest.json"),
  getJson("freetext/tests.json"),
  getJson("languages/en.json"),
]);
assert.equal(manifest.schemaVersion, 2, "this runner reads schemaVersion 2 cases only");

/** The whole decode in the suite's shape: absent keys are conventions that do not decode. */
function decodeCase(input) {
  const { valid, extras } = decodeMecpMessage(input);
  if (!valid) return null;
  return withoutNulls({
    appDesignator: extras.appDesignator,
    gps: extras.coordinates && { lat: extras.coordinates.latitude, lon: extras.coordinates.longitude },
    timestamp: extras.timestamp && `${extras.timestamp.slice(0, 2)}:${extras.timestamp.slice(2)}`,
    language: extras.language,
    callsign: extras.callsign,
    reference: extras.reference?.id,
    pax: extras.pax,
    duration: extras.etaMinutes,
  });
}

function withoutNulls(value) {
  return value && Object.fromEntries(Object.entries(value).filter(([, entry]) => entry != null));
}

for (const { title, input, expect } of cases) {
  test(`MECP case: ${title}: ${JSON.stringify(input)}`, () => {
    assert.deepEqual(decodeCase(input), withoutNulls(expect));
  });
}

test("REM's code table has every MECP code and only its own additions", () => {
  const remCodes = Object.values(MECP_EVENT_CODES).flat().map(({ code }) => code);
  assert.deepEqual(remCodes.sort(), [...Object.keys(codebook.codes), ...REM_CODES].sort());
});
