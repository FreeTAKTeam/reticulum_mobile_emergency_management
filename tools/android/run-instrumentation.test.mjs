import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./run-instrumentation.sh", import.meta.url));

// Runs the script against a stand-in adb that prints `output` and exits with `adbExit`.
function run(output, { adbExit = 0, args = ["-e", "class", "Example", "pkg/runner"] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "instrumentation-"));
  try {
    writeFileSync(join(dir, "output.txt"), output);
    const adb = join(dir, "adb");
    writeFileSync(adb, `#!/bin/sh\necho "adb $*" >&2\ncat "${dir}/output.txt"\nexit ${adbExit}\n`);
    chmodSync(adb, 0o755);
    return spawnSync("bash", [script, ...args], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const started = "INSTRUMENTATION_STATUS: test=example\nINSTRUMENTATION_STATUS_CODE: 1\n";
const passed = "INSTRUMENTATION_STATUS: test=example\nINSTRUMENTATION_STATUS_CODE: 0\n";

test("passes when every test passed", () => {
  const result = run(`${started}${passed}\nTime: 0.2\n\nOK (1 test)\n\n\nINSTRUMENTATION_CODE: -1\n`);
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /adb shell am instrument -w -r -e class Example pkg\/runner/);
});

test("accepts the CRLF line endings adb can print", () => {
  const result = run(`${started}${passed}\nOK (3 tests)\n\nINSTRUMENTATION_CODE: -1\n`.replaceAll("\n", "\r\n"));
  assert.equal(result.status, 0, result.stdout);
});

// Same shape as REM's Plugins runs up to 27 December 2026, which stayed green.
test("fails when a test failed although adb exited 0", () => {
  const result = run(
    `${started}INSTRUMENTATION_STATUS: stack=java.lang.AssertionError: expected:<1> but was:<3>\n` +
      `INSTRUMENTATION_STATUS_CODE: -2\n${started}${passed}\n` +
      "FAILURES!!!\nTests run: 2,  Failures: 1\n\n\nINSTRUMENTATION_CODE: -1\n",
  );
  assert.equal(result.status, 1);
  assert.match(result.stdout, /::error::.*Tests run: 2,  Failures: 1/);
});

test("fails when a test errored", () => {
  assert.equal(run(`${started}INSTRUMENTATION_STATUS_CODE: -1\n\nINSTRUMENTATION_CODE: -1\n`).status, 1);
});

test("fails when the app process crashed", () => {
  const result = run(`${started}INSTRUMENTATION_RESULT: shortMsg=Process crashed.\nINSTRUMENTATION_CODE: 0\n`);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /without a passing summary/);
});

test("fails when the test package is missing", () => {
  const result = run("INSTRUMENTATION_STATUS: Error=Unable to find instrumentation info\nINSTRUMENTATION_STATUS_CODE: -1\n");
  assert.equal(result.status, 1);
});

test("fails when no test ran", () => {
  assert.equal(run("\nOK (0 tests)\n\n\nINSTRUMENTATION_CODE: -1\n").status, 1);
});

test("fails when adb fails", () => {
  assert.equal(run("OK (1 test)\n", { adbExit: 1 }).status, 1);
});

test("refuses to run without arguments", () => {
  assert.equal(run("OK (1 test)\n", { args: [] }).status, 2);
});
