#!/usr/bin/env python3
"""Executable runtime conformance vectors (RT-A/B/C/D/E/V).

Each vector constructs a small World, registers Python stand-ins for reducer/compute/step
adapters, drives the reference harness in scripts/runtime_harness.py, and asserts the outcome
required by schema/0002-conformance-fixtures.md.
"""

from __future__ import annotations

import copy
import hashlib
import json
import sys
from pathlib import Path

import validator
from runtime_harness import Behaviors, Runtime, ValueEvaluator

ROOT = Path(__file__).resolve().parents[1]
FAILURES: list[str] = []


def check(vector: str, condition: bool, message: str) -> None:
    if not condition:
        FAILURES.append(f"{vector}: {message}")


def assert_valid(doc: dict, vector: str) -> None:
    diags = validator.validate_world(doc)
    if diags:
        raise AssertionError(f"{vector}: premise world invalid: {diags[0]}")


def digest(text: str) -> str:
    return "sha256:" + hashlib.sha256(text.encode("utf-8")).hexdigest()


def prim(name: str) -> dict:
    return {"kind": "primitive", "name": name}


def rec(props: dict | None = None, additional: bool = False) -> dict:
    return {"kind": "record", "properties": props or {}, "additional_properties": additional}


def defref(d: dict) -> dict:
    return {"id": d["id"], "version": d["version"], "digest": d["digest"]}


def make_bp(bp_id: str, ports: list[dict], *, state_type: dict | None = None,
            initial: object = None, config_type: dict | None = None, defaults: object = None,
            reduce_handles: list[str] | None = None, compute_outputs: list[str] | None = None) -> dict:
    bp = {
        "id": bp_id,
        "version": "1.0.0",
        "digest": digest("bp:" + bp_id),
        "appearance": {
            "geometry": {"kind": "rect", "width": 1, "height": 1},
            "renderer": {"id": "renderer.test", "version": "1", "digest": digest("renderer")},
        },
        "state": {"type": state_type or rec(), "initial": initial if initial is not None else {}},
        "config": {"type": config_type or rec(), "defaults": defaults if defaults is not None else {}},
        "ports": ports,
    }
    logic: dict = {}
    if compute_outputs:
        logic["compute"] = {"module": digest("compute:" + bp_id), "export": "compute", "outputs": compute_outputs}
    if reduce_handles:
        logic["reduce"] = {"module": digest("reduce:" + bp_id), "export": "reduce", "handles": reduce_handles}
    if logic:
        bp["logic"] = logic
    return bp


def make_proc(proc_id: str, claims: list[str], reads: list[str], publishes: list[str],
              emits: list[str] | None = None, *, effects: dict | None = None,
              idempotent: bool | None = None) -> dict:
    step = {"runtime": "test.py/1", "module": digest("step:" + proc_id), "export": "step"}
    if idempotent is not None:
        step["idempotent"] = idempotent
    proc = {
        "id": proc_id,
        "version": "1.0.0",
        "digest": digest("proc:" + proc_id),
        "stateType": prim("integer"),
        "host": {"claims": claims, "reads": reads, "publishes": publishes, "emits": emits or []},
        "step": step,
        "wake": [{"reason": "inbox"}],
    }
    if effects:
        proc["effects"] = effects
    return proc


def make_world(blueprints: list[dict], processes: list[dict], blockies: dict, composites: dict,
               connections: list[dict], runs: dict, *, policy: dict | None = None) -> dict:
    doc = {
        "protocol": "blockies/0.1",
        "id": "world_test",
        "frame": {"id": "frame_main", "space": "2d"},
        "definitions": {
            "published": {"blueprints": [], "processes": [], "composites": []},
            "embedded": {"blueprints": blueprints, "processes": processes, "composites": []},
        },
        "blockies": blockies,
        "composites": composites,
        "placements": {},
        "connections": connections,
        "runs": runs,
    }
    if policy is not None:
        doc["policy"] = policy
    return doc


def blockie(bp: dict, *, state: object, config: object | None = None) -> dict:
    return {"id": "", "blueprint": defref(bp), "config": copy.deepcopy(config if config is not None else {}), "state": copy.deepcopy(state)}


def add_blockie(blockies: dict, bid: str, bp: dict, *, state: object, config: object | None = None) -> None:
    b = blockie(bp, state=state, config=config)
    b["id"] = bid
    blockies[bid] = b


