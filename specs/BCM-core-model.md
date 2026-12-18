# BCM — Blockies Core Model

**Version:** 0.2.0-draft
**Status:** Proposed. Normative once ratified.
**Derived from:** decisions 0001–0013, `architecture/fsm-inventory.md`, `schema/0001-minimal-model.md`.
**Supersedes:** the v0.1 family's ontology (Composite-as-Blockie, `kind: atomic | composite`,
Computer/Drawing as primitive Blueprints).

## 1. Normative language

MUST, MUST NOT, SHOULD, SHOULD NOT, MAY are normative. Requirements are numbered so they can be
cited: `C-12` is a core requirement, not a section.

## 2. Scope and authority

BCM defines **what exists** in a World, how it is identified, placed, and related, and which
values are derived. It does not define execution (BPS), Composite operations (BCS), value type
semantics (BTS), value stabilisation (BVS), effects (BFX), wire envelopes/operations (BPR), or
canonical encoding (BENC).

| Concern | Owner |
|---|---|
| Entities, identity, World document, placement, relationship definitions, derivations, invariants | BCM |
| Run lifecycle, host contract, steps, scheduling, inbox, dispatch, failure classes | BPS |
| Composite origins, membership operations, manager designation, aliases, folds, presentation | BCS |
| Value type expressions, values, assignability, equality | BTS + D-020 |
| Pure function contracts, value dependency graph, value phase, folds, statuses | BVS |
| Effect declarations, outbox, completion events | BFX |
| Wire envelopes, operations, authority scopes, step ABI, sessions/views | BPR |
| Canonical encoding and definition digests | BENC |
| Document shape | `blockies-0.schema.json` |
| Alias lists, Composite definitions, run event emissions, derived placement scope, geometry descriptor, run archival, designation epoch | D-048–D-054 |
| Authority scopes, idempotency, resolution/versioning, canonical encoding, effects shape | D-067–D-071 |

The schema defines shape; the specifications define meaning. Neither redefines the other.

## 3. Entities

**C-1.** A World contains exactly three kinds of runtime entity: **Blockie**, **Composite**, and
**Run**; and three kinds of definition: **Blueprint**, **Process definition**, and **Composite
definition**. Nothing else is an entity.

**C-2.** A Blockie is a persistent, independently identifiable inhabitant with exactly one pinned
Blueprint, configuration, Blockie state, and an optional placement. A Blockie has no mode, no owner
field, and no parent field: those are derived or stored elsewhere.

**C-3.** A Composite is a multi-cell widget. It is not a Blockie, has no Blueprint, and owns no
ports. It has exactly one **Brain** (a Blockie), zero or more **Parts** (Blockies), and zero or
more **Members** (Blockies or Composites). It also owns an alias table, optional folds, an optional
manager designation, and an optional presentation record. The Brain owns the Composite's behavior;
Parts render slices of it; Members are independent children.

**C-3a.** The Brain is a direct member with role `brain`. It MUST be a Blockie. The Composite
points at the Brain's identity, never at the Brain's Blueprint.

**C-3b.** A Part is a direct member with role `part`. It MUST be a Blockie and MUST be vacant. A
Part is a visual extension; if it hosts a Run, its role is `member`, not `part`.

**C-3c.** A Member is a direct member with role `member`. It MAY be a Blockie or a nested
Composite. A Composite MUST have at least one child other than its Brain.

**C-4.** A Run is a first-class managed activity with its own identity and state, hosted by
exactly one Blockie (BPS).

**C-5.** A Blueprint is an immutable, digest-pinned plan: appearance, state and config
schemas, ports, and optional logic. A Process definition is an immutable, digest-pinned
executable contract (BPS). A Composite definition is an immutable, digest-pinned template of
local nodes, aliases, folds, and presentation from which template-origin Composites are
instantiated (BCS).

**C-6.** Definitions are never entities in a World's runtime sense. They are pinned references or
embedded documents, and they never carry instance state.

## 4. Identity

**C-7.** Every entity ID is opaque, stable for the lifetime of the entity, and unique within the
World.

**C-8.** An ID MUST NOT be derived from position, display name, template path, membership, or
process parentage.

**C-9.** Identity survives movement, reparenting, membership changes, attachment and detachment of
runs, and every terminal run the host has ever carried.

**C-10.** An ID MUST NOT be reused after deletion, dissolution, or archival.

## 5. The World document

**C-11.** A World is a single document with separate tables: `frame`, `definitions`, `blockies`,
`composites`, `placements`, `connections`, `runs`, and optional `policy`. The definitions table
has published and embedded sections, each holding blueprints, processes, and composites. The
schema is normative for shape.

**C-12.** The Process Registry (`runs`) is authoritative for occupancy. No field anywhere else may
record whether a Blockie is occupied.

**C-13.** Absence and `null` are distinct. A Blockie with no placement is absent from
`placements`. A dissolved Composite is absent from `composites`. Neither is encoded as `null`.

**C-14.** Derived values — occupancy, footprint, display status, attention, availability, run
counts — MUST NOT be stored. They are functions of the tables (section 8). The designation epoch
(`Composite.designationEpoch`) and the materialised manager grant (`Run.grant`) are authority
records, not derived projections, and are stored exceptions to this rule.

