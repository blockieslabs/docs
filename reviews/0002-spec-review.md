# Review 0002 — Specification review

**Date:** 2026-12-18
**Scope:** `specs/BCM-core-model.md`, `specs/BPS-process.md`, `specs/BCS-composite.md`,
`schema/0001-minimal-model.md`, `schema/blockies-0.schema.json`,
`schema/0002-conformance-fixtures.md`, `architecture/fsm-inventory.md`,
`architecture/layers.md`, decisions 0001–0012, reference traces.
**Method:** cross-read every normative requirement against the schema, the decisions that
motivate it, the traces, and the FSM inventory. Findings are ordered by whether they block a
conforming implementation.

## Verdict

The ontology holds. The entity model (Blockie / Composite / Run), the separation of the nine
relationships, the single-writer rule, alias-only Composite interfaces, and the staged value
phase are all sound and should not be redesigned.

The **document set** needs an overhaul before implementation, not another append-only amendment.

The specifications were derived from an append-only decision log and still mirror it. Normative
rules now live in two places — decisions and specs — and they have already drifted. `BCS` has
duplicate requirement numbers. Whole surfaces the specs depend on (value types, compute/value
phase, effects, geometry, wire ABI, composite definitions) are either owned by a missing document
or not owned at all. Several load-bearing semantics (aliases, run event outputs, retention,
scheduling durability) contradict the schema or each other.

None of that requires new entities or new ontology. It requires re-cutting the normative layer.

## What is solid — keep

- Four runtime kinds and no proliferation. (The count in C-1 is wrong; the rule is right.)
- Relationships are separate facts and never inferred from one another.
- Geometry is semantically inert; placement is nullable; transforms are translation plus
  uniform scale.
- No stored derived state (occupancy, display status, availability, footprint).
- Composite owns no ports; aliases are the only public interface.
- Runs never write the World document or host Blockie state.
- Staged value resolution; runs never observe mid-transaction values.
- One atomic generation for run termination, designation clearing, and output unavailability.
- Append-only decisions as history. Keep that; stop letting them be a second normative text.

---

## P0 — Blocking contradictions and gaps

### R-001 — BCS requirement numbering is broken

`BCS-composite.md` is not citable as written:

- `S-45`–`S-54` appear twice with different meanings. First definitions (sections 5 and 7):
  `S-45` one brain, `S-46` Parts vacant/no alias, `S-47` Member kinds, `S-48` Brain owns
  behavior, `S-49` Brain direct member, `S-50` Brain may host Run, `S-51` Brain not a Part,
  `S-52` Part renders a slice, `S-53` Part vacant, `S-54` Part ports internal. Second
  definitions (section 15): `S-52` missing/duplicate Brain rejects, `S-53` Part hosting Run
  rejects, `S-54` Part in alias/fold/dispatch rejects.
- Sections are out of order: `S-33`–`S-35` precede `S-13`–`S-19`; `S-36`–`S-43` follow
  `S-28`–`S-32`.
- `S-45` duplicates `S-49` and `C-3a`/`C-41`. `S-52`–`S-54` in section 7 overlap the section 15
  pair.
- `S-44` says "validated against S-6 through S-55", but the first `S-55` (Parts governed by the
  Brain) is not an invariant a document can violate.

**Fix:** renumber BCS once, in reading order, with stable IDs; replace duplicate restatements
of BCM invariants with citations. Never renumber again — see R-018.

### R-002 — The alias model contradicts itself and the schema

Four statements cannot all be true:

- `C-42`: "Every alias has exactly one source."
- `S-21`: a public value input may fan out "through multiple alias entries, each with exactly
  one target".
- `S-22`: a public event output may have "several sources".
- `VAL-009`: two aliases with the same id are rejected, and `Alias` has one `ref`. A connection
  names `{ composite, alias }`, so the alias **id is the public endpoint**.

