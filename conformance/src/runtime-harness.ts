/**
 * Small deterministic reference runtime harness for Blockies conformance vectors.
 *
 * This is a test/reference harness, not the production A1 engine. Behaviour is supplied by
 * JavaScript/TypeScript callables keyed by Blueprint/Process definition id, standing in for
 * real JS/WASM adapter modules.
 */

import {
  asList,
  asObj,
  clone,
  deepEqual,
  isObj,
  stableJson,
  type Json,
} from "./json-utils.js";
import {
  ACTIVE_RUN_STATUSES,
  TERMINAL_RUN_STATUSES,
  authorizeEvent,
  validateValue,
  type Diagnostic,
} from "./validator.js";

export class ContractViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContractViolation";
  }
}

export type ReducerFn = (state: Json, config: Json, event: Json) => [Json, Json[]];
export type ComputeFn = (state: Json, config: Json, inputs: Record<string, Json>) => Json;
export type StepFn = (snapshot: Json) => Json;

export interface Behaviors {
  reducers: Record<string, ReducerFn>;
  computes: Record<string, ComputeFn>;
  steps: Record<string, StepFn>;
}

export function behaviors(partial: Partial<Behaviors> = {}): Behaviors {
  return {
    reducers: partial.reducers ?? {},
    computes: partial.computes ?? {},
    steps: partial.steps ?? {},
  };
}

// ---------- small document lookups ----------

function bpByRef(doc: Json, ref: Json): Json | null {
  for (const bp of asList(asObj(asObj(doc?.definitions).embedded).blueprints)) {
    if (bp?.id === ref?.id && bp?.version === ref?.version && bp?.digest === ref?.digest) return bp;
  }
  return null;
}

function procByRef(doc: Json, ref: Json): Json | null {
  for (const proc of asList(asObj(asObj(doc?.definitions).embedded).processes)) {
    if (proc?.id === ref?.id && proc?.version === ref?.version && proc?.digest === ref?.digest) return proc;
  }
  return null;
}

function bpOfBlockie(doc: Json, bid: string): Json | null {
  const b = asObj(doc?.blockies)[bid];
  return isObj(b) ? bpByRef(doc, b.blueprint) : null;
}

function ports(bp: Json | null): Record<string, Json> {
  const out: Record<string, Json> = {};
  for (const port of asList(asObj(bp).ports)) {
    if (isObj(port)) out[port.id] = port;
  }
  return out;
}

function activeRuns(doc: Json): Record<string, Json> {
  const out: Record<string, Json> = {};
  for (const [rid, run] of Object.entries(asObj(doc?.runs))) {
    if (isObj(run) && ACTIVE_RUN_STATUSES.has(run.status)) out[rid] = run;
  }
  return out;
}

function runForHost(doc: Json, bid: string): [string, Json] | null {
  for (const [rid, run] of Object.entries(activeRuns(doc))) {
    if (run.host === bid) return [rid, run];
  }
  return null;
}

function resolveAliasInTargets(doc: Json, endpoint: Json): Array<[string, string]> {
  if (!isObj(endpoint)) return [];
  if ("blockie" in endpoint) return [[endpoint.blockie, endpoint.port]];
  const comp = asObj(doc?.composites)[endpoint.composite];
  if (!comp) return [];
  const alias = asList(comp.aliases).find((a) => isObj(a) && a.id === endpoint.alias);
  if (!alias || alias.direction !== "in") return [];
  const out: Array<[string, string]> = [];
  for (const ref of asList(alias.refs)) {
    if (!isObj(ref)) continue;
    if ("blockie" in ref) out.push([ref.blockie, ref.port]);
    else if ("composite" in ref) {
      out.push(...resolveAliasInTargets(doc, { composite: ref.composite, alias: ref.alias }));
    }
  }
  return out;
}

function resolveOutputEndpoint(
  doc: Json,
  endpoint: Json,
  seen: Set<string> = new Set(),
): [string, Json] | null {
  if (!isObj(endpoint)) return null;
  const key = stableJson(endpoint);
  if (seen.has(key)) return null;
  seen.add(key);
  if ("blockie" in endpoint) {
    return ["blockie", { blockie: endpoint.blockie, port: endpoint.port }];
  }
  const comp = asObj(doc?.composites)[endpoint.composite];
  if (!comp) return null;
  const alias = asList(comp.aliases).find((a) => isObj(a) && a.id === endpoint.alias);
  if (!alias || alias.direction !== "out") return null;
  const ref = asList(alias.refs)[0];
  if (!isObj(ref)) return null;
  if ("fold" in ref) return ["fold", { composite: endpoint.composite, fold: ref.fold }];
  if ("blockie" in ref) return ["blockie", { blockie: ref.blockie, port: ref.port }];
  if ("composite" in ref) {
    return resolveOutputEndpoint(doc, { composite: ref.composite, alias: ref.alias }, seen);
  }
  return null;
}

