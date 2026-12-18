# 0002 — Conformance fixtures

**Status:** Ratified with the 0.x specifications (decision 0016)
**Schema:** `blockies-0.schema.json`
**Source vectors:** `traces/0001-reference-traces.md`

Three levels, reported separately. A schema pass says nothing about runtime conformance.

| Level | What it proves |
|---|---|
| `schema` | The document has the canonical shape |
| `validator` | Cross-references, types, membership, aliases, cycles |
| `runtime` | Reducers, steps, phases, commit, publication |

`examples/trace-a.json` is the grouping-origin example; `examples/template-gauge.json` carries a
positive Composite definition; `examples/template-origin.json` is a positive template-origin
Composite; `examples/auction-midnight.json` is the auction scenario World (nested lot/desk
Composites, Captain dispatch grant, payment effect, role-scoped bidding, lot state with
minimum bid / anti-sniping closesAt / lastBidStatus).
`fixtures/benc-vectors.json` carries the canonical-encoding vectors.

## Schema vectors

**Positive:** `examples/trace-a.json`, `examples/template-gauge.json`, and
`examples/template-origin.json` validate against `blockies-0.schema.json` with zero errors.

**Negative** — each must be rejected by the schema alone. These mutations are executable: they
are encoded in `fixtures/schema-mutations.json` relative to `examples/trace-a.json`, and
`conformance/test/validator.test.ts` asserts every one is rejected by Ajv (JSON Schema 2020-12)
and every positive example is accepted.

| ID | Mutation | Rejected because |
|---|---|---|
| SCH-001 | A fold ref on an `event` alias | Fold refs are `value`/`out` only (D-026) |
| SCH-002 | `producer` on a value input port | Producer applies to value outputs only (D-017) |
| SCH-003 | A run in `waiting` with no `wait` | Wait condition is required when waiting (F-21) |
| SCH-004 | A run in `running` that carries `wait` | Wait is legal only while waiting |
| SCH-005 | A `placement` field on a Blockie | Placement lives in its own table (D-013) |
| SCH-006 | `interface_mode` on a Composite | Deleted as redundant (D-018) |
| SCH-007 | A `scope` field on a placement | Scope is derived from membership (D-051) |
| SCH-008 | A `value`/`out` alias with two `refs` | Public value output has exactly one binding (D-048) |
| SCH-009 | An alias with an empty `refs` list | Alias has at least one binding (D-048) |
| SCH-010 | A `brain` template node pointing at a Composite definition | Brain and Part nodes are Blueprint nodes (D-049, S-6) |
| SCH-011 | A geometry descriptor missing `width` or with non-positive size | Geometry is `{kind:"rect", width, height}` with positive dimensions (D-052) |
| SCH-012 | A value output port with no `producer` | Value outputs require exactly one producer (D-055, C-34) |
| SCH-013 | A Process definition limit using `ms` or `steps` | Normative limits are deterministic `fuel`, `memory`, and `maxYields` (D-057) |
| SCH-014 | An effect declaration missing `completionPort` | BFX effect declarations require request, result, completionPort (E-1) |
| SCH-015 | A non-boolean `step.idempotent` | Step idempotency is a boolean (D-068) |

Executable mutation manifest: `schema/fixtures/schema-mutations.json`.

SCH-005, SCH-006, and SCH-007 are regression tests for the ontology: if any ever passes, a
retired or derived concept has been reintroduced.

## Validator vectors

