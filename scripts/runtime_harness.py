#!/usr/bin/env python3
"""Small deterministic reference runtime harness for Blockies conformance vectors.

This is a test harness, not the production A1 engine. It implements the transaction phases and
semantics needed by the executable RT-* vectors:

- boundary authority check and event delivery
- reducer FIFO event phase with event budget
- process phase (one bounded step per Run per transaction; dispatch; effects)
- value phase (compute/fold evaluation with statuses; no fallback)
- terminal cleanup (manager designation/epoch/grant) in the same generation
- runtime snapshot (ready order, pending events, effect outbox, no document contamination)

Behaviour is supplied by Python callables keyed by Blueprint/Process definition id, standing in
for the JS/WASM adapter modules.
"""

from __future__ import annotations

import copy
import json
from collections import deque
from dataclasses import dataclass, field
from typing import Any, Callable

import validator
from validator import ACTIVE_RUN_STATUSES, Diagnostic, TERMINAL_RUN_STATUSES

ContractViolation = type("ContractViolation", (Exception,), {})


@dataclass
class Behaviors:
    reducers: dict[str, Callable[[Any, Any, dict], tuple[Any, list[dict]]]] = field(default_factory=dict)
    computes: dict[str, Callable[[Any, Any, dict], dict]] = field(default_factory=dict)
    steps: dict[str, Callable[[dict], dict]] = field(default_factory=dict)


def _bp_by_ref(doc: dict, ref: dict) -> dict | None:
    emb = doc.get("definitions", {}).get("embedded", {})
    for bp in emb.get("blueprints", []) or []:
        if (bp.get("id"), bp.get("version"), bp.get("digest")) == (ref.get("id"), ref.get("version"), ref.get("digest")):
            return bp
    return None


def _proc_by_ref(doc: dict, ref: dict) -> dict | None:
    emb = doc.get("definitions", {}).get("embedded", {})
    for p in emb.get("processes", []) or []:
        if (p.get("id"), p.get("version"), p.get("digest")) == (ref.get("id"), ref.get("version"), ref.get("digest")):
            return p
    return None


def _bp_of_blockie(doc: dict, bid: str) -> dict | None:
    b = doc.get("blockies", {}).get(bid)
    return _bp_by_ref(doc, b.get("blueprint")) if isinstance(b, dict) else None


def _ports(bp: dict | None) -> dict[str, dict]:
    return {p.get("id"): p for p in (bp or {}).get("ports", []) or []}


def _active_runs(doc: dict) -> dict[str, dict]:
    return {rid: r for rid, r in (doc.get("runs") or {}).items()
            if isinstance(r, dict) and r.get("status") in ACTIVE_RUN_STATUSES}


def _run_for_host(doc: dict, bid: str) -> tuple[str, dict] | None:
    for rid, r in _active_runs(doc).items():
        if r.get("host") == bid:
            return rid, r
    return None


def _resolve_alias_in_targets(doc: dict, endpoint: dict) -> list[tuple[str, str]]:
    """Expand an input endpoint to direct Blockie input port targets."""
    if "blockie" in endpoint:
        return [(endpoint["blockie"], endpoint["port"])]
    comp = (doc.get("composites") or {}).get(endpoint.get("composite"))
    if not comp:
        return []
    alias = next((a for a in comp.get("aliases", []) if a.get("id") == endpoint.get("alias")), None)
    if not alias or alias.get("direction") != "in":
        return []
    out: list[tuple[str, str]] = []
    for ref in alias.get("refs", []) or []:
        if "blockie" in ref:
            out.append((ref["blockie"], ref["port"]))
        elif "composite" in ref:
            out.extend(_resolve_alias_in_targets(doc, {"composite": ref["composite"], "alias": ref["alias"]}))
    return out


def _resolve_output_endpoint(doc: dict, endpoint: dict, seen: set | None = None) -> tuple[str, dict] | None:
    """Resolve an output endpoint to ('blockie', {blockie, port}) or ('fold', {composite, fold})."""
    seen = seen or set()
    key = json.dumps(endpoint, sort_keys=True)
    if key in seen:
        return None
    seen.add(key)
    if "blockie" in endpoint:
        return ("blockie", {"blockie": endpoint["blockie"], "port": endpoint["port"]})
    comp = (doc.get("composites") or {}).get(endpoint.get("composite"))
    if not comp:
        return None
    alias = next((a for a in comp.get("aliases", []) if a.get("id") == endpoint.get("alias")), None)
    if not alias or alias.get("direction") != "out":
        return None
    ref = (alias.get("refs") or [None])[0]
    if not ref:
        return None
    if "fold" in ref:
        return ("fold", {"composite": endpoint["composite"], "fold": ref["fold"]})
    if "blockie" in ref:
        return ("blockie", {"blockie": ref["blockie"], "port": ref["port"]})
    if "composite" in ref:
        return _resolve_output_endpoint(doc, {"composite": ref["composite"], "alias": ref["alias"]}, seen)
    return None