def make_run(rid: str, host: str, proc: dict, status: str, state: int = 0, *,
             grant: dict | None = None) -> dict:
    run = {
        "id": rid,
        "host": host,
        "definition": defref(proc),
        "status": status,
        "ack": "unacknowledged",
        "state": state,
        "inbox": [],
    }
    if status == "waiting":
        run["wait"] = {"reason": "inbox"}
    if grant:
        run["grant"] = grant
    return run


def deliver_world_policy() -> dict:
    return {"roles": [{"id": "operator", "grants": [{"verb": "deliver", "scope": {"world": True}}]}]}


# ---------------- RT-A ----------------

def load_trace_a() -> dict:
    doc = json.loads((ROOT / "schema" / "examples" / "trace-a.json").read_text(encoding="utf-8"))
    doc = copy.deepcopy(doc)
    doc["policy"] = {"roles": [{"id": "audience", "grants": [
        {"verb": "deliver", "scope": {"endpoints": [{"composite": "C", "alias": "press"}]}}
    ]}]}
    return doc


def rt_a_1_and_2() -> None:
    behaviors = Behaviors(
        computes={"org.example.lamp": lambda state, config, inputs: {"shown": inputs["lit"]}},
        steps={},
    )
    fail = {"value": False}
    calls = {"step": 0}

    def press_step(snapshot: dict) -> dict:
        calls["step"] += 1
        if fail["value"]:
            raise RuntimeError("boom")
        return {"state": True, "publish": {"result": True}, "wait": {"reason": "inbox"}}

    behaviors.steps["org.example.press"] = press_step
    doc = load_trace_a()
    assert_valid(doc, "RT-A-1")
    rt = Runtime(doc, behaviors)
    res = rt.submit_event({"id": "press-1", "endpoint": {"composite": "C", "alias": "press"},
                           "payload": {}, "origin": "audience"}, {"audience"})
    check("RT-A-1", res["status"] == "committed" and res["generation"] == 1, "transaction commit generation +1")
    committed = rt.read_committed()
    r1 = committed["runs"]["R1"]
    check("RT-A-1", r1["status"] == "waiting" and r1["wait"]["reason"] == "inbox", "R1 waiting on inbox")
    check("RT-A-1", r1["inbox"] == [] and r1["state"] is True, "R1 inbox consumed and state true")
    check("RT-A-1", committed["blockies"]["lamp"]["state"] is False, "lamp state unchanged")
    ev = ValueEvaluator(committed, rt.process_outputs, behaviors)
    check("RT-A-1", ev.resolve_endpoint({"blockie": "computerM", "port": "result"}) == ("available", True),
          "computerM.result = true")
    check("RT-A-1", ev.resolve_endpoint({"composite": "C", "alias": "lit"}) == ("available", True),
          "C.lit = true")
    check("RT-A-1", ev.resolve_endpoint({"blockie": "lamp", "port": "shown"}) == ("available", True),
          "lamp.shown = true")

    # RT-A-2: next press, step throws
    fail["value"] = True
    gen_before = res["generation"]
    res2 = rt.submit_event({"id": "press-2", "endpoint": {"composite": "C", "alias": "press"},
                            "payload": {}, "origin": "audience"}, {"audience"})
    check("RT-A-2", res2["status"] == "committed" and res2["generation"] == gen_before + 1,
          "failure commits one generation")
    c = rt.read_committed()
    r1 = c["runs"]["R1"]
    check("RT-A-2", r1["status"] == "failed" and r1["ack"] == "unacknowledged", "R1 failed unacknowledged")
    check("RT-A-2", "grant" not in r1, "dispatch grant revoked")
    check("RT-A-2", "manager" not in c["composites"]["C"], "C.manager absent")
    check("RT-A-2", c["composites"]["C"].get("designationEpoch") == 2, "designationEpoch incremented")
    check("RT-A-2", "C" in c["composites"] and len(c["composites"]["C"]["members"]) == 3, "C remains assembled")
    ev = ValueEvaluator(c, rt.process_outputs, behaviors)
    check("RT-A-2", ev.resolve_endpoint({"blockie": "computerM", "port": "result"})[0] == "unavailable",
          "computerM.result unavailable")
    check("RT-A-2", ev.resolve_endpoint({"composite": "C", "alias": "lit"})[0] == "unavailable",
          "C.lit unavailable")
    check("RT-A-2", ev.resolve_endpoint({"blockie": "lamp", "port": "shown"})[0] == "stalled",
          "lamp.shown stalled")


