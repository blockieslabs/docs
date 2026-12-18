# BCS — Blockies Composite Specification

**Version:** 0.3.0-draft
**Status:** Proposed. Normative once ratified.
**Derived from:** decisions 0001–0013, F-05 … F-08, F-17.
**Depends on:** BCM (entities, identity, placement, derivations), BPS (runs, grants).
**Amends:** the v0.1 Composite as a generic grouping; the Composite is now a multi-cell widget.

## 1. Normative language

Requirements are numbered `S-n`.

## 2. Scope and authority

BCS defines how a Composite comes into existence, how its children are structured, how the Brain,
Parts, Members and Manager relate, what the public interface means, and how a Composite is
presented. BCM defines what a Composite *is*; BCS defines what may be *done* to one.

A Composite owns no ports. Its interface is an alias table over its Brain's and Members' ports and
its folds. This is the single most important property in this document: there is no second port
system.

## 3. Definitions

| Term | Definition |
|---|---|
| **Brain** | the Blockie that owns the Composite's state, ports, and logic. Exactly one, direct member, role `brain`. |
| **Part** | a Blockie that renders a slice of the Composite. Zero or more, direct member, role `part`, vacant. |
| **Member** | a Blockie or nested Composite with its own behavior. Zero or more, direct member, role `member`. |
| **Manager** | a Run hosted by a Brain or Member, holding `composite.dispatch` over Members. Zero or one. |
| **Composite definition** | an immutable, digest-pinned template of nodes, aliases, folds, and presentation from which a template-origin Composite is instantiated. |

The Brain is not the Manager. The Brain is a Blockie role; the Manager is a Run role. A Brain may
host the Manager Run, or the Manager may live on another Member.

## 4. Origins

**S-1.** A Composite has exactly one origin:

- **grouping** — assembled ad hoc from existing entities. Membership is mutable.
- **template** — materialised from a pinned Composite definition. Membership is immutable for the
  life of the instance.

**S-2.** A grouping MAY be saved as a definition, which is then immutable and versioned.

**S-3.** A template instance MAY be forked into a grouping. Fork preserves every child identity,
rewrites every membership edge's provenance from `template` to `grouping`, and drops the pinned
definition and member map. Fork is the only way to change an instantiated topology without
publishing a new definition version.

**S-4.** A grouping containing an ad-hoc nested Composite MUST be saved recursively: each nested
grouping becomes its own definition. A save that would produce a recursive definition is rejected.

**S-5.** Save-as captures structure, child Blueprint references, roles, initial configuration, the
alias table, folds, and presentation. It MUST NOT capture Blockie state, Run state, or child
identities.

**S-6.** A Composite definition is a document definition (BCM C-5) and declares:

- `nodes`: two or more local nodes, each with a stable local id, a role, and either a pinned
  Blueprint reference with optional initial configuration or a pinned nested Composite definition.
  A `brain` or `part` node MUST be a Blueprint node; a nested Composite node is always `member`.
- `aliases` and `folds`, whose references use local node ids instead of entity ids.
- optional `presentation`, whose `body` names a local node id.

Exactly one node has role `brain`, and at least one node is not the Brain. Definitions live in the
World's embedded or published definition tables like Blueprints and Process definitions. In 0.x a
definition declares no invocation parameters: each node is instantiated with its optional initial
configuration or the Blueprint defaults. Conditional nodes, repeated nodes, and parameter binding
are deferred.

## 5. Membership and roles

**S-7.** Membership is explicit. Adjacency, visual similarity, and shared origin MUST NOT imply it.

**S-8.** A Blockie or Composite is a direct member of at most one Composite (C-39). A standalone
entity has no membership edge.

**S-9.** Containment is acyclic. A Composite MUST NOT contain itself directly or transitively.

**S-10.** Every membership edge carries:

- a **role**: `brain`, `part`, or `member`;
- **provenance**: `grouping`, or `template` with the local node id.

