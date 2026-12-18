# 0014 — Closing the remaining specification seams

**Date:** 2026-12-18
**Status:** Accepted
**Builds on:** 0001–0013
**Source:** `reviews/0003-spec-and-guide-review.md` (R-039–R-047)
**Amends:** BCM C-14, C-16, C-18, C-29, C-34, C-39, C-41, C-50; BPS P-1, P-18, P-22, P-23,
P-25, P-29, P-31, P-40, and adds P-46–P-49; BCS S-6, S-29, S-40, S-43, operation table, validation;
`architecture/fsm-inventory.md`; schema and minimal model.

## D-055 — Value outputs must declare a producer

The schema, C-34, and D-017 disagreed: C-34 said a value output MAY declare `producer`, while
D-017 and the field guide said it declares exactly one. A value output with no producer has no
defined origin. `producer` is now required on every value output and remains illegal on any
other port.

## D-056 — One Composite per entity, not per Blockie

C-39 said "at most one direct Composite per Blockie", while BCS S-8 and the validation vectors
applied the rule to both Blockies and nested Composites. The invariant is restated for any
entity that can be a member.

## D-057 — Deterministic metering replaces wall-clock limits

A1 is deterministic and has no ambient time, but `limits.ms` and the phrase "exceeds time" made
a Run's outcome depend on the machine. Process-definition limits are now:

```ts
limits?: { fuel?: integer; memory?: integer; maxYields?: integer }
```

- `fuel` is deterministic instruction/energy units; exhaustion before a result yields: no state
  or output from that attempt is applied, and the Run returns to `queued` for a later transaction.
- `memory` is deterministically metered pages; exceeding it is a run-local failure.
- `maxYields` bounds consecutive yields; exceeding it is a run-local failure.
- Host wall-clock guards are outer safety measures only; they MUST NOT commit a different Run
  outcome for the same World and inputs.

`steps` and `ms` are removed from the normative limit shape. A step that returns without an
outcome or wait is the normal yield/continue case (D-039); F-02's `yielded` state is real and is
not a failure.

## D-058 — Display status has an explicit precedence and acknowledgement lifecycle

C-29 is ordered so no row overlaps:

| Registry | Display |
|---|---|
| non-terminal | `working` (`queued`, `running`, `cancelling`), `blocked` (`waiting` on a human reason), `idle` (other `waiting`), `paused` (`suspended`) |
| `succeeded`, `cancelled`, `failed` unacknowledged | `done`, `cancelled`, `error` |
| terminal, `ack` is `acknowledged` or `expired` | none |

`acknowledged` and `expired` are both settled. Acknowledgement applies only to terminal Runs:
a terminal Run starts `unacknowledged`; a host acting for an authorised actor may mark it
`acknowledged`, or host policy may mark it `expired` after a declared TTL. Non-terminal `ack`
carries no display meaning.

## D-059 — Stored authority records are an explicit exception to C-14

`Composite.designationEpoch` and the materialised `Run.grant` (including `epoch` and
`memberSet`) are durable authority state, not derived projections. C-14 now names this
exception. A designation epoch starts at 0, increments on every designation change (designate,
handoff, clear, dissolve, and load-time repair of a dangling designation), and a Run MUST NOT
hold a grant for a Composite that has no designation naming that Run.

## D-060 — Templates have no invocation parameters in 0.x

`instantiate` listed "parameters valid" as a precondition, but `CompositeDefinition` declared no
parameters or binding. In 0.x a template node carries its own optional initial configuration and
otherwise uses the Blueprint defaults; there are no per-instantiation parameters. Conditional
nodes, repeated nodes, and parameter binding remain deferred.

## D-061 — Cancellation is not a step outcome

A step outcome is `succeeded` or `failed`. `cancelled` is reached only through `cancelling`:
while a Run is `cancelling`, a returning step acknowledges cancellation and the host commits
`cancelled` (preserving Run state, discarding that attempt's outputs and dispatch); otherwise
grace expiry forces `cancelled`.

## D-062 — Repair is explicit and deterministic

S-40 and S-43 said a transaction must "repair or reject" aliases and folds, which lets two
conforming engines commit different Worlds. The default is reject. A document operation may
request interface repair explicitly; that deterministic repair deletes every alias whose
binding referred to the removed child and removes removed members from explicit fold selections.
Selector (`all`) folds simply recompute. Validation load-time repair remains limited to a
dangling manager designation (D-041).

## D-063 — Event phase and process-phase emissions are bounded and routed

- Reducer-emitted events enqueue in the same event phase FIFO (no recursion). A per-transaction
  event-delivery budget bounds the event phase; exceeding it aborts the transaction with a
  resource diagnostic and commits nothing.
- `P-28` still requires the event queue to be empty before the process phase.
- A process-phase emission (Run event output or dispatch) to a claimed input may append to that
  Run's inbox and schedule it under P-30 in the same transaction.
- A process-phase emission to an unclaimed input, or through an event-output connection to a
  reducer, is queued for the next transaction. No reducer runs during the process phase.

## D-064 — Scheduler order and budgets live in an explicit runtime snapshot

Ready Runs are ordered by `(readyGeneration, runId)` ascending, with `readyGeneration` the
committed generation in which the Run became ready and `runId` compared bytewise. The ready
set, `readyGeneration` stamps, pending deferred events, per-transaction event and step budgets,
and the consecutive-yield counters are runtime state in a host runtime snapshot, never fields
of the World document (C-15). The snapshot must be durable when the host claims durable
sessions, or deterministic recomputation must produce the same order.

## D-065 — `stalled` names the computation status, `blocked` the Run display status

F-19's computation state `blocked` collided with the Run display status `blocked` (waiting on a
human). The computation/projection state is renamed `stalled`; `blocked` in C-29 means only a
Run waiting on a human reason.

## D-066 — Version wording is 0.x throughout the draft specifications

References to "0.1" as the current protocol are corrected to 0.x. The protocol string remains
`blockies/0.x`; individual specification revisions may differ (BCM 0.2, BPS 0.2, BCS 0.3).

## Consequences

- Schema, minimal model, example, and conformance vectors updated (`producer` required; limits
  shape; new vector for missing producer and grant-without-designation).
- FSM inventory cleaned: F-02 budget/yield aligned; F-15 stale note removed; F-16 connection
  state/provenance corrected; derived projections no longer cite withdrawn F-08.
- Field guide: core pages synced to the current model; new pages carry explicit design-direction
  caveats where they touch unwritten BFX/BPR features.