def rt_a_3() -> None:
    calls = {"step": 0, "reduce": 0}

    def step(snapshot: dict) -> dict:
        calls["step"] += 1
        return {"state": True, "wait": {"reason": "inbox"}}

    def reduce(state: object, config: dict, event: dict) -> tuple[object, list]:
        calls["reduce"] += 1
        return state, []

    behaviors = Behaviors(computes={"org.example.lamp": lambda s, c, i: {"shown": i["lit"]}},
                          reducers={"org.example.computer": reduce},
                          steps={"org.example.press": step})
    doc = load_trace_a()
    assert_valid(doc, "RT-A-3")
    rt = Runtime(doc, behaviors)
    res = rt.submit_event({"id": "press-unauth", "endpoint": {"composite": "C", "alias": "press"},
                           "payload": {}, "origin": "stranger"}, set())
    check("RT-A-3", res["status"] == "rejected", "unauthorised delivery rejected")
    check("RT-A-3", res["generation"] == 0, "generation unchanged")
    check("RT-A-3", res["trace"] == [], "no trace events")
    check("RT-A-3", calls["step"] == 0 and calls["reduce"] == 0, "no reducer or step invoked")


# ---------------- RT-B ----------------

def rt_b() -> None:
    mgr_bp = make_bp("mgr_bp", [
        {"id": "on_task", "direction": "in", "kind": "event", "type": rec(), "claimable": True},
        {"id": "on_done", "direction": "in", "kind": "event", "type": rec(), "claimable": True},
        {"id": "in", "direction": "in", "kind": "value", "type": prim("integer")},
    ], state_type=prim("integer"), initial=0, reduce_handles=None)
    worker_bp = make_bp("worker_bp", [
        {"id": "on_task", "direction": "in", "kind": "event", "type": rec(), "claimable": True},
        {"id": "out", "direction": "out", "kind": "value", "type": prim("integer"), "producer": "process"},
        {"id": "done", "direction": "out", "kind": "event", "type": rec()},
    ], state_type=prim("integer"), initial=0)
    mgr_proc = make_proc("mgr_proc", ["on_task", "on_done"], [], [], [])
    worker_proc = make_proc("worker_proc", ["on_task"], [], ["out"], ["done"])
    blockies: dict = {}
    add_blockie(blockies, "M", mgr_bp, state=0)
    add_blockie(blockies, "W1", worker_bp, state=0)
    add_blockie(blockies, "W2", worker_bp, state=0)
    comp = {
        "id": "C", "origin": {"kind": "grouping"}, "designationEpoch": 1,
        "members": [
            {"entity": {"blockie": "M"}, "role": "brain", "provenance": "grouping"},
            {"entity": {"blockie": "W1"}, "role": "member", "provenance": "grouping"},
            {"entity": {"blockie": "W2"}, "role": "member", "provenance": "grouping"},
        ],
        "manager": {"run": "R1"},
        "aliases": [
            {"id": "task", "direction": "in", "kind": "event", "type": rec(),
             "refs": [{"blockie": "M", "port": "on_task"}]},
        ],
        "folds": [],
    }
    runs = {
        "R1": make_run("R1", "M", mgr_proc, "waiting", 0,
                       grant={"composite": "C", "epoch": 1,
                              "memberSet": [{"blockie": "M"}, {"blockie": "W1"}, {"blockie": "W2"}]}),
        "RW1": make_run("RW1", "W1", worker_proc, "waiting", 0),
        "RW2": make_run("RW2", "W2", worker_proc, "waiting", 0),
    }
    connections = [
        {"id": "c_done", "from": {"blockie": "W2", "port": "done"}, "to": {"blockie": "M", "port": "on_done"}},
        {"id": "c_out_in", "from": {"blockie": "W2", "port": "out"}, "to": {"blockie": "M", "port": "in"}},
    ]
    doc = make_world([mgr_bp, worker_bp], [mgr_proc, worker_proc], blockies, {"C": comp},
                     connections, runs, policy=deliver_world_policy())
    assert_valid(doc, "RT-B-1")
    calls = {"mgr": 0, "worker": 0}

    def mgr_step(snapshot: dict) -> dict:
        calls["mgr"] += 1
        ports = [i["port"] for i in snapshot["inbox"]]
        state = snapshot["state"] + 1
        if "on_task" in ports:
            return {"state": state, "dispatch": [{"to": {"blockie": "W2"}, "port": "on_task", "payload": {}}],
                    "wait": {"reason": "inbox"}}
        return {"state": state, "wait": {"reason": "inbox"}}

    def worker_step(snapshot: dict) -> dict:
        calls["worker"] += 1
        state = snapshot["state"] + 1
        return {"state": state, "publish": {"out": 40 + state, "done": {}}, "wait": {"reason": "inbox"}}

    behaviors = Behaviors(steps={"mgr_proc": mgr_step, "worker_proc": worker_step})
    rt = Runtime(doc, behaviors)
    res = rt.submit_event({"id": "task-1", "endpoint": {"composite": "C", "alias": "task"},
                           "payload": {}, "origin": "operator"}, {"operator"})
    check("RT-B-1", res["status"] == "committed" and res["generation"] == 1, "commit generation +1")
    check("RT-B-1", calls["mgr"] == 1, "R1 steps exactly once")
    check("RT-B-1", calls["worker"] == 1, "RW2 steps exactly once")
    dispatch_trace = [t for t in res["trace"] if t.get("kind") == "dispatch"]
    check("RT-B-1", len(dispatch_trace) == 1 and dispatch_trace[0]["event"] != "task-1",
          "dispatch creates a new event")
    check("RT-B-1", dispatch_trace and dispatch_trace[0].get("causation") == "task-1",
          "dispatch causation = task event")
    c = rt.read_committed()
    check("RT-B-1", c["runs"]["RW2"]["inbox"] == [], "W2 inbox consumed")
    ev = ValueEvaluator(c, rt.process_outputs, behaviors)
    check("RT-B-1", ev.resolve_endpoint({"blockie": "W2", "port": "out"}) == ("available", 41),
          "W2.out changes")
    check("RT-B-1", calls["mgr"] == 1, "R1 is not re-run in this transaction")

    # RT-B-2: deferred completion arrives in a later transaction
    res2 = rt.next_transaction()
    check("RT-B-2", res2 is not None and res2["status"] == "committed" and res2["generation"] == 2,
          "completion commits generation +1")
    check("RT-B-2", calls["mgr"] == 2, "R1 steps in a later transaction")
    check("RT-B-2", calls["worker"] == 1, "RW2 does not re-step")
    c = rt.read_committed()
    check("RT-B-2", c["runs"]["R1"]["inbox"] == [] and c["runs"]["R1"]["state"] == 2,
          "R1 completion consumed")


