# BPR — Blockies Protocol

**Version:** 0.1.0-draft
**Status:** Proposed. Normative once ratified.
**Derived from:** decisions 0010, 0012–0015; `architecture/layers.md`, `schema/0001-minimal-model.md`.
**Depends on:** BCM, BPS, BCS, BTS, BVS, BFX.

## 1. Normative language

Requirements are numbered `B-n`. BPR defines the wire envelopes, document-operation catalogue,
authority scopes, step ABI, transaction results, and session/view publication. The World document
shape remains owned by the JSON Schema.

## 2. Principals and envelopes

**B-1.** A host issues an opaque `Principal` id per session and binds it to zero or more World
policy roles. Bindings are session state, never World document state (C-53).

**B-2.** An `Event` delivered to the World has:

```ts
type Event = {
  id: Id;                       // assigned by the accepting host
  endpoint: Endpoint;           // Blockie port or Composite alias
  payload: BtsValue;
  origin: Principal;            // acting principal that entered the World
  emitter?: Id;                 // entity/run that created it, when in-world
  causation?: Id;               // event id that directly caused it
  effectRequest?: Id;           // BFX request id for effect completions
};
```

**B-3.** A `Command` enters the World as:

```ts
type Command = {
  id: Id;
  operation: string;
  args: object;
  origin: Principal;
  expectedGeneration?: number;  // optimistic concurrency; mismatch rejects
};
```

**B-4.** Every command and event is authorised at the World boundary before staging (C-56,
D-044) and carries `origin` unchanged through routing. `emitter` and `causation` are preserved for
attribution; retries reuse the same command/event id within a session so duplicate delivery can be
rejected by id.

**B-5.** A `CommandResult` reports:

```ts
type CommandResult = {
  command: Id;
  status: "committed" | "rejected" | "aborted";
  generation?: number;
  created?: Id[];
  diagnostics: Diagnostic[];
};
type Diagnostic = { code: string; path?: string; message: string };
```

`rejected` means validation/authority failed before staging; `aborted` means a contract/resource
failure rolled back the transaction; `committed` names the new generation. Nothing partial is
observable for any non-committed result.

**B-6.** Standard diagnostic codes: `E_SCHEMA`, `E_REF`, `E_TYPE`, `E_AUTHORITY`, `E_PAYLOAD`,
`E_INVARIANT`, `E_CONTRACT`, `E_BUDGET`, `E_PROTOCOL`, `E_UNRESOLVED`.

## 3. Authority scope rules

**B-7.** A policy grant on an entity covers that entity's own record and its public interface. On
a Composite it covers the Composite record (membership edges, aliases, folds, presentation,
designation) and its public aliases only; it NEVER covers a member's record, a member port, or a
nested Composite's internals (C-55, D-067).

**B-8.** `deliver` and `read` on a Blockie cover all its ports; on a Composite cover public aliases
only; an `endpoints` grant covers exactly the listed ports or aliases. `mutate` covers document
operations on that entity. `run` covers attaching, cancelling, suspending, resuming, and
acknowledging Runs hosted by that Blockie; `run` on a Composite has no effect on member hosts
(use `run` on each host or world).

**B-9.** `{ world: true }` covers every endpoint and record. A multi-entity operation requires the
required grant on every entity listed in the operation table at the boundary; once admitted,
mandatory structural side effects (for example placement conversion during dissolve) proceed
under the same check (C-56).

**B-10.** A grant on a Composite never elevates a Manager's `composite.dispatch` grant into
document mutation. Dispatch creates only events.

## 4. Document operations

Each operation is one atomic document transaction validated against BCM/BCS invariants.