**C-15.** Runtime-only information — committed generations, derived outputs, event queues, dirty
flags, effect outboxes, view state — MUST NOT appear in the World document.

## 6. Frame and placement

**C-16.** A World has exactly one Frame. The Frame is the root coordinate scope and carries a
space tag. `2d` is the only conforming space in 0.x.

**C-17.** Placement is hierarchical and local: an entity's placement is relative to its direct
Composite if it has one, otherwise the Frame. The scope is derived from membership and is not
stored on the placement record. An entity is visible only if every enclosing scope is placed.

**C-18.** A transform is translation plus uniform scale. Rotation is not part of 0.x, because
rotation composed with non-uniform scale is not closed and would make reparenting lossy.

**C-19.** A Composite stores its own transform. Moving a Composite changes that transform; member
local placements do not change.

**C-20.** Placement is optional. An unplaced entity has no coordinate, no footprint contribution,
and is not hit-tested.

**C-21.** An unplaced Composite has no origin, so its members cannot resolve to world coordinates
and MUST NOT be drawn, regardless of their own placement records. Their placements still exist
and remain relative to that Composite.

**C-22.** Reparenting and scope changes MUST preserve the entity's world transform.

**C-23.** Placement MUST NOT influence any semantic relation. Membership, management, process
parentage, communication, and authority are independent of geometry. Randomising all placement
values MUST leave every execution trace unchanged.

**C-24.** `Placement.layer` orders members within one scope for drawing. It is presentation data
and is semantically inert.

## 7. Relationships

**C-25.** These relationships are distinct and MUST NOT be inferred from one another:

| Relationship | Answers | Must not imply |
|---|---|---|
| Placement | Where is it? | Membership, management, parentage |
| Membership | Which Composite directly contains it? | Process parentage or manager status |
| Nesting | Which Composite contains another? | That child members are direct parent members |
| Management | Which member coordinates this Composite? | Ownership of members or their state |
| Hosting | Which Blockie represents this Run? | Membership |
| Process parentage | Which Run spawned another? | Spatial or Composite hierarchy |
| Communication | Which endpoints exchange values or events? | Membership or authority |
| Attention (derived) | What is observing this? | Membership, management, or access |
| Lifecycle authority | Who may cancel or suspend this Run? | Management |

A membership edge carries a role: `brain`, `part`, or `member`. The role is part of membership,
not a separate relationship. Management is a Run role; the Brain is a Blockie role. They are not
the same and need not be held by the same entity.

**C-26.** Attention is a projection, never an entity: it is the union of session scopes (external
actors) and the declared input bindings of in-world runs. It grants nothing.

**C-27.** An external actor is not a World entity. An in-world representative Blockie and its Run
are not the same identity as the actor.

## 8. Derivations

Each of these is a function; none is stored.

**C-28. Occupancy.** A Blockie is `occupied` if the registry holds a Run for it in any
non-terminal state, otherwise `vacant`. The words `computing` and `drawing` are retired as
normative vocabulary.

**C-29. Display status.** Derived from run status, wait reason, and acknowledgement, in this
precedence order:

| Registry | Display |
|---|---|
| `queued`, `running`, `cancelling` | `working` |
| `waiting` with a human wait reason | `blocked` |
| `waiting` otherwise | `idle` |
| `suspended` | `paused` |
| `succeeded` unacknowledged | `done` |
| `cancelled` unacknowledged | `cancelled` |
| `failed` unacknowledged | `error` |
| terminal with `ack: acknowledged` or `ack: expired` | none |

Acknowledgement is ignored for non-terminal Runs. `blocked` here means only a Run waiting on a
human reason; the computation projection uses `stalled` (F-19).

**C-30. Manager availability.** A manager is available if its Run is in any non-terminal state.
Designation and availability are separate: designation is state, availability is a query.

**C-31. Footprint.** A Composite's footprint is the union of its children's world-space bounds,
derived from each Blockie's geometry and transforms (C-33), ignoring unplaced children and
unplaced subtrees.

**C-32. Output availability.** A port with `producer: process` is unavailable when its host is
vacant. Unavailability is never replaced by a default or a stale value.

## 9. Blueprints

**C-33.** A Blueprint declares an appearance (a geometry descriptor plus a renderer package
reference), state and config schemas with initial values, ports, and optional compute and reduce
logic. The geometry descriptor is renderer-independent and closed: `{kind: "rect", width, height}`
with positive width and height, whose local bounds are
`[-width/2, width/2] × [-height/2, height/2]` centred on the entity's transform origin. Styling
and detailed drawing belong to the renderer package; hit-testing and footprint use only the
geometry descriptor.

**C-34.** Every port declares direction, kind, and a value type. Every value output MUST declare
`producer: compute | process`. An event input MAY declare `claimable: true`. Neither is legal
anywhere else.

**C-35.** A Blockie MUST NOT have more than one effective producer for any value output, and MUST
NOT expose a port its Blueprint does not declare.

