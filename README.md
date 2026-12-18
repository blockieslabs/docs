# Blockies — Documentation

> **Start here if you are learning the project:**
> open [`html/index.html`](html/index.html) in a browser. It is a linked field guide that explains
> every concept in plain language, with diagrams and a glossary. The markdown below is the
> engineering record behind it.
>
> The guide includes a **Foundations** section for the type-theory background behind the design:
> [`html/foundations/index.html`](html/foundations/index.html). It starts from the December thread
> about Lean, proof assistants and AI proofs, then turns the ideas into architectural lessons for
> Blockies.

Working documentation for the Blockies architecture. Nothing here is frozen unless a
document says so in its header.

## Reading order

1. [`decisions/0001-foundations.md`](decisions/0001-foundations.md) — the ontology and the
   decisions taken on 2026-11-14. Start here.
2. [`decisions/0011-naming.md`](decisions/0011-naming.md) — D-046, the vocabulary: Blueprint,
   value type, appearance, Blockie state. Read this before the specifications.
3. [`decisions/0012-composite-brain.md`](decisions/0012-composite-brain.md) — D-047, the Composite
   as a multi-cell widget: one Brain, zero or more Parts, zero or more Members, and a Manager that
   is a Run role.
4. [`decisions/0013-model-corrections.md`](decisions/0013-model-corrections.md) — D-048–D-054:
   alias binding lists, Composite definitions, run event emissions, derived placement scope,
   geometry descriptor, run archival, and the designation epoch.
5. [`decisions/0014-spec-seams.md`](decisions/0014-spec-seams.md) — D-055–D-066: required
   producers, deterministic metering, display/ack precedence, stored-authority exception,
   template parameters deferral, cancellation path, deterministic repair, event routing,
   runtime snapshot, stalled vs blocked, and 0.x wording.
6. [`decisions/0015-protocol-gaps.md`](decisions/0015-protocol-gaps.md) — D-067–D-071:
   multi-entity authority scopes, step idempotency, definition resolution/versioning, canonical
   encoding, and effect declarations.
7. [`architecture/layers.md`](architecture/layers.md) — the seven-layer stack, and what each
   layer may and may not do.
8. [`architecture/fsm-inventory.md`](architecture/fsm-inventory.md) — every state machine in
   the system, its owner, and the level it latches onto.
9. Normative specifications:
   [`specs/BCM-core-model.md`](specs/BCM-core-model.md) (`C-n`),
   [`specs/BPS-process.md`](specs/BPS-process.md) (`P-n`),
   [`specs/BCS-composite.md`](specs/BCS-composite.md) (`S-n`),
   [`specs/BTS-value-types.md`](specs/BTS-value-types.md) (`T-n`),
   [`specs/BVS-value-stabilisation.md`](specs/BVS-value-stabilisation.md) (`V-n`),
   [`specs/BFX-effects.md`](specs/BFX-effects.md) (`E-n`),
   [`specs/BPR-protocol.md`](specs/BPR-protocol.md) (`B-n`),
   [`specs/BENC-canonical-encoding.md`](specs/BENC-canonical-encoding.md) (`N-n`).
10. [`traces/0001-reference-traces.md`](traces/0001-reference-traces.md) — four scenarios as
    transaction logs. These are the golden vectors.
11. [`schema/0001-minimal-model.md`](schema/0001-minimal-model.md) — the derived model, with a
    traceability table and a list of what was deliberately cut.
12. [`schema/blockies-0.schema.json`](schema/blockies-0.schema.json),
    [`schema/fixtures/`](schema/fixtures/), and
    [`schema/0002-conformance-fixtures.md`](schema/0002-conformance-fixtures.md) — the machine
    schema, executable schema/validator/BENC vectors, and the fixture vectors; the
    TypeScript + Effect reference oracle and test suite live in [`conformance/`](conformance/).
13. [`performance/0001-bottleneck-analysis.md`](performance/0001-bottleneck-analysis.md) — where a
    conforming implementation will be slow, by layer, with the technique that removes each cost.

## What is still missing

