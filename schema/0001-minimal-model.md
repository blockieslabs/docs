# 0001 — Minimal model

**Status:** Ratified with the 0.x specifications (decision 0016)
**Derived from:** `traces/0001-reference-traces.md` and decisions 0001–0013.
**Rule:** every field below traces to a trace line or a decision. Anything that did not trace was
cut, and the cuts are listed at the end.

Notation is TypeScript-like for readability. `BtsType` and `BtsValue` are the type system's
expressions and values; this document does not redefine them.

## Primitives

```ts
type Id = string;              // opaque, stable, never derived from position, name, or path
type PortId = string;
type Digest = `sha256:${string}`;
type DefRef = { id: Id; version: string; digest: Digest };
type EntityRef = { blockie: Id } | { composite: Id };

type Geometry = { kind: "rect"; width: number; height: number }; // positive; local bounds centred on origin
```

## World

```ts
type World = {
  protocol: "blockies/0.x";
  id: Id;
  frame: Frame;
  definitions: {
    published: { blueprints: DefRef[]; processes: DefRef[]; composites: DefRef[] };  // registry references (D-028)
    embedded: {
      blueprints: Blueprint[];
      processes: ProcessDefinition[];
      composites: CompositeDefinition[];                       // authored here (D-049)
    };
  };
  blockies: Record<Id, Blockie>;
  composites: Record<Id, Composite>;
  placements: Record<Id, Placement>;  // absence = unplaced (D-013)
  connections: Connection[];
  runs: Record<Id, Run>;              // the process registry: authoritative
};

type Frame = { id: Id; space: "2d" };
```

Two registries, not one map with a discriminator. The entity kinds meet only through
`EntityRef` and `Endpoint`, where the union is explicit.

## Blockie

```ts
type Blockie = {
  id: Id;
  blueprint: DefRef;
  config: BtsValue;
  state: BtsValue;
};
```

That is the whole entity. No placement, no membership, no mode, no owner, no parent, no
representation flag — every one of those is either a separate table or derived.

## Composite

```ts
type Composite = {
  id: Id;
  origin:
    | { kind: "grouping" }                                    // D-001
    | { kind: "template"; definition: DefRef; memberMap: Record<string, EntityRef> };
  designationEpoch: number;                                   // D-054; monotonic, starts at 0
  members: MemberEdge[];                                      // exactly one role: brain; >=1 non-brain
  manager?: { run: Id };                                      // F-07, D-018; a Run role, not the Brain
  aliases: Alias[];
  folds: Fold[];
  presentation?: CompositePresentation;                       // D-035
};

type CompositePresentation = {
  label: string;
  renderer?: DefRef;          // a renderer package, not a Blueprint
  body?: EntityRef;           // a direct child that stands for the assembly
};

type MemberEdge = {
  entity: EntityRef;
  role: "brain" | "part" | "member";                          // D-047
  provenance: "grouping" | { template: string };              // D-025
};
```

`manager` is absent when unmanaged. `designationEpoch` starts at 0, increments on every
designation change (designate, handoff, clear, dissolve, and load-time repair), and persists while
unmanaged, so a stale grant can be rejected (D-054, D-059). A Run holds a grant only while its
designation names that Run. Existence (`assembled` / `dissolved`) is encoded as presence or absence
in `composites`; `forming` and `dissolving` are transaction-internal (F-06).

## Composite definitions

```ts
type CompositeDefinition = {
  id: Id;
  version: string;
  digest: Digest;
  nodes: TemplateNode[];                                      // >=2; exactly one brain, >=1 non-brain
  aliases: TemplateAlias[];
  folds: TemplateFold[];
  presentation?: TemplatePresentation;
};

type TemplateNode = {
  id: Id;                                                     // local node id
  role: "brain" | "part" | "member";
  blueprint?: DefRef;                                         // Blockie node
  config?: BtsValue;                                          // initial configuration override
  composite?: DefRef;                                         // nested Composite definition; member only
};

type TemplateAlias = {
  id: Id;
  direction: "in" | "out";
  kind: "value" | "event";
  type: BtsType;
  refs: TemplateAliasRef[];
};

type TemplateAliasRef =
  | { node: Id; port: PortId }                                // Blockie node port
  | { node: Id; alias: Id }                                   // nested Composite node alias
  | { fold: Id };

type TemplateFold = Omit<Fold, "select"> & {
  select: { kind: "all" } | { kind: "nodes"; nodes: Id[] };
};

type TemplatePresentation = {
  label: string;
  renderer?: DefRef;
  body?: Id;                                                  // local node id
};
```

