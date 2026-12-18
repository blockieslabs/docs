# 0013 — Model corrections from the specification review

**Date:** 2026-12-18
**Status:** Accepted
**Builds on:** 0001–0012
**Source:** `reviews/0002-spec-review.md` (R-002, R-003, R-004, R-005, R-006, R-011, R-015, R-021)
**Amends:** D-015, D-022, D-033, D-035, D-047; BCM C-1, C-5, C-11, C-17, C-31, C-33, C-41, C-42;
BPS P-1, P-3, P-11, P-19, P-22, P-38, P-42; BCS (renumbered)

## D-048 — Alias bindings are a list, and nested refs name aliases

D-015's single `ref` could not express the rules already stated in BCS: a value output has exactly
one source, a public event output may have several sources, and a public input may fan out. The
schema also made `VAL-009` (duplicate alias id) conflict with fan-out through several alias entries.

An alias is now a public endpoint with one or more bindings:

```ts
type Alias = {
  id: Id;                         // unique public endpoint id within the Composite
  direction: "in" | "out";
  kind: "value" | "event";
  type: BtsType;
  refs: AliasRef[];
};

type AliasRef =
  | { blockie: Id; port: PortId }
  | { composite: Id; alias: Id }
  | { fold: Id };
```

- `value`/`out`: exactly one binding.
- `in` (value or event): one or more target bindings (fan-out is explicit).
- `event`/`out`: one or more bindings (several sources).
- A fold binding is legal only on a `value`/`out` alias.
- A nested Member Composite is bound through its public alias, never a `port` field holding an
  alias id (also fixes R-021).

Supersedes the `ref` shape of D-015 and the one-source rule of C-42/S-20–S-22.

## D-049 — Composite definitions are a third definition kind

`BCS` depends on pinned Composite definitions for `template` origin, `save_as`, `instantiate`, and
`fork`, but the model and schema had only Blueprints and Process definitions. A Composite definition
is now a document definition with `nodes`, `aliases`, `folds`, and optional `presentation`, stored in
`definitions.embedded.composites` or referenced from `definitions.published.composites`.

Each node has a local id, a role (`brain`, `part`, `member`), and either a pinned Blueprint with
optional initial config or a pinned nested Composite definition. `brain` and `part` nodes MUST be
Blueprint nodes; a nested Composite node is always `member`. Template aliases and folds refer to
local node ids; template presentation `body` names a local node id.

This corrects C-1's entity count to three runtime kinds plus three definition kinds.

## D-050 — Process definitions declare emitted event outputs

P-20 allows a Run to emit event outputs, and Trace B relies on it, but `host.publishes` is
validated only against `producer: process` value outputs. The host contract gains a fourth list:

```ts
host: { claims: PortId[]; reads: PortId[]; publishes: PortId[]; emits: PortId[] }
```

`emits` MUST be a subset of the host Blueprint's event outputs. A step's `publish` result may write
`publishes` value outputs and `emits` event outputs only. Ordering between reducer and run emissions
is unchanged (P-20).

## D-051 — Placement scope is derived from membership, not stored

D-022 said placement is relative to the nearest placed ancestor, while C-21 already implied that a
member of an unplaced Composite keeps a placement relative to that Composite. With at-most-one
parent, the scope is exactly derivable: the entity's direct Composite if it has one, otherwise the
Frame.

`Placement` loses its `scope` field. An entity is visible only if every enclosing scope is placed.
The schema rejects a stored `scope` via `additionalProperties: false`, so two writers cannot
disagree about scope.

## D-052 — Blockie geometry is a closed renderer-independent descriptor

`appearance.geometry` was an opaque string, yet footprint (C-31) and hit-testing (S-51) need local
bounds that do not depend on the renderer. Geometry is now:

```ts
type Geometry = { kind: "rect"; width: number; height: number };
```

with positive dimensions and local bounds `[-width/2, width/2] × [-height/2, height/2]` centred on
the entity's transform origin. Styling and detailed drawing remain renderer-package territory.
Further geometry kinds require a protocol change; 2D rect is the only conforming kind in 0.x.

## D-053 — Terminal runs keep their host; deleting a host removes its runs

P-11's word "detached" conflicted with `Run.host` being required and with D-028's retention of
terminal runs. Terminal means the Run is no longer active on its host (host vacant, process outputs
unavailable, manager designation cleared in the same generation). The Run record remains in `runs`
with its `host` reference until host-level archival moves it out of the Working document.

Deleting a host Blockie terminates any active Run first and removes every Run record hosted by that
Blockie from `runs` in the same transaction. A host may archive those records outside the document
first. No retained Run may reference a missing host, and Run identity is never reused.

## D-054 — Designation epoch is monotonic and carried by the grant

BCS S-16 required rejecting grants from an earlier epoch, but neither the Composite nor the
`DispatchGrant` encoded an epoch that survived clearing a designation. Every Composite now carries
`designationEpoch` (starting at 0), which increments on designate, handoff, and clear (including
load-time repair of a dangling designation). `manager` is `{ run: Id }`; the current epoch is the
Composite's `designationEpoch`.

`Run.grant` becomes `{ composite: Id; epoch: integer; memberSet: EntityRef[] }`. Dispatch is
rejected when the grant's composite or epoch does not match the Composite's current designation.
Any membership change that removes a listed member, removes the manager's host, or makes the host a
Part clears the designation, revokes the grant, and increments the epoch in the same transaction.
Adding a member does not extend an existing grant; re-designation or handoff is required.

## Consequences

- Schema, minimal model, example, conformance vectors, and the three specifications updated.
- BCS renumbered once in reading order (`S-1`–`S-58`); decisions prior to this one keep historical
  requirement numbers and are not rewritten.
- `reviews/0002-spec-review.md` remains the record of what prompted these changes.
