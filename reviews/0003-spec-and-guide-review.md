# Review 0003 — Second specification pass and learning-material audit

**Date:** 2026-12-18
**Scope:** current `specs/BCM-core-model.md`, `specs/BPS-process.md`, `specs/BCS-composite.md`,
`schema/blockies-0.schema.json`, `schema/0001-minimal-model.md`,
`schema/0002-conformance-fixtures.md`, `architecture/fsm-inventory.md`, `architecture/layers.md`,
decision 0013, and every page under `html/` (including the newer `crew`, `auction`,
`runtime-visual`, and `foundations` pages).
**Method:** reran `scripts/check_specs.py`, validated `schema/examples/trace-a.json` with
`ajv-cli --spec=draft2020`, cross-read requirements against schema/decisions/traces, and audited
the field guide page by page against the current specs.

## Verdict

**The model corrections in decision 0013 hold together.** Alias binding lists, Composite
definitions, run event outputs, derived placement scope, the geometry descriptor, run archival,
and designation epochs agree across the three specifications, the minimal model, the schema,
and the example. The requirement check passes with 163 unique IDs, all living references resolve,
and the example World validates against the schema.

**The specs are still not implementable as a complete protocol.** The same missing normative
surfaces identified in review 0002 remain, plus several newly exposed seams around limits,
successor validation, and conformance fixtures. None require another ontology change.

**The learning materials do not yet follow the spec consistently.** There are two distinct
problems:

1. The core concept pages and glossary still teach the pre-0013 model in several places
   (four entity kinds / two definitions, storage-shaped placement language, old geometry tags,
   single-binding aliases, old owner verbs, decisions page missing 0013).
2. The newer `crew`, `auction`, and `runtime-visual` pages are readable, but parts of them present
   features the specifications do not yet define — effect execution (`Errand`), grant epochs on
   ordinary role grants (`Badge`), view redaction (`Lens`), and auction fixtures that do not
   exist in `schema/`.

The foundations pages are mostly theory and explicitly labelled proposals. The performance
pages were checked for reference drift after the renumbering and remain structurally aligned.

---

## Part A — Specification re-review

### A1. Verified corrections from decision 0013

- `Alias.refs` is consistent across BCM C-42, BCS S-33–S-36, minimal model, schema, example, and
  conformance vectors. The schema conditional for value outputs, folds, and binding multiplicity
  parses and rejects two test mutations (`scope` on placement, two refs on value out).
- `CompositeDefinition`, `TemplateNode`, `TemplateAlias`, `TemplateFold`, and
  `TemplatePresentation` exist in the model and schema, and `definitions.*.composites` is
  present in the example.
- `ProcessDefinition.host.emits` is present in BPS P-1/P-3/P-19/P-22, minimal model, schema, and
  the field guide's process pages.
- `Placement` has no `scope`; C-17 states the derived scope; the example placements are updated.
- `Geometry` is a closed rect descriptor; C-33 states the local bounds; example geometry is
  updated in the JSON schema example and `concepts/schema.html`.
- `Run` retention and host deletion (D-053), `designationEpoch` and grant `epoch` (D-054) are
  encoded in schema and minimal model.

### A2. Still-open blockers from review 0002

These findings were not part of the D-048–D-054 batch and still block implementation or make
conformance ambiguous:

