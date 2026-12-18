#!/usr/bin/env python3
"""Executable operation vectors for save_as, instantiate, and fork (BCS §4/§14)."""

from __future__ import annotations

import copy
import json
import sys
from pathlib import Path

import validator
from document_ops import OpError, defref, fork, instantiate, save_as

ROOT = Path(__file__).resolve().parents[1]
FAILURES: list[str] = []


def check(vector: str, condition: bool, message: str) -> None:
    if not condition:
        FAILURES.append(f"{vector}: {message}")


def load(name: str) -> dict:
    return json.loads((ROOT / "schema" / "examples" / name).read_text(encoding="utf-8"))


def validate(doc: dict, vector: str) -> None:
    diags = validator.validate_world(doc)
    if diags:
        FAILURES.append(f"{vector}: operation result failed validation: {diags[0]}")
    try:
        import jsonschema  # type: ignore
    except ImportError:
        return
    schema = json.loads((ROOT / "schema" / "blockies-0.schema.json").read_text(encoding="utf-8"))
    cls = jsonschema.validators.validator_for(schema)
    for err in sorted(cls(schema).iter_errors(doc), key=lambda e: list(e.absolute_path)):
        location = "/".join(str(p) for p in err.absolute_path) or "<root>"
        FAILURES.append(f"{vector}: schema violation at {location}: {err.message}")
        break


def op_save_as() -> None:
    doc = load("trace-a.json")
    saved = save_as(doc, "C", "org.example.saved.gauge")
    validate(saved, "OP-1")
    defs = [d for d in saved["definitions"]["embedded"]["composites"] if d["id"] == "org.example.saved.gauge"]
    check("OP-1", len(defs) == 1, "definition added")
    if defs:
        d = defs[0]
        check("OP-1", len(d["nodes"]) == 3, "all members captured as nodes")
        check("OP-1", sorted(n["role"] for n in d["nodes"]) == ["brain", "part", "part"], "roles captured")
        check("OP-1", "computerM" not in json.dumps(d) and "pixelA" not in json.dumps(d),
              "definition captures no child identities")
        check("OP-1", all("refs" in a and a["refs"] and "node" in a["refs"][0] for a in d["aliases"]),
              "aliases rewritten to local nodes")
        check("OP-1", all("config" in n and "blueprint" in n for n in d["nodes"]), "config/blueprint captured")
        check("OP-1", d["digest"].startswith("sha256:") and len(d["digest"]) == 71, "digest computed")
    try:
        save_as(load("template-origin.json"), "TplGauge", "bad")
        check("OP-1", False, "save_as on template origin must reject")
    except OpError:
        pass


