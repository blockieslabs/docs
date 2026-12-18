# 0015 — Filling the normative protocol gaps

**Date:** 2026-12-18
**Status:** Accepted
**Builds on:** 0001–0014
**Source:** `reviews/0002-spec-review.md`, `reviews/0003-spec-and-guide-review.md`
**Adds:** BTS, BVS, BFX, BPR, BENC specifications; amends BCM §12, BPS P-21/P-22/P-25/P-45,
schema, minimal model, fixtures, field guide.

## D-067 — Authority scopes for multi-entity document operations

D-043's scopes are now interpreted per operation:

- A policy grant on an entity covers that entity's own record and its public interface; on a
  Composite it covers the Composite record and public aliases only, never member records or
  nested internals.
- A document operation requires the relevant grant on **every** entity whose stored record
  changes. Creating a fresh entity requires `mutate` on its containing Composite, or on the World
  when uncontained. Adopting an existing unowned entity requires `mutate` on both the entity and
  the Composite.
- Removing a member, changing an alias/fold/presentation, or designating/handing off requires
  `mutate` on the Composite. Connections require `mutate` on both endpoint owners. Placement
  changes require `mutate` on each entity whose placement record changes. `run` applies to the
  host Blockie (or World), never to a Run id.
- A mandatory structural side effect of an authorised operation (for example placement
  conversion during dissolve) is covered by the same boundary check (C-56).

The full operation-to-scope table lives in BPR.

## D-068 — Idempotency is declared on the step

P-45 required a Run to be idempotent "or declare otherwise" without a field. `ProcessDefinition.step`
gains `idempotent?: boolean`, default `true`. When `false`, the host MUST NOT resume an interrupted
step from a checkpoint; recovery resolves it by declared policy to `failed` (P-43). Inbox delivery
remains at-least-once.

## D-069 — Definition resolution, duplicates, and protocol compatibility

A `DefRef` resolves to a definition matching `(id, version, digest)` in the World's embedded
definitions or in the host's published registry. Missing, unresolved, or digest-mismatched
references reject. Embedded definitions are keyed by id, so duplicate embedded entries reject;
published definitions with the same `(id, version)` and differing digests reject as ambiguous.

Protocol compatibility in 0.x: a reader supports exactly the protocol pattern it implements. A
document whose protocol version is not supported MUST be rejected, never silently coerced. Schema
objects are closed, so unknown fields are structural errors; adding a field requires a protocol
version bump.

## D-070 — Canonical encoding is RFC 8785 plus BTS normalisation

BENC adopts JSON Canonicalization Scheme (RFC 8785) over BTS-encoded values, after a typed value
normalisation pass (canonical decimal strings, no `-0`, sorted map keys, union index, absent vs
null distinct). Definition digests are `sha256:` + lowercase hex of the canonical bytes of the
definition with its own `digest` field omitted. Strings are not Unicode-normalised for equality
or encoding (D-020).

## D-071 — Effects are declared in Process definitions and return typed completion envelopes

`ProcessDefinition.effects` is an optional map from effect name to `{request, result,
completionPort}`. A step result may include effect requests `{name, request, idempotencyKey}`.
Execution is by the host/executor after commit, never by the step or reducer; the effect must be
granted by the host. Completion returns as an event in a later transaction on the declared
claimable input, with a typed envelope `{effect, request, status, value?, error?}`.

The full lifecycle and failure rules are in BFX.

## Consequences

- BTS, BVS, BFX, BPR, and BENC become normative companion specifications.
- Schema gains `ProcessDefinition.step.idempotent` and `ProcessDefinition.effects`.
- BCM §12 gains multi-entity authority rules; BPS step/failure/recovery text points at BFX/BVS.
- Conformance gains an executable schema-mutation manifest and a positive template example.
- Field guide status lists and glossary point at the new documents.