Multiple entries sharing one public id are therefore illegal, and one entry cannot carry
several sources/targets. Event fan-in is inexpressible.

**Fix:** separate *public port* identity from *binding entries*, or make `Alias` plural:

- Option A (recommended): an alias is a public port with one entry per target/source:
  `{ id, direction, kind, type, refs: [{member, port} | {fold}] }`, with `refs.length === 1`
  for value out and value in targets, `>= 1` for event out.
- Option B: keep one `ref`, forbid multiple entries with the same id, and express fan-out with
  multiple connections to the same input. Simpler schema, but weakens D-015's fan-out story
  ("several alias entries may share one public input").

Also fix `C-42` to state the actual rule per direction/kind once.

### R-003 — Composite definitions are referenced but do not exist in the model

`BCS` S-1–S-5, S-3, the operations table (`instantiate`, `save_as`, `fork`), and
`Composite.origin.kind = template` all depend on a **pinned Composite definition**. But:

- `C-5` defines only Blueprint and Process definition.
- `C-1` lists "four kinds ... Blockie, Composite, Run, and the two definitions" (that is five).
- `schema/blockies-0.schema.json` `DefinitionManifest` has only `blueprints` and `processes`.
- No schema or requirement defines the shape of a Composite definition, its parameters, or its
  local-node/member-map contract.

**Fix:** add `CompositeDefinition` as a third definition type, with an explicit
`definitions.embedded.composites` / `published.composites` table and a requirement for its
shape (nodes with local ids, role, Blueprint ref, initial config, aliases, folds, presentation).
Correct C-1 to say "three runtime kinds and three definition kinds".

### R-004 — Run event outputs have no declaration path

- `P-3`: `host.publishes` must be a subset of value outputs marked `producer: process`.
- Schema `Port`: `producer` is legal only on value outputs.
- `P-20`: event outputs "may be produced by both the reducer and the Run", with ordering.
- Trace B has `RW2 emitted completed → computerM.inbox`; a run emits an event output.

A Process definition has no legal way to declare which event outputs it may emit, and dispatch
(`P-36`) is not the same mechanism — it targets a member input, not connected event consumers.

**Fix:** extend the host contract. Either add `emits: [event_output_id]` alongside `publishes`,
validated against event outputs, or generalise `publishes` to all output ports and validate
value-output targets against `producer: process`. State phase ordering once for both.

### R-005 — `Placement.scope` is derivable, yet stored, unvalidated, and ambiguously worded

- `C-17` says placement is relative to "its nearest placed ancestor scope — its Composite if it
  has one, otherwise the Frame". For a member of an **unplaced** Composite, C-21 says its
  placement record still exists but it cannot resolve world coordinates. Its scope is the
  unplaced Composite, not the Frame. "Nearest placed ancestor" is wrong.
- Schema `Placement.scope` is required, so scope is stored. With C-39 (one parent), an entity's
  scope is a pure function of membership: direct Composite if it has one, else Frame.
- No validator vector checks that `placement.scope` matches membership or that a standalone
  entity's scope is the Frame. Two writers can disagree.

**Fix (recommended):** delete `scope` from `Placement`; derive it from membership. If it must
stay for lookup performance, add a validator invariant and a conformance vector, and rewrite
C-17 as "its direct Composite if it has one, otherwise the Frame; an entity is visible only if
every enclosing scope is placed".

### R-006 — Geometry is opaque, but footprint and hit-testing depend on it

`Blueprint.appearance.geometry` is `{ type: "string", minLength: 1 }`. C-31 defines footprint
from world-space bounds, S-40 defines hit-testing, and S-42 requires a default renderer. A
conforming A1 engine cannot compute bounds from an arbitrary string, and if bounds come from
the renderer then changing renderer changes semantic footprint and hit area.