# ---------------- RT-C ----------------

def rt_c() -> None:
    source_bp = make_bp("source_bp", [
        {"id": "set", "direction": "in", "kind": "event", "type": rec()},
        {"id": "lit", "direction": "out", "kind": "value", "type": prim("boolean"), "producer": "compute"},
    ], state_type=prim("boolean"), initial=False, reduce_handles=["set"], compute_outputs=["lit"])
    part_bp = make_bp("part_bp", [], state_type=rec(), initial={})
    sup_bp = make_bp("sup_bp", [
        {"id": "watch", "direction": "in", "kind": "event", "type": rec(), "claimable": True},
        {"id": "A", "direction": "in", "kind": "value", "type": prim("boolean")},
        {"id": "B", "direction": "in", "kind": "value", "type": prim("boolean")},
    ], state_type=prim("integer"), initial=0)
    sup_proc = make_proc("sup_proc", ["watch"], ["A", "B"], [], [])
    blockies: dict = {}
    add_blockie(blockies, "sourceA", source_bp, state=False)
    add_blockie(blockies, "partA", part_bp, state={})
    add_blockie(blockies, "sourceB", source_bp, state=False)
    add_blockie(blockies, "partB", part_bp, state={})
    add_blockie(blockies, "S", sup_bp, state=0)
    comps = {}
    for cid, brain, part in (("C_A", "sourceA", "partA"), ("C_B", "sourceB", "partB")):
        comps[cid] = {
            "id": cid, "origin": {"kind": "grouping"}, "designationEpoch": 0,
            "members": [
                {"entity": {"blockie": brain}, "role": "brain", "provenance": "grouping"},
                {"entity": {"blockie": part}, "role": "part", "provenance": "grouping"},
            ],
            "aliases": [
                {"id": "set", "direction": "in", "kind": "event", "type": rec(),
                 "refs": [{"blockie": brain, "port": "set"}]},
                {"id": "lit", "direction": "out", "kind": "value", "type": prim("boolean"),
                 "refs": [{"blockie": brain, "port": "lit"}]},
            ],
            "folds": [],
        }
    runs = {"R_s": make_run("R_s", "S", sup_proc, "waiting", 0)}
    connections = [
        {"id": "cA", "from": {"composite": "C_A", "alias": "lit"}, "to": {"blockie": "S", "port": "A"}},
        {"id": "cB", "from": {"composite": "C_B", "alias": "lit"}, "to": {"blockie": "S", "port": "B"}},
    ]
    doc = make_world([source_bp, part_bp, sup_bp], [sup_proc], blockies, comps, connections, runs,
                     policy=deliver_world_policy())
    assert_valid(doc, "RT-C-1")
    calls = {"sup": 0}
    snapshots: list[dict] = []

    def source_reduce(state: bool, config: dict, event: dict) -> tuple[bool, list]:
        return (not state), []

    def source_compute(state: bool, config: dict, inputs: dict) -> dict:
        return {"lit": state}

    def sup_step(snapshot: dict) -> dict:
        calls["sup"] += 1
        snapshots.append(snapshot)
        return {"state": snapshot["state"] + 1, "wait": {"reason": "dependency"}}

    behaviors = Behaviors(
        reducers={"source_bp": source_reduce},
        computes={"source_bp": source_compute},
        steps={"sup_proc": sup_step},
    )
    rt = Runtime(doc, behaviors)
    res = rt.submit_event({"id": "watch-1", "endpoint": {"blockie": "S", "port": "watch"},
                           "payload": {}, "origin": "operator"}, {"operator"})
    check("RT-C-1", res["status"] == "committed" and res["generation"] == 1, "watch commits")
    check("RT-C-1", calls["sup"] == 1 and snapshots, "supervisor stepped")
    reads = snapshots[-1]["reads"]
    check("RT-C-1", reads.get("A", {}).get("status") == "available" and reads.get("B", {}).get("status") == "available",
          "step receives both declared reads")
    check("RT-C-1", reads.get("A", {}).get("value") is False and reads.get("B", {}).get("value") is False,
          "reads have coherent values")
    c = rt.read_committed()
    check("RT-C-1", all(e.get("entity") != {"blockie": "S"} for comp in c["composites"].values() for e in comp["members"]),
          "S remains standalone")
    check("RT-C-1", c["runs"]["R_s"]["wait"]["reason"] == "dependency", "R_s waits on dependency")

    # RT-C-2: C_A.lit changes; wake schedules R_s for next transaction, never this one
    res2 = rt.submit_event({"id": "setA-1", "endpoint": {"composite": "C_A", "alias": "set"},
                            "payload": {}, "origin": "operator"}, {"operator"})
    check("RT-C-2", res2["status"] == "committed" and res2["generation"] == 2, "change commits generation N")
    check("RT-C-2", calls["sup"] == 1, "R_s does not step in transaction N")
    res3 = rt.next_transaction()
    check("RT-C-2", res3 is not None and res3["status"] == "committed" and res3["generation"] == 3,
          "R_s steps in transaction N+1")
    check("RT-C-2", calls["sup"] == 2, "R_s stepped in later transaction")
    check("RT-C-2", snapshots[-1]["reads"].get("A", {}).get("value") is True,
          "R_s reads coherent new value")
    check("RT-C-2", snapshots[-1]["reads"].get("B", {}).get("value") is False,
          "R_s reads unchanged B")


