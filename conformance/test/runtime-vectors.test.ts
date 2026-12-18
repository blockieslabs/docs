import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { behaviors, Runtime, ValueEvaluator } from "../src/runtime-harness.js";
import { readJson } from "../src/fixtures.js";
import { asList, clone, type Json } from "../src/json-utils.js";
import { formatDiagnostic, validateWorld } from "../src/validator.js";

function digest(text: string): string {
  return "sha256:" + createHash("sha256").update(text).digest("hex");
}

function prim(name: string): Json {
  return { kind: "primitive", name };
}

function rec(props: Record<string, Json> = {}, additional = false): Json {
  return { kind: "record", properties: props, additional_properties: additional };
}

function defref(d: Json): Json {
  return { id: d.id, version: d.version, digest: d.digest };
}

function makeBp(
  bpId: string,
  ports: Json[],
  opts: {
    stateType?: Json;
    initial?: Json;
    configType?: Json;
    defaults?: Json;
    reduceHandles?: string[];
    computeOutputs?: string[];
  } = {},
): Json {
  const bp: Json = {
    id: bpId,
    version: "1.0.0",
    digest: digest("bp:" + bpId),
    appearance: {
      geometry: { kind: "rect", width: 1, height: 1 },
      renderer: { id: "renderer.test", version: "1", digest: digest("renderer") },
    },
    state: { type: opts.stateType ?? rec(), initial: opts.initial ?? {} },
    config: { type: opts.configType ?? rec(), defaults: opts.defaults ?? {} },
    ports,
  };
  const logic: Json = {};
  if (opts.computeOutputs) {
    logic.compute = { module: digest("compute:" + bpId), export: "compute", outputs: opts.computeOutputs };
  }
  if (opts.reduceHandles) {
    logic.reduce = { module: digest("reduce:" + bpId), export: "reduce", handles: opts.reduceHandles };
  }
  if (Object.keys(logic).length > 0) bp.logic = logic;
  return bp;
}

function makeProc(
  procId: string,
  claims: string[],
  reads: string[],
  publishes: string[],
  emits: string[] = [],
  opts: { effects?: Json; idempotent?: boolean } = {},
): Json {
  const step: Json = { runtime: "test.ts/1", module: digest("step:" + procId), export: "step" };
  if (opts.idempotent !== undefined) step.idempotent = opts.idempotent;
  const proc: Json = {
    id: procId,
    version: "1.0.0",
    digest: digest("proc:" + procId),
    stateType: prim("integer"),
    host: { claims, reads, publishes, emits },
    step,
    wake: [{ reason: "inbox" }],
  };
  if (opts.effects) proc.effects = opts.effects;
  return proc;
}

function makeWorld(
  blueprints: Json[],
  processes: Json[],
  blockies: Record<string, Json>,
  composites: Record<string, Json>,
  connections: Json[],
  runs: Record<string, Json>,
  policy: Json | null = null,
): Json {
  const doc: Json = {
    protocol: "blockies/0.1",
    id: "world_test",
    frame: { id: "frame_main", space: "2d" },
    definitions: {
      published: { blueprints: [], processes: [], composites: [] },
      embedded: { blueprints, processes, composites: [] },
    },
    blockies,
    composites,
    placements: {},
    connections,
    runs,
  };
  if (policy !== null) doc.policy = policy;
  return doc;
}

function addBlockie(
  blockies: Record<string, Json>,
  bid: string,
  bp: Json,
  opts: { state: Json; config?: Json },
): void {
  blockies[bid] = {
    id: bid,
    blueprint: defref(bp),
    config: clone(opts.config ?? {}),
    state: clone(opts.state),
  };
}

function makeRun(
  rid: string,
  host: string,
  proc: Json,
  status: string,
  state = 0,
  grant: Json | null = null,
): Json {
  const run: Json = {
    id: rid,
    host,
    definition: defref(proc),
    status,
    ack: "unacknowledged",
    state,
    inbox: [],
  };
  if (status === "waiting") run.wait = { reason: "inbox" };
  if (grant) run.grant = grant;
  return run;
}