def op_instantiate() -> None:
    doc = load("template-gauge.json")
    defn = doc["definitions"]["embedded"]["composites"][0]
    ref = defref(defn)
    counter = {"n": 0}

    def ids(kind: str) -> str:
        counter["n"] += 1
        return f"new_{kind}_{counter['n']}"

    placed = {"transform": {"translate": [10, 20], "scale": 1}}
    new_doc, comp_id = instantiate(doc, ref, id_factory=ids, placement=placed)
    validate(new_doc, "OP-2")
    comp = new_doc["composites"].get(comp_id)
    check("OP-2", comp is not None, "fresh Composite created")
    if comp:
        check("OP-2", comp["origin"]["kind"] == "template" and comp["origin"]["definition"] == ref,
              "origin pins definition")
        member_map = comp["origin"]["memberMap"]
        check("OP-2", set(member_map) == {"brain", "part0"}, "memberMap covers all nodes")
        check("OP-2", all(edge["provenance"].get("template") in {"brain", "part0"} for edge in comp["members"]),
              "template provenance recorded")
        check("OP-2", comp["designationEpoch"] == 0, "new Composite unmanaged with epoch 0")
        check("OP-2", new_doc["placements"][comp_id] == placed, "placement applied")
        brain_id = member_map["brain"]["blockie"]
        part_id = member_map["part0"]["blockie"]
        check("OP-2", brain_id not in doc["blockies"] and part_id not in doc["blockies"], "fresh child IDs")
        check("OP-2", new_doc["blockies"][part_id]["config"] == {"index": 0}, "node config applied")
        check("OP-2", comp["aliases"][0]["refs"] == [{"blockie": brain_id, "port": "count"}],
              "alias rewrites to fresh Brain port")
        check("OP-2", comp["presentation"]["body"] == {"blockie": brain_id},
              "presentation body rewrites to child ref")

    # instantiate a definition saved from trace-a grouping
    saved = save_as(load("trace-a.json"), "C", "org.example.saved.gauge")
    saved_def = next(d for d in saved["definitions"]["embedded"]["composites"] if d["id"] == "org.example.saved.gauge")
    counter2 = {"n": 0}

    def ids2(kind: str) -> str:
        counter2["n"] += 1
        return f"copy_{kind}_{counter2['n']}"

    doc2, comp2_id = instantiate(saved, defref(saved_def), id_factory=ids2)
    validate(doc2, "OP-2")
    comp2 = doc2["composites"][comp2_id]
    check("OP-2", len(comp2["members"]) == 3, "saved grouping instantiates all members")
    check("OP-2", len(comp2["aliases"]) == 3, "saved aliases instantiated")
    check("OP-2", "computerM" not in json.dumps(comp2["members"]), "template instantiation uses fresh identities")
    try:
        instantiate(doc, {"id": "missing", "version": "1", "digest": "sha256:" + "0" * 64})
        check("OP-2", False, "missing definition must reject")
    except OpError:
        pass


def op_fork() -> None:
    doc = load("template-origin.json")
    before = copy.deepcopy(doc["composites"]["TplGauge"])
    forked = fork(doc, "TplGauge")
    validate(forked, "OP-3")
    comp = forked["composites"]["TplGauge"]
    check("OP-3", comp["origin"] == {"kind": "grouping"}, "origin becomes grouping")
    check("OP-3", all(edge["provenance"] == "grouping" for edge in comp["members"]), "provenance rewritten")
    check("OP-3", [e["entity"] for e in comp["members"]] == [e["entity"] for e in before["members"]],
          "child identities preserved")
    check("OP-3", [e["role"] for e in comp["members"]] == [e["role"] for e in before["members"]],
          "roles preserved")
    check("OP-3", comp["aliases"] == before["aliases"] and comp["designationEpoch"] == before["designationEpoch"],
          "interface and designation preserved")
    check("OP-3", comp["origin"].get("definition") is None and comp["origin"].get("memberMap") is None,
          "pinned definition/memberMap dropped")
    try:
        fork(load("trace-a.json"), "C")
        check("OP-3", False, "fork on grouping must reject")
    except OpError:
        pass


def op_authority() -> None:
    doc = load("trace-a.json")
    doc["policy"] = {"roles": [
        {"id": "composer", "grants": [{"verb": "mutate", "scope": {"entities": [{"composite": "C"}]}}]},
    ]}
    ok = validator.authorize_command(doc, {"operation": "save_as", "args": {"composite": "C"}}, {"composer"})
    check("OP-4", ok == [], "mutate on Composite authorises save_as")
    denied = validator.authorize_command(doc, {"operation": "save_as", "args": {"composite": "C"}}, set())
    check("OP-4", bool(denied), "missing mutate rejects save_as")
    inst_ok = validator.authorize_command(doc, {"operation": "instantiate", "args": {"definition": {}}}, {"composer"})
    check("OP-4", bool(inst_ok), "instantiate outside a parent requires world mutate")


def main() -> int:
    for fn in (op_save_as, op_instantiate, op_fork, op_authority):
        try:
            fn()
        except Exception as exc:
            FAILURES.append(f"{fn.__name__}: unexpected error: {exc}")
    if FAILURES:
        print(f"operation vector check failed ({len(FAILURES)}):")
        for failure in FAILURES:
            print(f"  - {failure}")
        return 1
    print("operation vector check passed: OP-1 save_as, OP-2 instantiate, OP-3 fork, OP-4 authority")
    return 0


if __name__ == "__main__":
    sys.exit(main())