# ---------------- RT-E ----------------

def rt_e() -> None:
    host_bp = make_bp("effect_host_bp", [
        {"id": "on_start", "direction": "in", "kind": "event", "type": rec(), "claimable": True},
        {"id": "payment_result", "direction": "in", "kind": "event", "type": rec(additional=True), "claimable": True},
        {"id": "status", "direction": "out", "kind": "value", "type": prim("string"), "producer": "process"},
    ], state_type=prim("integer"), initial=0)
    payer = make_proc("payer", ["on_start", "payment_result"], [], ["status"], [],
                      effects={"payment.authorize": {
                          "request": prim("string"), "result": prim("boolean"),
                          "completionPort": "payment_result"}})
    blockies: dict = {}
    add_blockie(blockies, "host", host_bp, state=0)
    runs = {"R": make_run("R", "host", payer, "waiting", 0)}
    doc = make_world([host_bp], [payer], blockies, {}, [], runs, policy=deliver_world_policy())
    assert_valid(doc, "RT-E-1")
    calls = {"step": 0}

    def payer_step(snapshot: dict) -> dict:
        calls["step"] += 1
        ports = [i["port"] for i in snapshot["inbox"]]
        state = snapshot["state"] + 1
        if "on_start" in ports:
            return {"state": state,
                    "effects": [{"name": "payment.authorize", "request": "100", "idempotencyKey": "pay-1"}],
                    "wait": {"reason": "inbox"}}
        return {"state": state, "publish": {"status": "ok"}, "wait": {"reason": "inbox"}}

    behaviors = Behaviors(steps={"payer": payer_step})
    rt = Runtime(doc, behaviors, effect_grants={"payment.authorize"})
    res = rt.submit_event({"id": "start-1", "endpoint": {"blockie": "host", "port": "on_start"},
                           "payload": {}, "origin": "operator"}, {"operator"})
    check("RT-E-1", res["status"] == "committed" and res["generation"] == 1, "request transaction commits")
    check("RT-E-1", calls["step"] == 1, "step ran once")
    check("RT-E-1", len(rt.runtime["outbox"]) == 1 and rt.runtime["outbox"][0]["name"] == "payment.authorize",
          "outbox entry committed atomically")
    check("RT-E-1", rt.read_committed()["runs"]["R"]["status"] == "waiting", "effect not executed synchronously")
    outbox = rt.take_outbox()
    req = outbox[0]
    res2 = rt.deliver_effect_completion(req, "ok", value=True)
    check("RT-E-1", res2["status"] == "committed" and res2["generation"] == 2,
          "completion arrives in later transaction")
    check("RT-E-1", calls["step"] == 2, "Run steps on completion event")
    c = rt.read_committed()
    check("RT-E-1", c["runs"]["R"]["inbox"] == [] and c["runs"]["R"]["state"] == 2,
          "completion appended to inbox and consumed")
    check("RT-E-1", c["runs"]["R"]["status"] == "waiting", "Run waits again")

    # RT-E-2 duplicate completion
    calls_before = calls["step"]
    res_dup = rt.deliver_effect_completion(req, "ok", value=True)
    check("RT-E-2", res_dup["status"] == "duplicate_ignored", "duplicate acknowledged")
    check("RT-E-2", res_dup["generation"] == 2, "no new generation")
    check("RT-E-2", calls["step"] == calls_before, "no second inbox append/step")

    # RT-E-3 ungranted effect
    rt3 = Runtime(copy.deepcopy(doc), Behaviors(steps={"payer": payer_step}), effect_grants=set())
    before = rt3.read_committed()
    res3 = rt3.submit_event({"id": "start-2", "endpoint": {"blockie": "host", "port": "on_start"},
                             "payload": {}, "origin": "operator"}, {"operator"})
    check("RT-E-3", res3["status"] == "aborted", "ungranted effect aborts transaction")
    check("RT-E-3", res3["generation"] == 0, "generation unchanged")
    check("RT-E-3", rt3.runtime["outbox"] == [], "no outbox entry")
    check("RT-E-3", rt3.read_committed() == before, "previous generation remains")