function deliverWorldPolicy(): Json {
  return { roles: [{ id: "operator", grants: [{ verb: "deliver", scope: { world: true } }] }] };
}

function loadTraceA(): Json {
  const doc = readJson("schema/examples/trace-a.json");
  doc.policy = {
    roles: [
      {
        id: "audience",
        grants: [{ verb: "deliver", scope: { endpoints: [{ composite: "C", alias: "press" }] } }],
      },
    ],
  };
  return doc;
}

function assertValid(doc: Json): void {
  expect(validateWorld(doc).map(formatDiagnostic)).toEqual([]);
}

describe("RT-A — button, manager failure and authority", () => {
  function setup() {
    const fail = { value: false };
    const calls = { step: 0 };
    const pressStep = (snapshot: Json): Json => {
      calls.step += 1;
      if (fail.value) throw new Error("boom");
      return { state: true, publish: { result: true }, wait: { reason: "inbox" } };
    };
    const b = behaviors({
      computes: { "org.example.lamp": (_s: Json, _c: Json, inputs: Json) => ({ shown: inputs.lit }) },
      steps: { "org.example.press": pressStep },
    });
    return { fail, calls, b };
  }

  it("RT-A-1 — press commits one generation", () => {
    const { calls, b } = setup();
    const doc = loadTraceA();
    assertValid(doc);
    const rt = new Runtime(doc, b);
    const res = rt.submitEvent(
      { id: "press-1", endpoint: { composite: "C", alias: "press" }, payload: {}, origin: "audience" },
      ["audience"],
    );
    expect(res.status).toBe("committed");
    expect(res.generation).toBe(1);
    const committed = rt.readCommitted();
    const r1 = committed.runs.R1;
    expect(r1.status).toBe("waiting");
    expect(r1.wait.reason).toBe("inbox");
    expect(r1.inbox).toEqual([]);
    expect(r1.state).toBe(true);
    expect(committed.blockies.lamp.state).toBe(false);
    const ev = new ValueEvaluator(committed, rt.processOutputs, b);
    expect(ev.resolveEndpoint({ blockie: "computerM", port: "result" })).toEqual(["available", true]);
    expect(ev.resolveEndpoint({ composite: "C", alias: "lit" })).toEqual(["available", true]);
    expect(ev.resolveEndpoint({ blockie: "lamp", port: "shown" })).toEqual(["available", true]);
    expect(calls.step).toBe(1);
  });

  it("RT-A-2 — step failure revokes manager and commits one generation", () => {
    const { fail, b } = setup();
    const rt = new Runtime(loadTraceA(), b);
    rt.submitEvent(
      { id: "press-1", endpoint: { composite: "C", alias: "press" }, payload: {}, origin: "audience" },
      ["audience"],
    );
    fail.value = true;
    const res2 = rt.submitEvent(
      { id: "press-2", endpoint: { composite: "C", alias: "press" }, payload: {}, origin: "audience" },
      ["audience"],
    );
    expect(res2.status).toBe("committed");
    expect(res2.generation).toBe(2);
    const c = rt.readCommitted();
    const r1 = c.runs.R1;
    expect(r1.status).toBe("failed");
    expect(r1.ack).toBe("unacknowledged");
    expect("grant" in r1).toBe(false);
    expect("manager" in c.composites.C).toBe(false);
    expect(c.composites.C.designationEpoch).toBe(2);
    expect(c.composites.C.members).toHaveLength(3);
    const ev = new ValueEvaluator(c, rt.processOutputs, b);
    expect(ev.resolveEndpoint({ blockie: "computerM", port: "result" })[0]).toBe("unavailable");
    expect(ev.resolveEndpoint({ composite: "C", alias: "lit" })[0]).toBe("unavailable");
    expect(ev.resolveEndpoint({ blockie: "lamp", port: "shown" })[0]).toBe("stalled");
  });

  it("RT-A-3 — unauthorised delivery is rejected before staging", () => {
    const calls = { step: 0, reduce: 0 };
    const b = behaviors({
      computes: { "org.example.lamp": (_s: Json, _c: Json, inputs: Json) => ({ shown: inputs.lit }) },
      reducers: {
        "org.example.computer": (state: Json) => {
          calls.reduce += 1;
          return [state, []];
        },
      },
      steps: {
        "org.example.press": () => {
          calls.step += 1;
          return { state: true, wait: { reason: "inbox" } };
        },
      },
    });
    const doc = loadTraceA();
    assertValid(doc);
    const rt = new Runtime(doc, b);
    const res = rt.submitEvent(
      { id: "press-unauth", endpoint: { composite: "C", alias: "press" }, payload: {}, origin: "stranger" },
      [],
    );
    expect(res.status).toBe("rejected");
    expect(res.generation).toBe(0);
    expect(res.trace).toEqual([]);
    expect(calls).toEqual({ step: 0, reduce: 0 });
  });
});

