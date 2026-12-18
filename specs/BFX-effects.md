# BFX — Blockies Effects

**Version:** 0.1.0-draft
**Status:** Proposed. Normative once ratified.
**Derived from:** decisions 0001–0015, F-11, D-071; `architecture/layers.md`.
**Depends on:** BTS (value types), BPS (steps, failures, recovery), BPR (event envelope).

## 1. Normative language

Requirements are numbered `E-n`.

## 2. Declaration

**E-1.** A Process definition MAY declare an `effects` map. Each entry has a name (map key),
`request: BtsType`, `result: BtsType`, and `completionPort: PortId`.

**E-2.** `completionPort` MUST name a claimable event input (BCM C-34) of the host Blueprint and
MUST be included in the definition's `host.claims`. Violations reject at attach (BPS P-3/P-12).

**E-3.** An effect declaration is a contract, not a capability: it says what the definition may
request and what shape the result takes. It does not grant execution (BPS P-2, D-071).

**E-4.** The host's runtime snapshot declares which effect names are executable (the host effect
grant set). The grant set is deployment/host state, not a World document field.

## 3. Request

**E-5.** A step result MAY include `effects`: an ordered array of requests
`{ name: string, request: BtsValue, idempotencyKey: string }`.

**E-6.** Every request MUST name an effect declared by the Process definition, validate its
`request` against that effect's `request` type, and carry a non-empty `idempotencyKey`. A request
naming an undeclared or ungranted effect, failing its type, or missing its key is a contract
violation (BPS P-25); the transaction aborts and no request enters the outbox.

**E-7.** Effect requests are part of the transaction's committed result. If the transaction commits,
requests are committed to the effect outbox atomically with the generation; if it aborts or yields,
no request is committed. A yielded step's requests are discarded with the rest of that attempt's
output.

**E-8.** The outbox is runtime state outside the World document (BCM C-15). When the host claims
durable effects it MUST be durable with the committed generation; otherwise it is process-lifetime
and the host MUST state its loss policy.

## 4. Execution

**E-9.** Only the host/effect executor performs an effect, after the committing transaction's
commit phase (BPS P-27). A step, reducer, compute, or renderer never performs external I/O.

**E-10.** The executor MUST pass the request's `idempotencyKey` to the external operation when that
operation supports an idempotency key, and MUST retry with the same key. At-least-once dispatch is
permitted; duplicate side effects for a non-idempotent external operation are a host-adapter
concern and MUST be documented by the host.

**E-11.** Effect requests execute in the order committed for a given Run unless the host declares
concurrent execution in its runtime snapshot. Cross-Run ordering is unspecified.

**E-12.** An executor crash or ambiguous transport failure leaves the request eligible for
redelivery with the same idempotency key; it MUST NOT silently drop the request while durable
effects are claimed.

**E-13.** A Run reaching `cancelling` or terminal does not undo a dispatched effect. The host MAY
stop dispatching requests that have not yet been dispatched; it MUST NOT roll back a completed
external action.

## 5. Completion

**E-14.** An effect completion returns as a new event in a later transaction, addressed to the
host Blockie's `completionPort`. Its payload is the envelope:

```ts
type EffectCompletion = {
  effect: string;                       // declared effect name
  request: Id;                          // effect request id assigned at commit
  status: "ok" | "error" | "timeout" | "cancelled";
  value?: BtsValue;                     // present iff status is "ok"; validates against result type
  error?: string;                        // optional diagnostic when status is not "ok"
};
```

**E-15.** When `status` is `"ok"`, `value` MUST be present and validate against the effect's
`result` type; otherwise `value` MUST be absent. An invalid envelope is a contract violation of
the delivering adapter/host, never a partial delivery.

**E-16.** The completion event carries a new event id, `causation` equal to the event that caused
the requesting step when one exists, and `effectRequest` equal to the request id (BPR envelope).
`origin` is the host principal or session that owns the executor; `emitter` names the executor or
host, never a World entity unless a representative Blockie actually emitted it.

**E-17.** Because `completionPort` is claimed (E-2), a delivery while the requesting Run is still
attached appends to that Run's inbox and never invokes the host reducer (BPS P-15). A completion
for a request whose Run is terminal, cancelled, or no longer attached MUST be discarded with a
diagnostic and MUST NOT be delivered to a different Run.

**E-18.** Completion delivery is at-least-once and deduplicated by the effect request id at commit:
a duplicate completion for an already-committed request is acknowledged without a second inbox
append or reducer invocation.

**E-19.** Effect failure is reported through the completion status, not by aborting or rolling back
World state. The Run decides from the event whether to retry, wait, ask a human, or fail.

## 6. Conformance

An implementation claiming BFX conformance MUST: validate effect declarations and completion ports
at attach; commit outbox entries atomically with generations; execute only after commit and only
for granted effects; enforce idempotency-key retry rules; deliver typed completion envelopes in a
later transaction with dedupe and terminal-Run discard; and pass the BFX runtime vectors.

## 7. Not owned here

External I/O protocols, credential management, and concrete adapter APIs (A2/host). Type grammar
(BTS). Step scheduling and failure classes (BPS). World document schema (BCM/schema).