const OUTPUT_SEP = "\u0000";
function outputKey(bid: string, portId: string): string {
  return `${bid}${OUTPUT_SEP}${portId}`;
}

// ---------- value evaluator ----------

export class ValueEvaluator {
  readonly inputSources = new Map<string, Json>();
  readonly computeCache = new Map<string, Record<string, [string, Json]>>();
  readonly foldCache = new Map<string, [string, Json]>();
  private readonly computing = new Set<string>();

  constructor(
    readonly doc: Json,
    readonly processOutputs: Map<string, Json>,
    readonly behaviors: Behaviors,
  ) {
    for (const conn of asList(doc?.connections)) {
      if (!isObj(conn)) continue;
      for (const target of resolveAliasInTargets(doc, conn.to ?? {})) {
        this.inputSources.set(outputKey(target[0], target[1]), conn.from ?? {});
      }
    }
  }

  resolveEndpoint(endpoint: Json | null): [string, Json] {
    if (!isObj(endpoint)) return ["unavailable", null];
    const resolved = resolveOutputEndpoint(this.doc, endpoint);
    if (!resolved) return ["unavailable", null];
    const [kind, payload] = resolved;
    if (kind === "blockie") {
      const bid = payload.blockie;
      const portId = payload.port;
      const bp = bpOfBlockie(this.doc, bid);
      const port = ports(bp)[portId];
      if (!port || port.direction !== "out" || port.kind !== "value") return ["unavailable", null];
      if (port.producer === "process") {
        const active = runForHost(this.doc, bid);
        if (active === null) return ["unavailable", null];
        const key = outputKey(bid, portId);
        if (this.processOutputs.has(key)) return ["available", this.processOutputs.get(key)];
        return ["unavailable", null];
      }
      const outputs = this.evaluateBlockie(bid);
      return outputs[portId] ?? ["stalled", null];
    }
    if (kind === "fold") return this.evaluateFold(payload.composite, payload.fold);
    return ["unavailable", null];
  }

  evaluateBlockie(bid: string): Record<string, [string, Json]> {
    if (this.computeCache.has(bid)) return this.computeCache.get(bid)!;
    if (this.computing.has(bid)) return {};
    this.computing.add(bid);
    const bp = bpOfBlockie(this.doc, bid);
    const blockie = asObj(asObj(this.doc.blockies)[bid]);
    const bpPorts = ports(bp);
    const outPorts = Object.values(bpPorts).filter(
      (p) => p.direction === "out" && p.kind === "value" && p.producer === "compute",
    );
    const result: Record<string, [string, Json]> = {};
    for (const p of outPorts) result[p.id] = ["stalled", null];
    if (outPorts.length > 0) {
      const inputs: Record<string, [string, Json]> = {};
      const inPorts = Object.values(bpPorts).filter((p) => p.direction === "in" && p.kind === "value");
      for (const p of inPorts) {
        const src = this.inputSources.get(outputKey(bid, p.id));
        inputs[p.id] = src ? this.resolveEndpoint(src) : ["unavailable", null];
      }
      if (inPorts.length > 0 && Object.values(inputs).some(([status]) => status !== "available")) {
        for (const p of outPorts) result[p.id] = ["stalled", null];
      } else {
        const fn = this.behaviors.computes[bp?.id];
        if (!fn) {
          for (const p of outPorts) result[p.id] = ["stalled", null];
        } else {
          try {
            const values = fn(
              clone(blockie.state),
              clone(blockie.config),
              Object.fromEntries(
                Object.entries(inputs)
                  .filter(([, [status]]) => status === "available")
                  .map(([key, [, value]]) => [key, value]),
              ),
            );
            if (!isObj(values)) throw new Error("compute must return a dict");
            for (const p of outPorts) {
              const pid = p.id;
              if (!(pid in values)) {
                result[pid] = ["stalled", null];
              } else {
                const probe: Diagnostic[] = [];
                validateValue(p.type, values[pid], probe, `/compute/${bid}/${pid}`);
                if (probe.length > 0) throw new ContractViolation(JSON.stringify(probe[0]));
                result[pid] = ["available", values[pid]];
              }
            }
          } catch (error) {
            if (error instanceof ContractViolation) throw error;
            for (const p of outPorts) result[p.id] = ["error", null];
          }
        }
      }
    }
    this.computing.delete(bid);
    this.computeCache.set(bid, result);
    return result;
  }