describe("RT-B — delegation and completion in a later transaction", () => {
  function setup() {
    const mgrBp = makeBp("mgr_bp", [
      { id: "on_task", direction: "in", kind: "event", type: rec(), claimable: true },
      { id: "on_done", direction: "in", kind: "event", type: rec(), claimable: true },
      { id: "in", direction: "in", kind: "value", type: prim("integer") },
    ], { stateType: prim("integer"), initial: 0 });
    const workerBp = makeBp("worker_bp", [
      { id: "on_task", direction: "in", kind: "event", type: rec(), claimable: true },
      { id: "out", direction: "out", kind: "value", type: prim("integer"), producer: "process" },
      { id: "done", direction: "out", kind: "event", type: rec() },
    ], { stateType: prim("integer"), initial: 0 });
    const mgrProc = makeProc("mgr_proc", ["on_task", "on_done"], [], [], []);
    const workerProc = makeProc("worker_proc", ["on_task"], [], ["out"], ["done"]);
    const blockies: Record<string, Json> = {};
    addBlockie(blockies, "M", mgrBp, { state: 0 });
    addBlockie(blockies, "W1", workerBp, { state: 0 });
    addBlockie(blockies, "W2", workerBp, { state: 0 });
    const comp: Json = {
      id: "C",
      origin: { kind: "grouping" },
      designationEpoch: 1,
      members: [
        { entity: { blockie: "M" }, role: "brain", provenance: "grouping" },
        { entity: { blockie: "W1" }, role: "member", provenance: "grouping" },
        { entity: { blockie: "W2" }, role: "member", provenance: "grouping" },
      ],
      manager: { run: "R1" },
      aliases: [
        {
          id: "task",
          direction: "in",
          kind: "event",
          type: rec(),
          refs: [{ blockie: "M", port: "on_task" }],
        },
      ],
      folds: [],
    };
    const runs: Record<string, Json> = {
      R1: makeRun("R1", "M", mgrProc, "waiting", 0, {
        composite: "C",
        epoch: 1,
        memberSet: [{ blockie: "M" }, { blockie: "W1" }, { blockie: "W2" }],
      }),
      RW1: makeRun("RW1", "W1", workerProc, "waiting", 0),
      RW2: makeRun("RW2", "W2", workerProc, "waiting", 0),
    };
    const connections: Json[] = [
      { id: "c_done", from: { blockie: "W2", port: "done" }, to: { blockie: "M", port: "on_done" } },
      { id: "c_out_in", from: { blockie: "W2", port: "out" }, to: { blockie: "M", port: "in" } },
    ];
    const doc = makeWorld(
      [mgrBp, workerBp],
      [mgrProc, workerProc],
      blockies,
      { C: comp },
      connections,
      runs,
      deliverWorldPolicy(),
    );
    assertValid(doc);
    const calls = { mgr: 0, worker: 0 };
    const mgrStep = (snapshot: Json): Json => {
      calls.mgr += 1;
      const ports = asList(snapshot.inbox).map((item: Json) => item.port);
      const state = snapshot.state + 1;
      if (ports.includes("on_task")) {
        return {
          state,
          dispatch: [{ to: { blockie: "W2" }, port: "on_task", payload: {} }],
          wait: { reason: "inbox" },
        };
      }
      return { state, wait: { reason: "inbox" } };
    };
    const workerStep = (snapshot: Json): Json => {
      calls.worker += 1;
      const state = snapshot.state + 1;
      return { state, publish: { out: 40 + state, done: {} }, wait: { reason: "inbox" } };
    };
    const b = behaviors({ steps: { mgr_proc: mgrStep, worker_proc: workerStep } });
    return { doc, b, calls };
  }

  it("RT-B-1 — delegate steps each Run once and dispatches with causation", () => {
    const { doc, b, calls } = setup();
    const rt = new Runtime(doc, b);
    const res = rt.submitEvent(
      { id: "task-1", endpoint: { composite: "C", alias: "task" }, payload: {}, origin: "operator" },
      ["operator"],
    );
    expect(res.status).toBe("committed");
    expect(res.generation).toBe(1);
    expect(calls.mgr).toBe(1);
    expect(calls.worker).toBe(1);
    const dispatchTrace = (res.trace as Json[]).filter((t) => t.kind === "dispatch");
    expect(dispatchTrace).toHaveLength(1);
    expect(dispatchTrace[0].event).not.toBe("task-1");
    expect(dispatchTrace[0].causation).toBe("task-1");
    const c = rt.readCommitted();
    expect(c.runs.RW2.inbox).toEqual([]);
    const ev = new ValueEvaluator(c, rt.processOutputs, b);
    expect(ev.resolveEndpoint({ blockie: "W2", port: "out" })).toEqual(["available", 41]);
    expect(calls.mgr).toBe(1);
  });

  it("RT-B-2 — completion arrives in a later transaction", () => {
    const { doc, b, calls } = setup();
    const rt = new Runtime(doc, b);
    rt.submitEvent(
      { id: "task-1", endpoint: { composite: "C", alias: "task" }, payload: {}, origin: "operator" },
      ["operator"],
    );
    const res2 = rt.nextTransaction();
    expect(res2).not.toBeNull();
    expect(res2!.status).toBe("committed");
    expect(res2!.generation).toBe(2);
    expect(calls.mgr).toBe(2);
    expect(calls.worker).toBe(1);
    const c = rt.readCommitted();
    expect(c.runs.R1.inbox).toEqual([]);
    expect(c.runs.R1.state).toBe(2);
  });
});