| ID | Finding | Impact |
|---|---|---|
| R-007 | No current BTS specification; `BtsType`/`BtsValue` are empty schemas | Type validation, assignability, and equality cannot be implemented from normative text |
| R-008 | Compute/value-phase semantics undefined (compute inputs/outputs, cycles, error/unavailable propagation, fold-over-unavailable) | A1 value phase and the field guide's compute-error examples are unspecified |
| R-009 | Wall-clock `limits.ms` and "exceeds time" conflict with deterministic A1 | Same World can commit different outcomes on different hardware |
| R-010 | Effects protocol missing; `P-22` has no effects result while `layers.md` and guide pages describe effects | External-world integration has no contract |
| R-012 | `C-29` display status is ambiguous for acknowledged `failed` and `ack: expired`; ack lifecycle has no P-requirements | Projection and acknowledgement are not implementable |
| R-013 | `P-29` FIFO ready order is history-dependent hidden state with no snapshot/recovery rule | Deterministic replay after restart is undefined |
| R-014 | Event cascade/budget rules and process-phase event routing are undefined; D-050 makes this sharper because Runs now declare emitted events | Event loops are unbounded; whether a process-emitted event can reach a reducer in the same transaction is unspecified |
| R-016 | "repair or reject" in alias/fold revalidation is nondeterministic | Two conforming engines can commit different Worlds |
| R-017 | No normative protocol/ABI: operation catalogue beyond Composite ops, event/command envelope, step snapshot/result JSON, transaction result/diagnostics, view/session contract | Two implementations cannot interoperate |
| R-025 | Authority scopes for multi-entity document operations are undefined (`mutate` on a Composite vs children, `run` on a Run vs host) | The guide's "`run` on orchestrator" example is not expressible in the schema's `EntityRef` scope |
| R-033 | Canonical encoding and digest preimage remain open; Blueprint/Process/Composite definitions include self-digests | Digests are not reproducible |
| R-037 | `P-22` allows step `outcome: cancelled`, bypassing the `cancelling` transition required by P-10/P-40 | Lifecycle has two contradictory paths to `cancelled` |
| R-038 | `P-45` says a Run declares non-idempotency, but ProcessDefinition has no field for it and no durable delivery-dedupe rule | At-least-once recovery is not implementable |

Also still open from 0002: R-022 (fold schema/validator detail), R-026–R-028 (ID uniqueness, map
key vs embedded id, Part slot index), R-030 (F-16 provenance drift), R-034–R-036 (versioning,
definition resolution, ack shape). R-019, R-023, R-024 were fixed in the same pass as the
renumber; R-021 was fixed by D-048.

### A3. New findings from this pass

| ID | Severity | Finding | Where | Suggested resolution |
|---|---|---|---|---|
| R-039 | P1 | C-39 says "at most one direct Composite per **Blockie**", while BCS S-8 says "a **Blockie or Composite** is a direct member of at most one Composite (C-39)" and validation assumes one parent for both. | BCM C-39, BCS S-8 | State C-39 for any entity (Blockie or Composite) that can be a member; add a validator vector covering both kinds. |
| R-040 | P1 | `C-34` says a value output **MAY** declare `producer`; D-017 says every value output declares it; schema makes `producer` optional; `types.html` says "declares exactly one producer". A value output with no producer has no defined origin. | BCM C-34, D-017, schema `Port`, `html/concepts/types.html` | Make `producer` required on value outputs in schema and C-34, or define an explicit default and remove the contradiction. |
| R-041 | P1 | `P-25` says a step that "exceeds time or memory" fails the Run; F-02 says a step that exhausts its budget returns `yielded` and resumes later. `P-22` has no `yielded` result shape. | BPS P-22/P-25, F-02 | Separate deterministic budget exhaustion (`yielded`/queued, P-22 shape) from run-local faults; rename or remove the F-02/P-22 mismatch. |
| R-042 | P1 | The materialised `Run.grant.memberSet` and `designationEpoch` are stored snapshots; C-14 still says derived values MUST NOT be stored with no exception. The spec does not state the initial epoch value (minimal model says 0, schema allows 0, grant epoch minimum is 1) or the invariant "no grant when no designation". | BCM C-14/C-41/C-50, BCS S-29/S-31, schema Composite/DispatchGrant | Add an explicit C-14 exception for designation epoch and grant snapshot; state initial `designationEpoch: 0`; state manager absent ⇒ no grant for that Composite; epoch increments on dissolve/repair paths. |
| R-043 | P1 | `instantiate` requires "parameters valid", but `CompositeDefinition` has no parameter declaration, binding, or override model; nodes only carry optional initial config. | BCS S-6, operations table `instantiate`, schema `CompositeDefinition` | Either define template parameters and how they populate node config, or remove "parameters valid" and state that instantiation uses node initial config/defaults. |
| R-044 | P1 | Conformance says "pass VAL-001 through VAL-036" and SCH-001..011, but the repository contains only one example JSON (`trace-a.json`); the rest are prose tables. No executable negative fixtures or template fixture exist. | `schema/0002-conformance-fixtures.md` | Add fixture JSON files (or a generated fixture manifest) for schema/validator vectors, including a template fixture exercising save/instantiate/fork. |
| R-045 | P1 | FSM inventory has stale seams: F-02 yielded vs P-25 failure (R-041); F-15 still says I-001 is open though D-031 closed it; F-16 claims durable connection provenance not present in the schema; Derived projections still says "Interface completeness | F-08 mode plus route table" though F-08 is withdrawn. | `architecture/fsm-inventory.md` | Clean up the inventory in the same pass as the remaining spec edits. |
| R-046 | P2 | Version wording is mixed: BCM C-16/C-18/C-50 still say "0.1" while specs are 0.2/0.3-draft and protocol is `0.x`. | BCM, BPS, BCS, schema | Define whether "0.1" means protocol 0.x or update to 0.x/current draft wording. |
| R-047 | P2 | `blocked` is used for two different things: Run display status (`waiting` on a human reason, C-29) and computation status (`error`/unavailable input, F-19 and the guide). The glossary defines only the computation sense. | BCM C-29, F-19, glossary, runtime pages | Rename one sense (e.g. computation `stalled`) or define both explicitly and disambiguate in the guide. |
| R-048 | P2 | `Alias.refs`, `Fold.select.members`, and `DispatchGrant.memberSet` lack duplicate-item constraints (`uniqueItems`) where duplicates are meaningless and could create duplicate producers/provenance. | schema `Alias`, `Fold`, `DispatchGrant` | Add `uniqueItems: true` where appropriate and a validator check for semantic duplicates. |