| ID | Given | Expected |
|---|---|---|
| VAL-001 | A placement key that is not in `blockies` or `composites` | Reject |
| VAL-002 | An alias whose binding is not a direct child | Reject |
| VAL-003 | `run.host` naming a missing Blockie | Reject |
| VAL-004 | A manager run whose host is not a direct Brain/Member | Reject |
| VAL-005 | A manager run that is not occupied | Reject |
| VAL-006 | An alias naming a port the child's Blueprint does not declare | Reject |
| VAL-007 | A connection whose `from` endpoint is an input | Reject |
| VAL-008 | A connection whose endpoints differ in kind or fail assignability | Reject |
| VAL-009 | Two aliases with the same id | Reject |
| VAL-010 | A fold selecting a Member without the declared port | Reject |
| VAL-011 | A Blockie whose Blueprint is unresolvable or digest-mismatched | Reject |
| VAL-012 | A membership cycle, or a member with two parents | Reject |
| VAL-013 | A connection addressing a child port from outside its Composite | Reject |
| VAL-014 | A run whose `host.claims` names an input the Blueprint does not mark claimable | Reject |
| VAL-015 | A run whose `host.publishes` names a port not marked `producer: process` | Reject |
| VAL-016 | A dispatch target outside `grant.memberSet`, or a Part | Reject |
| VAL-017 | `presentation.body` naming something that is not a direct child | Reject |
| VAL-018 | `presentation.renderer` resolving to a Blueprint instead of a renderer package | Reject |
| VAL-019 | A grant whose scope names a child port from outside its Composite | Reject |
| VAL-020 | Two roles with the same id | Reject |
| VAL-021 | A grant scope combining two forms, such as `world` and `entities` | Reject (schema) |
| VAL-022 | A Composite with no `role: "brain"` member | Reject |
| VAL-023 | A Composite with two `role: "brain"` members | Reject |
| VAL-024 | A `role: "brain"` member whose `entity` is a Composite | Reject |
| VAL-025 | A `role: "part"` member whose `entity` is a Composite | Reject |
| VAL-026 | A `role: "part"` Blockie hosting an active Run | Reject |
| VAL-027 | An alias, fold, or dispatch target naming a Part | Reject |
| VAL-028 | A Composite with a Brain and no other child | Reject |
| VAL-029 | `host.emits` naming a non-event port or a port the Blueprint does not declare | Reject |
| VAL-030 | A run grant whose `epoch` differs from the Composite's `designationEpoch` | Reject |
| VAL-031 | A template-origin Composite whose membership changed without a fork | Reject |
| VAL-032 | An alias binding whose target port kind does not match the alias kind | Reject |
| VAL-033 | A fold selecting the Brain or a nested child's internal port | Reject |
| VAL-034 | Duplicate alias ids or duplicate local node ids in a Composite definition | Reject |
| VAL-035 | A Composite definition whose node ref is missing or whose alias sources a non-existent node | Reject |
| VAL-036 | A template-origin Composite with provenance that does not match its pinned definition | Reject |
| VAL-037 | A Run holding a grant for a Composite whose designation does not name that Run, or a stale grant epoch | Reject |
| VAL-038 | A membership removal that breaks an alias or explicit fold without explicit interface repair | Reject |
| VAL-039 | An effect completionPort not declared claimable on the host Blueprint, or not in `host.claims` | Reject at attach (BFX E-2) |
| VAL-040 | An unresolved, duplicate-ambiguous, or digest-mismatched `DefRef` | Reject (BCM C-59, BPR B-21) |
| VAL-041 | A multi-entity command missing a required grant on one affected entity | Reject at boundary (BCM C-58, BPR B-9/B-11) |
| VAL-042 | A value-dependency cycle through connections/aliases/folds | Reject (BVS V-6) |
| VAL-043 | A fold whose explicit `resultType` does not match its derived result type | Reject (BVS V-16) |

Executable validator vectors: `fixtures/validator-mutations.json`, run by
`conformance/src/validator.ts` (`validateWorld`, `authorizeCommand`) and asserted by
`conformance/test/validator.test.ts`. VAL-041 is a command-authority vector; the rest are document
mutations of `trace-a.json`, `template-gauge.json`, or `template-origin.json`.

## BENC vectors

`fixtures/benc-vectors.json` is the language-neutral canonical-encoding suite, executed by
`conformance/test/benc.test.ts` against `conformance/src/benc.ts`:

- **Normalise** — type-directed canonical data forms and JCS bytes for decimals, bytes, dates,
  times, datetimes, records, maps, tuples, unions, enums, literals, unknown values, UTF-16 key
  ordering, ECMAScript number formatting and signed 64-bit integers. Each vector also checks N-3
  idempotence.
- **Reject** — invalid decimals/bytes/date-time values, strict JSON duplicate keys, lone
  surrogates, non-finite numbers, union/record/array/tuple type failures and i64 range errors.
- **Reject types** — malformed BTS type expressions checked through Effect Schema.
- **Digests** — definition digests omit the top-level `digest`, ignore field order, retain nested
  `DefRef` digests, and hash non-ASCII strings as raw UTF-8.

## Runtime vectors