describe("RT-C — standalone supervisor reads", () => {
  function setup() {
    const sourceBp = makeBp("source_bp", [
      { id: "set", direction: "in", kind: "event", type: rec() },
      { id: "lit", direction: "out", kind: "value", type: prim("boolean"), producer: "compute" },
    ], { stateType: prim("boolean"), initial: false, reduceHandles: ["set"], computeOutputs: ["lit"] });
    const partBp = makeBp("part_bp", [], { stateType: rec(), initial: {} });
    const supBp = makeBp("sup_bp", [
      { id: "watch", direction: "in", kind: "event", type: rec(), claimable: true },
      { id: "A", direction: "in", kind: "value", type: prim("boolean") },
      { id: "B", direction: "in", kind: "value", type: prim("boolean") },
    ], { stateType: prim("integer"), initial: 0 });
    const supProc = makeProc("sup_proc", ["watch"], ["A", "B"], [], []);
    const blockies: Record<string, Json> = {};
    addBlockie(blockies, "sourceA", sourceBp, { state: false });
    addBlockie(blockies, "partA", partBp, { state: {} });
    addBlockie(blockies, "sourceB", sourceBp, { state: false });
    addBlockie(blockies, "partB", partBp, { state: {} });
    addBlockie(blockies, "S", supBp, { state: 0 });
    const comps: Record<string, Json> = {};
    for (const [cid, brain, part] of [
      ["C_A", "sourceA", "partA"],
      ["C_B", "sourceB", "partB"],
    ] as const) {
      comps[cid] = {
        id: cid,
        origin: { kind: "grouping" },
        designationEpoch: 0,
        members: [
          { entity: { blockie: brain }, role: "brain", provenance: "grouping" },
          { entity: { blockie: part }, role: "part", provenance: "grouping" },
        ],
        aliases: [
          {
            id: "set",
            direction: "in",
            kind: "event",
            type: rec(),
            refs: [{ blockie: brain, port: "set" }],
          },
          {
            id: "lit",
            direction: "out",
            kind: "value",
            type: prim("boolean"),
            refs: [{ blockie: brain, port: "lit" }],
          },
        ],
        folds: [],
      };
    }
    const runs: Record<string, Json> = { R_s: makeRun("R_s", "S", supProc, "waiting", 0) };
    const connections: Json[] = [
      { id: "cA", from: { composite: "C_A", alias: "lit" }, to: { blockie: "S", port: "A" } },
      { id: "cB", from: { composite: "C_B", alias: "lit" }, to: { blockie: "S", port: "B" } },
    ];
    const doc = makeWorld(
      [sourceBp, partBp, supBp],
      [supProc],
      blockies,
      comps,
      connections,
      runs,
      deliverWorldPolicy(),
    );
    assertValid(doc);
    const calls = { sup: 0 };
    const snapshots: Json[] = [];
    const sourceReduce = (state: boolean): [boolean, Json[]] => [!state, []];
    const sourceCompute = (state: boolean): Json => ({ lit: state });
    const supStep = (snapshot: Json): Json => {
      calls.sup += 1;
      snapshots.push(snapshot);
      return { state: snapshot.state + 1, wait: { reason: "dependency" } };
    };
    const b = behaviors({
      reducers: { source_bp: sourceReduce },
      computes: { source_bp: sourceCompute },
      steps: { sup_proc: supStep },
    });
    return { doc, b, calls, snapshots };
  }

  it("RT-C-1 — supervisor reads both inputs without Composite authority", () => {
    const { doc, b, calls, snapshots } = setup();
    const rt = new Runtime(doc, b);
    const res = rt.submitEvent(
      { id: "watch-1", endpoint: { blockie: "S", port: "watch" }, payload: {}, origin: "operator" },
      ["operator"],
    );
    expect(res.status).toBe("committed");
    expect(res.generation).toBe(1);
    expect(calls.sup).toBe(1);
    expect(snapshots.length).toBeGreaterThan(0);
    const reads = snapshots[snapshots.length - 1]!.reads;
    expect(reads.A.status).toBe("available");
    expect(reads.B.status).toBe("available");
    expect(reads.A.value).toBe(false);
    expect(reads.B.value).toBe(false);
    const c = rt.readCommitted();
    for (const comp of Object.values(c.composites) as Json[]) {
      for (const edge of comp.members) {
        expect(edge.entity).not.toEqual({ blockie: "S" });
      }
    }
    expect(c.runs.R_s.wait.reason).toBe("dependency");
  });

  it("RT-C-2 — dependency wake schedules for transaction N+1", () => {
    const { doc, b, calls, snapshots } = setup();
    const rt = new Runtime(doc, b);
    rt.submitEvent(
      { id: "watch-1", endpoint: { blockie: "S", port: "watch" }, payload: {}, origin: "operator" },
      ["operator"],
    );
    const res2 = rt.submitEvent(
      { id: "setA-1", endpoint: { composite: "C_A", alias: "set" }, payload: {}, origin: "operator" },
      ["operator"],
    );
    expect(res2.status).toBe("committed");
    expect(res2.generation).toBe(2);
    expect(calls.sup).toBe(1);
    const res3 = rt.nextTransaction();
    expect(res3).not.toBeNull();
    expect(res3!.status).toBe("committed");
    expect(res3!.generation).toBe(3);
    expect(calls.sup).toBe(2);
    expect(snapshots[snapshots.length - 1]!.reads.A.value).toBe(true);
    expect(snapshots[snapshots.length - 1]!.reads.B.value).toBe(false);
  });
});