---

## Part B — Learning-material audit

### B1. Summary

| Page group | Follows current spec? | Notes |
|---|---|---|
| `concepts/ontology.html` | **No — stale** | Still says "four kinds" / "two definitions", missing Composite definition |
| `glossary.html` | **No — stale** | Definition kinds, alias, epoch, grant, effect, blocked, template entries out of date |
| `concepts/composites.html` | **Partly** | "four roles" contradicts Manager-as-designation; aliases still described as single source; folds omit Brain exclusion; template definition shape missing |
| `concepts/space.html` | **Partly** | "nearest placed ancestor" stale; Backstage/Aggregated states not in spec; appearance geometry descriptor missing |
| `concepts/example.html` | **Partly** | Old geometry tags (`gauge-frame-2d`, `rounded-rect-2d`, etc.) conflict with D-052 rect descriptor |
| `concepts/types.html` | **Partly** | Producer contradiction surfaced; reducer effects/dispatch claims exceed spec; C-3 quote omits non-Brain child |
| `concepts/processes.html` | **Mostly** | Host contract now has `emits`; effects/wait wording still ahead of missing BFX; step outcome follows P-22 (itself in tension with P-10) |
| `concepts/runtime.html` | **Mostly** | Claims reducer-requested effects and compute-error semantics not yet specified; value phase "declared graph" vs "stabilise" nuance |
| `concepts/trace.html` | **Mostly** | Old "Type" wording; compute failure example ahead of spec |
| `concepts/trace-run.html` | **Yes after update** | Manager/grant/designationEpoch now match D-054 |
| `concepts/schema.html` | **Mostly** | Example JSON updated; table text still says definitions are only Blueprints, and "definition kind" omission wording is stale |
| `decisions.html` | **No — incomplete** | Missing decision 0013 / D-048–D-054 |
| `concepts/crew.html` | **Partly (new)** | `Badge` conflates policy Grant (verb/scope) with dispatch grant (epoch/memberSet); `Squad` described as group; effects caveat missing |
| `concepts/auction.html` | **Partly (new)** | Badges with verb/scope/epoch, effects/errands, view redaction, and auction fixtures are not yet normative; "bid below minimum rejected before staging" is not specified |
| `concepts/runtime-visual.html` | **Mostly (new)** | Good effects caveat and phase descriptions; vocabulary list omits Composite definitions; value "stabilise" wording; deterministic budget not mentioned |
| `concepts/relationships.html` | **Partly** | Owner still only implicit `mutate`/`run`; "`run` on orchestrator" not expressible in `EntityRef` scope; grant/epoch conflation |
| `performance/*.html` | **Yes structurally** | Requirement IDs updated; no stale alias/scope/geometry JSON spotted; relies on the still-open performance-analysis/open items |
| `foundations/*.html` | **Acceptable as theory** | Clearly marked proposals for effects/capabilities/canonicalisation; foundations/blockies still calls "decision log" authoritative rather than specs; no stale requirement IDs after renumber |
| `index.html` | **Partly** | Diagram lacks Composite definitions; status callout says this guide overrides old docs ("this guide is current") instead of specs being normative; missing specs list undercounts |