class ValueEvaluator:
    def __init__(self, doc: dict, process_outputs: dict, behaviors: Behaviors):
        self.doc = doc
        self.process_outputs = process_outputs
        self.behaviors = behaviors
        self.input_sources: dict[tuple[str, str], dict] = {}
        for conn in doc.get("connections", []) or []:
            for target in _resolve_alias_in_targets(doc, conn.get("to", {})):
                self.input_sources[target] = conn.get("from", {})
        self.compute_cache: dict[str, dict[str, tuple[str, Any]]] = {}
        self.fold_cache: dict[tuple[str, str], tuple[str, Any]] = {}
        self._computing: set[str] = set()

    def resolve_endpoint(self, endpoint: dict | None) -> tuple[str, Any]:
        if not isinstance(endpoint, dict):
            return ("unavailable", None)
        resolved = _resolve_output_endpoint(self.doc, endpoint)
        if not resolved:
            return ("unavailable", None)
        kind, payload = resolved
        if kind == "blockie":
            bid, port_id = payload["blockie"], payload["port"]
            bp = _bp_of_blockie(self.doc, bid)
            port = _ports(bp).get(port_id)
            if not port or port.get("direction") != "out" or port.get("kind") != "value":
                return ("unavailable", None)
            if port.get("producer") == "process":
                active = _run_for_host(self.doc, bid)
                if active is None:
                    return ("unavailable", None)
                if (bid, port_id) in self.process_outputs:
                    return ("available", self.process_outputs[(bid, port_id)])
                return ("unavailable", None)
            outputs = self.evaluate_blockie(bid)
            return outputs.get(port_id, ("stalled", None))
        if kind == "fold":
            return self.evaluate_fold(payload["composite"], payload["fold"])
        return ("unavailable", None)

    def evaluate_blockie(self, bid: str) -> dict[str, tuple[str, Any]]:
        if bid in self.compute_cache:
            return self.compute_cache[bid]
        if bid in self._computing:
            return {}
        self._computing.add(bid)
        bp = _bp_of_blockie(self.doc, bid)
        blockie = self.doc.get("blockies", {}).get(bid, {})
        ports = _ports(bp)
        out_ports = [p for p in ports.values()
                     if p.get("direction") == "out" and p.get("kind") == "value" and p.get("producer") == "compute"]
        result: dict[str, tuple[str, Any]] = {p["id"]: ("stalled", None) for p in out_ports}
        if out_ports:
            inputs: dict[str, tuple[str, Any]] = {}
            in_ports = [p for p in ports.values() if p.get("direction") == "in" and p.get("kind") == "value"]
            for p in in_ports:
                src = self.input_sources.get((bid, p["id"]))
                inputs[p["id"]] = self.resolve_endpoint(src) if src else ("unavailable", None)
            if any(status != "available" for status, _ in inputs.values()) and in_ports:
                for p in out_ports:
                    result[p["id"]] = ("stalled", None)
            else:
                fn = self.behaviors.computes.get((bp or {}).get("id"))
                if fn is None:
                    for p in out_ports:
                        result[p["id"]] = ("stalled", None)
                else:
                    try:
                        values = fn(copy.deepcopy(blockie.get("state")), copy.deepcopy(blockie.get("config")),
                                    {k: v for k, (st, v) in inputs.items() if st == "available"})
                        if not isinstance(values, dict):
                            raise ValueError("compute must return a dict")
                        for p in out_ports:
                            pid = p["id"]
                            if pid not in values:
                                result[pid] = ("stalled", None)
                            else:
                                probe: list[Diagnostic] = []
                                validator.validate_value(p.get("type"), values[pid], probe, f"/compute/{bid}/{pid}")
                                if probe:
                                    raise ContractViolation(str(probe[0]))
                                result[pid] = ("available", values[pid])
                    except ContractViolation:
                        raise
                    except Exception:
                        for p in out_ports:
                            result[p["id"]] = ("error", None)
        self._computing.discard(bid)
        self.compute_cache[bid] = result
        return result

    def evaluate_fold(self, cid: str, fid: str) -> tuple[str, Any]:
        key = (cid, fid)
        if key in self.fold_cache:
            return self.fold_cache[key]
        comp = self.doc.get("composites", {}).get(cid, {})
        fold = next((f for f in comp.get("folds", []) if f.get("id") == fid), None)
        if not fold:
            return ("unavailable", None)
        sel = fold.get("select", {})
        edges = comp.get("members", [])
        if sel.get("kind") == "members":
            selected_refs = sel.get("members", [])
        else:
            selected_refs = [e.get("entity") for e in edges if e.get("role") == "member"]
        values: list[Any] = []
        for ref in selected_refs:
            if "blockie" in ref:
                bid = ref["blockie"]
                bp = _bp_of_blockie(self.doc, bid)
                port = _ports(bp).get(fold.get("port"))
                if not port:
                    self.fold_cache[key] = ("stalled", None)
                    return self.fold_cache[key]
                st, val = self.resolve_endpoint({"blockie": bid, "port": fold.get("port")})
            else:
                st, val = self.resolve_endpoint({"composite": ref.get("composite"), "alias": fold.get("port")})
            if st != "available":
                self.fold_cache[key] = ("stalled", None)
                return self.fold_cache[key]
            values.append(val)
        if not values:
            if "emptyValue" in fold:
                self.fold_cache[key] = ("available", fold["emptyValue"])
            else:
                self.fold_cache[key] = ("stalled", None)
            return self.fold_cache[key]
        op = fold.get("op")
        try:
            if op == "sum":
                out = sum(values)
            elif op == "count":
                out = len(values)
            elif op == "min":
                out = min(values)
            elif op == "max":
                out = max(values)
            elif op == "collect":
                out = list(values)
            else:
                raise ValueError("unknown fold op")
        except Exception:
            self.fold_cache[key] = ("error", None)
            return self.fold_cache[key]
        self.fold_cache[key] = ("available", out)
        return self.fold_cache[key]