A `brain` or `part` node MUST be a Blueprint node. A nested Composite node is always `member`
(D-049).

A Composite has exactly one `role: "brain"` edge and at least one non-brain edge. `brain` and
`part` reference Blockies; `member` may reference a Blockie or a Composite. The Composite itself has
no Blueprint, state, or ports; the Brain provides them, and the Parts render slices.

## Aliases and folds

```ts
type Alias = {
  id: Id;                            // public endpoint id, unique within the Composite
  direction: "in" | "out";
  kind: "value" | "event";
  type: BtsType;                     // assertion; the child port's type is canonical
  refs: AliasRef[];                  // one binding for value out; one or more for inputs/event out
};

type AliasRef =
  | { blockie: Id; port: PortId }    // direct Brain or Member Blockie, never a Part
  | { composite: Id; alias: Id }     // direct nested Member Composite's public alias
  | { fold: Id };                    // value/out only
```

type Fold = {
  id: Id;
  op: "sum" | "count" | "min" | "max" | "collect";
  select: { kind: "all" } | { kind: "members"; members: EntityRef[] };  // Members, not Parts
  port: PortId;                      // which output port of each selected member
  resultType: BtsType;
  emptyValue?: BtsValue;             // required when the empty set is legal
};
```

One `refs` list, not `source`/`target`: direction decides which way the value or event flows.
A fold is only legal as a binding of a `value`/`out` alias. A public value output has exactly one
binding; public inputs and event outputs may list several (D-048).

## Placement

```ts
type Placement = {
  // keyed by entity id in world.placements; the key is authoritative, no embedded id
  transform: { translate: [number, number]; scale: number };
  layer?: number;                             // draw order within the scope, default 0 (D-038)
};
```

No rotation (D-022). No `scope` field: the scope is derived from membership — the entity's direct
Composite if it has one, otherwise the Frame (D-051). No `space` field: the space belongs to the
Frame, so a 3D Frame can widen the transform without changing every placement.

## Connections

```ts
type Endpoint =
  | { blockie: Id; port: PortId }
  | { composite: Id; alias: Id };

type Connection = { id: Id; from: Endpoint; to: Endpoint };
```

`from` is always an output endpoint, `to` always an input endpoint. A composite endpoint names an
alias, never a member port (D-015).

## Runs

```ts
type Run = {
  id: Id;
  host: Id;                          // exactly one Blockie (D-013)
  definition: DefRef;
  status: RunStatus;
  wait?: { reason: WaitReason; detail?: string };
  ack: "unacknowledged" | "acknowledged" | "expired";
  parent?: Id;                       // process parentage, never membership
  state: BtsValue;                   // run state, separate from host state (D-002)
  inbox: InboxItem[];
  grant?: { composite: Id; epoch: number; memberSet: EntityRef[] };   // D-033, D-054
};

type RunStatus =
  | "queued" | "running" | "waiting" | "suspended" | "cancelling"
  | "succeeded" | "failed" | "cancelled";

type WaitReason =
  | "inbox" | "human_permission" | "human_question" | "human_auth"
  | "external_service" | "timer" | "dependency";

type InboxItem = {
  delivery: Id;
  event: Id;
  port: PortId;
  payload: BtsValue;
  causation?: Id;
};
```

`status`, `wait`, and `ack` are the three facts D-019 needs. There is no mode field, because
`occupied` is a function of `status` and the display word is a function of both.

## Process definition

```ts
type ProcessDefinition = {
  id: Id;
  version: string;
  digest: Digest;
  stateType: BtsType;
  host: {
    claims: PortId[];      // event inputs this run owns (D-016)
    reads: PortId[];       // value inputs it may read
    publishes: PortId[];   // process value outputs it produces (D-017)
    emits: PortId[];       // event outputs it may emit (D-050)
  };
  step: { runtime: string; module: Digest; export: string; idempotent?: boolean };  // default true (D-068)
  wake: WakeCondition[];
  limits?: { fuel?: number; memory?: number; maxYields?: number };  // D-057; deterministic units
  effects?: Record<string, EffectDeclaration>;                      // BFX (D-071)
};

type EffectDeclaration = { request: BtsType; result: BtsType; completionPort: PortId };

type WakeCondition =
  | { reason: "inbox" }
  | { reason: "dependency"; port: PortId }
  | { reason: "timer"; after: number }
  | { reason: "human"; kind: "permission" | "question" | "auth" };