describe("RT-D — nested Composite dispatch through public aliases", () => {
  it("RT-D-1 — parent and Finance step, Ops does not", () => {
    const mgrBp = makeBp("mgr_bp", [
      { id: "refresh", direction: "in", kind: "event", type: rec(), claimable: true },
      { id: "total", direction: "out", kind: "value", type: prim("number"), producer: "process" },
    ], { stateType: prim("integer"), initial: 0 });
    const partBp = makeBp("part_bp", [], { stateType: rec(), initial: {} });
    const finProc = makeProc("fin_proc", ["refresh"], [], ["total"], []);
    const compProc = makeProc("comp_proc", ["refresh"], [], [], []);
    const blockies: Record<string, Json> = {};
    addBlockie(blockies, "CompBrain", mgrBp, { state: 0 });
    addBlockie(blockies, "FinBrain", mgrBp, { state: 0 });
    addBlockie(blockies, "FinPart", partBp, { state: {} });
    addBlockie(blockies, "OpsBrain", mgrBp, { state: 0 });
    addBlockie(blockies, "OpsPart", partBp, { state: {} });
    const childComp = (cid: string, brain: string, part: string, runId: string): Json => ({
      id: cid,
      origin: { kind: "grouping" },
      designationEpoch: 1,
      members: [
        { entity: { blockie: brain }, role: "brain", provenance: "grouping" },
        { entity: { blockie: part }, role: "part", provenance: "grouping" },
      ],
      manager: { run: runId },
      aliases: [
        {
          id: "refresh",
          direction: "in",
          kind: "event",
          type: rec(),
          refs: [{ blockie: brain, port: "refresh" }],
        },
        {
          id: "total",
          direction: "out",
          kind: "value",
          type: prim("number"),
          refs: [{ blockie: brain, port: "total" }],
        },
      ],
      folds: [],
    });
    const comps: Record<string, Json> = {
      Finance: childComp("Finance", "FinBrain", "FinPart", "RFin"),
      Ops: childComp("Ops", "OpsBrain", "OpsPart", "ROps"),
      Company: {
        id: "Company",
        origin: { kind: "grouping" },
        designationEpoch: 1,
        members: [
          { entity: { blockie: "CompBrain" }, role: "brain", provenance: "grouping" },
          { entity: { composite: "Finance" }, role: "member", provenance: "grouping" },
          { entity: { composite: "Ops" }, role: "member", provenance: "grouping" },
        ],
        manager: { run: "RComp" },
        aliases: [
          {
            id: "refresh",
            direction: "in",
            kind: "event",
            type: rec(),
            refs: [{ blockie: "CompBrain", port: "refresh" }],
          },
          {
            id: "revenue",
            direction: "out",
            kind: "value",
            type: prim("number"),
            refs: [{ composite: "Finance", alias: "total" }],
          },
        ],
        folds: [],
      },
    };
    const runs: Record<string, Json> = {
      RComp: makeRun("RComp", "CompBrain", compProc, "waiting", 0, {
        composite: "Company",
        epoch: 1,
        memberSet: [{ blockie: "CompBrain" }, { composite: "Finance" }, { composite: "Ops" }],
      }),
      RFin: makeRun("RFin", "FinBrain", finProc, "waiting", 0, {
        composite: "Finance",
        epoch: 1,
        memberSet: [{ blockie: "FinBrain" }],
      }),
      ROps: makeRun("ROps", "OpsBrain", finProc, "waiting", 0, {
        composite: "Ops",
        epoch: 1,
        memberSet: [{ blockie: "OpsBrain" }],
      }),
    };
    const doc = makeWorld(
      [mgrBp, partBp],
      [finProc, compProc],
      blockies,
      comps,
      [],
      runs,
      deliverWorldPolicy(),
    );
    assertValid(doc);
    const calls = { comp: 0, fin: 0, ops: 0 };
    const finStep = (snapshot: Json): Json => {
      calls.fin += 1;
      return { state: snapshot.state + 1, publish: { total: 42 }, wait: { reason: "inbox" } };
    };
    const compStep = (snapshot: Json): Json => {
      calls.comp += 1;
      return {
        state: snapshot.state + 1,
        dispatch: [{ to: { composite: "Finance" }, port: "refresh", payload: {} }],
        wait: { reason: "inbox" },
      };
    };
    void calls.ops;
    const b = behaviors({ steps: { fin_proc: finStep, comp_proc: compStep } });
    const rt = new Runtime(doc, b);
    const res = rt.submitEvent(
      { id: "refresh-1", endpoint: { composite: "Company", alias: "refresh" }, payload: {}, origin: "operator" },
      ["operator"],
    );
    expect(res.status).toBe("committed");
    expect(res.generation).toBe(1);
    expect(calls.comp).toBe(1);
    expect(calls.fin).toBe(1);
    expect(calls.ops).toBe(0);
    const dispatchTrace = (res.trace as Json[]).filter((t) => t.kind === "dispatch");
    expect(dispatchTrace.length).toBeGreaterThan(0);
    expect(dispatchTrace[0].endpoint).toEqual({ composite: "Finance", alias: "refresh" });
    expect(JSON.stringify(dispatchTrace.map((t) => t.endpoint))).not.toContain("FinBrain");
    const c = rt.readCommitted();
    const ev = new ValueEvaluator(c, rt.processOutputs, b);
    expect(ev.resolveEndpoint({ composite: "Company", alias: "revenue" })).toEqual(["available", 42]);
    const publicText = JSON.stringify(c.composites.Company.aliases);
    expect(publicText).not.toContain("FinBrain");
    expect(publicText).not.toContain("FinPart");
  });
});