Provenance and role are independent. A template edge can be a brain, a part, or a member.

**S-11.** Removing a child does not delete it. It remains in the World with its identity, state,
placement, and Run unchanged.

**S-12.** A Composite MUST have exactly one Brain and at least one child that is not the Brain.
Removing the last non-Brain child dissolves the Composite in the same transaction. A Brain-only
Composite is a Blockie, not a Composite.

**S-13.** Dissolving preserves children. The Brain and every Part/Member become standalone. Their
placements are converted into the parent scope, preserving world transforms (C-22). Aliases, folds,
presentation, and the manager designation are discarded, the designation epoch increments, any
grant is revoked, and connections addressing the dissolved Composite's aliases are removed, in the
same transaction.

**S-14.** Exactly one child has role `brain`. It MUST be a direct member and MUST be a Blockie
(C-3a, C-41). The Composite references the Brain's identity, never the Brain's Blueprint.

**S-15.** A child with role `member` MAY be a Blockie or a nested Composite. A nested Composite is
always a Member, never a Part.

**S-16.** A child with role `part` MUST be a Blockie and MUST be vacant. It is a visual extension:
it MUST NOT be the source of an alias, a fold selection, or a dispatch target. If it hosts a Run,
its role MUST be `member`.

**S-17.** The Brain owns the Composite's behavior. The Composite itself has no Blueprint, no state,
and no ports. The Brain's state, configuration, and ports are the Composite's substance; the
Composite is the arrangement.

## 6. The Brain

**S-18.** The Brain MAY host a Run. It MAY be a compute-only Blockie with no Run. The Composite's
aliases MAY source the Brain's ports; they are the natural interface for the Composite's own
behavior.

**S-19.** A Brain MUST NOT be a Part. A Brain MAY be the Manager's host, but being the Brain does
not grant management authority.

## 7. Parts

**S-20.** A Part is a Blockie with role `part`. It renders a slice of the Composite: a segment, a
border, a label, a knob. It has no independent coordination role.

**S-21.** A Part's ports are internal to the Composite. The Brain drives them through connections.
An alias or fold MUST NOT source a Part (C-47).

**S-22.** A Composite grows by adding Parts. The Brain's configuration or logic declares how many
Parts it can drive and what each Part's `index` or role means. Removing a Part shrinks the
Composite; removing the last non-Brain child dissolves it (S-12).

## 8. Members and nesting

**S-23.** A nested Composite is a Member of its parent. The parent MAY bind to and observe the
nested Composite's public aliases. It MUST NOT address the nested Composite's children.

**S-24.** A nested Composite has its own Brain, Parts, Members, Manager, aliases, folds, and
presentation. A parent's Manager gains no authority over a child.

**S-25.** A child Manager's termination does not cascade upward. The parent's designation is
untouched; only outputs that depended on the child become unavailable.

## 9. Manager

**S-26.** A Composite MAY designate zero or one Manager. The Manager MUST be a direct member with
role `brain` or `member` and MUST be occupied by an active Run (C-41). A Part MUST NOT be the
Manager.

**S-27.** Management is a designation, not a role and not ownership. The Manager's Run holds
exactly one capability: `composite.dispatch`, bounded by a `memberSet` materialised from the
Composite's direct Members and its Brain. Parts are never in the memberSet.

**S-28.** A Manager MUST NOT add, remove, move, or reparent children; read child Blockie state,
configuration, or nested internals; cancel a child's Run; or write any part of the document,
including presentation.

**S-29.** Every Composite carries a monotonic designation epoch, initially `0`. The epoch
increments on every designation change — designate, handoff, clear, dissolve, and load-time
repair of a dangling designation — and the Manager's grant records the epoch at which it was
issued. A dispatch whose grant epoch differs from the Composite's current epoch is rejected, and a
Run MUST NOT hold a grant for a Composite whose designation does not name that Run.

**S-30.** Designation and attachment of the Manager's Run MAY commit in one transaction. A
designation MUST NOT exist for a Run that is not yet attached.

