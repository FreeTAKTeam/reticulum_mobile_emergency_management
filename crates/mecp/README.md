# mecp

Rust decoder and encoder for [MECP](https://github.com/mecp-org/MECP), with no REM-specific code.
`SPEC.md` in that repository is the authority.

The files in `spec/` are unmodified copies from the MECP release tag **v1.6.1**:

| File | Used for |
|------|----------|
| `freetext/patterns.json` | The patterns the decoder runs |
| `languages/en.json` | Codes, categories and severities (language packs are CC BY 4.0, mecp-org) |
| `freetext/tests.json`, `freetext/manifest.json` | Conformance tests |

To follow a new MECP release, replace these files with the ones from its tag and run `cargo test`.
Boundary characters and the extra validation rules are prose in SPEC.md §6.1, so they are code here.
There is no list of known failures: every official case must pass.