**Fix:** define a small, renderer-independent geometry descriptor in A0, e.g. intrinsic size or
local bounds plus anchor/pivot, with a closed set of primitives (rect/cell etc. for 2D) or an
explicit `bounds: { x, y, w, h }` normalised in local coordinates. Keep style and detailed
drawing in the renderer package. Add a cross-reference requirement that geometry is valid for
the Frame space.

### R-007 — The value type system is invoked everywhere and specified nowhere

BCM delegates value type expressions, assignability, and equality to "BTS + D-020"; C-48, C-51,
P-6, S-23 and every port validation depend on it. There is no BTS document in `docs/specs/`;
the only version is the archived v0.1 handoff reference, which predates D-020/D-021 and the
vocabulary rename. In the schema, `BtsType` and `BtsValue` are empty schemas.

**Fix:** promote a current `BTS` spec: type grammar, canonical value encoding, equality table
(D-020), assignability rules, validation failure behaviour, and the unavailable/error channel
(which must not be a value of a user type). Then make schema cross-reference validation cite
BTS clauses.

### R-008 — Compute and value-phase semantics are under-specified

The specs name the value phase and Blueprint `compute`, but never define:

- what a compute function receives (state? config? value inputs?) and returns;
- evaluation order and glitch avoidance beyond "staged generation" (D-021);
- how `unavailable`, `blocked`, and compute errors propagate through connections, compute, and
  folds;
- what a fold returns when one selected output is unavailable — skip, block, or error;
- how a value dependency cycle is detected and reported (C-40 only forbids containment and
  process-parentage cycles);
- how reducer events interact with value recomputation (C-14/C-45 imply recompute, but no
  requirement states that a reducer state change dirties compute outputs or propagates them).

**Fix:** one normative section (or `BVS` value-stabilisation spec) covering compute signature,
dependency graph construction, cycle rejection at validation or at value phase, error/
unavailable propagation, and fold semantics over partial availability.

### R-009 — Wall-clock limits contradict deterministic A1

`layers.md` requires A1 to be deterministic with no ambient time. `ProcessDefinition.limits`
includes `ms`, `P-25` makes "exceeds time" a run-local failure that commits, and F-02 says a
step returns `yielded` on budget exhaustion. Whether a step finishes in X milliseconds depends
on the machine, so identical Worlds produce different committed generations (succeeded vs
failed) on different hosts.

**Fix:** make metering deterministic: instruction/fuel count and memory pages as the normative
budget, with `yielded` on exhaustion. Treat a wall-clock timeout only as an outer host safety
net whose semantic outcome is also defined deterministically (e.g. yields, never commits a
different result silently). Also define where the per-transaction budget (P-31) comes from —
host config, definition, or both — and make it explicit in the runtime snapshot so traces are
reproducible.

### R-010 — Effects are missing and the step result disagrees with `layers.md`

`layers.md` sketches `step(snapshot) → { state, outputs, effects, wait? }` and describes the
effect executor, outbox, and completion events. `P-22` has no `effects` field; no spec declares
an effect, its input/result types, idempotency key, completion event input, authority, failure
or timeout classes, or where the outbox lives (C-15 forbids it in the document; F-11 says
durable if host claims). This is the main path by which the World touches the outside world,
and agents will need it first.

**Fix:** write BFX (or a BPS section): effect declarations in ProcessDefinition (name, request
type, result type, completion port, idempotency), request in step result, outbox location and
durability, dispatch rules, result delivery as a later-transaction event with causation, and
failure classes mirroring P-25. Reconcile P-22 and the layers sketch.

### R-011 — Run retention, detach, and host deletion contradict

- `P-11` / `S-18`: a terminal Run "is detached from its host".
- Schema `Run.host` is required and `P-4` lists host as part of a Run.
- `P-42`: deleting a host with an active Run terminates the Run first in the same transaction.
  After deletion, the retained terminal Run (D-028 retains terminal runs and state) references
  a non-existent Blockie — which VAL-003 rejects.