**C-36.** A Blueprint is immutable once published. Changing ports, schemas, logic, or
capabilities requires a new version. A World never silently resolves a different version.

## 10. Invariants

**C-37.** At most one active Run per Blockie.
**C-38.** Exactly one host Blockie per Run.
**C-39.** At most one direct Composite per entity: a Blockie or a Composite is a direct member of
at most one Composite.
**C-40.** Containment and process parentage are both acyclic.
**C-41.** At most one manager per Composite; the manager MUST be a direct member with role `brain`
or `member` and MUST be occupied. Exactly one Brain per Composite; the Brain MUST be a direct
member with role `brain` and MUST be a Blockie. A Part MUST be a Blockie and MUST be vacant. Every
Composite carries a monotonic designation epoch starting at 0; a manager's grant records the
epoch at which it was issued and MUST match the Composite's current epoch. A Run MUST NOT hold a
grant for a Composite whose designation does not name that Run.
**C-42.** Every alias has at least one binding; a public value output has exactly one binding;
public inputs and event outputs may have several. Alias chains terminate at a member port or a
fold.
**C-43.** A value output has exactly one effective producer; a value input has at most one.
**C-44.** A Composite MUST have at least one child other than its Brain while assembled. Removing
the last such child dissolves the Composite; the Brain becomes a standalone Blockie.
**C-45.** A Run never writes the World document and never writes its host's Blockie state.
**C-46.** A terminal Run, the clearing of its manager designation, and the resulting output
unavailability MUST become observable in one committed generation.
**C-47.** No connection addresses a member port from outside its owning Composite. An alias or fold
MUST NOT source a Part; Parts are driven by the Brain through internal connections.

## 11. Validation and repair

**C-48.** Validation proceeds in three passes: structural (schema), cross-reference (every
reference resolves and every type relation holds), then invariant.

**C-49.** A structural or cross-reference failure MUST reject the document. The World does not
load.

**C-50.** An invariant failure whose repair is unambiguous MUST be repaired with a diagnostic
rather than rejected. The only load-time repair in 0.x is a dangling manager designation: if the manager Run
is terminal or the manager is no longer a direct member, the designation is cleared, the
Composite's designation epoch increments, any grant is removed, and the Composite becomes
unmanaged. A missing, duplicate, or non-Blockie Brain is rejected, not repaired.

**C-51.** State or configuration that fails its declared type MUST reject. It is never coerced,
defaulted, or partially applied.

## 12. Authority

**C-52.** A World MAY declare a policy of roles and grants. A World with no policy is operable
only by the host's owner principal.

**C-53.** Principals are never World entities. A host issues a principal per session and binds it
to roles. Bindings are session state and MUST NOT appear in the document.

**C-54.** Verbs are `deliver`, `read`, `mutate`, and `run`. Nothing is granted by default; a role
with no matching grant is denied.

**C-55.** Scopes are `world`, `entities`, and `endpoints`. An entity grant covers that entity's own
record and public interface; on a Composite it covers the Composite record and its public aliases
only. It never reaches a member record, member port, member state, or a nested Composite's
internals.

**C-56.** Authority is checked once, when an external event or command enters the World. Alias
resolution, forwarding, dispatch, and child notification are authorised by structure and MUST NOT
be re-checked against the acting principal.

**C-57.** The owner principal has implicit `deliver`, `read`, `mutate`, and `run` on any World it
loads. Policy governs sessions, not the file holder. A renderer is never an enforcement point.

**C-58.** A document operation requires the matching grant on every entity whose stored record
changes. Creating a fresh entity requires `mutate` on its containing Composite or on the World;
adopting an existing unowned entity requires `mutate` on both the entity and the Composite;
connecting requires `mutate` on both endpoint owners; placement changes require `mutate` on each
entity whose placement changes; `run` applies to the host Blockie or the World, never to a Run id
or a Composite's members. All required scopes are checked at the boundary before staging; structural
side effects of an admitted operation proceed under that single check (C-56). The operation table
is in BPR.

## 13. Definitions and versioning

**C-59.** A `DefRef` resolves to a definition matching `(id, version, digest)` in the World's
embedded definitions or the host's published registry. Unresolved, missing, or digest-mismatched
references reject. Duplicate embedded definitions with the same id/version reject; published
definitions with the same `(id, version)` and differing digests reject as ambiguous.

**C-60.** The document `protocol` is `blockies/0.<minor>`. A reader MUST reject a protocol pattern
it does not implement and MUST NOT coerce unknown fields; schema objects are closed. Adding a
document field requires a protocol version bump.

## 14. Conformance

An implementation claiming BCM conformance MUST: parse and validate the canonical document;
preserve identity across every structural change; derive occupancy, status, availability, and
footprint rather than storing them; enforce C-37 through C-47; and pass the `schema` and
`validator` vectors in `schema/0002-conformance-fixtures.md`.

## 15. Not owned here

Run execution and scheduling (BPS). Composite operations and interface semantics (BCS). Value type
expressions, assignability, and equality (BTS + D-020). Compute/value-phase semantics (BVS).
Effects (BFX). Wire protocol/operations (BPR). Document encoding for digesting (BENC).
