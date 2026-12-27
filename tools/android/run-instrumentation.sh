#!/usr/bin/env bash
# Runs Android instrumentation tests and exits non-zero unless every test passed.
#
# `adb shell am instrument` exits 0 even when tests fail or the app crashes, so its
# exit code alone can't gate CI. The result has to be read from its output.
#
# Usage: run-instrumentation.sh <arguments for `am instrument -w -r`>
set -euo pipefail

if [[ $# -eq 0 ]]; then
  echo "usage: $0 <am instrument arguments>" >&2
  exit 2
fi

output="$(mktemp)"
trap 'rm -f "$output"' EXIT

fail() {
  echo "::error::Instrumentation tests did not pass: $1"
  exit 1
}

adb shell am instrument -w -r "$@" 2>&1 | tr -d '\r' | tee "$output" \
  || fail "adb exited with an error"

# -1 is an error, -2 a failure. The runner reports both per test, even if it crashes later.
if grep -Eq '^INSTRUMENTATION_STATUS_CODE: -[12]$' "$output"; then
  fail "$(grep -E '^Tests run: ' "$output" || echo "at least one test failed")"
fi

# A crash, a missing test package or an empty selection never prints this summary.
grep -Eq '^OK \([1-9][0-9]* tests?\)$' "$output" \
  || fail "the run ended without a passing summary"