- `C-28` occupancy is defined from a Run "for it" in the non-terminal state; if terminal runs
  stay in `runs` with `host`, "detach" cannot mean removing the host field.

**Fix:** define archival explicitly. Choose one: (a) runs keep `host` forever and "detach" is
only a runtime/occupancy notion; deletion of a host requires archiving/deleting its terminal
runs in the same transaction and archived run records either leave `runs` or carry an
`archived` form allowed to dangle; or (b) `host` becomes optional for terminal archived runs.
Whichever is chosen, update VAL-003 and D-028.

### R-012 — Display status is ambiguous for failed/expired acknowledgements

`C-29` (and D-019) maps `failed → error` unconditionally and also maps "terminal and
acknowledged → none". An acknowledged `failed` run matches both rows. `ack: "expired"` (F-22,
schema) appears in no row at all. Acknowledgement has no normative requirements: who may
acknowledge, which statuses it applies to, when it expires, and whether expired counts as
acknowledged.

**Fix:** define display as an ordered rule (e.g. non-terminal first, then failed → error unless
acknowledged? or failed always error, with ack affecting only succeeded/cancelled/expired), and
write the acknowledgement lifecycle as P-requirements. Add a table row for `expired`.

### R-013 — Scheduler FIFO order is hidden, durable state

`P-29` makes ready Runs a FIFO with bytewise Run-ID tie-break. If a transaction defers Runs due
to the step budget, the queue order across transactions affects which Runs step in which
generation. That order is history-dependent runtime state. C-15 forbids queues in the World
document, the schema has no runtime snapshot, and recovery (P-43/P-44) does not say how the
queue is rebuilt after restart.

**Fix:** either (a) define a purely deterministic ready order recomputed from document state
(e.g. ordered by `(ready_generation, run_id)` with ready generation recorded only in the
checkpoint), or (b) specify an explicit runtime snapshot schema that includes the ready queue
and budget counters, durable with the committed generation. Do not leave ordering implied by
process memory.

### R-014 — Event cascade rules and budgets are incomplete

- `P-28`: event queue must be empty before process phase. It does not say whether events
  emitted by a reducer during the event phase drain in the same transaction (FIFO, no
  recursion) or defer; nor whether there is a per-transaction event budget. A reducer pair can
  ping-pong forever inside one transaction, bounded only by nothing.
- Events emitted by a script/run during the **process** phase (via event outputs or dispatch)
  can target unclaimed inputs, which per P-15 invoke reducers. P-28 already closed the event
  phase, so those reducers must run in a later transaction — not stated.
- P-30 only mentions another Run's inbox and dispatch, not connected event ports.

**Fix:** state explicitly: event-phase events drain FIFO within the event phase up to an event
budget; process-phase event emissions schedule a reducer pass in the next transaction (or are
delivered to inboxes within the same FIFO per P-30) — pick one rule and add traces. Define
what happens on budget exhaustion for events, and forbid unbounded cascades.

### R-015 — Grant epoch and membership invalidation are not representable or complete

- `S-16`: every designation carries an epoch, and "a grant from an earlier epoch is rejected".
  Schema `DispatchGrant` has only `composite` and `memberSet`; `Run.grant` has no epoch. A step
  cannot present an epoch, so stale grants cannot be distinguished.
- `P-38`/D-033 materialise `memberSet` at designation and invalidate it when a listed member
  is removed. They do not cover: adding a member (does the manager gain authority? currently
  no, until redesignation), removing the manager's own host from the Composite (must clear
  designation and revoke grant in the same transaction — BCS operations table does not say
  this), or `replace_brain` when the old Brain was the manager's host / new Brain changes
  eligibility.
- `memberSet` is a stored snapshot of derived membership; C-14's exception should say so.

**Fix:** add `epoch` to `DispatchGrant` (or derive current epoch from
`Composite.manager` on every dispatch and check the run is still the designated manager),
define grant behaviour on every membership and brain operation, and list the exception in
C-14 explicitly.