Each vector names a starting document, one stimulus, and the committed generation. Stimuli are
events; the harness normalises traces so ordering is comparable.

### RT-A-1 — the button

```
given   examples/trace-a.json
when    event press → C.press, actor = audience, grant = deliver press on C.press
then    R1.status      = waiting (reason inbox)
        R1.inbox       = []
        R1.state       = true
        computerM.result = true
        C.lit          = true
        lamp.shown     = true
        lamp.state     = false        (no reducer, unchanged)
        generation     = +1
```

### RT-A-2 — the manager fails

```
given   the state after RT-A-1
when    event press → C.press, and the step throws
then    R1.status        = failed
        R1.ack           = unacknowledged   (display: error)
        computerM        = vacant
        computerM.result = unavailable
        C.manager        = absent
        C                = still assembled  (members remain)
        C.lit            = unavailable
        lamp.shown       = stalled
        generation       = +1, all of the above in ONE generation
```

The single-generation assertion is the test for IR-004. A harness that observes an intermediate
state where `C.manager` exists but `R1` is terminal has failed.

### RT-A-3 — unauthorised delivery

```
given   world_trace_a with policy: role audience may deliver only on C.press
when    event press → C.press from a principal bound to no role
then    rejected before staging
        generation unchanged
        no reducer invocation and no step in the trace
```

Authority is checked once, at entry (D-044). A rejected delivery must leave no partial trace.

### RT-B-1 — delegate

```
given   manager R1 with grant memberSet {W1, W2}
when    event task → C.task, and the step dispatches { to: W2 }
then    R1 steps exactly once
        the dispatch event has a new id and causation = the task event
        W2.inbox consumed, RW2 steps exactly once
        W2.out changes; R1 is NOT re-run in this transaction
        generation = +1
```

### RT-B-2 — completion

```
given   the state after RT-B-1, with W2.out wired to computerM.in
when    RW2 emits completed → R1.inbox
then    R1 steps in a LATER transaction
        generation = +1
```

### RT-C-1 — supervisor reads

```
given   S standalone, inputs wired to C_A.lit and C_B.lit
when    event watch → S.watch
then    the step receives both values as declared inputs
        no Composite authority is exercised
        S remains standalone
```

### RT-C-2 — wake on change

```
given   the state after RT-C-1
when    C_A.lit changes in transaction N
then    R_s is scheduled for transaction N+1, never N
        the step reads one coherent generation
```

### RT-E-1 — effect completion in a later transaction

```
given   a Run with a declared effect `payment.authorize` and granted effect set
when    a step returns effects [{name:"payment.authorize", request, idempotencyKey}]
then    transaction commits outbox entry atomically
        effect executes only after commit
        completion event arrives on completionPort in a later transaction with effectRequest id
        claimed input appends to the requesting Run's inbox
```

### RT-E-2 — duplicate completion

```
given   the completion from RT-E-1 already committed
when    the adapter redelivers the same completion request id
then    host acknowledges without a second inbox append or reducer invocation
```

### RT-E-3 — ungranted effect

```
given   the host has not granted `payment.authorize`
when    a step requests it
then    contract violation: transaction aborts, no outbox entry, previous generation remains
```

### RT-V-1 — compute error stalls downstream

```
given   gauge brain compute throws on a valid input
when    a transaction updates its count input
then    transaction commits; gaugeBrain compute outputs are `error`
        downstream compute/fold consumers become `stalled` with no fallback value
```

### RT-D-1 — nested

```
given   Company with nested Finance, each with its own manager
when    event refresh → Company.refresh, and the parent manager dispatches to Finance
then    the event arrives at Finance's public alias, never an internal port
        Finance's manager steps; Company.revenue updates
        the boundary view reports Company, never Finance member ids
        generation = +1
```

## Auction vectors

`schema/examples/auction-midnight.json` is executed by `conformance/test/auction.test.ts`:

- **AU-1 valid bid** — a `bidder`-role event on the public `lot42Widget.bid` alias updates the lot
  state and publishes `price` through nested aliases (`lot42Widget.price`, `auctionDesk.price`).
- **AU-2 unauthorised delivery** — an `audience` or role-less principal cannot deliver the bid
  endpoint; a bidder cannot deliver the Captain's private `tick` port.