**S-31.** When the Manager's Run becomes terminal, the Run status, the host's vacancy, the cleared
designation, the revoked grant, and the resulting output unavailability MUST become observable in
one committed generation (C-46). Clearing the designation increments the epoch. A dangling
designation found at load is repaired to unmanaged with a diagnostic (C-50).

**S-32.** A Composite MAY exist and function with no Manager. Its interface is then fully
declarative: aliases and folds only.

## 10. Aliases

**S-33.** An alias declares a public endpoint: a unique local id within the Composite, a
direction, a kind, an asserted type, and one or more bindings in `refs`. It has no state and no
lifecycle. A binding names a direct Brain or Member port (`{blockie, port}` or
`{composite, alias}` for a nested Composite), or a fold (`{fold}`). It MUST NOT source or target a
Part.

**S-34.** A public value output MUST have exactly one binding, to a Brain or Member value output or
to a fold.

**S-35.** A public input (value or event) MAY have one or more bindings, each naming a Brain or
Member input port of matching kind. The public endpoint fans out to every target listed.

**S-36.** A public event output MAY have one or more bindings, each naming a Brain or Member event
output. Ordering follows the phase rule (P-20).

**S-37.** The child port's type is canonical. The alias type is an assertion and MUST be assignable
in the correct direction; it MUST NOT widen the child's contract.

**S-38.** Alias chains resolve outward-in through nesting and MUST terminate at a Brain port, a
Member port, or a fold. A cycle is invalid.

**S-39.** A connection endpoint naming a Composite names an alias. It never names a child port
(C-47). External consumers never see child identities.

**S-40.** Removing a child that an alias references invalidates the alias. The transaction that
removes the child MUST reject by default. If the operation explicitly requests interface repair,
the deterministic repair deletes every alias whose binding referenced the removed child (and any
alias left with no bindings) in the same commit.

**S-41.** Dispatch is never exposed as an alias. It is internal to the Manager's Run (S-27).

## 11. Folds

**S-42.** A fold aggregates a declared set of direct Member value outputs with one operation:
`sum`, `count`, `min`, `max`, or `collect`. It is evaluated by the runtime in the value phase. It
uses no process and no shared state. It MUST NOT select a Part or the Brain.

**S-43.** A fold selects either all direct Members or an explicit list of direct Members. On any
membership change the fold is revalidated in the same transaction: an `all` selector recomputes,
and every selected Member MUST expose the declared port with a compatible type or the transaction
rejects. An explicit list naming a removed Member rejects unless the operation explicitly requests
repair, which removes the missing entry; an empty selection is then legal only under S-44.

**S-44.** An empty selection is legal only when the fold declares an `emptyValue` valid for its
result type.

**S-45.** A fold may select a nested Composite's public output; it never reaches into nested
internals.

**S-46.** A fold is the only permitted aggregation. Implicit fan-in remains forbidden (C-43).

## 12. Footprint

**S-47.** A Composite's footprint is derived from its children's world bounds (C-31). It is not
stored and does not determine membership.

**S-48.** A Composite MAY be spatially disconnected. Spatial order MUST NOT imply execution order,
communication, membership, parentage, or authority.

**S-49.** An unplaced Composite has no origin; its children are not drawn (C-21). A placed
Composite whose children are all unplaced has an empty footprint and is not drawn.

## 13. Presentation

**S-50.** A Composite MAY carry `label`, an optional renderer package reference, and an optional
`body` naming a direct child. It MUST NOT carry styling: style belongs to the renderer package.

**S-51.** Chrome and body surfaces are never interactive. Only Blockies are hit-tested;
interaction resolves to a Blockie port or a Composite alias whose source is a Brain/Member port.

**S-52.** A Composite's own presentation is static per document revision. A Run never writes it.
Anything dynamic MUST be a child.

**S-53.** When presentation is absent, the session's default composite renderer draws bounds and
the id. That default MUST be usable without configuration.