### R-016 — "Repair or reject" is non-deterministic

`BCS` S-26 (alias referencing removed child) and S-29 (fold revalidation) say the transaction
"repairs or rejects". D-041 says repair is limited to the dangling manager designation. A
conforming engine needs a deterministic rule; "repair or reject" lets two conforming engines
commit different Worlds for the same input.

**Fix:** choose default reject, with explicit repair variants as separate operations (e.g.
`remove_member` takes a boolean or a list of interface repairs; without it, referenced aliases
and explicit-list folds reject). Or define exact deterministic repairs (delete aliases that
lose their source; fold selector recomputes; explicit-list fold rejects if a member is
missing without `remove_on_absent`). Then keep D-041 consistent.

### R-017 — No normative wire protocol, step ABI, or transaction envelope

The specs describe model semantics and phase names, but an implementer cannot build two
interoperating engines from them:

- no encoding or shape for events / commands entering the World (D-044 mentions `origin` and
  `emitter` on the event envelope; neither is in any schema);
- no step input snapshot shape or step result encoding (P-21/P-22 are prose);
- no document operation list beyond Composite operations in BCS; create/delete Blockie,
  connect/disconnect, place/move, set config/state, create/delete definitions are referenced
  but not enumerated with preconditions and effects;
- no validation diagnostic format or error codes for C-48/C-49/P-25;
- no session/view/generation publication contract, though the presenter/audience scenario is a
  headline use case (F-13, D-024).

**Fix:** add `BPR — Protocol and transactions` (or split BPR wire / BSE session): command and
event envelopes, operation catalogue with preconditions/effects/authority per verb, step ABI
with snapshot and result JSON, transaction result and diagnostics, view/session subscribe and
grant model. Keep it A0 text + JSON Schema.

### R-018 — Normative text is duplicated between decisions and specs

The specs restate decisions, and they have already drifted:

- D-017: every value output declares `producer`; C-34 says a value output **MAY** declare it;
  schema makes it optional. A value output with no producer has no defined origin.
- D-041 repair limited to dangling designation; BCS S-26/S-29 allows repair elsewhere.
- D-026 uses `empty_value`, minimal model uses `emptyValue`.
- D-028 retention vs P-11 detach (R-011).

With three specs and twelve decisions, every future change must be made in two places and
cross-checked by hand. The 0001 integrity check existed because of this.

**Fix (overhaul):** make specifications the sole normative text. Decisions record *why* and
link to requirement IDs; where a decision states a rule, the spec owns the normative wording.
Add a small CI script that (1) checks every requirement ID is unique and referenced IDs exist,
(2) checks schema field names against the minimal model/fixture list, (3) runs the fixture
vectors. That catches R-001 and R-018 mechanically instead of by review.

---

## P1 — Consistency and schema defects