  evaluateFold(cid: string, fid: string): [string, Json] {
    const key = `${cid}${OUTPUT_SEP}${fid}`;
    if (this.foldCache.has(key)) return this.foldCache.get(key)!;
    const comp = asObj(asObj(this.doc.composites)[cid]);
    const fold = asList(comp.folds).find((f) => isObj(f) && f.id === fid);
    if (!fold) return ["unavailable", null];
    const sel = asObj(fold.select);
    const edges = asList(comp.members);
    const selectedRefs =
      sel.kind === "members"
        ? asList(sel.members)
        : edges.filter((e) => isObj(e) && e.role === "member").map((e) => asObj(e).entity);
    const values: Json[] = [];
    for (const ref of selectedRefs) {
      let st: string;
      let val: Json;
      if (isObj(ref) && "blockie" in ref) {
        const bid = ref.blockie;
        const bp = bpOfBlockie(this.doc, bid);
        const port = ports(bp)[fold.port];
        if (!port) {
          this.foldCache.set(key, ["stalled", null]);
          return ["stalled", null];
        }
        [st, val] = this.resolveEndpoint({ blockie: bid, port: fold.port });
      } else {
        [st, val] = this.resolveEndpoint({
          composite: asObj(ref).composite,
          alias: fold.port,
        });
      }
      if (st !== "available") {
        this.foldCache.set(key, ["stalled", null]);
        return ["stalled", null];
      }
      values.push(val);
    }
    if (values.length === 0) {
      const out: [string, Json] = "emptyValue" in fold ? ["available", fold.emptyValue] : ["stalled", null];
      this.foldCache.set(key, out);
      return out;
    }
    const op = fold.op;
    try {
      let out: Json;
      if (op === "sum") out = values.reduce((a, b) => a + b, 0);
      else if (op === "count") out = values.length;
      else if (op === "min") out = values.reduce((a, b) => (a < b ? a : b));
      else if (op === "max") out = values.reduce((a, b) => (a > b ? a : b));
      else if (op === "collect") out = [...values];
      else throw new Error("unknown fold op");
      const result: [string, Json] = ["available", out];
      this.foldCache.set(key, result);
      return result;
    } catch {
      const result: [string, Json] = ["error", null];
      this.foldCache.set(key, result);
      return result;
    }
  }
}

// ---------- transaction context ----------

class TransactionContext {
  readonly trace: Json[] = [];
  readonly deferredEvents: Json[] = [];
  readonly stepped = new Set<string>();
  stepsUsed = 0;
  changed = false;
  readonly pendingOutbox: Json[] = [];
  readonly eventCounter: number;

  constructor(
    readonly rt: Runtime,
    readonly staged: Json,
  ) {
    this.eventCounter = rt.runtime.event_counter;
  }

  nextEventId(): string {
    this.rt.runtime.event_counter += 1;
    return `evt-${this.rt.runtime.event_counter}`;
  }
}

// ---------- runtime ----------

export class Runtime {
  doc: Json;
  generation = 0;
  readonly behaviors: Behaviors;
  readonly runtime: Json;
  readonly eventBudget: number;
  readonly stepBudget: number;
  processOutputs = new Map<string, Json>();
  readBaselines = new Map<string, Json>();
  lastResult: Json | null = null;
  private lastEvaluator: ValueEvaluator | null = null;

  constructor(
    document: Json,
    behaviorsArg: Partial<Behaviors> | Behaviors | null = null,
    effectGrants: Iterable<string> = [],
    eventBudget = 1000,
    stepBudget = 1000,
  ) {
    this.doc = clone(document);
    this.behaviors = behaviorsArg && "reducers" in behaviorsArg && "computes" in behaviorsArg && "steps" in behaviorsArg
      ? (behaviorsArg as Behaviors)
      : behaviors(behaviorsArg ?? {});
    this.eventBudget = eventBudget;
    this.stepBudget = stepBudget;
    this.runtime = {
      ready: {},
      pending_events: [],
      event_counter: 0,
      effect_counter: 0,
      outbox: [],
      effect_grants: new Set(effectGrants),
      effect_results_delivered: new Set<string>(),
    };
  }

  submitEvent(event: Json, roleIds: Iterable<string> = [], opts: { owner?: boolean; internal?: boolean } = {}): Json {
    const roles = new Set(roleIds);
    if (!opts.internal) {
      const diags = authorizeEvent(this.doc, event, roles, opts.owner ?? false);
      if (diags.length > 0) {
        this.lastResult = {
          status: "rejected",
          generation: this.generation,
          diagnostics: diags,
          trace: [],
        };
        return this.lastResult;
      }
    }
    return this.runTransaction([this.normaliseEvent(event)], roles);
  }