class TransactionContext:
    def __init__(self, rt: "Runtime", staged: dict):
        self.rt = rt
        self.staged = staged
        self.trace: list[dict] = []
        self.deferred_events: list[dict] = []
        self.event_counter = rt.runtime["event_counter"]
        self.stepped: set[str] = set()
        self.steps_used = 0
        self.changed = False
        self.pending_outbox: list[dict] = []

    def next_event_id(self) -> str:
        self.rt.runtime["event_counter"] += 1
        return f"evt-{self.rt.runtime['event_counter']}"


class Runtime:
    def __init__(self, document: dict, behaviors: Behaviors | None = None,
                 effect_grants: set[str] | None = None,
                 event_budget: int = 1000, step_budget: int = 1000):
        self.doc = copy.deepcopy(document)
        self.generation = 0
        self.behaviors = behaviors or Behaviors()
        self.runtime: dict[str, Any] = {
            "ready": {},               # run id -> readyGeneration
            "pending_events": [],      # internal events deferred to next transaction
            "event_counter": 0,
            "effect_counter": 0,
            "outbox": [],              # committed effect requests awaiting execution
            "effect_grants": set(effect_grants or set()),
            "effect_results_delivered": set(),
        }
        self.event_budget = event_budget
        self.step_budget = step_budget
        self.process_outputs: dict[tuple[str, str], Any] = {}
        self.read_baselines: dict[str, dict[str, Any]] = {}
        self.last_result: dict | None = None

    # ---------- public harness API ----------

    def submit_event(self, event: dict, role_ids: set[str] | None = None, *, owner: bool = False,
                     internal: bool = False) -> dict:
        roles = set(role_ids or set())
        if not internal:
            diags = validator.authorize_event(self.doc, event, roles, owner=owner)
            if diags:
                self.last_result = {"status": "rejected", "generation": self.generation,
                                    "diagnostics": [d.__dict__ for d in diags], "trace": []}
                return self.last_result
        return self._run_transaction([self._normalise_event(event)], roles)

    def next_transaction(self) -> dict | None:
        """Run one transaction for pending events and/or due ready Runs (no new external event)."""
        pending = self.runtime["pending_events"]
        if not pending and not self.runtime["ready"]:
            return None
        self.runtime["pending_events"] = []
        return self._run_transaction(pending, set(), internal=True)

    def drain(self, max_transactions: int = 20) -> list[dict]:
        results: list[dict] = []
        for _ in range(max_transactions):
            res = self.next_transaction()
            if res is None:
                break
            results.append(res)
        return results

    def read_committed(self) -> dict:
        return copy.deepcopy(self.doc)

    def read_trace(self, result: dict | None = None) -> list[dict]:
        return (result or self.last_result or {}).get("trace", [])

    # ---------- internal ----------

    def _normalise_event(self, event: dict) -> dict:
        ev = copy.deepcopy(event)
        ev.setdefault("id", f"ext-{self.runtime['event_counter'] + 1}")
        ev.setdefault("origin", "principal")
        self.runtime["event_counter"] += 1
        return ev

    def _run_transaction(self, initial_events: list[dict], roles: set[str], *, internal: bool = False) -> dict:
        staged = copy.deepcopy(self.doc)
        staged_outputs = copy.deepcopy(self.process_outputs)
        ctx = TransactionContext(self, staged)
        ready_before = copy.deepcopy(self.runtime["ready"])
        try:
            # event phase
            queue: deque[dict] = deque(initial_events)
            events_processed = 0
            while queue:
                if events_processed >= self.event_budget:
                    raise ContractViolation("event budget exhausted")
                ev = queue.popleft()
                events_processed += 1
                self._deliver_event(ctx, ev, queue, process_phase=False)
            # process phase
            self._process_phase(ctx, staged_outputs)
            # terminal cleanup before value phase so absence/output availability are same generation
            self._terminal_cleanup(ctx, staged_outputs)
            # value phase
            evaluator = ValueEvaluator(staged, staged_outputs, self.behaviors)
            self._evaluate_all_values(evaluator)
            # prepare/commit
            self.doc = staged
            self.process_outputs = staged_outputs
            self.runtime["pending_events"] = ctx.deferred_events
            self.runtime["outbox"].extend(ctx.pending_outbox)
            self.generation += 1
            # schedule dependency wakes for later transaction (runtime snapshot only)
            self._schedule_dependency_wakes()
            ctx.trace.append({"phase": "commit", "generation": self.generation})
            self.last_result = {"status": "committed", "generation": self.generation,
                                "diagnostics": [], "trace": ctx.trace}
            return self.last_result
        except ContractViolation as exc:
            # rollback everything except trace/event counter? Contract aborted transaction has no commit.
            self.doc = copy.deepcopy(self.doc)
            self.process_outputs = copy.deepcopy(self.process_outputs)
            self.runtime["ready"] = ready_before
            self.last_result = {"status": "aborted", "generation": self.generation,
                                "diagnostics": [{"code": "E_CONTRACT", "message": str(exc), "path": ""}],
                                "trace": ctx.trace}
            return self.last_result

    def _deliver_event(self, ctx: TransactionContext, ev: dict, queue: deque | None,
                       *, process_phase: bool) -> None:
        endpoint = ev.get("endpoint", {})
        if "composite" in endpoint:
            targets = _resolve_alias_in_targets(ctx.staged, endpoint)
            for bid, port_id in targets:
                self._deliver_blockie_input(ctx, bid, port_id, ev, queue, process_phase=process_phase)
            return
        if "blockie" in endpoint:
            self._deliver_blockie_input(ctx, endpoint["blockie"], endpoint.get("port"), ev, queue,
                                        process_phase=process_phase)

    def _deliver_blockie_input(self, ctx: TransactionContext, bid: str, port_id: str, ev: dict,
                               queue: deque | None, *, process_phase: bool) -> None:
        doc = ctx.staged
        bp = _bp_of_blockie(doc, bid)
        port = _ports(bp).get(port_id)
        if not port or port.get("direction") != "in" or port.get("kind") != "event":
            raise ContractViolation(f"event target {bid}.{port_id} is not an event input")
        # validate payload type
        probe: list[Diagnostic] = []
        validator.validate_value(port.get("type"), ev.get("payload"), probe, f"/event/{bid}/{port_id}")
        if probe:
            raise ContractViolation(str(probe[0]))
        active = _run_for_host(doc, bid)
        claimed_run_id = None
        if active:
            rid, run = active
            proc = _proc_by_ref(doc, run.get("definition"))
            if proc and port_id in ((proc.get("host") or {}).get("claims") or []):
                claimed_run_id = rid
        if claimed_run_id:
            rid = claimed_run_id
            run = doc["runs"][rid]
            if process_phase and rid in ctx.stepped:
                # P-48: defer to next transaction
                ctx.deferred_events.append(copy.deepcopy(ev))
                return
            delivery_id = f"{ev.get('id')}:{bid}.{port_id}"
            item = {"delivery": delivery_id, "event": ev.get("id"), "port": port_id,
                    "payload": copy.deepcopy(ev.get("payload"))}
            if ev.get("causation") is not None:
                item["causation"] = ev["causation"]
            run.setdefault("inbox", []).append(item)
            if run.get("status") in {"waiting", "queued"}:
                run["status"] = "queued"
                run.pop("wait", None)
            ctx.rt.runtime["ready"][rid] = ctx.rt.generation + 1
            ctx.trace.append({"phase": "event", "kind": "inbox_append", "event": ev.get("id"),
                              "run": rid, "port": port_id})
            return
        # reducer-owned input
        reducer = self.behaviors.reducers.get((bp or {}).get("id"))
        if reducer is None:
            raise ContractViolation(f"no reducer for unclaimed input {bid}.{port_id}")
        blockie = doc["blockies"][bid]
        try:
            new_state, emissions = reducer(copy.deepcopy(blockie.get("state")),
                                           copy.deepcopy(blockie.get("config")),
                                           {"port": port_id, "payload": copy.deepcopy(ev.get("payload")),
                                            "event": ev.get("id"), "causation": ev.get("causation")})
        except Exception as exc:
            raise ContractViolation(f"reducer failure: {exc}")
        probe = []
        validator.validate_value((bp or {}).get("state", {}).get("type"), new_state, probe, f"/blockies/{bid}/state")
        if probe:
            raise ContractViolation(str(probe[0]))
        blockie["state"] = new_state
        ctx.changed = True
        ctx.trace.append({"phase": "event", "kind": "reduce", "blockie": bid, "port": port_id})
        for emission in emissions or []:
            out_port = emission.get("port")
            payload = emission.get("payload")
            self._emit_output_event(ctx, bid, out_port, payload, causation=ev.get("id"),
                                    queue=queue, process_phase=False)

    def _emit_output_event(self, ctx: TransactionContext, bid: str, out_port: str, payload: Any,
                           *, causation: str | None, queue: deque | None, process_phase: bool) -> None:
        doc = ctx.staged
        connections = doc.get("connections", []) or []
        for conn in connections:
            resolved = _resolve_output_endpoint(doc, conn.get("from", {}))
            if not resolved:
                continue
            kind, ref = resolved
            if kind != "blockie" or ref.get("blockie") != bid or ref.get("port") != out_port:
                continue
            new_ev = {"id": ctx.next_event_id(), "endpoint": copy.deepcopy(conn.get("to")),
                      "payload": copy.deepcopy(payload), "origin": "in-world", "emitter": bid,
                      "causation": causation}
            if process_phase:
                self._deliver_process_event(ctx, new_ev)
            else:
                if queue is not None:
                    queue.append(new_ev)
                else:
                    self._deliver_event(ctx, new_ev, queue, process_phase=False)

    def _deliver_process_event(self, ctx: TransactionContext, ev: dict) -> None:
        endpoint = ev.get("endpoint", {})
        targets = _resolve_alias_in_targets(ctx.staged, endpoint) if "composite" in endpoint else (
            [(endpoint.get("blockie"), endpoint.get("port"))] if "blockie" in endpoint else [])
        for bid, port_id in targets:
            active = _run_for_host(ctx.staged, bid)
            claimed = False
            if active:
                rid, run = active
                proc = _proc_by_ref(ctx.staged, run.get("definition"))
                if proc and port_id in ((proc.get("host") or {}).get("claims") or []):
                    claimed = True
                    if rid not in ctx.stepped:
                        # append inbox and mark ready in same transaction
                        run.setdefault("inbox", []).append({
                            "delivery": f"{ev.get('id')}:{bid}.{port_id}", "event": ev.get("id"),
                            "port": port_id, "payload": copy.deepcopy(ev.get("payload")),
                            **({"causation": ev["causation"]} if ev.get("causation") is not None else {}),
                        })
                        if run.get("status") in {"waiting", "queued"}:
                            run["status"] = "queued"
                            run.pop("wait", None)
                        ctx.rt.runtime["ready"][rid] = ctx.rt.generation + 1
                        ctx.trace.append({"phase": "process", "kind": "dispatch", "event": ev.get("id"),
                                          "run": rid, "port": port_id,
                                          "endpoint": copy.deepcopy(ev.get("endpoint")),
                                          "causation": ev.get("causation")})
                    else:
                        ctx.deferred_events.append(copy.deepcopy(ev))
            if not claimed:
                # unclaimed target: reducer work waits for next transaction (P-48)
                ctx.deferred_events.append(copy.deepcopy(ev))

    def _process_phase(self, ctx: TransactionContext, staged_outputs: dict) -> None:
        doc = ctx.staged
        while True:
            candidates = []
            for rid, ready_gen in self.runtime["ready"].items():
                run = doc.get("runs", {}).get(rid)
                if rid in ctx.stepped or not isinstance(run, dict):
                    continue
                if run.get("status") not in ACTIVE_RUN_STATUSES:
                    continue
                candidates.append((ready_gen, rid))
            if not candidates:
                break
            if ctx.steps_used >= self.step_budget:
                break
            ready_gen, rid = min(candidates)
            self.runtime["ready"].pop(rid, None)
            ctx.stepped.add(rid)
            ctx.steps_used += 1
            run = doc["runs"][rid]
            host = run["host"]
            proc = _proc_by_ref(doc, run.get("definition"))
            blockie = doc["blockies"][host]
            bp = _bp_of_blockie(doc, host)
            evaluator = ValueEvaluator(doc, staged_outputs, self.behaviors)
            reads: dict[str, dict] = {}
            for port_id in ((proc or {}).get("host", {}).get("reads") or []):
                src = evaluator.input_sources.get((host, port_id))
                st, val = evaluator.resolve_endpoint(src) if src else ("unavailable", None)
                reads[port_id] = {"status": st, **({"value": copy.deepcopy(val)} if st == "available" else {})}
            snapshot = {
                "generation": self.generation,
                "state": copy.deepcopy(run.get("state")),
                "config": copy.deepcopy(blockie.get("config")),
                "reads": reads,
                "inbox": copy.deepcopy(run.get("inbox", [])),
                "grant": copy.deepcopy(run.get("grant")) if "grant" in run else None,
            }
            step_fn = self.behaviors.steps.get((proc or {}).get("id"))
            if step_fn is None:
                raise ContractViolation(f"no step adapter for process {(proc or {}).get('id')}")
            was_cancelling = run.get("status") == "cancelling"
            try:
                result = step_fn(snapshot)
            except Exception as exc:
                # run-local failure commits
                ctx.trace.append({"phase": "process", "kind": "step_throw", "run": rid, "error": str(exc)})
                run["status"] = "failed"
                run["ack"] = "unacknowledged"
                run.pop("wait", None)
                run["inbox"] = []
                staged_outputs.pop((host, "result"), None)
                for key in [k for k in staged_outputs if k[0] == host]:
                    staged_outputs.pop(key, None)
                self.runtime["ready"].pop(rid, None)
                ctx.changed = True
                continue
            if not isinstance(result, dict) or "state" not in result:
                raise ContractViolation("step result must contain state")
            if "wait" in result and "outcome" in result:
                raise ContractViolation("step result cannot contain both wait and outcome")
            probe = []
            validator.validate_value((proc or {}).get("stateType"), result["state"], probe, f"/runs/{rid}/state")
            if probe:
                raise ContractViolation(str(probe[0]))
            ctx.trace.append({"phase": "process", "kind": "step", "run": rid,
                              "causation": (snapshot["inbox"][0].get("event") if snapshot["inbox"] else None)})
            if was_cancelling:
                run["state"] = result["state"]
                run["status"] = "cancelled"
                run["ack"] = "unacknowledged"
                run.pop("wait", None)
                run["inbox"] = []
                self._clear_host_outputs(staged_outputs, host)
                ctx.changed = True
                continue
            run["state"] = result["state"]
            run["inbox"] = []
            host_ports = _ports(bp)
            host_contract = (proc or {}).get("host", {})
            # publish
            for port_id, value in (result.get("publish") or {}).items():
                port = host_ports.get(port_id)
                if port is None:
                    raise ContractViolation(f"undeclared publish port {port_id}")
                probe = []
                validator.validate_value(port.get("type"), value, probe, f"/publish/{port_id}")
                if probe:
                    raise ContractViolation(str(probe[0]))
                if port.get("kind") == "value" and port.get("producer") == "process" and port_id in (host_contract.get("publishes") or []):
                    staged_outputs[(host, port_id)] = copy.deepcopy(value)
                elif port.get("kind") == "event" and port_id in (host_contract.get("emits") or []):
                    # event output emission routed in process phase
                    self._emit_output_event(ctx, host, port_id, value, causation=snapshot["inbox"][0].get("event") if snapshot["inbox"] else None,
                                            queue=None, process_phase=True)
                else:
                    raise ContractViolation(f"port {port_id} is not declared for publish/emits by this Run")
            # dispatch
            for disp in result.get("dispatch") or []:
                self._validate_dispatch(ctx, run, disp)
                target = disp["to"]
                if "blockie" in target:
                    endpoint = {"blockie": target["blockie"], "port": disp["port"]}
                else:
                    endpoint = {"composite": target["composite"], "alias": disp["port"]}
                ev = {"id": ctx.next_event_id(), "endpoint": endpoint,
                      "payload": copy.deepcopy(disp.get("payload")),
                      "origin": "in-world", "emitter": host,
                      "causation": snapshot["inbox"][0].get("event") if snapshot["inbox"] else None}
                self._deliver_process_event(ctx, ev)
            # effects
            for req in result.get("effects") or []:
                self._validate_effect_request(run, proc, req)
                self.runtime["effect_counter"] += 1
                outbox_entry = {
                    "id": f"eff-{self.runtime['effect_counter']}", "run": rid, "host": host,
                    "name": req["name"], "request": copy.deepcopy(req["request"]),
                    "idempotencyKey": req["idempotencyKey"],
                    "completionPort": proc["effects"][req["name"]]["completionPort"],
                    "status": "pending",
                }
                ctx.pending_outbox.append(outbox_entry)
            # outcome / wait / continue
            if "outcome" in result:
                outcome = result["outcome"]
                status = outcome.get("status") if isinstance(outcome, dict) else outcome
                if status not in {"succeeded", "failed"}:
                    raise ContractViolation("step outcome must be succeeded or failed")
                run["status"] = status
                run["ack"] = "unacknowledged"
                run.pop("wait", None)
                self.runtime["ready"].pop(rid, None)
                self._clear_host_outputs(staged_outputs, host)
            elif "wait" in result:
                wait = result["wait"]
                if not isinstance(wait, dict) or wait.get("reason") not in {
                    "inbox", "human_permission", "human_question", "human_auth",
                    "external_service", "timer", "dependency",
                }:
                    raise ContractViolation("invalid wait condition")
                run["status"] = "waiting"
                run["wait"] = copy.deepcopy(wait)
            else:
                run["status"] = "queued"
                self.runtime["ready"][rid] = self.generation + 1
            ctx.changed = True

        # staged effects become outbox entries only if transaction commits

    def _clear_host_outputs(self, staged_outputs: dict, host: str) -> None:
        for key in [k for k in list(staged_outputs) if k[0] == host]:
            staged_outputs.pop(key, None)

    def _validate_dispatch(self, ctx: TransactionContext, run: dict, disp: dict) -> None:
        grant = run.get("grant")
        if not isinstance(grant, dict):
            raise ContractViolation("Run has no dispatch grant")
        target = disp.get("to")
        if target not in (grant.get("memberSet") or []):
            raise ContractViolation("dispatch target outside memberSet")
        port = disp.get("port")
        if not isinstance(port, str):
            raise ContractViolation("dispatch requires a port")
        bid = target.get("blockie") if isinstance(target, dict) else None
        if bid:
            bp = _bp_of_blockie(ctx.staged, bid)
            p = _ports(bp).get(port)
            if p is None or p.get("direction") != "in" or p.get("kind") != "event":
                raise ContractViolation("dispatch target is not an event input")
        # Part targets are rejected by validator membership (Parts never in memberSet)

    def _validate_effect_request(self, run: dict, proc: dict | None, req: dict) -> None:
        if not isinstance(req, dict) or not req.get("idempotencyKey") or not isinstance(req["idempotencyKey"], str):
            raise ContractViolation("effect request requires non-empty idempotencyKey")
        decls = (proc or {}).get("effects") or {}
        name = req.get("name")
        if name not in decls:
            raise ContractViolation(f"undeclared effect {name}")
        if name not in self.runtime["effect_grants"]:
            raise ContractViolation(f"effect {name} is not granted by the host")
        probe: list[Diagnostic] = []
        validator.validate_value(decls[name].get("request"), req.get("request"), probe, f"/effects/{name}")
        if probe:
            raise ContractViolation(str(probe[0]))

    def _terminal_cleanup(self, ctx: TransactionContext, staged_outputs: dict) -> None:
        doc = ctx.staged
        for rid, run in (doc.get("runs") or {}).items():
            if not isinstance(run, dict) or run.get("status") not in TERMINAL_RUN_STATUSES:
                # terminal Run must not retain a grant
                continue
            host = run.get("host")
            self._clear_host_outputs(staged_outputs, host)
            if "grant" in run:
                # revoke grant if it belonged to a composite
                comp = (doc.get("composites") or {}).get(run["grant"].get("composite"))
                if isinstance(comp, dict) and isinstance(comp.get("manager"), dict) and comp["manager"].get("run") == rid:
                    comp.pop("manager", None)
                    comp["designationEpoch"] = comp.get("designationEpoch", 0) + 1
                run.pop("grant", None)
                ctx.changed = True
            if run.get("ack") not in {"acknowledged", "expired"}:
                # failed/terminal runs remain unacknowledged; cleanup manager even if grant absent
                pass
            for cid, comp in (doc.get("composites") or {}).items():
                mgr = comp.get("manager")
                if isinstance(mgr, dict) and mgr.get("run") == rid:
                    comp.pop("manager", None)
                    comp["designationEpoch"] = comp.get("designationEpoch", 0) + 1
                    ctx.changed = True
        # clear grants on terminal runs without manager as well
        for rid, run in (doc.get("runs") or {}).items():
            if isinstance(run, dict) and run.get("status") in TERMINAL_RUN_STATUSES and "grant" in run:
                run.pop("grant", None)
                ctx.changed = True

    def _evaluate_all_values(self, evaluator: ValueEvaluator) -> None:
        for bid in self.doc.get("blockies", {}) | ({} if not hasattr(evaluator, "doc") else {}):
            pass
        doc = evaluator.doc
        for bid in doc.get("blockies", {}):
            evaluator.evaluate_blockie(bid)
        for cid, comp in doc.get("composites", {}).items():
            for fold in comp.get("folds", []) or []:
                evaluator.evaluate_fold(cid, fold.get("id"))
        self._last_evaluator = evaluator

    def _schedule_dependency_wakes(self) -> None:
        evaluator = self._last_evaluator
        doc = self.doc
        for rid, run in (doc.get("runs") or {}).items():
            if not isinstance(run, dict) or run.get("status") != "waiting":
                continue
            wait = run.get("wait") or {}
            if wait.get("reason") != "dependency":
                continue
            host = run.get("host")
            proc = _proc_by_ref(doc, run.get("definition"))
            reads = ((proc or {}).get("host") or {}).get("reads") or []
            current: dict[str, Any] = {}
            for port_id in reads:
                src = evaluator.input_sources.get((host, port_id))
                st, val = evaluator.resolve_endpoint(src) if src else ("unavailable", None)
                current[port_id] = (st, copy.deepcopy(val))
            baseline = self.read_baselines.get(rid)
            if baseline is None:
                self.read_baselines[rid] = current
            elif baseline != current:
                self.read_baselines[rid] = current
                self.runtime["ready"][rid] = self.generation

    # ---------- effects ----------

    def deliver_effect_completion(self, request: dict, status: str, value: Any = None,
                                  error: str | None = None) -> dict:
        """Simulate adapter returning an effect completion as a later event."""
        request_id = request["id"]
        if request_id in self.runtime["effect_results_delivered"]:
            return {"status": "duplicate_ignored", "generation": self.generation,
                    "diagnostics": [], "trace": []}
        if status == "ok":
            proc = _proc_by_ref(self.doc, self.doc["runs"][request["run"]]["definition"])
            probe: list[Diagnostic] = []
            validator.validate_value(proc["effects"][request["name"]]["result"], value, probe, "/completion/value")
            if probe:
                raise ContractViolation(str(probe[0]))
        payload = {"effect": request["name"], "request": request_id, "status": status}
        if status == "ok":
            payload["value"] = value
        if error is not None:
            payload["error"] = error
        host = request["host"]
        port = request["completionPort"]
        run = self.doc["runs"].get(request["run"])
        if not run or run.get("status") in TERMINAL_RUN_STATUSES or run.get("host") != host:
            self.runtime["effect_results_delivered"].add(request_id)
            return {"status": "discarded_terminal", "generation": self.generation,
                    "diagnostics": [], "trace": []}
        event = {"id": f"effdone-{request_id}", "endpoint": {"blockie": host, "port": port},
                 "payload": payload, "origin": "effect-executor",
                 "effectRequest": request_id}
        # completion is internal/authorized by effect executor; bypass role check
        res = self.submit_event(event, set(), internal=True)
        if res["status"] == "committed":
            self.runtime["effect_results_delivered"].add(request_id)
        return res

    def take_outbox(self) -> list[dict]:
        """Return and clear committed effect requests awaiting execution (post-commit)."""
        out = [copy.deepcopy(x) for x in self.runtime["outbox"]]
        self.runtime["outbox"] = []
        return out