# ---------------- RT-V ----------------

def rt_v() -> None:
    counter_bp = make_bp("counter_bp", [
        {"id": "increment", "direction": "in", "kind": "event", "type": rec()},
        {"id": "count", "direction": "out", "kind": "value", "type": prim("integer"), "producer": "compute"},
    ], state_type=prim("integer"), initial=0, reduce_handles=["increment"], compute_outputs=["count"])
    gauge_bp = make_bp("gauge_bp", [
        {"id": "count", "direction": "in", "kind": "value", "type": prim("integer")},
        {"id": "level", "direction": "out", "kind": "value", "type": prim("integer"), "producer": "compute"},
    ], state_type=rec(), initial={}, compute_outputs=["level"])
    panel_bp = make_bp("panel_bp", [
        {"id": "level", "direction": "in", "kind": "value", "type": prim("integer")},
        {"id": "display", "direction": "out", "kind": "value", "type": prim("string"), "producer": "compute"},
    ], state_type=rec(), initial={}, compute_outputs=["display"])
    blockies: dict = {}
    add_blockie(blockies, "counter", counter_bp, state=0)
    add_blockie(blockies, "gauge", gauge_bp, state={})
    add_blockie(blockies, "panel", panel_bp, state={})
    connections = [
        {"id": "c1", "from": {"blockie": "counter", "port": "count"}, "to": {"blockie": "gauge", "port": "count"}},
        {"id": "c2", "from": {"blockie": "gauge", "port": "level"}, "to": {"blockie": "panel", "port": "level"}},
    ]
    doc = make_world([counter_bp, gauge_bp, panel_bp], [], blockies, {}, connections, {},
                     policy=deliver_world_policy())
    assert_valid(doc, "RT-V-1")
    calls = {"gauge": 0, "panel": 0}

    def counter_reduce(state: int, config: dict, event: dict) -> tuple[int, list]:
        return state + 1, []

    def counter_compute(state: int, config: dict, inputs: dict) -> dict:
        return {"count": state}

    def gauge_compute(state: object, config: dict, inputs: dict) -> dict:
        calls["gauge"] += 1
        raise RuntimeError("divide by zero")

    def panel_compute(state: object, config: dict, inputs: dict) -> dict:
        calls["panel"] += 1
        return {"display": str(inputs.get("level"))}

    behaviors = Behaviors(
        reducers={"counter_bp": counter_reduce},
        computes={"counter_bp": counter_compute, "gauge_bp": gauge_compute, "panel_bp": panel_compute},
    )
    rt = Runtime(doc, behaviors)
    res = rt.submit_event({"id": "inc-1", "endpoint": {"blockie": "counter", "port": "increment"},
                           "payload": {}, "origin": "operator"}, {"operator"})
    check("RT-V-1", res["status"] == "committed" and res["generation"] == 1, "compute failure commits")
    check("RT-V-1", calls["gauge"] == 1 and calls["panel"] == 0, "downstream compute not evaluated")
    c = rt.read_committed()
    ev = ValueEvaluator(c, rt.process_outputs, behaviors)
    check("RT-V-1", ev.resolve_endpoint({"blockie": "counter", "port": "count"}) == ("available", 1),
          "upstream value committed")
    check("RT-V-1", ev.resolve_endpoint({"blockie": "gauge", "port": "level"})[0] == "error",
          "gauge outputs error")
    check("RT-V-1", ev.resolve_endpoint({"blockie": "panel", "port": "display"})[0] == "stalled",
          "downstream outputs stalled with no fallback")