  nextTransaction(): Json | null {
    const pending = asList(this.runtime.pending_events);
    if (pending.length === 0 && Object.keys(asObj(this.runtime.ready)).length === 0) return null;
    this.runtime.pending_events = [];
    return this.runTransaction(pending, new Set(), true);
  }

  drain(maxTransactions = 20): Json[] {
    const results: Json[] = [];
    for (let i = 0; i < maxTransactions; i++) {
      const res = this.nextTransaction();
      if (res === null) break;
      results.push(res);
    }
    return results;
  }

  readCommitted(): Json {
    return clone(this.doc);
  }

  readTrace(result: Json | null = null): Json[] {
    return asList((result ?? this.lastResult ?? {}).trace);
  }

  private normaliseEvent(event: Json): Json {
    const ev = clone(event);
    if (!("id" in ev)) ev.id = `ext-${this.runtime.event_counter + 1}`;
    if (!("origin" in ev)) ev.origin = "principal";
    this.runtime.event_counter += 1;
    return ev;
  }

  private runTransaction(initialEvents: Json[], roles: Set<string>, internal = false): Json {
    void roles;
    void internal;
    const staged = clone(this.doc);
    const stagedOutputs = new Map<string, Json>(this.processOutputs);
    const ctx = new TransactionContext(this, staged);
    const readyBefore = clone(this.runtime.ready);
    try {
      // event phase
      const queue: Json[] = [...initialEvents];
      let eventsProcessed = 0;
      while (queue.length > 0) {
        if (eventsProcessed >= this.eventBudget) {
          throw new ContractViolation("event budget exhausted");
        }
        const ev = queue.shift()!;
        eventsProcessed += 1;
        this.deliverEvent(ctx, ev, queue, false);
      }
      // process phase
      this.processPhase(ctx, stagedOutputs);
      // terminal cleanup before value phase so absence/output availability are same generation
      this.terminalCleanup(ctx, stagedOutputs);
      // value phase
      const evaluator = new ValueEvaluator(staged, stagedOutputs, this.behaviors);
      this.evaluateAllValues(evaluator);
      // prepare/commit
      this.doc = staged;
      this.processOutputs = stagedOutputs;
      this.runtime.pending_events = ctx.deferredEvents;
      (this.runtime.outbox as Json[]).push(...ctx.pendingOutbox);
      this.generation += 1;
      this.scheduleDependencyWakes();
      ctx.trace.push({ phase: "commit", generation: this.generation });
      this.lastResult = {
        status: "committed",
        generation: this.generation,
        diagnostics: [],
        trace: ctx.trace,
      };
      return this.lastResult;
    } catch (error) {
      if (!(error instanceof ContractViolation)) throw error;
      this.doc = clone(this.doc);
      this.processOutputs = new Map(this.processOutputs);
      this.runtime.ready = readyBefore;
      this.lastResult = {
        status: "aborted",
        generation: this.generation,
        diagnostics: [{ code: "E_CONTRACT", message: error.message, path: "" }],
        trace: ctx.trace,
      };
      return this.lastResult;
    }
  }

  private deliverEvent(ctx: TransactionContext, ev: Json, queue: Json[] | null, processPhase: boolean): void {
    const endpoint = asObj(ev.endpoint);
    if ("composite" in endpoint) {
      const targets = resolveAliasInTargets(ctx.staged, endpoint);
      for (const [bid, portId] of targets) {
        this.deliverBlockieInput(ctx, bid, portId, ev, queue, processPhase);
      }
      return;
    }
    if ("blockie" in endpoint) {
      this.deliverBlockieInput(ctx, endpoint.blockie, endpoint.port, ev, queue, processPhase);
    }
  }