| ID | Issue | Where | Fix |
|---|---|---|---|
| R-019 | C-11's table list omits `policy`, which C-52 requires and schema allows | BCM C-11 | Include `policy` as optional table |
| R-020 | C-1 counts "four kinds" then lists five (3 runtime + 2 definitions); R-003 makes six | BCM C-1 | Say three runtime kinds plus definitions; enumerate each |
| R-021 | Alias ref to a nested Composite uses `{member: {composite}, port: aliasId}`; composites have aliases, not ports | Minimal model, schema `Alias.ref` | Add explicit `{composite, alias}` variant or rename the field and validate per target kind |
| R-022 | Fold `select` does not say whether the Brain is selectable; schema does not require selected entities to be direct Members | BCS S-28/S-29, schema | State "direct role `member` children only" (or include Brain explicitly); add validator check and vector |
| R-023 | `C-46`/`S-18` say derived unavailability "commits"; under C-14 unavailability is not stored | BCM C-46, BCS S-18 | Say it "becomes observable in the same committed generation" |
| R-024 | C-57 gives owner only implicit `mutate` and `run`; C-52 says a no-policy World is operable only by the owner, which needs `deliver` and `read` too | BCM C-52/C-57 | Owner has all four verbs implicitly |
| R-025 | Authority scope for multi-entity document operations is undefined: does `mutate` on a Composite allow adding an unowned Blockie or deleting a member? Does `run` on a Composite cover child hosts? | BCM §12, D-043 | Define per-operation authority: which entity scopes are required for group, add/remove member, dissolve, replace brain, placement changes |
| R-026 | Entity ID uniqueness across kinds is assumed but not stated; `placements` is keyed by a bare `Id` shared by Blockies and Composites, so a collision is corrupt | BCM C-7, schema `placements` | State IDs are unique across all entity kinds and definitions; add validator check |
| R-027 | Entity objects carry `id` inside a map keyed by id (Blockie, Composite, Run, definitions); disagreement between the two is undefined | Schema, minimal model | Drop the embedded id (like Placement) or add a validator invariant and vectors |
| R-028 | Part `index`/slot has no representation; S-55 says the Brain's config declares what each Part's index means, but `MemberEdge` has no index and instantiation parameters are unmodelled | BCS S-55, schema | Add `slot`/`index` to Part edges (template and grouping) or define that it lives in Part config and how instantiate sets it |
| R-029 | Template operations: S-1 says template membership is immutable, but `add_member`/`remove_member`/`replace_brain` preconditions do not require origin `grouping`; `dissolve` on a template is unstated | BCS §14 | Add origin preconditions; decide whether dissolve is allowed on templates |
| R-030 | F-16 Connection FSM claims durable `declared`→…→`removed` and "durable with provenance", but `Connection` has no provenance or lifecycle field; only presence in the array | FSM inventory, schema | Reduce F-16 to document presence (declared/removed); mark materialised/active runtime-only |
| R-031 | F-15 (attention) is withdrawn in the inventory but still has an "Open detail" saying I-001 is unresolved, although D-031 closed it | fsm-inventory F-15 | Remove the stale open detail |
| R-032 | `blocked` names two different things: a Run display status (human wait) and F-19 computation status (trace A: lamp `blocked`) | BCM C-29, F-19, traces | Rename one (e.g. computation status `stalled` or `waiting_on_input`) |
| R-033 | Self-referential definition digest: Blueprint and ProcessDefinition include `digest` in their own content; canonical preimage not defined | Schema, minimal model, README open | Define digest preimage = canonical encoding excluding `digest` (or move digest out of content), and adopt a canonical JSON spec (e.g. RFC 8785) |
| R-034 | `protocol` pattern allows any `0.x`; no compatibility/version-negotiation rule | Schema | State what a reader does with an unknown minor and which changes require a new protocol number |
| R-035 | Embedded vs published definition resolution is not normative: duplicate `(id, version, digest)` entries, missing published definitions, digest mismatch handling | Definitions manifest, fixtures | Add validator requirements/vectors and load-time behaviour (reject vs unresolved diagnostic) |
| R-036 | `Run.ack`/display and `wait` schema conditional: wait required only for `waiting`, but `cancelling` step may need wait reason? Not an issue; however `ack` applies to all runs including queued/running with no defined meaning | Schema, BPS | Constrain ack to terminal runs (or define defaults) |
| R-037 | P-22 allows step `outcome: cancelled`, bypassing the `cancelling` state required by P-10/P-40 | BPS P-10/P-22 | Remove `cancelled` from step outcome or route it through `cancelling` |
| R-038 | P-45 says a step "MUST be idempotent or the definition MUST declare otherwise", but ProcessDefinition has no field to declare otherwise and no durable dedupe rule beyond `delivery` id | BPS P-45, schema | Add an idempotency field or state replay behaviour and where consumed delivery IDs are durably recorded |

## Recommended overhaul