describe("RT-E — effects and completion", () => {
  function setup(effectGrants: string[]) {
    const hostBp = makeBp("effect_host_bp", [
      { id: "on_start", direction: "in", kind: "event", type: rec(), claimable: true },
      { id: "payment_result", direction: "in", kind: "event", type: rec({}, true), claimable: true },
      { id: "status", direction: "out", kind: "value", type: prim("string"), producer: "process" },
    ], { stateType: prim("integer"), initial: 0 });
    const payer = makeProc(
      "payer",
      ["on_start", "payment_result"],
      [],
      ["status"],
      [],
      {
        effects: {
          "payment.authorize": {
            request: prim("string"),
            result: prim("boolean"),
            completionPort: "payment_result",
          },
        },
      },
    );
    const blockies: Record<string, Json> = {};
    addBlockie(blockies, "host", hostBp, { state: 0 });
    const runs: Record<string, Json> = { R: makeRun("R", "host", payer, "waiting", 0) };
    const doc = makeWorld([hostBp], [payer], blockies, {}, [], runs, deliverWorldPolicy());
    assertValid(doc);
    const calls = { step: 0 };
    const payerStep = (snapshot: Json): Json => {
      calls.step += 1;
      const ports = asList(snapshot.inbox).map((item: Json) => item.port);
      const state = snapshot.state + 1;
      if (ports.includes("on_start")) {
        return {
          state,
          effects: [{ name: "payment.authorize", request: "100", idempotencyKey: "pay-1" }],
          wait: { reason: "inbox" },
        };
      }
      return { state, publish: { status: "ok" }, wait: { reason: "inbox" } };
    };
    const b = behaviors({ steps: { payer: payerStep } });
    return { doc, b, calls, payerStep };
  }

  it("RT-E-1 — request commits atomically and completion arrives later", () => {
    const { doc, b, calls } = setup(["payment.authorize"]);
    const rt = new Runtime(doc, b, ["payment.authorize"]);
    const res = rt.submitEvent(
      { id: "start-1", endpoint: { blockie: "host", port: "on_start" }, payload: {}, origin: "operator" },
      ["operator"],
    );
    expect(res.status).toBe("committed");
    expect(res.generation).toBe(1);
    expect(calls.step).toBe(1);
    expect(rt.runtime.outbox).toHaveLength(1);
    expect(rt.runtime.outbox[0].name).toBe("payment.authorize");
    expect(rt.readCommitted().runs.R.status).toBe("waiting");
    const outbox = rt.takeOutbox();
    const req = outbox[0];
    const res2 = rt.deliverEffectCompletion(req, "ok", true);
    expect(res2.status).toBe("committed");
    expect(res2.generation).toBe(2);
    expect(calls.step).toBe(2);
    const c = rt.readCommitted();
    expect(c.runs.R.inbox).toEqual([]);
    expect(c.runs.R.state).toBe(2);
    expect(c.runs.R.status).toBe("waiting");
  });

  it("RT-E-2 — duplicate completion is acknowledged without a new generation", () => {
    const { doc, b, calls } = setup(["payment.authorize"]);
    const rt = new Runtime(doc, b, ["payment.authorize"]);
    rt.submitEvent(
      { id: "start-1", endpoint: { blockie: "host", port: "on_start" }, payload: {}, origin: "operator" },
      ["operator"],
    );
    const req = rt.takeOutbox()[0];
    rt.deliverEffectCompletion(req, "ok", true);
    const before = calls.step;
    const dup = rt.deliverEffectCompletion(req, "ok", true);
    expect(dup.status).toBe("duplicate_ignored");
    expect(dup.generation).toBe(2);
    expect(calls.step).toBe(before);
  });

  it("RT-E-3 — ungranted effect aborts the transaction with no outbox entry", () => {
    const { doc, b, payerStep } = setup([]);
    const rt3 = new Runtime(clone(doc), behaviors({ steps: { payer: payerStep } }), []);
    const before = rt3.readCommitted();
    const res3 = rt3.submitEvent(
      { id: "start-2", endpoint: { blockie: "host", port: "on_start" }, payload: {}, origin: "operator" },
      ["operator"],
    );
    expect(res3.status).toBe("aborted");
    expect(res3.generation).toBe(0);
    expect(rt3.runtime.outbox).toEqual([]);
    expect(rt3.readCommitted()).toEqual(before);
  });
});