```

## Blueprint

```ts
type Blueprint = {
  id: Id;
  version: string;
  digest: Digest;
  appearance: { geometry: Geometry; renderer: DefRef };
  state: { type: BtsType; initial: BtsValue };
  config: { type: BtsType; defaults: BtsValue };
  ports: Port[];
  logic?: {
    compute?: { module: Digest; export: string; outputs: PortId[] };
    reduce?: { module: Digest; export: string; handles: PortId[] };
  };
};

type Port = {
  id: PortId;
  direction: "in" | "out";
  kind: "value" | "event";
  type: BtsType;
  producer?: "compute" | "process";   // value outputs only, required there (D-017, D-055)
  claimable?: true;                   // event inputs only (D-016)
  required?: boolean;                 // value inputs
  default?: BtsValue;                 // value inputs
};
```

`claimable` and `producer` live on the port, not in a separate host block: the constraint belongs
to the port it constrains, and a validator reading one port has everything it needs. Every value
output declares exactly one `producer`; a value output without one is structurally invalid (D-055).
Template definitions have no per-instantiation parameters in 0.x; node config is initial config or
Blueprint default (D-060).

## Traceability

| Field | Source |
|---|---|
| `Blockie` has no placement, mode, or owner | D-013, D-019, D-001 |
| `Composite.origin` union | D-001, D-025 |
| `Composite.designationEpoch` | D-054 |
| `CompositeDefinition`, `TemplateNode`, `TemplateAlias`, `TemplateFold` | D-049 |
| `MemberEdge.provenance` | D-025 |
| `MemberEdge.role` | D-047 |
| `Alias.refs` binding list without a dispatch case | D-032, D-048 |
| `Fold.emptyValue` | D-026 |
| `Placement` without `scope` | D-051 |
| `Geometry` descriptor | D-052 |
| `Run.grant.epoch` | D-054 |
| `ProcessDefinition.host.emits` | D-050 |
| `Placement.transform` without rotation | D-022 |
| `Endpoint` union | D-015 |
| `Run.state` separate from host | D-002 |
| `Run.grant` | D-033 |
| `Run.status` / `wait` / `ack` | D-019, F-21, F-22 |
| `ProcessDefinition.host` | D-016, D-017 |
| `WakeCondition` | F-21, D-030 |
| `Port.claimable` / required `producer` | D-016, D-017, D-055 |
| `ProcessDefinition.limits` deterministic fields | D-057 |
| `Run.grant` required only with designation; epoch starts at 0 | D-059 |
| `CompositeDefinition` without parameters | D-060 |
| `ProcessDefinition.step.idempotent` | D-068 |
| `ProcessDefinition.effects` / `EffectDeclaration` | D-071, BFX |
| `Composite.presentation` | D-035 |
| `Placement.layer` | D-038 |

## Cut, and why

| Not in the schema | Why |
|---|---|
| `operational_mode` | Derived from `Run.status` (D-019) |
| `represented` flag | Placement absence (D-013) |
| `kind: atomic \| composite` on definitions | Composites are entities, not definitions (0001) |
| `container.accepts_children` | Follows from entity kind; never a separate field |
| `exposures`, `input_bindings` | Aliases (D-015) |
| `interface_mode` | Deleted as redundant (D-018 amendment) |
| `attention` | Projection over bindings and sessions (D-031) |
| `manager` capability list | One verb, expressed as the run's grant (D-033) |
| Grid, zoom, hover, selection | View state, never World state (D-004) |
| Styling, typography, materials | Renderer package territory (D-035) |
| Derived outputs, generations | Runtime snapshot, not the document |
| Event queues, dirty flags | Transient |
| Effect outbox | Runtime state, not the document (D-028) |
| `parent` on a Blockie | Membership lives on the Composite |

## Settled elsewhere

- Value types, equality, assignability: BTS.
- Compute/reducer contracts, value graph, folds, statuses: BVS.
- Effect requests, outbox, completion envelopes: BFX.
- Wire envelopes, operation catalogue, authority scopes, step ABI, sessions/views: BPR.
- Canonical JSON encoding and digest preimage: BENC (D-070).
- Validation order across the document: structural, cross-reference, then invariant (BCM C-48).
- Embedded definitions are lists in this readable model; a loader keys them by `(id, version)`
  and rejects duplicates (BCM C-59).
- State/config mismatches reject and are never repaired (BCM C-51).