- **AU-3 low bid** — a bid below the minimum is committed as a no-op with `lastBidStatus: "too_low"`
  and leaves the high bid and count unchanged.
- **AU-4 minimum increment** — after a high bid, the next minimum is `highBid + minIncrement`;
  bids below it are rejected while the exact increment is accepted.
- **AU-5 anti-sniping** — a bid outside the 30-tick window does not extend `closesAt`; a bid at the
  exact boundary (`closesAt - 30`) extends it by 30 ticks.
- **AU-6 closed lot** — a bid on a sold or unsold lot is committed as `lastBidStatus: "closed"`
  without changing the high bid or count.
- **AU-7 Captain dispatch** — the auctioneer tick dispatches through the public `bid` alias of the
  granted member lot, never an internal port.
- **AU-8 stale or missing grant** — a stale `designationEpoch` or a membership change invalidates
  the document at validation; a runtime dispatch outside `grant.memberSet` aborts the transaction
  with `E_CONTRACT`, leaving generation, state and outbox unchanged.
- **AU-9 payment effect** — a granted `payment.authorize` effect commits the outbox atomically,
  delivers its completion in a later transaction (publishing `settled`), and ignores duplicate
  completions; an ungranted effect aborts the transaction with no outbox entry.
- **AU-10 declined payment** — an error completion commits `settled: false` in the value phase.
- **AU-11 public lens** — `A3 host` view projection hides lot internals, bidder state, runs and
  policy outside the view's entity set (`host/test/auction-view.test.ts`).

## Operation vectors

`conformance/test/operation-vectors.test.ts` executes BCS template operations via
`conformance/src/document-ops.ts` and validates the resulting Worlds with both the reference
validator and JSON Schema:

- **OP-1 `save_as`** — a grouping saves to an embedded Composite definition with local nodes,
  roles, Blueprint refs, initial config, alias/fold/presentation rewrites, and no child identities;
  saving a template-origin Composite rejects.
- **OP-2 `instantiate`** — fresh Composite/Blockie IDs, pinned definition, memberMap, template
  provenance, node config, rewritten aliases/presentation/placement; missing definition rejects;
  also instantiates a definition saved from `trace-a`.
- **OP-3 `fork`** — template origin becomes grouping, provenance rewritten, definition/memberMap
  dropped, child identities/roles/interface preserved; forking a grouping rejects.
- **OP-4 authority** — `mutate` on a Composite authorises `save_as`; instantiate outside a parent
  requires world `mutate`.

## Deliberately not fixtures

- Renderer output, LOD, aggregation of runs, animation.
- Camera behaviour and viewport framing.
- Presentation metadata.
- Effect execution timing (post-commit, not deterministic).

These belong to A4 and A3. A runtime vector that asserts on pixels is testing the wrong layer.

## Harness contract

```
validate_schema(document)                        -> valid | invalid + path
validate_world(document)                         -> report
submit_event(world, event, actor_grant)          -> transaction_result
read_committed(world)                            -> generation snapshot
read_trace(transaction)                          -> ordered phase events
```

Executable implementations of the harness for this repository live in `conformance/`, a
TypeScript + Effect workspace. The JSON fixtures remain the language-neutral contract; the
TypeScript package is the reference oracle:

- `conformance/src/strict-json.ts` — strict JSON parser/DOM preserving 64-bit integers and
  rejecting duplicate keys, lone surrogates and non-finite numbers.
- `conformance/src/bts.ts` — BTS type expression grammar modelled with Effect Schema.
- `conformance/src/benc.ts` — pure BENC canonical data forms, JCS bytes and definition digests.
- `conformance/src/validator.ts` — `validateWorld`, `authorizeEvent`, `authorizeCommand`.
- `conformance/src/document-ops.ts` — reference `saveAs`, `instantiate`, `fork`.
- `conformance/src/runtime-harness.ts` — deterministic reference runtime harness with real
  JavaScript step/reducer/compute functions standing in for adapter modules.
- `conformance/test/*.test.ts` — runs BENC, SCH, VAL, OP, RT, auction scenario, requirement/reference,
  schema and guide-drift checks via `pnpm check` (or `pnpm --dir conformance check` from the docs root).

Traces must exclude wall-clock time, thread ids, and memory addresses. Event ids, route ids,
run ids, entity ids, and generation numbers are retained.
