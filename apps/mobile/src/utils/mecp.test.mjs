import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";

const source = await readFile(new URL("./mecp.ts", import.meta.url), "utf8");
const transpiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.ES2022,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;
const moduleUrl = `data:text/javascript;base64,${Buffer.from(transpiled).toString("base64")}`;
const { decodeMecpMessage, encodeMecpMessage, mecpEventLabel } = await import(moduleUrl);

test("MECP encoding round-trips every portable boundary field", () => {
  const encoded = encodeMecpMessage({
    severity: 1,
    codes: ["R03"],
    mode: "portable",
    extras: {
      pax: 9999,
      coordinates: { latitude: 90, longitude: -180 },
      references: ["CASE_1"],
      etaMinutes: 9999,
      language: "eng",
      timestamp: "2359",
      callsign: "MEDIC-1",
    },
  });
  const decoded = decodeMecpMessage(encoded);

  assert.equal(decoded.valid, true);
  assert.deepEqual(decoded.extras, {
    callsign: "MEDIC-1",
    etaMinutes: 9999,
    language: "eng",
    pax: 9999,
    references: ["#CASE_1"],
    coordinates: { latitude: 90, longitude: -180 },
    timestamp: "2359",
  });
});

test("MECP encoding rejects values that its decoder cannot represent", () => {
  const invalidInputs = [
    { severity: 4, codes: ["P01"] },
    { severity: 2, codes: ["invalid"] },
    { severity: 2, codes: ["P01"], extras: { coordinates: { latitude: Number.NaN, longitude: 0 } } },
    { severity: 2, codes: ["P01"], extras: { coordinates: { latitude: 91, longitude: 0 } } },
    { severity: 2, codes: ["P01"], extras: { pax: 10_000 } },
    { severity: 2, codes: ["R03"], extras: { etaMinutes: 10_000 } },
    { severity: 2, codes: ["P01"], extras: { language: "english" } },
    { severity: 2, codes: ["P01"], extras: { references: ["bad reference"] } },
    { severity: 2, codes: ["P01"], mode: "portable", extras: { timestamp: "2400" } },
    { severity: 2, codes: ["P01"], mode: "portable", extras: { callsign: "bad callsign" } },
  ];

  for (const input of invalidInputs) {
    assert.throws(() => encodeMecpMessage(input), /Invalid MECP/);
  }
});

test("MECP decoding reports out-of-range coordinates without accepting them", () => {
  const decoded = decodeMecpMessage("MECP/2/P01 91,0");

  assert.equal(decoded.valid, true);
  assert.equal(decoded.extras.coordinates, null);
  assert.deepEqual(decoded.warnings, ['Coordinates outside valid range: "91,0".']);
});

test("MECP decoding accepts compact wire bodies with additional text", () => {
  const decoded = decodeMecpMessage("H01 Bolle");

  assert.equal(decoded.valid, true);
  assert.equal(decoded.severity, 2);
  assert.equal(decoded.category, "H");
  assert.deepEqual(decoded.codes, ["H01"]);
  assert.equal(decoded.codeDetails[0]?.label, "Have water available");
  assert.equal(decoded.details, "Bolle");
  assert.equal(decoded.raw, "H01 Bolle");
});

test("MECP code labels follow MECP 1.4.1", () => {
  assert.equal(mecpEventLabel("M16"), "M16 Medical supply drop needed");
  assert.equal(mecpEventLabel("R03"), "R03 ETA [time]");
});

test("MECP decoding keeps the first valid person count", () => {
  assert.equal(decodeMecpMessage("MECP/1/S01 2pax 5pax").extras.pax, 2);
  assert.equal(decodeMecpMessage("MECP/1/S01 0pax 2pax").extras.pax, 2);
});

test("MECP decoding keeps the first position and language hint", () => {
  const decoded = decodeMecpMessage("MECP/3/L06 47.3,8.5 48.65,20.13 @en @de");

  assert.deepEqual(decoded.extras.coordinates, { latitude: 47.3, longitude: 8.5 });
  assert.equal(decoded.extras.language, "en");
});

test("MECP decoding keeps the first valid callsign", () => {
  assert.equal(decodeMecpMessage("MECP/3/L20 ~OK1ABC ~W1AW").extras.callsign, "OK1ABC");
  assert.equal(decodeMecpMessage("MECP/3/L20 ~ABCDEFGHIJKLM ~OK1ABC").extras.callsign, "OK1ABC");
  assert.equal(decodeMecpMessage("MECP/3/L20 ~ABCDEFGHIJKL").extras.callsign, "ABCDEFGHIJKL");
});

test("MECP decoding keeps a code with an unknown category", () => {
  const decoded = decodeMecpMessage("MECP/3/Z99 hello");
  assert.equal(decoded.valid, true);
  assert.deepEqual(decoded.codes, ["Z99"]);
  assert.equal(decoded.category, null);
  assert.equal(decoded.details, "hello");
  assert.deepEqual(decoded.warnings, ['Unknown MECP event code "Z99".']);
  assert.deepEqual(decodeMecpMessage("MECP/1/M01 U04 rem needs help").codes, ["M01", "U04"]);
  assert.equal(decodeMecpMessage("Z99 hello").valid, false);
});

test("MECP decoding takes the category from the first code with a known category", () => {
  assert.equal(decodeMecpMessage("MECP/1/U04 M01 help").category, "M");
  assert.equal(decodeMecpMessage("MECP/2/Z99 U04 T01 road out").category, "T");
  assert.equal(decodeMecpMessage("MECP/1/M01 W02 help").category, "M");
  assert.equal(decodeMecpMessage("MECP/3/U04 Z99 hello").category, null);
});

test("MECP decoding ends the codes at a lowercase token", () => {
  assert.equal(decodeMecpMessage("MECP/1/t05 x").valid, false);
  const decoded = decodeMecpMessage("MECP/2/L01 r03 45min");
  assert.deepEqual(decoded.codes, ["L01"]);
  assert.equal(decoded.details, "r03 45min");
  assert.equal(decoded.extras.etaMinutes, null);
});