### B2. Detailed page findings

**L-01 `concepts/ontology.html` — stale entity count and missing Composite definition.**
Lines 15, 25–28, 46–53, 87–89, 202, 222: "four kinds of thing", "one of the two definitions",
"C-1 lists definitions among the four kinds". C-1 now says three runtime kinds plus three
definition kinds. The diagram and entity table omit Composite definitions. Update the heading,
diagram, table, the "entity vs definition" table (add a Composite definition row), and check
answers to teach three runtime kinds + three definition kinds.

**L-02 `glossary.html` — stale entries and missing entries.**
- `definition` (lines 96–98): "Two kinds" → three kinds, add Composite definition.
- `epoch` (lines 125–127): currently "counter on a manager designation"; now a monotonic
  `Composite.designationEpoch`, carried by `Run.grant.epoch`.
- `alias` (lines 24–26): single "points at a member's port or fold"; add Brain/Member direct
  binding lists (`refs`), nested public aliases, fan-out, event fan-in, no Part.
- `effect` (lines 116–119): "Requested by a reducer"; spec has no effect protocol yet and
  layers says step returns effects; caveat/align with BFX once written.
- `grant` (lines 147–148): conflates role grants (verb + scope) with dispatch grant
  (`composite`, `epoch`, `memberSet`); split the two meanings.
- `blocked` (lines 49–51): only computation sense; C-29 also uses `blocked` for a Run waiting on
  a human. Add both or rename one (R-047).
- `fold`: add that it selects direct role `member` children, never Brain or Part (BCS S-42).
- Missing entries: Composite definition, geometry descriptor, designation epoch, placement scope
  derivation; `template` should say Composite definition.

**L-03 `index.html` — model diagram, normative hierarchy, status.**
The diagram at lines 38–50 says definitions are "Blueprints and process definitions"; add
Composite definitions. Lines 162–163 say "none of them overrides another", but line 182 says
"Where the old v0.1 documents disagree with this guide, this guide is current." Make the
hierarchy explicit: decisions explain why, specifications own normative meaning, schema owns
shape, the guide follows them. The "Three things still unwritten" callout lists effects,
canonical encoding, and an ontology glossary, but there are also no current BTS, value
stabilisation, or wire/transaction/operation protocol documents; either update the list or add
a "see reviews/0002" pointer.

**L-04 `concepts/composites.html` — role terminology, aliases, template shape, folds.**
- "The four roles" heading and table (lines 95–104) count Manager as a role, while the callout
  immediately below says Manager is a Run role and S-27 says management is a designation, not a
  role. Rename to "Three membership roles and one designation".
- Aliases (lines 146–169) show single-source arrows and say "each pointing at"; reflect
  `refs` bindings (value out one; inputs and event outputs one or more), nested alias refs, and
  no Part source/target.