  private deliverBlockieInput(
    ctx: TransactionContext,
    bid: string,
    portId: string,
    ev: Json,
    queue: Json[] | null,
    processPhase: boolean,
  ): void {
    const doc = ctx.staged;
    const bp = bpOfBlockie(doc, bid);
    const port = ports(bp)[portId];
    if (!port || port.direction !== "in" || port.kind !== "event") {
      throw new ContractViolation(`event target ${bid}.${portId} is not an event input`);
    }
    const probe: Diagnostic[] = [];
    validateValue(port.type, ev.payload, probe, `/event/${bid}/${portId}`);
    if (probe.length > 0) throw new ContractViolation(JSON.stringify(probe[0]));
    const active = runForHost(doc, bid);
    let claimedRunId: string | null = null;
    if (active) {
      const [rid, run] = active;
      const proc = procByRef(doc, run.definition);
      if (proc && asList(asObj(proc.host).claims).includes(portId)) claimedRunId = rid;
    }
    if (claimedRunId) {
      const rid = claimedRunId;
      const run = asObj(asObj(doc.runs)[rid]);
      if (processPhase && ctx.stepped.has(rid)) {
        ctx.deferredEvents.push(clone(ev));
        return;
      }
      const deliveryId = `${ev.id}:${bid}.${portId}`;
      const item: Json = {
        delivery: deliveryId,
        event: ev.id,
        port: portId,
        payload: clone(ev.payload),
      };
      if (ev.causation !== undefined && ev.causation !== null) item.causation = ev.causation;
      (run.inbox ??= []).push(item);
      if (run.status === "waiting" || run.status === "queued") {
        run.status = "queued";
        delete run.wait;
      }
      ctx.rt.runtime.ready[rid] = ctx.rt.generation + 1;
      ctx.trace.push({
        phase: "event",
        kind: "inbox_append",
        event: ev.id,
        run: rid,
        port: portId,
      });
      return;
    }
    // reducer-owned input
    const reducer = this.behaviors.reducers[asObj(bp).id];
    if (!reducer) throw new ContractViolation(`no reducer for unclaimed input ${bid}.${portId}`);
    const blockie = asObj(asObj(doc.blockies)[bid]);
    let newState: Json;
    let emissions: Json[];
    try {
      [newState, emissions] = reducer(clone(blockie.state), clone(blockie.config), {
        port: portId,
        payload: clone(ev.payload),
        event: ev.id,
        causation: ev.causation,
      });
    } catch (error) {
      throw new ContractViolation(`reducer failure: ${error instanceof Error ? error.message : String(error)}`);
    }
    const stateProbe: Diagnostic[] = [];
    validateValue(asObj(asObj(bp?.state).type), newState, stateProbe, `/blockies/${bid}/state`);
    if (stateProbe.length > 0) throw new ContractViolation(JSON.stringify(stateProbe[0]));
    blockie.state = newState;
    ctx.changed = true;
    ctx.trace.push({ phase: "event", kind: "reduce", blockie: bid, port: portId });
    for (const emission of emissions ?? []) {
      const outPort = emission?.port;
      const payload = emission?.payload;
      this.emitOutputEvent(ctx, bid, outPort, payload, ev.id, queue, false);
    }
  }

  private emitOutputEvent(
    ctx: TransactionContext,
    bid: string,
    outPort: string,
    payload: Json,
    causation: Json,
    queue: Json[] | null,
    processPhase: boolean,
  ): void {
    const doc = ctx.staged;
    for (const conn of asList(doc.connections)) {
      if (!isObj(conn)) continue;
      const resolved = resolveOutputEndpoint(doc, conn.from ?? {});
      if (!resolved) continue;
      const [kind, ref] = resolved;
      if (kind !== "blockie" || ref.blockie !== bid || ref.port !== outPort) continue;
      const newEv: Json = {
        id: ctx.nextEventId(),
        endpoint: clone(conn.to),
        payload: clone(payload),
        origin: "in-world",
        emitter: bid,
        causation,
      };
      if (processPhase) {
        this.deliverProcessEvent(ctx, newEv);
      } else if (queue !== null) {
        queue.push(newEv);
      } else {
        this.deliverEvent(ctx, newEv, queue, false);
      }
    }
  }

  private deliverProcessEvent(ctx: TransactionContext, ev: Json): void {
    const endpoint = asObj(ev.endpoint);
    const targets: Array<[Json, Json]> =
      "composite" in endpoint
        ? resolveAliasInTargets(ctx.staged, endpoint)
        : "blockie" in endpoint
          ? [[endpoint.blockie, endpoint.port]]
          : [];
    for (const [bid, portId] of targets) {
      const active = runForHost(ctx.staged, bid);
      let claimed = false;
      if (active) {
        const [rid, run] = active;
        const proc = procByRef(ctx.staged, run.definition);
        if (proc && asList(asObj(proc.host).claims).includes(portId)) {
          claimed = true;
          if (!ctx.stepped.has(rid)) {
            const item: Json = {
              delivery: `${ev.id}:${bid}.${portId}`,
              event: ev.id,
              port: portId,
              payload: clone(ev.payload),
            };
            if (ev.causation !== undefined && ev.causation !== null) item.causation = ev.causation;
            (run.inbox ??= []).push(item);
            if (run.status === "waiting" || run.status === "queued") {
              run.status = "queued";
              delete run.wait;
            }
            ctx.rt.runtime.ready[rid] = ctx.rt.generation + 1;
            ctx.trace.push({
              phase: "process",
              kind: "dispatch",
              event: ev.id,
              run: rid,
              port: portId,
              endpoint: clone(ev.endpoint),
              causation: ev.causation,
            });
          } else {
            ctx.deferredEvents.push(clone(ev));
          }
        }
      }
      if (!claimed) {
        // unclaimed target: reducer work waits for next transaction (P-48)
        ctx.deferredEvents.push(clone(ev));
      }
    }
  }

