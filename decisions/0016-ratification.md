# 0016 — Ratifying the 0.x specifications

**Date:** 2026-12-18
**Status:** Accepted
**Builds on:** 0001–0015
**Source:** `reviews/0004-ratification-readiness.md`; operator sign-off on 2026-12-18
**Amends:** statuses and versions of BCM, BPS, BCS, BTS, BVS, BFX, BPR, and BENC; schema and
conformance status text; README and field-guide status; home repository status.

## D-072 — The eight 0.x specifications are ratified

BCM 0.2.0, BPS 0.2.0, BCS 0.3.0, and BTS, BVS, BFX, BPR, BENC 0.1.0 are ratified as the
normative 0.x protocol. Together they define 262 requirements, recorded across 72 decisions,
with executable conformance vectors covering canonical encoding, schema shape, validation,
runtime transactions, template operations, and the Midnight Auction scenario.

Ratification confirms the written model and the tested 0.x surface. It does not reopen the
ontology or imply that future extensions (a separate `spec` repository, operator adapters,
additional domain scenarios, or formal machine-checked proofs) are delivered. Any later
normative change is a new decision and a version bump with matching vectors.

## Consequences

- Specification headers say `Ratified 2026-12-18` and carry release versions without `-draft`.
- `schema/fixtures/benc-vectors.json` names `BENC 0.1.0`.
- The conformance suite guards ratified status/version headers and fixture naming.
- `docs/README.md`, the field guide, and the home repository describe 0.x as ratified and list
  only post-ratification work as future work.
