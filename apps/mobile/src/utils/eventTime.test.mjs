import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";

const source = await readFile(new URL("./eventTime.ts", import.meta.url), "utf8");
const transpiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
}).outputText;
const moduleUrl = `data:text/javascript;base64,${Buffer.from(transpiled).toString("base64")}`;
const { eventTimeLabel, messageTimeLabel } = await import(moduleUrl);

const now = new Date(2026, 11, 19, 9, 30).getTime();

test("today's events show the clock time", () => {
  const at = new Date(2026, 11, 19, 0, 5).getTime();
  assert.equal(eventTimeLabel(at, now), new Date(at).toLocaleTimeString());
});

test("older events show calendar days, not elapsed hours", () => {
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  assert.equal(eventTimeLabel(new Date(2026, 11, 18, 23, 59).getTime(), now), rtf.format(-1, "day"));
  assert.equal(eventTimeLabel(new Date(2026, 11, 17, 10, 0).getTime(), now), rtf.format(-2, "day"));
  assert.equal(eventTimeLabel(new Date(2026, 9, 1, 10, 0).getTime(), now), rtf.format(-79, "day"));
});

test("thread messages keep the clock time on older days", () => {
  const today = new Date(2026, 11, 19, 8, 0).getTime();
  assert.equal(messageTimeLabel(today, now), new Date(today).toLocaleTimeString());
  const at = new Date(2026, 11, 18, 14, 5).getTime();
  const time = new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  assert.equal(messageTimeLabel(at, now), `${new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(-1, "day")} ${time}`);
});