  private processPhase(ctx: TransactionContext, stagedOutputs: Map<string, Json>): void {
    const doc = ctx.staged;
    for (;;) {
      const candidates: Array<[number, string]> = [];
      for (const [rid, readyGen] of Object.entries(asObj(this.runtime.ready))) {
        const run = asObj(doc.runs)[rid];
        if (ctx.stepped.has(rid) || !isObj(run)) continue;
        if (!ACTIVE_RUN_STATUSES.has(run.status)) continue;
        candidates.push([readyGen as number, rid]);
      }
      if (candidates.length === 0) break;
      if (ctx.stepsUsed >= this.stepBudget) break;
      candidates.sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
      const [, rid] = candidates[0]!;
      delete this.runtime.ready[rid];
      ctx.stepped.add(rid);
      ctx.stepsUsed += 1;
      const run = asObj(asObj(doc.runs)[rid]);
      const host = run.host;
      const proc = procByRef(doc, run.definition);
      const blockie = asObj(asObj(doc.blockies)[host]);
      const bp = bpOfBlockie(doc, host);
      const evaluator = new ValueEvaluator(doc, stagedOutputs, this.behaviors);
      const reads: Json = {};
      for (const portId of asList(asObj(proc?.host).reads)) {
        const src = evaluator.inputSources.get(outputKey(host, portId));
        const [st, val] = src ? evaluator.resolveEndpoint(src) : ["unavailable", null];
        reads[portId] = { status: st, ...(st === "available" ? { value: clone(val) } : {}) };
      }
      const snapshot: Json = {
        generation: this.generation,
        state: clone(run.state),
        config: clone(blockie.config),
        reads,
        inbox: clone(run.inbox ?? []),
        ...("grant" in run ? { grant: clone(run.grant) } : {}),
      };
      const stepFn = this.behaviors.steps[asObj(proc).id];
      if (!stepFn) throw new ContractViolation(`no step adapter for process ${asObj(proc).id}`);
      const wasCancelling = run.status === "cancelling";
      let result: Json;
      try {
        result = stepFn(snapshot);
      } catch (error) {
        // run-local failure commits
        ctx.trace.push({
          phase: "process",
          kind: "step_throw",
          run: rid,
          error: error instanceof Error ? error.message : String(error),
        });
        run.status = "failed";
        run.ack = "unacknowledged";
        delete run.wait;
        run.inbox = [];
        stagedOutputs.delete(outputKey(host, "result"));
        for (const key of [...stagedOutputs.keys()]) {
          if (key.startsWith(`${host}${OUTPUT_SEP}`)) stagedOutputs.delete(key);
        }
        delete this.runtime.ready[rid];
        ctx.changed = true;
        continue;
      }
      if (!isObj(result) || !("state" in result)) {
        throw new ContractViolation("step result must contain state");
      }
      if ("wait" in result && "outcome" in result) {
        throw new ContractViolation("step result cannot contain both wait and outcome");
      }
      const probe: Diagnostic[] = [];
      validateValue(asObj(proc).stateType, result.state, probe, `/runs/${rid}/state`);
      if (probe.length > 0) throw new ContractViolation(JSON.stringify(probe[0]));
      ctx.trace.push({
        phase: "process",
        kind: "step",
        run: rid,
        causation: asList(snapshot.inbox)[0]?.event ?? null,
      });
      if (wasCancelling) {
        run.state = result.state;
        run.status = "cancelled";
        run.ack = "unacknowledged";
        delete run.wait;
        run.inbox = [];
        this.clearHostOutputs(stagedOutputs, host);
        ctx.changed = true;
        continue;
      }
      run.state = result.state;
      run.inbox = [];
      const hostPorts = ports(bp);
      const hostContract = asObj(asObj(proc).host);
      // publish
      for (const [portId, value] of Object.entries(asObj(result.publish))) {
        const port = hostPorts[portId];
        if (port === undefined) throw new ContractViolation(`undeclared publish port ${portId}`);
        const publishProbe: Diagnostic[] = [];
        validateValue(port.type, value, publishProbe, `/publish/${portId}`);
        if (publishProbe.length > 0) throw new ContractViolation(JSON.stringify(publishProbe[0]));
        if (
          port.kind === "value" &&
          port.producer === "process" &&
          asList(hostContract.publishes).includes(portId)
        ) {
          stagedOutputs.set(outputKey(host, portId), clone(value));
        } else if (port.kind === "event" && asList(hostContract.emits).includes(portId)) {
          this.emitOutputEvent(
            ctx,
            host,
            portId,
            value,
            asList(snapshot.inbox)[0]?.event ?? null,
            null,
            true,
          );
        } else {
          throw new ContractViolation(`port ${portId} is not declared for publish/emits by this Run`);
        }
      }
      // dispatch
      for (const disp of asList(result.dispatch)) {
        this.validateDispatch(ctx, run, disp);
        const target = disp.to;
        const endpoint =
          "blockie" in target
            ? { blockie: target.blockie, port: disp.port }
            : { composite: target.composite, alias: disp.port };
        const ev: Json = {
          id: ctx.nextEventId(),
          endpoint,
          payload: clone(disp.payload),
          origin: "in-world",
          emitter: host,
          causation: asList(snapshot.inbox)[0]?.event ?? null,
        };
        this.deliverProcessEvent(ctx, ev);
      }
      // effects
      for (const req of asList(result.effects)) {
        this.validateEffectRequest(run, proc, req);
        this.runtime.effect_counter += 1;
        const outboxEntry: Json = {
          id: `eff-${this.runtime.effect_counter}`,
          run: rid,
          host,
          name: req.name,
          request: clone(req.request),
          idempotencyKey: req.idempotencyKey,
          completionPort: asObj(asObj(proc.effects)[req.name]).completionPort,
          status: "pending",
        };
        ctx.pendingOutbox.push(outboxEntry);
      }
      // outcome / wait / continue
      if ("outcome" in result) {
        const outcome = result.outcome;
        const status = isObj(outcome) ? outcome.status : outcome;
        if (status !== "succeeded" && status !== "failed") {
          throw new ContractViolation("step outcome must be succeeded or failed");
        }
        run.status = status;
        run.ack = "unacknowledged";
        delete run.wait;
        delete this.runtime.ready[rid];
        this.clearHostOutputs(stagedOutputs, host);
      } else if ("wait" in result) {
        const wait = result.wait;
        if (
          !isObj(wait) ||
          !new Set([
            "inbox",
            "human_permission",
            "human_question",
            "human_auth",
            "external_service",
            "timer",
            "dependency",
          ]).has(wait.reason)
        ) {
          throw new ContractViolation("invalid wait condition");
        }
        run.status = "waiting";
        run.wait = clone(wait);
      } else {
        run.status = "queued";
        this.runtime.ready[rid] = this.generation + 1;
      }
      ctx.changed = true;
    }
  }