- **Ratification.** BCM, BPS, BCS, BTS, BVS, BFX, BPR, and BENC are draft normative documents.
- **Remaining implementation work.** The A1 Rust core lives in `blockieslabs/core` (`bts`, `benc`,
  `schema`, `validate`, `ops`, `engine`, `wasm`); A2 in `blockieslabs/adapters` (Effect Schema step
  ABI, QuickJS sandbox runner, post-commit effect executor); A3 in `blockieslabs/host`
  (single-writer loop, memory/SQLite stores, view/grant filtering, effect recovery,
  `WasmCorePort` and a validated policy editor API); A4 in `blockieslabs/render` (read-only
  renderer contract, digest-pinned registry, scene composition, SVG preview); and A5 in
  `blockieslabs/clients` (runnable CLI plus a browser demo over web-target WASM, renderers and the
  policy editor). The `auction-midnight.json` example and `conformance/test/auction.test.ts` cover role-scoped
  bidding, low bids, sold lots, anti-sniping, public-alias dispatch, stale grant/membership-change
  rejection and payment success/decline/duplicate completion; host tests cover public-lens
  redaction. The adapters package also carries a deterministic metered WASM step engine and fuel
  instrumentation/build tooling (`blockies-wasm-step`): WAT instrumentation plus a Rust binary pass
  (`rust/wasm-step-tool`, `wasmparser`/`wasm-encoder`) that validates the step ABI, appends
  `env.fuel`, remaps function indices, injects entry/loop fuel calls into compiled Rust/C modules,
  and validates the rewritten module. Auction vectors AU-1..AU-11 cover valid, low, incremental and
  anti-sniped bids, closed lots, role-scoped delivery, grant staleness/membership changes, payment
  completion/duplication/decline/ungranted abort, and public-lens redaction. Still open: formal
  ratification.
- **An ontology glossary.** The vocabulary is consistent across the documents but has no single
  alphabetical Markdown reference (the HTML glossary is close).
- **World policy editor UI.** A3 validated policy editing lives in `blockieslabs/host`
  (`policy-editor.ts`) and the clients browser demo provides a visual role/grant editor over it.

## Repository plan

One repository per architecture level, not per component. The layer document defines the
levels; a repository should be created only when a level has something to build.

| Level | Repository | Contents |
|---|---|---|
| A0 | `blockieslabs/spec` | Protocol text, JSON Schemas, conformance fixtures |
| A1 | `blockieslabs/core` | Rust document model, validator, transaction engine (WASM-capable) |
| A2 | `blockieslabs/adapters` | Script engines, effect executor, simulation services |
| A3 | `blockieslabs/host` | Session loop, persistence, views, grants |
| A4 | `blockieslabs/render` | Renderers and renderer packages |
| A5 | `blockieslabs/clients` | CLI, TUI, web, native, mobile |
| A6 | `blockieslabs/operators` | Agent adapters, package sources |

`blockieslabs/docs` (this repository) is the design record and sits outside the stack.

## Conventions

- Decisions are recorded as numbered documents under `decisions/`. They are append-only:
  a later document supersedes an earlier one, it does not edit it.
- A claim that changes behaviour must name the level (A0–A6) it belongs to.
- Anything described as a state must appear in the FSM inventory with an owner and a
  transition authority, or it is a derived projection and must be labelled as one.
- Run `pnpm --dir conformance check` before committing (or `pnpm check` inside `conformance/`).
  CI runs the same TypeScript + Effect suite to verify requirement IDs, cross-references, schema
  examples/mutations, BENC vectors, validator vectors, guide drift, runtime vectors, and template
  operations.

## Amendments to the handoff

The handoff (`reference/handoff/BLOCKIES-HANDOFF.md`) predates these decisions and is
amended by them. Known deltas:

| Handoff statement | Amended by |
|---|---|
| Every Blockie has "a placement in a Frame" | D-013 — placement is nullable |
| Operational mode is `drawing` / `computing` | D-019 — `vacant` / `occupied` |
| Manager must hold explicit World-granted authority | D-018 — one verb, `composite.dispatch` |
| Composite endpoint union with independent ports | D-015 — Composite ports are aliases |
| "A Composite is a first-class grouping entity" plus templates | D-001 — grouping and instantiation are separate operations |
| A Composite is a generic grouping of independent entities | D-047 — a Composite is a multi-cell widget with one Brain, zero or more Parts, and zero or more Members |
| Attention is a relationship | D-009 — attention is a projection |