describe("RT-V — compute error stalls downstream without fallback", () => {
  it("RT-V-1 — gauge compute error, downstream compute not evaluated", () => {
    const counterBp = makeBp("counter_bp", [
      { id: "increment", direction: "in", kind: "event", type: rec() },
      { id: "count", direction: "out", kind: "value", type: prim("integer"), producer: "compute" },
    ], { stateType: prim("integer"), initial: 0, reduceHandles: ["increment"], computeOutputs: ["count"] });
    const gaugeBp = makeBp("gauge_bp", [
      { id: "count", direction: "in", kind: "value", type: prim("integer") },
      { id: "level", direction: "out", kind: "value", type: prim("integer"), producer: "compute" },
    ], { stateType: rec(), initial: {}, computeOutputs: ["level"] });
    const panelBp = makeBp("panel_bp", [
      { id: "level", direction: "in", kind: "value", type: prim("integer") },
      { id: "display", direction: "out", kind: "value", type: prim("string"), producer: "compute" },
    ], { stateType: rec(), initial: {}, computeOutputs: ["display"] });
    const blockies: Record<string, Json> = {};
    addBlockie(blockies, "counter", counterBp, { state: 0 });
    addBlockie(blockies, "gauge", gaugeBp, { state: {} });
    addBlockie(blockies, "panel", panelBp, { state: {} });
    const connections: Json[] = [
      { id: "c1", from: { blockie: "counter", port: "count" }, to: { blockie: "gauge", port: "count" } },
      { id: "c2", from: { blockie: "gauge", port: "level" }, to: { blockie: "panel", port: "level" } },
    ];
    const doc = makeWorld([counterBp, gaugeBp, panelBp], [], blockies, {}, connections, {}, deliverWorldPolicy());
    assertValid(doc);
    const calls = { gauge: 0, panel: 0 };
    const b = behaviors({
      reducers: { counter_bp: (state: number) => [state + 1, []] },
      computes: {
        counter_bp: (state: number) => ({ count: state }),
        gauge_bp: () => {
          calls.gauge += 1;
          throw new Error("divide by zero");
        },
        panel_bp: (_state: Json, _config: Json, inputs: Json) => {
          calls.panel += 1;
          return { display: String(inputs.level) };
        },
      },
    });
    const rt = new Runtime(doc, b);
    const res = rt.submitEvent(
      { id: "inc-1", endpoint: { blockie: "counter", port: "increment" }, payload: {}, origin: "operator" },
      ["operator"],
    );
    expect(res.status).toBe("committed");
    expect(res.generation).toBe(1);
    expect(calls.gauge).toBe(1);
    expect(calls.panel).toBe(0);
    const c = rt.readCommitted();
    const ev = new ValueEvaluator(c, rt.processOutputs, b);
    expect(ev.resolveEndpoint({ blockie: "counter", port: "count" })).toEqual(["available", 1]);
    expect(ev.resolveEndpoint({ blockie: "gauge", port: "level" })[0]).toBe("error");
    expect(ev.resolveEndpoint({ blockie: "panel", port: "display" })[0]).toBe("stalled");
  });
});