  private clearHostOutputs(stagedOutputs: Map<string, Json>, host: string): void {
    for (const key of [...stagedOutputs.keys()]) {
      if (key.startsWith(`${host}${OUTPUT_SEP}`)) stagedOutputs.delete(key);
    }
  }

  private validateDispatch(ctx: TransactionContext, run: Json, disp: Json): void {
    const grant = run.grant;
    if (!isObj(grant)) throw new ContractViolation("Run has no dispatch grant");
    const target = disp?.to;
    if (!asList(grant.memberSet).some((member) => deepEqual(member, target))) {
      throw new ContractViolation("dispatch target outside memberSet");
    }
    const port = disp.port;
    if (typeof port !== "string") throw new ContractViolation("dispatch requires a port");
    const bid = isObj(target) ? target.blockie : null;
    if (bid) {
      const bp = bpOfBlockie(ctx.staged, bid);
      const p = ports(bp)[port];
      if (!p || p.direction !== "in" || p.kind !== "event") {
        throw new ContractViolation("dispatch target is not an event input");
      }
    }
  }

  private validateEffectRequest(run: Json, proc: Json | null, req: Json): void {
    void run;
    if (!isObj(req) || !req.idempotencyKey || typeof req.idempotencyKey !== "string") {
      throw new ContractViolation("effect request requires non-empty idempotencyKey");
    }
    const decls = asObj(asObj(proc).effects);
    const name = req.name;
    if (!(name in decls)) throw new ContractViolation(`undeclared effect ${name}`);
    if (!this.runtime.effect_grants.has(name)) {
      throw new ContractViolation(`effect ${name} is not granted by the host`);
    }
    const probe: Diagnostic[] = [];
    validateValue(asObj(decls[name]).request, req.request, probe, `/effects/${name}`);
    if (probe.length > 0) throw new ContractViolation(JSON.stringify(probe[0]));
  }