Not an ontology rewrite. A normative-layer rewrite with a small number of missing specs.

### Target document set

| Document | Owns | Status |
|---|---|---|
| BCM Core Model | entities, identity, document tables, placement/geometry refs, relationships, derivations, invariants, validation, authority | rewrite once from current 0.1 + fixes |
| BTS Value Type System | type grammar, values, assignability, equality, unavailable/error | **missing, promote** |
| BVS Value Stabilisation | compute contract, dependency graph, cycles, error propagation, folds | **missing, write** |
| BPS Process | definitions, runs, lifecycle, claims, producers, steps, scheduler, waits, recovery | revise |
| BFX Effects | effect declarations, outbox, executor, completion events, failures | **missing, write** |
| BCS Composite | origins/templates, roles, aliases, folds, presentation, operations | renumber + revise |
| BPR Protocol | operations catalogue, event/command envelope, step ABI, diagnostics, views/sessions/generations | **missing, write** |
| BGA or BCM §geometry | appearance geometry descriptor, bounds, transform, hit-testing | **missing, add** |
| BENC | canonical encoding for digests | **missing, add** |
| Conformance | schema + validator + runtime vectors, one per requirement cluster | extend |

Geometry can live in BCM if it stays short; canonical encoding can live with BTS or its own short
spec. The important cut is that each rule has exactly one normative home.

### Order of work

1. **Errata pass on BCS** (R-001) and freeze requirement ID convention. Add the CI check from
   R-018 first so renumbering and later edits cannot regress.
2. **Model corrections that change schema** (R-002 aliases, R-003 composite definitions,
   R-004 run event outputs, R-005 placement scope, R-006 geometry, R-011 retention, R-015 grant
   epoch). Each gets a short decision note for the *why* and a spec edit for the rule.
3. **Promote missing normative specs**: BTS (R-007), BVS (R-008), BFX (R-010), BPR (R-017),
   BENC (R-033). BTS and BVS first — nothing validates without them.
4. **Determinism pass**: R-009 metering, R-013 scheduler state, R-014 event budgets/cascades.
   Rewrite the reference traces to include a budget exhaustion and an event cascade so these
   are testable.
5. **Authority and lifecycle pass**: R-012 ack/display, R-024 owner verbs, R-025 operation
   scopes, R-015 membership/grant transitions, R-016 repair/reject, R-037 step cancellation.
6. **Conformance expansion**: a negative vector for every invariant added here, plus the
   property tests already implied by the conventions (geometry randomisation leaves the trace
   unchanged; no derived field accepted in input; canonical serialisation is idempotent).

### One structural principle to add

> A rule has one normative home. Decisions say why and link to requirement IDs. Specs say
> what. Schemas say shape. Fixtures say how you know.

The current documents state several rules in all four places, which is why this review needed
to compare them line by line.

## Resolution log

| Finding | Resolved by |
|---|---|
| R-001 | BCS renumbered `S-1`–`S-58`; duplicate restatements merged or cited; living references updated |
| R-002, R-021 | D-048: alias `refs` binding list with `{blockie, port}`, `{composite, alias}`, `{fold}` |
| R-003 | D-049: Composite definition as a third definition kind in the model and schema |
| R-004 | D-050: `host.emits` event outputs in Process definitions and schema |
| R-005 | D-051: placement `scope` removed and derived from membership |
| R-006 | D-052: closed renderer-independent `Geometry` descriptor |
| R-011 | D-053: terminal runs keep host; host deletion removes hosted runs atomically |
| R-015 | D-054: Composite `designationEpoch` and epoch-bearing `DispatchGrant` |
| R-018 | `scripts/check_specs.py` and CI workflow check IDs, references, schema refs, examples |
| R-019, R-023, R-024 | folded into the spec edits above |

Still open from this review: R-007–R-010, R-012–R-014, R-016–R-017, R-020, R-022, R-025–R-038
(except those listed as resolved or folded).