| Operation | Args | Required grants | Effects |
|---|---|---|---|
| `create_blockie` | `blueprint: DefRef`, `config?`, `parent?` | `mutate` on `parent` Composite if present, otherwise `world` | fresh Blockie with Blueprint initial state and validated config |
| `delete_blockie` | `blockie: Id` | `mutate` on blockie; if owned, `mutate` on owner Composite | cancels active Run and removes all its Run records (P-42); removes placement; detaches/dissolves owner if last non-Brain child |
| `set_config` | `blockie: Id`, `config: BtsValue` | `mutate` on blockie | validated config replaced; does not wake Runs |
| `connect` | `from: Endpoint`, `to: Endpoint` | `mutate` on owner of each endpoint, or `world` | connection created after direction/kind/type/scope validation |
| `disconnect` | `connection: Id` | `mutate` on owner of each endpoint, or `world` | connection removed |
| `set_placement` | `entity: Id`, `transform`, `layer?` | `mutate` on entity | placement assigned/replaced; scope derived from membership |
| `clear_placement` | `entity: Id` | `mutate` on entity | placement record removed |
| `group_move` | `root: Id`, `translate`, `scale?` | `mutate` on root | root placement changed; children local placements unchanged |
| `reparent` | `entity: Id`, `toComposite?: Id` | `mutate` on entity, old Composite, new Composite | membership edge moved atomically; world transform preserved (C-22) |
| BCS operations: `group`, `add_member`, `remove_member`, `replace_brain`, `dissolve`, `set_presentation` | as BCS | `mutate` on Composite; adopting an existing entity also `mutate` on entity | as BCS table |
| `save_as`, `fork` | as BCS | `mutate` on Composite; `save_as` also `mutate` on world if publishing | as BCS table |
| `instantiate` | `definition: DefRef`, `placement?` | `mutate` on containing Composite if placed as member, otherwise `world` | fresh Composite and child entities with template provenance |
| `designate`, `handoff` | `composite: Id`, `run: Id` | `mutate` on Composite | designation and epoch update; grant materialised/revoked (BCS S-29/S-31) |
| `attach_run` | `host: Id`, `definition: DefRef`, `parent?` | `run` on host; if designating same transaction, `mutate` on Composite | new Run attached per BPS P-12 |
| `cancel_run`, `suspend_run`, `resume_run` | `run: Id` | `run` on host, or parent Run, or `world` | transitions per BPS P-10/P-40 |
| `acknowledge_run` | `run: Id` | `run` on host or `world` | terminal Run acknowledgement (P-46) |
| `set_policy` | `policy?: Policy` | `world` `mutate` | policy replaced/removed |
| `register_definition` | embedded definition or published `DefRef` | `world` `mutate` | adds/references definition after `(id, version, digest)` checks |

**B-11.** Operations that adopt an existing entity require `mutate` on both the entity and the
target Composite; operations that remove a member require only the Composite grant because the
member's own record is not changed. `run` never targets a Run id in an entity scope.

**B-12.** A document operation MUST reject rather than guess when authority, preconditions, or
interface repair options are missing (D-062).

## 5. Step ABI

**B-13.** A step receives a serialisable snapshot:

```ts
type ReadValue = {
  status: "available" | "unavailable" | "stalled" | "error";
  value?: BtsValue;             // present iff status is "available"
};
type StepSnapshot = {
  generation: number;
  state: BtsValue;
  config: BtsValue;
  reads: Record<PortId, ReadValue>;
  inbox: InboxItem[];
  grant?: DispatchGrant;
};
```

It receives no host Blockie state, no placement/geometry, no other entities, and no ambient
environment (P-21, C-23).

**B-14.** A step returns:

```ts
type StepResult = {
  state: BtsValue;                         // required
  publish?: Record<PortId, BtsValue>;      // value outputs in publishes, event outputs in emits
  dispatch?: Array<{ to: EntityRef; port: PortId; payload: BtsValue }>;
  effects?: Array<{ name: string; request: BtsValue; idempotencyKey: string }>;
  wait?: { reason: WaitReason; detail?: string };
  outcome?: { status: "succeeded" | "failed"; detail?: string };
};
```

`wait` and `outcome` are mutually exclusive (D-039/P-22). `publish` keys are limited to declared
`publishes`/`emits`; `dispatch.to` is in the grant's `memberSet` and never a Part; `effects` are
validated by BFX.

**B-15.** The runtime validates every StepResult before staging its effects; invalid shape/state is
a contract violation and aborts the transaction (BPS P-25). A step that exhausts fuel yields with
none of its result applied (D-057).

## 6. Views and sessions

**B-16.** A view is a filter over one World, not a copy: `{ id, camera, renderer?, entitySet?,
grantScope }`. Camera and grant scope are unrelated; framing grants nothing (D-024).

**B-17.** A session subscribes to committed generations only. It first receives a snapshot at a
committed generation and then each later committed generation in order; while catching up it MUST
not present a later generation as current if an earlier one is missing (F-13 `catching_up`).

**B-18.** Publication applies the view's entity set and grant scope before data leaves the host:
values or entities outside the view's read scope are redacted, including nested Composite
internals (C-55). The renderer is never an enforcement point (C-57).

**B-19.** A session may hold multiple views with independent grant scopes; command authority is
checked against the view/session grants at the boundary. Attention is derived (C-26) and grants
nothing.

## 7. Protocol versioning

**B-20.** The World document `protocol` is `blockies/0.<minor>`. A reader MUST reject a document
whose protocol pattern it does not implement and MUST NOT silently coerce unknown fields; schema
objects are closed. Adding a document field requires a protocol version bump.

**B-21.** Definition references resolve by `(id, version, digest)` against embedded definitions or
the host's published registry; unresolved, duplicate-ambiguous, or digest-mismatched references
reject (D-069).

## 8. Conformance

An implementation claiming BPR conformance MUST: implement the envelopes and diagnostics; enforce
the operation-to-authority table and boundary-once checking; implement the step snapshot/result
shapes and validation; serve committed generations with correct catch-up and redaction; enforce
protocol/definition resolution rules; and pass the BPR session/command vectors.

## 9. Not owned here

Document invariants and derivations (BCM/BCS); scheduling and steps (BPS); value types (BTS);
value phase (BVS); effect execution (BFX); canonical encoding (BENC).
