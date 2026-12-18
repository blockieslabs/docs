# Review 0004 — Ratification readiness and sign-off

**Date:** 2026-12-18
**Scope:** the eight 0.x specifications (BCM, BPS, BCS, BTS, BVS, BFX, BPR, BENC), the 0.x
schema and conformance fixtures, the A1–A5 implementation repositories, and the field guide.
**Method:** ran the executable conformance suite and every stack test suite, resolved earlier
review findings through decisions 0014–0015, and audited the living field guide for statements
that still described ratified surfaces as open.
**Sign-off:** operator instruction to proceed with formal ratification on 2026-12-18, recorded in
decision 0016 (D-072).

## Verdict

**The 0.x protocol is ready to ratify.** The eight specification drafts are internally consistent,
their requirement identifiers resolve across living documents, the schema and fixtures validate,
and the behaviour is exercised by a TypeScript + Effect reference oracle and an independent Rust
implementation. No blocking review finding remains open.

Ratification freezes the written 0.x normative surface and its conformance vectors. It does not
claim that every possible extension is designed: future normative changes still require an
appended decision, a version bump, and matching vectors.

## Evidence

| Surface | Normative requirements | Executable coverage |
|---|---|---|
| BCM core model | C-1..C-60 (63 definitions) | `schema/fixtures/schema-mutations.json`, `validator-mutations.json`, runtime vectors |
| BPS process | P-1..P-49 (49 definitions) | runtime vectors RT-A/B/C/D/E/V, host loop and adapter tests |
| BCS composite | S-1..S-58 (58 definitions) | template examples, operation vectors OP-1..OP-4, validator vectors |
| BTS value types | T-1..T-20 (20 definitions) | BENC vectors, TypeScript Effect BTS parser, Rust `bts` crate tests |
| BVS value stabilisation | V-1..V-21 (21 definitions) | BENC vectors, runtime compute-error/value vectors, Rust `engine` tests |
| BFX effects | E-1..E-19 (19 definitions) | runtime vectors RT-E-1..RT-E-3, adapters effect executor, host recovery tests |
| BPR protocol | B-1..B-21 (21 definitions) | step ABI tests, WASM/QuickJS adapters, host session tests, auction AU-1..AU-11 |
| BENC canonical encoding | N-1..N-11 (11 definitions) | `fixtures/benc-vectors.json`, TypeScript and Rust canonical encoders |

Total: **262 requirement definitions**, **72 recorded decisions** after decision 0016, and the
following suite results at ratification:

- `docs/conformance`: 178 Vitest tests passing (BENC, schema, validator, runtime, operations,
  auction, requirement and guide-drift checks).
- `core`: 35 Rust tests passing across workspace crates.
- `adapters`: 30 Vitest tests + 4 Rust instrumenter tests passing.
- `host`: 19 Vitest tests passing (including WASM integration and auction public-lens redaction).
- `render`: 6 Vitest tests passing.
- `clients`: 6 Vitest tests passing plus a passing Vite web build.

## Previously open findings

All review 0003 findings were resolved before ratification:

- Missing normative surfaces (R-007–R-017, R-025, R-033, R-037, R-038) are specified in BTS,
  BVS, BFX, BPR, and BENC and recorded in decisions 0014–0015.
- Seams R-039–R-048 were closed by decisions 0014–0015 and executable vectors; stale guide pages
  and the auction target-vector wording were brought in line with the ratified fixture.
- Python harnesses were replaced by the TypeScript + Effect oracle; Rust implements the
  deterministic A1 core independently.

## Ratification procedure applied

1. Remove the `-draft` suffix from the eight spec versions and mark them `Ratified`.
2. Record decision 0016 (D-072) and append it to the HTML decision log.
3. Update schema/conformance status text, the BENC fixture header, README status, home repository
   status, and the field guide status callouts.
4. Add a conformance check that every spec carries a ratified status and release version and that
   the BENC fixture names the ratified BENC version.
5. Keep the existing conformance suite and CI gates as the regression contract for the ratified
   0.x surface.