- Folds (lines 171–183): say direct Members only, never Brain or Part.
- Origins (lines 129–144): mention Composite definitions with local nodes/aliases/folds;
  template provenance is a local node id; saved definitions are embedded or published.
- Manager (lines 185–203): mention the designation epoch and grant invalidation on membership
  change, matching S-29/P-38.

**L-05 `concepts/space.html` — placement wording and unsupported states.**
Line 30–32 still says "relative to its nearest placed ancestor: its Composite if it has one".
C-17 now says relative to its **direct** Composite if it has one, otherwise the Frame; scope is
derived from membership and not stored. Lines 102–109 include **Backstage** ("placed in a
non-framed region") and **Aggregated** ("derived per view by LOD") — neither state exists in
BCM or the schema (Placement has transform/layer only; no non-framed region). Remove them or
mark them as future/non-normative proposals. Also add the geometry descriptor to the appearance
section (appearance is geometry + renderer package; geometry is renderer-independent).

**L-06 `concepts/example.html` — old geometry tags.**
Lines 72, 90, 184, 205 use `gauge-frame-2d`, `gauge-segment-2d`, `rounded-rect-2d`. D-052
replaces opaque geometry tags with `{kind:"rect", width, height}`. Update examples to the rect
descriptor (e.g. `geometry {kind:"rect", width:3, height:1}`) or explicitly separate renderer
style from the geometry descriptor. The rest of the example is consistent with the current
model, including `emits` in the orchestrator card.

**L-07 `concepts/types.html` — producer contradiction and overreach.**
- Line 206 says "A value output declares exactly one producer"; line 305 quoting C-34 says
  "may declare `producer`", and the schema allows omission (R-040). Fix after the spec decision.
- Line 266 says a reducer may "request effects, or dispatch to a member". Specs only allow a
  Run holding `composite.dispatch` to dispatch; reducers are not granted dispatch, and effects
  are not normative yet. Remove dispatch from reducer description and caveat effects.
- Line 225 "Can call outside? yes, through effects after commit" likewise should point to the
  unwritten effects protocol.
- Line 300 quoting C-3 omits "at least one non-Brain child"; add it.
- Line 303 quoting C-33 omits the geometry descriptor definition; update.

**L-08 `concepts/relationships.html` — owner verbs and run scope.**
Lines 165–167 say the file holder has implicit `mutate` and `run`; C-57 now grants all four
(`deliver`, `read`, `mutate`, `run`). Line 148 gives the agent "`run` on orchestrator"; the
policy schema's `EntityRef` scope only admits `{blockie}` or `{composite}`, not a Run id. Either
change the example to a host Blockie scope or define how `run` scopes resolve Runs (R-025).
The grant row `manager Run | composite.dispatch` is fine conceptually but should distinguish
the dispatch grant from a role grant (L-02).

**L-09 `concepts/runtime.html` — effects and failure semantics ahead of spec.**
The effects section (lines 140–150) says a reducer may request an effect and commits it to an
outbox; the specs currently have no effect field in `P-22` and no effect spec (R-010). Compute
failure rows/answers (lines 123, 132–138, 173–176) describe output-`error` and downstream
`blocked` behaviour that is not yet normative (R-008); either add the missing BVS requirements
or label the page's behaviour as proposed. "Declared graph fixed order" (line 114) vs
`runtime-visual.html` "recompute until stable" also needs one story once BVS exists.

**L-10 `concepts/trace.html` — old vocabulary and compute failure.**
Line 195 says "the Type needs a process output"; use "Blueprint". Lines 202–205 and the
compute-failure answers assume compute errors commit and mark outputs `error` (not in current
spec; R-008). Line 42/77 etc are illustrative and fine.

**L-11 `concepts/schema.html` — table text after model changes.**
Table row `definitions` (line 35) says "pinned references and embedded Blueprints"; now it
holds Blueprints, Process definitions, and Composite definitions, published or embedded. The
"definition kind" omission row in "What is deliberately missing" should be reworded so readers
do not conclude Composite definitions are forbidden. The reduced World JSON was updated and is
schema-shaped, including `designationEpoch` and `refs`.

**L-12 `decisions.html` — decision 0013 missing.**
The page stops at D-047 (aside from D-041 near the end). Add a section for decision 0013 with
D-048–D-054: alias binding lists, Composite definitions, run event emissions, derived placement
scope, geometry descriptor, run retention/deletion, designation epoch.

**L-13 `concepts/crew.html` — grant alias conflates two records.**
Line 88 maps `Badge` to "Grant: authority for a verb on a scope, with an epoch". Schema `Grant`
has `verb` + `scope` only; `DispatchGrant` has `composite` + `epoch` + `memberSet` and no
verb/scope. Either define a general grant epoch in the spec (a new decision, not a guide edit)
or map the alias to both: "Badge = Grant (verb + scope); the Captain's Badge = dispatch grant
with epoch and memberSet". Line 79 calls a Composite "a group" — spec stresses it is a
multi-cell widget, not a loose group. Effects (`Errand`) need the same open-protocol caveat
used in `runtime-visual.html`.

**L-14 `concepts/auction.html` — rich story outruns the normative model in several places.**
- Badges with verb/scope/epoch (lines 91, 177, 219): same conflation as L-13; only
  `composite.dispatch` has an epoch in current schema/spec. `payment.authorize` and view badges
  are not in the schema's four verbs/scopes.
- Conformance claim (lines 163–166) says fixtures cover auction scenarios; `schema/` has only
  `trace-a.json` and prose vector lists, no auction fixtures/vectors. Mark as target examples
  rather than existing fixtures.
- Effects/Errands (lines 297–341), idempotency, timeout, duplicate result handling: described
  in detail but BFX is not written. Add an explicit "design direction, protocol open" callout
  as `runtime-visual.html` does, or wait for BFX.
- View redaction (lines 157–158, 365–378, 489): views, grants, and redaction are described in
  D-024/BCM only at a high level; there is no normative BPR/session spec. Label as illustration.
- "A bid below the minimum is rejected before staging" (lines 233–234, 479): BPS P-27 validates
  payload/authority/revision, then stages and runs reducers; there is no normative
  domain-precondition hook that rejects before staging unless the event validates in a
  workspace transaction. Reconcile with BPS or phrase it as reducer validation.
- "One Composite per Piece" (line 151) ties to R-039 wording; update to "one Composite per
  entity" once fixed.
- `timerExpired` emitted event (lines 263, 288): now covered by D-050 `emits`, good; add any
  event routing details once R-014 is resolved.

**L-15 `concepts/runtime-visual.html` — close, small updates.**
Line 217 says agents can author new `Blueprints` and `Process definitions`; add `Composite
definitions` (D-049). "Recompute until the result stabilises" follows one mental model, while
`runtime.html` says the declared graph has fixed order and performance pages recommend
topological stabilisation; align once BVS exists. Effects are correctly caveated at lines
284–286. No stale schema fields found.

**L-16 `concepts/processes.html` — mostly aligned.**
Host contract now includes `emits`; step-result table follows P-22 (including outcome
`cancelled`, which conflicts with P-10/P-40 until R-037 is resolved). `external_service`
"wakes when an effect completes" anticipates missing BFX; add a caveat or link to the open
effects item. The concrete orchestrator code now has `emits`, but its narrative still says
"publishes one value" — fine as unused capability, or label as empty.

**L-17 `concepts/trace-run.html` — aligned after the D-054 edits.**
Manager, grant (`epoch`), and `designationEpoch` values are consistent with the model; terminal
commit shows epoch 1 → 2 and grant removal. Only dependency: "stale epoch could still dispatch"
is fine; no stale fields found.

**L-18 `foundations/*.html` — acceptable as theory, one framing nit.**
`foundations/blockies.html` line 22 says "the decision log remains authoritative"; the docs
README says specifications own normative meaning (decisions explain why). Adjust wording to
"specifications are normative; decisions record why; this page proposes directions". The
effects/capability prose is explicitly a proposal and matches the open items. Foundations
glossary's capability entry ("grant with verb, scope, and epoch") describes the proposal/manager
capability; clarify ordinary policy grants currently have no epoch.

**L-19 `performance/*.html` — structurally aligned.**
All requirement citations were updated after the S renumbering and resolve via the check script.
No stale `"ref"`, `"scope"` placement JSON, or old geometry tags were found in these pages.
They still describe effects, fixpoint stabilisation, and canonical encoding as open/proposed,
which matches the current state.

---

## Recommended order of work

1. **Finish the learning-material sync for the core pages** (L-01–L-08, L-11, L-12, L-15):
   ontology entity count, glossary, index diagram/hierarchy, composites roles/aliases,
   space placement/state table/geometry, example geometry tags, types producer/reducer claims,
   relationships owner verbs/run scope, schema table text, decisions 0013.
2. **Decide the remaining P1 spec seams before adding more teaching detail**: R-039 (C-39),
   R-040 (producer), R-041 (budget/yield), R-042 (epoch/grant exception), R-043 (template
   parameters), R-044 (executable fixtures), R-045 (FSM cleanup).
3. **Write the missing normative specs** in order of dependency: BTS (R-007), BVS (R-008),
   deterministic metering/scheduler/event rules (R-009, R-013, R-014), BFX (R-010), then BPR
   (R-017) and canonical encoding (R-033). Until then, label the corresponding guide sections
   as design directions, not current protocol.
4. **Bring `crew` and `auction` in line with whatever BFX/BPR decide** (L-13, L-14): fix the
   Badge mapping now; add design-direction caveats for Errands/Lenses and replace the auction
   fixture claim with a "target vectors" list.
5. **Extend `scripts/check_specs.py`** with guide-drift guards: stale terms (`four kinds`,
   `two definitions`, `Type package` in living pages), removed schema fields (`"ref"`, placement
   `"scope"`, old geometry string tags), and missing decision 0013 in the decisions page.

## Resolution log

- **Spec seams (R-039–R-047)** — resolved by decision 0014 (D-055–D-066) and applied to
  BCM/BPS/BCS, the schema, minimal model, example, conformance vectors, and FSM inventory.
- **Guide sync (L-01–L-15, L-18)** — core concept pages, glossary, index, example geometry,
  schema table text, decisions page (0013 and 0014), crew/auction design-direction caveats,
  runtime-visual definitions, and the foundations framing were updated. `decisions.html` now
  covers D-048–D-066.
- **Guide-drift guards** — the conformance suite checks stale concept-page patterns and
  decision-log coverage.
- **Second follow-up (decision 0015, D-067–D-071):** added BTS, BVS, BFX, BPR, and BENC draft
  specifications; multi-entity authority scopes; step idempotency; definition resolution and
  versioning; canonical encoding; effect declarations and completion envelopes; executable schema
  mutation manifest plus positive template examples.
- **Third follow-up (executable conformance):** added `scripts/validator.py` with
  `fixtures/validator-mutations.json` covering VAL-001–043, `scripts/runtime_harness.py` with
  `scripts/check_runtime_vectors.py` covering RT-A/B/C/D/E/V, and `scripts/document_ops.py` with
  `scripts/check_operation_vectors.py` covering OP-1…OP-4 (`save_as`, `instantiate`, `fork`,
  operation authority). Remaining: real JS/WASM adapter modules, auction fixtures, formal
  ratification, and A1/A2 repositories.
- **Fourth follow-up (TypeScript + Effect conformance):** replaced the Python reference harness
  with `conformance/` (Effect Schema for BTS types, strict JSON, Effect-based test suite and
  Ajv schema checks). Added `fixtures/benc-vectors.json` with normalisation, rejection, type and
  definition-digest vectors; ported schema/validator/runtime/operation and document-drift checks
  to TypeScript with parity across all previous vectors. Python scripts removed; CI runs
  `pnpm check`. Remaining as above.