  private terminalCleanup(ctx: TransactionContext, stagedOutputs: Map<string, Json>): void {
    const doc = ctx.staged;
    for (const [rid, run] of Object.entries(asObj(doc.runs))) {
      if (!isObj(run) || !TERMINAL_RUN_STATUSES.has(run.status)) continue;
      const host = run.host;
      this.clearHostOutputs(stagedOutputs, host);
      if ("grant" in run) {
        const comp = asObj(asObj(doc.composites)[asObj(run.grant).composite]);
        if (isObj(comp) && isObj(comp.manager) && comp.manager.run === rid) {
          delete comp.manager;
          comp.designationEpoch = (comp.designationEpoch ?? 0) + 1;
        }
        delete run.grant;
        ctx.changed = true;
      }
      if (asObj(run.ack) !== undefined) {
        // failed/terminal runs remain unacknowledged; cleanup manager even if grant absent
      }
      for (const comp of Object.values(asObj(doc.composites))) {
        if (!isObj(comp)) continue;
        const mgr = comp.manager;
        if (isObj(mgr) && mgr.run === rid) {
          delete comp.manager;
          comp.designationEpoch = (comp.designationEpoch ?? 0) + 1;
          ctx.changed = true;
        }
      }
    }
    for (const run of Object.values(asObj(doc.runs))) {
      if (isObj(run) && TERMINAL_RUN_STATUSES.has(run.status) && "grant" in run) {
        delete run.grant;
        ctx.changed = true;
      }
    }
  }

  private evaluateAllValues(evaluator: ValueEvaluator): void {
    const doc = evaluator.doc;
    for (const bid of Object.keys(asObj(doc.blockies))) evaluator.evaluateBlockie(bid);
    for (const [cid, comp] of Object.entries(asObj(doc.composites))) {
      if (!isObj(comp)) continue;
      for (const fold of asList(comp.folds)) {
        evaluator.evaluateFold(cid, asObj(fold).id);
      }
    }
    this.lastEvaluator = evaluator;
  }

  private scheduleDependencyWakes(): void {
    const evaluator = this.lastEvaluator;
    if (!evaluator) return;
    const doc = this.doc;
    for (const [rid, run] of Object.entries(asObj(doc.runs))) {
      if (!isObj(run) || run.status !== "waiting") continue;
      const wait = asObj(run.wait);
      if (wait.reason !== "dependency") continue;
      const host = run.host;
      const proc = procByRef(doc, run.definition);
      const reads = asList(asObj(proc?.host).reads);
      const current: Json = {};
      for (const portId of reads) {
        const src = evaluator.inputSources.get(outputKey(host, portId));
        const [st, val] = src ? evaluator.resolveEndpoint(src) : ["unavailable", null];
        current[portId] = [st, clone(val)];
      }
      const baseline = this.readBaselines.get(rid);
      if (baseline === undefined) {
        this.readBaselines.set(rid, current);
      } else if (!deepEqual(baseline, current)) {
        this.readBaselines.set(rid, current);
        this.runtime.ready[rid] = this.generation;
      }
    }
  }

  // ---------- effects ----------

  deliverEffectCompletion(request: Json, status: string, value: Json = null, error: string | null = null): Json {
    const requestId = request.id;
    const delivered = this.runtime.effect_results_delivered as Set<string>;
    if (delivered.has(requestId)) {
      return { status: "duplicate_ignored", generation: this.generation, diagnostics: [], trace: [] };
    }
    if (status === "ok") {
      const run = asObj(asObj(this.doc.runs)[request.run]);
      const proc = procByRef(this.doc, run.definition);
      const probe: Diagnostic[] = [];
      validateValue(
        asObj(asObj(asObj(proc?.effects)[request.name]).result),
        value,
        probe,
        "/completion/value",
      );
      if (probe.length > 0) throw new ContractViolation(JSON.stringify(probe[0]));
    }
    const payload: Json = { effect: request.name, request: requestId, status };
    if (status === "ok") payload.value = value;
    if (error !== null) payload.error = error;
    const host = request.host;
    const port = request.completionPort;
    const run = asObj(this.doc.runs)[request.run];
    if (!run || TERMINAL_RUN_STATUSES.has(run.status) || run.host !== host) {
      delivered.add(requestId);
      return { status: "discarded_terminal", generation: this.generation, diagnostics: [], trace: [] };
    }
    const event: Json = {
      id: `effdone-${requestId}`,
      endpoint: { blockie: host, port },
      payload,
      origin: "effect-executor",
      effectRequest: requestId,
    };
    const res = this.submitEvent(event, [], { internal: true });
    if (res.status === "committed") delivered.add(requestId);
    return res;
  }

  takeOutbox(): Json[] {
    const out = clone(this.runtime.outbox);
    this.runtime.outbox = [];
    return out;
  }
}
