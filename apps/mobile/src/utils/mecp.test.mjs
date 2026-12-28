import assert from "node:assert/strict";
import { test } from "node:test";
import { mecpModuleUrl } from "./mecpTestModule.mjs";

const { decodeMecpMessage, encodeMecpMessage, mecpEventLabel } = await import(mecpModuleUrl);

test("MECP encoding round-trips every portable boundary field", () => {
  const { text: encoded } = encodeMecpMessage({
    severity: 1,
    codes: ["R03"],
    mode: "portable",
    extras: {
      pax: 9999,
      coordinates: { latitude: 90, longitude: -180 },
      reference: "CASE_1",
      etaMinutes: 9999,
      language: "zh_CN",
      timestamp: "2359",
      callsign: "medic/1",
    },
  });
  assert.equal(encoded, "MECP/1/R03 90.0,-180.0 @2359 @zh-cn ~MEDIC/1 #case-1 9999pax 166h39min");
  const decoded = decodeMecpMessage(encoded);

  assert.equal(decoded.valid, true);
  assert.equal(decoded.remainder, "");
  assert.deepEqual(decoded.extras, {
    appDesignator: null,
    callsign: "MEDIC/1",
    etaMinutes: 9999,
    language: "zh-cn",
    pax: 9999,
    reference: { id: "case-1", text: "#case-1" },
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
    { severity: 2, codes: ["P01"], extras: { pax: 0 } },
    { severity: 2, codes: ["R03"], extras: { etaMinutes: 0 } },
    { severity: 2, codes: ["P01"], extras: { language: "english" } },
    { severity: 2, codes: ["P01"], extras: { reference: "bad reference" } },
    { severity: 2, codes: ["P01"], mode: "portable", extras: { timestamp: "2400" } },
    { severity: 2, codes: ["P01"], mode: "portable", extras: { callsign: "bad callsign" } },
    { severity: 2, codes: ["P01"], mode: "portable", extras: { callsign: "MEDIC-1" } },
  ];

  for (const input of invalidInputs) {
    assert.equal(encodeMecpMessage(input).ok, false, JSON.stringify(input));
  }
});

test("MECP encoding refuses a message over 200 bytes", () => {
  const details = "x".repeat(189);
  assert.equal(encodeMecpMessage({ severity: 2, codes: ["P01"], details }).bytes, 200);
  assert.equal(encodeMecpMessage({ severity: 2, codes: ["P01"], details: `${details}x` }).ok, false);
});

test("MECP encoding refuses a tab in the details", () => {
  assert.equal(encodeMecpMessage({ severity: 2, codes: ["P01"], details: "a\tb" }).ok, false);
});

test("MECP decoding reports out-of-range coordinates without accepting them", () => {
  const decoded = decodeMecpMessage("MECP/2/P01 91.0,0.0");

  assert.equal(decoded.valid, true);
  assert.equal(decoded.extras.coordinates, null);
  assert.deepEqual(decoded.warnings, ['Coordinates outside valid range: "91.0,0.0".']);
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

test("MECP code labels follow MECP 1.5.0", () => {
  assert.equal(mecpEventLabel("D05"), "D05 End of test");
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

test("MECP decoding reads the comma, space and clock forms people type", () => {
  const { extras, remainder } = decodeMecpMessage(
    "MECP/2/T05 Rockfall near #Base_Camp, 3 PAX turned back @6:30.",
  );
  assert.deepEqual(extras.reference, { id: "base-camp", text: "#Base_Camp" });
  assert.equal(extras.pax, 3);
  assert.equal(extras.timestamp, "0630");
  assert.equal(remainder, "Rockfall near , turned back .");
});

test("MECP decoding leaves later matches of a convention in the remainder", () => {
  const decoded = decodeMecpMessage("MECP/2/C08 #hut #lake 2pax 5pax");
  assert.equal(decoded.extras.reference.text, "#hut");
  assert.equal(decoded.remainder, "#lake 5pax");
  assert.equal(decoded.details, "#hut #lake 2pax 5pax");
});

test("MECP decoding drops a remainder that is only punctuation around a value", () => {
  assert.equal(decodeMecpMessage("MECP/2/C08 (#hut),").remainder, "");
  assert.equal(decodeMecpMessage("MECP/2/P06 ???").remainder, "???");
});

test("MECP decoding explains private-use codes and names their app", () => {
  const decoded = decodeMecpMessage("MECP/1/M01 U04 rem needs help");
  assert.equal(decoded.extras.appDesignator, "rem");
  assert.equal(decoded.remainder, "needs help");
  assert.deepEqual(decoded.warnings, ['"U04" is a private-use code: only the app that sent it knows its meaning.']);
});

test("MECP decoding still reads REM's household status and SOS bodies", () => {
  const household = decodeMecpMessage("MECP/2/B04 #HH_0123456789abcdef REMCS1:eyJhIjowfQ");
  assert.equal(household.category, "B");
  assert.deepEqual(household.warnings, []);
  assert.equal(household.extras.reference.text, "#HH_0123456789abcdef");
  assert.equal(household.remainder, "REMCS1:eyJhIjowfQ");

  const sos = decodeMecpMessage("MECP/0/B01 #SOS_e6fcf8f0_1792422590074");
  assert.equal(sos.severity, 0);
  assert.equal(sos.extras.reference.text, "#SOS_e6fcf8f0_1792422590074");
});

test("MECP decoding keeps the severity of a message with wrong spacing and warns about it", () => {
  const warning = "Not valid MECP: it has extra spaces or a line break.";
  for (const [input, details] of [
    ["MECP/0/M01 trapped\nhelp", "trapped help"],
    ["MECP/0/ M01\ttrapped", "trapped"],
  ]) {
    const decoded = decodeMecpMessage(input);
    assert.equal(decoded.valid, false, input);
    assert.equal(decoded.readable, true, input);
    assert.equal(decoded.severity, 0, input);
    assert.deepEqual(decoded.codes, ["M01"], input);
    assert.equal(decoded.category, "M", input);
    assert.equal(decoded.details, details, input);
    assert.deepEqual(decoded.warnings, [warning], input);
  }
  assert.equal(decodeMecpMessage("MECP/0/M01 trapped").readable, true);
  // MECP 1.6.0 (ADR 0008): trailing whitespace and runs of spaces are valid.
  for (const input of ["MECP/0/M01 trapped ", "MECP/0/M01  trapped"]) {
    assert.equal(decodeMecpMessage(input).valid, true, input);
    assert.deepEqual(decodeMecpMessage(input).warnings, [], input);
  }
  assert.deepEqual(decodeMecpMessage("MECP/0/M01 trapped\n").warnings, []);
  for (const input of ["MECP/4/M01 trapped ", "MECP/0/  trapped", "Bridge  closed"]) {
    assert.equal(decodeMecpMessage(input).readable, false, input);
    assert.equal(decodeMecpMessage(input).severity, null, input);
  }
});