**S-54.** Children draw above the body and chrome. Among children of one scope, order is
`Placement.layer` ascending, ties broken by entity id (C-24).

## 14. Operations

Each operation is one atomic document transaction. A partial result is a corrupt World.

| Operation | Preconditions | Effects |
|---|---|---|
| `group` | entities exist, are unowned, and include exactly one Blockie chosen as Brain | Composite created; edges added with roles; `grouping` provenance |
| `instantiate` | Composite definition resolves and pins; node references valid | fresh IDs for Composite, Brain, Parts, Members; `template` provenance; member map from local node ids; node initial config or Blueprint defaults |
| `save_as` | origin is grouping; no recursive definition | immutable Composite definition published or embedded, with nodes, aliases, folds, presentation |
| `fork` | origin is template | provenance rewritten, definition and member map dropped, roles preserved |
| `add_member` | origin is grouping; entity unowned; no cycle; role valid | edge added with role; folds revalidated |
| `remove_member` | origin is grouping | edge removed; aliases and folds reject unless the operation explicitly requests interface repair (S-40, S-43); affected designation and grant cleared with epoch incremented; last non-Brain child dissolves |
| `replace_brain` | origin is grouping; new Brain is a direct Blockie member; old Brain remains or is removed | role `brain` moved; old Brain becomes a Part or Member or is removed; aliases, folds, designation and grant revalidated; affected designation cleared with epoch incremented |
| `dissolve` | any origin | children preserved, placements converted, interface discarded, connections addressed to aliases removed, designation and grant cleared, epoch incremented |
| `designate` | Manager is a direct Brain/Member and occupied | designation set, designation epoch incremented, grant materialised with that epoch |
| `handoff` | new Manager is a direct Brain/Member and occupied | old grant revoked, new designation, designation epoch incremented, new grant materialised |
| `set_presentation` | `body` is a direct child | presentation replaced |

**S-55.** Every operation MUST be validated against the invariants of this document before commit.

## 15. Validation

A Composite document is invalid if:

- it has zero or more than one Brain, or the Brain is not a direct member or not a Blockie;
- a Part is not a Blockie, is not vacant, or is the source of an alias, fold, or dispatch target;
- it has no child other than the Brain;
- a child is owned twice;
- containment is cyclic;
- an alias has zero bindings, a value output has other than one binding, or a binding is not a direct Brain/Member port (or nested public alias) or a fold;
- an alias chain cycles;
- a public value output has two producers;
- a fold selects a Part or the Brain, or a Member without the declared port;
- a Manager is not a direct Brain/Member or not occupied;
- a Manager is a Part;
- a grant's composite or epoch does not match the Composite's designation, or a Run holds a grant
  for a Composite that does not designate that Run;
- `presentation.body` is not a direct child;
- a dispatch target is outside `memberSet` or is a Part;
- a connection addresses a child port from outside;
- a template-origin Composite has changed membership without a fork.

**S-56.** A missing, duplicate, or non-Blockie Brain MUST reject. It is not repaired.

**S-57.** A Part that hosts a Run MUST reject; the edge's role must be `member`.

**S-58.** A Part named by an alias, a fold selection, or a dispatch target MUST reject.

## 16. Conformance

An implementation claiming BCS conformance MUST: distinguish grouping from template origin; keep
identity across fork, dissolve, and reparenting; enforce the one-Composite and acyclicity rules;
enforce exactly one Brain, Blockie Parts, vacant Parts, and at least one non-Brain child; keep
Manager termination atomic; resolve aliases outward-in with redaction; revalidate folds on
membership change; and pass VAL-001 through VAL-043 and the runtime vectors RT-A-2 and RT-D-1.

## 17. Not owned here

Run execution (BPS). Entity identity and placement mathematics (BCM). Value type semantics (BTS).
Instantiation of nested definitions beyond the recursive save rule (deferred: conditional nodes,
repeated nodes, hot-swap).