# ---------------- RT-D ----------------

def rt_d() -> None:
    mgr_bp = make_bp("mgr_bp", [
        {"id": "refresh", "direction": "in", "kind": "event", "type": rec(), "claimable": True},
        {"id": "total", "direction": "out", "kind": "value", "type": prim("number"), "producer": "process"},
    ], state_type=prim("integer"), initial=0)
    part_bp = make_bp("part_bp", [], state_type=rec(), initial={})
    fin_proc = make_proc("fin_proc", ["refresh"], [], ["total"], [])
    comp_proc = make_proc("comp_proc", ["refresh"], [], [], [])
    blockies: dict = {}
    add_blockie(blockies, "CompBrain", mgr_bp, state=0)
    add_blockie(blockies, "FinBrain", mgr_bp, state=0)
    add_blockie(blockies, "FinPart", part_bp, state={})
    add_blockie(blockies, "OpsBrain", mgr_bp, state=0)
    add_blockie(blockies, "OpsPart", part_bp, state={})

    def child_comp(cid: str, brain: str, part: str, run_id: str) -> dict:
        return {
            "id": cid, "origin": {"kind": "grouping"}, "designationEpoch": 1,
            "members": [
                {"entity": {"blockie": brain}, "role": "brain", "provenance": "grouping"},
                {"entity": {"blockie": part}, "role": "part", "provenance": "grouping"},
            ],
            "manager": {"run": run_id},
            "aliases": [
                {"id": "refresh", "direction": "in", "kind": "event", "type": rec(),
                 "refs": [{"blockie": brain, "port": "refresh"}]},
                {"id": "total", "direction": "out", "kind": "value", "type": prim("number"),
                 "refs": [{"blockie": brain, "port": "total"}]},
            ],
            "folds": [],
        }

    comps = {
        "Finance": child_comp("Finance", "FinBrain", "FinPart", "RFin"),
        "Ops": child_comp("Ops", "OpsBrain", "OpsPart", "ROps"),
        "Company": {
            "id": "Company", "origin": {"kind": "grouping"}, "designationEpoch": 1,
            "members": [
                {"entity": {"blockie": "CompBrain"}, "role": "brain", "provenance": "grouping"},
                {"entity": {"composite": "Finance"}, "role": "member", "provenance": "grouping"},
                {"entity": {"composite": "Ops"}, "role": "member", "provenance": "grouping"},
            ],
            "manager": {"run": "RComp"},
            "aliases": [
                {"id": "refresh", "direction": "in", "kind": "event", "type": rec(),
                 "refs": [{"blockie": "CompBrain", "port": "refresh"}]},
                {"id": "revenue", "direction": "out", "kind": "value", "type": prim("number"),
                 "refs": [{"composite": "Finance", "alias": "total"}]},
            ],
            "folds": [],
        },
    }
    runs = {
        "RComp": make_run("RComp", "CompBrain", comp_proc, "waiting", 0,
                          grant={"composite": "Company", "epoch": 1, "memberSet": [
                              {"blockie": "CompBrain"}, {"composite": "Finance"}, {"composite": "Ops"}]}),
        "RFin": make_run("RFin", "FinBrain", fin_proc, "waiting", 0,
                         grant={"composite": "Finance", "epoch": 1,
                                "memberSet": [{"blockie": "FinBrain"}]}),
        "ROps": make_run("ROps", "OpsBrain", fin_proc, "waiting", 0,
                         grant={"composite": "Ops", "epoch": 1,
                                "memberSet": [{"blockie": "OpsBrain"}]}),
    }
    doc = make_world([mgr_bp, part_bp], [fin_proc, comp_proc], blockies, comps, [], runs,
                     policy=deliver_world_policy())
    assert_valid(doc, "RT-D-1")
    calls = {"comp": 0, "fin": 0, "ops": 0}

    def fin_step(snapshot: dict) -> dict:
        calls["fin"] += 1
        return {"state": snapshot["state"] + 1, "publish": {"total": 42}, "wait": {"reason": "inbox"}}

    def comp_step(snapshot: dict) -> dict:
        calls["comp"] += 1
        return {"state": snapshot["state"] + 1,
                "dispatch": [{"to": {"composite": "Finance"}, "port": "refresh", "payload": {}}],
                "wait": {"reason": "inbox"}}

    behaviors = Behaviors(steps={"fin_proc": fin_step, "comp_proc": comp_step})
    rt = Runtime(doc, behaviors)
    res = rt.submit_event({"id": "refresh-1", "endpoint": {"composite": "Company", "alias": "refresh"},
                           "payload": {}, "origin": "operator"}, {"operator"})
    check("RT-D-1", res["status"] == "committed" and res["generation"] == 1, "nested dispatch commits")
    check("RT-D-1", calls["comp"] == 1 and calls["fin"] == 1 and calls["ops"] == 0,
          "parent and Finance managers step; Ops does not")
    dispatch_trace = [t for t in res["trace"] if t.get("kind") == "dispatch"]
    check("RT-D-1", dispatch_trace and dispatch_trace[0].get("endpoint") == {"composite": "Finance", "alias": "refresh"},
          "dispatch targets Finance public alias, never an internal port")
    check("RT-D-1", "FinBrain" not in json.dumps([t.get("endpoint") for t in dispatch_trace]),
          "dispatch endpoint does not expose Finance member ids")
    c = rt.read_committed()
    ev = ValueEvaluator(c, rt.process_outputs, behaviors)
    check("RT-D-1", ev.resolve_endpoint({"composite": "Company", "alias": "revenue"}) == ("available", 42),
          "Company.revenue updates through nested alias")
    # boundary observation: Company public aliases name nested public aliases, never Finance member ids
    company_aliases = c["composites"]["Company"]["aliases"]
    public_text = json.dumps(company_aliases)
    check("RT-D-1", "FinBrain" not in public_text and "FinPart" not in public_text,
          "boundary view reports Company, never Finance member ids")


def main() -> int:
    vectors = [rt_a_1_and_2, rt_a_3, rt_b, rt_c, rt_e, rt_v, rt_d]
    for fn in vectors:
        try:
            fn()
        except Exception as exc:  # keep running other vectors for a complete report
            FAILURES.append(f"{fn.__name__}: unexpected error: {exc}")
    if FAILURES:
        print(f"runtime vector check failed ({len(FAILURES)}):")
        for failure in FAILURES:
            print(f"  - {failure}")
        return 1
    print("runtime vector check passed: RT-A-1, RT-A-2, RT-A-3, RT-B-1, RT-B-2, RT-C-1, RT-C-2, "
          "RT-D-1, RT-E-1, RT-E-2, RT-E-3, RT-V-1")
    return 0


if __name__ == "__main__":
    sys.exit(main())
