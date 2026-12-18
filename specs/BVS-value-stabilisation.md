# BVS — Blockies Value Stabilisation

**Version:** 0.1.0-draft
**Status:** Proposed. Normative once ratified.
**Derived from:** decisions 0001–0015, F-19, D-020, D-021; `schema/0001-minimal-model.md`.
**Depends on:** BCM (ports, connections, derivations), BTS (types, equality), BPS (phases).

## 1. Normative language

Requirements are numbered `V-n`.

## 2. Pure functions

**V-1.** A Blueprint `compute` is a pure function of the Blockie's state, configuration, and
resolved value inputs. It returns values for declared `producer: compute` outputs only. It MUST
NOT read placement or geometry, other entities, host environment, ambient time, or randomness; it
MUST NOT change state, emit events, request effects, or dispatch.

**V-2.** A Blueprint `reduce` is a pure function of state, configuration, and one delivered event.
It returns the complete next Blockie state and optional emitted events for declared event outputs.
It MUST NOT read other entities or ambient inputs, wait, dispatch, or call outside. Dispatch
belongs only to a Run holding a dispatch grant (BPS P-36).

**V-3.** A reducer throw/trap, invalid next state, or undeclared/mistyped output is a contract
violation: the transaction aborts and commits nothing.

**V-4.** A compute throw/trap, or a compute evaluation that exceeds its deterministic evaluation
limit, marks **every** compute output of that Blockie `error` and the transaction commits. A
compute that returns an undeclared output, wrong type, or invalid value is a contract violation:
the transaction aborts.

**V-5.** A fold is pure and declarative; it uses no user code, no process, and no shared state.

## 3. Value dependency graph

**V-6.** The declared value dependency graph has nodes for value outputs (compute and process),
folds, and value inputs. Edges follow connections, alias bindings, and fold selections outward-in
through nested Composites. The graph MUST be acyclic; a cycle involving value edges rejects the
document at validation (C-40).

**V-7.** A compute output depends on the Blockie's state, configuration, and connected/aliased
value inputs. A process output depends on the attached Run's step result and is `unavailable` while
the host is vacant (C-32). A fold output depends on its selected Member value outputs.

**V-8.** Reducers and compute MUST NOT observe placement or geometry (C-23). The semantic snapshot
excludes the placement table.

## 4. Value phase evaluation

**V-9.** Value resolution is staged: an input reads the staged output of the current transaction
when the source is affected by the transaction, otherwise the base committed generation (D-021).
Reducers do not observe derived values (BPS P-28).

**V-10.** The value phase evaluates only the dirty closure of nodes affected by this transaction's
state, config, process-output, or connection changes, in a deterministic topological order with
ties broken by node id bytewise. Each node is evaluated at most once per transaction; there is no
fixpoint loop and no re-evaluation of equal output (T-18).

**V-11.** Process outputs published by a step in this transaction are staged before the value
phase, so downstream computes and folds in the same transaction see them. Runs never observe a
value change in the transaction that produced it (BPS P-33/P-34).

**V-12.** An output has exactly one runtime status: `available`, `unavailable`, `stalled`, or
`error`:
- a process output is `unavailable` when its host is vacant;
- a compute output is `error` when its compute failed (V-4);
- an output whose required input is `error`, `unavailable`, or `stalled` is `stalled` and its
  function is not evaluated;
- otherwise a computed/published output is `available`.

**V-13.** A non-available input never falls back to a default, null, zero, or stale value.
Stalled and error propagate downstream without fabricating a value. A status change always
propagates even if no value changed (T-19).

**V-14.** A compute output is evaluated only when its Blockie state, config, or an input value or
status changed since the committed generation (equality gated per T-18).

## 5. Folds

**V-15.** A fold selects direct children with role `member` only — never the Brain or a Part. Its
selection is either `all` (every direct Member, ordered by entity id bytewise) or an explicit list
(ordered as listed). A nested Composite contributes its public alias value.

**V-16.** Fold operations:

| `op` | Operand requirement | Result |
|---|---|---|
| `sum` | `integer`, `number`, or `decimal`; all selected same type | same type |
| `count` | any value type | `integer` |
| `min`, `max` | ordered type: `integer`, `number`, `decimal`, `string`, `date`, `time`, `datetime`, `duration`; all same type | same type |
| `collect` | any value type; all selected same type | `array<operand>` |

Explicit `resultType` MUST equal the derived result type.

**V-17.** A fold with zero selected Members is valid only when `emptyValue` is declared and
validates against `resultType`; its result is `emptyValue`. Otherwise zero selection rejects during
validation (S-44).

**V-18.** If any selected Member output is `unavailable`, `stalled`, or `error`, the fold result is
`stalled`. There is no partial aggregation.

**V-19.** Revalidation on membership changes follows BCS S-43; explicit repair follows S-40/S-43.

## 6. Determinism and termination

**V-20.** The value phase terminates in one topological pass because the value graph is acyclic
(V-6). Two engines given the same committed generation, staged state, and configuration MUST
produce the same values and statuses.

**V-21.** Compute/reducer evaluation is deterministic and independent of wall-clock time. Any
evaluation budget is deterministic (fuel/instructions), and an evaluation hitting its limit follows
V-4.

## 7. Conformance

An implementation claiming BVS conformance MUST: enforce pure-function inputs and outputs; reject
value cycles; evaluate the dirty closure topologically once per transaction; implement the status
table without fallback; implement fold operators, ordering, emptyValue, and stall propagation; and
pass the BVS runtime vectors.

## 8. Not owned here

Type grammar/equality/assignability (BTS). Event/process scheduling (BPS). Composite membership
(BCS). Canonical byte encoding (BENC).
