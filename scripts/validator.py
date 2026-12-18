#!/usr/bin/env python3
"""Reference validator for the Blockies protocol (0.x drafts).

This is a deliberately small, stdlib-only reference implementation used by the executable
conformance vectors. It validates cross-references and invariants after the structural schema
pass. It is not the A1 production engine, but the checks trace to BCM/BPS/BCS/BTS/BVS/BFX/BPR.

Usage:
    python3 scripts/validator.py schema/examples/trace-a.json
    python3 scripts/validator.py schema/examples/trace-a.json schema/examples/template-gauge.json
"""

from __future__ import annotations

import copy
import json
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

ACTIVE_RUN_STATUSES = {"queued", "running", "waiting", "suspended", "cancelling"}
TERMINAL_RUN_STATUSES = {"succeeded", "failed", "cancelled"}
WAIT_HUMAN = {"human_permission", "human_question", "human_auth"}
PRIMITIVES = {
    "null", "boolean", "integer", "number", "decimal", "string", "bytes",
    "date", "time", "datetime", "duration",
}
FOLD_OPS = {"sum", "count", "min", "max", "collect"}
ORDERED_PRIMITIVES = {"integer", "number", "decimal", "string", "date", "time", "datetime", "duration"}
NUMERIC_PRIMITIVES = {"integer", "number", "decimal"}


@dataclass
class Diagnostic:
    code: str
    message: str
    path: str = ""

    def __str__(self) -> str:
        where = f" at {self.path}" if self.path else ""
        return f"{self.code}{where}: {self.message}"


def _is_blockie_ref(x: Any) -> bool:
    return isinstance(x, dict) and set(x) == {"blockie"} and isinstance(x.get("blockie"), str)


def _is_composite_ref(x: Any) -> bool:
    return isinstance(x, dict) and set(x) == {"composite"} and isinstance(x.get("composite"), str)


def _entity_ref_key(ref: Any) -> tuple[str, str] | None:
    if _is_blockie_ref(ref):
        return ("blockie", ref["blockie"])
    if _is_composite_ref(ref):
        return ("composite", ref["composite"])
    return None


def _def_key(d: dict) -> tuple[Any, Any, Any]:
    return (d.get("id"), d.get("version"), d.get("digest"))


def _same_type(a: Any, b: Any) -> bool:
    return a == b


def types_assignable(src: Any, tgt: Any) -> bool:
    """A small reference implementation of BTS assignability for conformance checks."""
    if src == tgt:
        return True
    if not isinstance(src, dict) or not isinstance(tgt, dict):
        return False
    sk, tk = src.get("kind"), tgt.get("kind")
    if tk == "unknown":
        return True
    if sk == "unknown":
        return False
    if sk == "primitive" and tk == "primitive":
        s, t = src.get("name"), tgt.get("name")
        if s == t:
            return True
        if s == "integer" and t in {"number", "decimal"}:
            return True
        if s == "enum" and t == "string":
            return True
        return False
    if sk == "literal":
        return types_assignable(value_type(src.get("value")), tgt)
    if sk == "enum":
        if tk == "string":
            return True
        if tk == "union":
            return all(types_assignable(src, v) for v in tgt.get("variants", []))
        return False
    if tk == "union":
        return any(types_assignable(src, v) for v in tgt.get("variants", []))
    if sk == "union":
        return all(types_assignable(v, tgt) for v in src.get("variants", []))
    if sk == "array" and tk == "array":
        return types_assignable(src.get("items"), tgt.get("items"))
    if sk == "map" and tk == "map":
        return types_assignable(src.get("values"), tgt.get("values"))
    if sk == "tuple" and tk == "tuple":
        sitems, titems = src.get("items", []), tgt.get("items", [])
        return len(sitems) == len(titems) and all(types_assignable(a, b) for a, b in zip(sitems, titems))
    if sk == "record" and tk == "record":
        sprops, tprops = src.get("properties", {}), tgt.get("properties", {})
        if not tgt.get("additional_properties", False):
            if any(k not in tprops for k in sprops):
                return False
        for key, ttype in tprops.items():
            if key in sprops and not types_assignable(sprops[key], ttype):
                return False
        return True
    return False


def value_type(value: Any) -> dict:
    if value is None:
        return {"kind": "primitive", "name": "null"}
    if isinstance(value, bool):
        return {"kind": "primitive", "name": "boolean"}
    if isinstance(value, int):
        return {"kind": "primitive", "name": "integer"}
    if isinstance(value, float):
        return {"kind": "primitive", "name": "number"}
    if isinstance(value, str):
        return {"kind": "primitive", "name": "string"}
    if isinstance(value, list):
        return {"kind": "array", "items": {"kind": "unknown"}}
    if isinstance(value, dict):
        return {"kind": "record", "properties": {k: value_type(v) for k, v in value.items()}, "additional_properties": True}
    return {"kind": "unknown"}


def validate_value(t: Any, value: Any, diags: list[Diagnostic], path: str) -> None:
    if not isinstance(t, dict):
        return
    kind = t.get("kind")
    if kind == "unknown":
        return
    if kind == "primitive":
        name = t.get("name")
        ok = False
        if name == "null":
            ok = value is None
        elif name == "boolean":
            ok = isinstance(value, bool)
        elif name == "integer":
            ok = isinstance(value, int) and not isinstance(value, bool)
        elif name == "number":
            ok = isinstance(value, (int, float)) and not isinstance(value, bool)
        elif name == "decimal":
            ok = isinstance(value, str) and _valid_decimal(value)
        elif name in {"string", "bytes", "date", "time", "datetime"}:
            ok = isinstance(value, str)
        elif name == "duration":
            ok = isinstance(value, int) and not isinstance(value, bool)
        if not ok:
            diags.append(Diagnostic("E_TYPE", f"value does not validate against {name}", path))
        return
    if kind == "literal":
        if value != t.get("value"):
            diags.append(Diagnostic("E_TYPE", "value does not match literal", path))
        return
    if kind == "enum":
        if value not in t.get("values", []):
            diags.append(Diagnostic("E_TYPE", "value not in enum", path))
        return
    if kind == "array":
        if not isinstance(value, list):
            diags.append(Diagnostic("E_TYPE", "expected array", path))
            return
        for i, item in enumerate(value):
            validate_value(t.get("items"), item, diags, f"{path}/{i}")
        return
    if kind == "tuple":
        items = t.get("items", [])
        if not isinstance(value, list) or len(value) != len(items):
            diags.append(Diagnostic("E_TYPE", "tuple length/shape mismatch", path))
            return
        for i, (vt, item) in enumerate(zip(items, value)):
            validate_value(vt, item, diags, f"{path}/{i}")
        return
    if kind == "record":
        if not isinstance(value, dict):
            diags.append(Diagnostic("E_TYPE", "expected record", path))
            return
        props = t.get("properties", {})
        if not t.get("additional_properties", False):
            for key in value:
                if key not in props:
                    diags.append(Diagnostic("E_TYPE", f"undeclared record property {key}", f"{path}/{key}"))
        for key, vt in props.items():
            if key in value:
                validate_value(vt, value[key], diags, f"{path}/{key}")
        return
    if kind == "map":
        if not isinstance(value, dict):
            diags.append(Diagnostic("E_TYPE", "expected map", path))
            return
        for key, item in value.items():
            validate_value(t.get("values"), item, diags, f"{path}/{key}")
        return
    if kind == "union":
        variants = t.get("variants", [])
        for i, variant in enumerate(variants):
            probe: list[Diagnostic] = []
            validate_value(variant, value, probe, path)
            if not probe and isinstance(value, dict) and set(value) == {"variant", "value"} and value.get("variant") == i:
                return
        # Accept unwrapped union payloads for readability in fixtures.
        for variant in variants:
            probe = []
            validate_value(variant, value, probe, path)
            if not probe:
                return
        diags.append(Diagnostic("E_TYPE", "value matches no union variant", path))
        return


def _valid_decimal(s: str) -> bool:
    try:
        float(s)
    except ValueError:
        return False
    import re
    return bool(re.fullmatch(r"-?(0|[1-9][0-9]*)(\.[0-9]+)?", s))


class Validator:
    def __init__(self, document: dict, published: dict | None = None):
        self.doc = document
        self.diags: list[Diagnostic] = []
        self.published = published or {}
        self.embedded = document.get("definitions", {}).get("embedded", {}) or {}
        self.defs: dict[tuple[str, str, str], dict] = {}
        self.defs_by_idver: dict[tuple[str, str, str], list[dict]] = {}
        self.parent_of: dict[tuple[str, str], tuple[str, str]] = {}
        self.composites = document.get("composites", {}) or {}
        self.blockies = document.get("blockies", {}) or {}
        self.runs = document.get("runs", {}) or {}
        self.bp_ports_cache: dict[tuple[str, str, str], dict[str, dict]] = {}
        self.template_world = document

    def err(self, code: str, message: str, path: str = "") -> None:
        self.diags.append(Diagnostic(code, message, path))

    # ---------- definitions ----------

    def _index_kind(self, kind: str, list_key: str, items: list[dict]) -> None:
        seen_idver: set[tuple[Any, Any]] = set()
        for i, item in enumerate(items):
            key = (kind, *_def_key(item))
            if key in self.defs:
                self.err("E_REF", f"duplicate {kind} definition {item.get('id')}@{item.get('version')}",
                         f"/definitions/embedded/{list_key}/{i}")
            idver = (item.get("id"), item.get("version"))
            if idver in seen_idver:
                self.err("E_REF", f"duplicate {kind} id/version {idver}", f"/definitions/embedded/{list_key}/{i}")
            seen_idver.add(idver)
            self.defs[key] = item
            self.defs_by_idver.setdefault((kind, item.get("id"), item.get("version")), []).append(item)
        for j, ref in enumerate((self.published.get(kind) or [])):
            item = self.published.get(kind, [])[j] if isinstance(self.published.get(kind), list) else None
            if item is None:
                continue
            key = (kind, *_def_key(item))
            self.defs[key] = item
            self.defs_by_idver.setdefault((kind, item.get("id"), item.get("version")), []).append(item)

    def index_definitions(self) -> None:
        emb = self.embedded
        for kind, list_key in (
            ("blueprint", "blueprints"),
            ("process", "processes"),
            ("composite", "composites"),
        ):
            self._index_kind(kind, list_key, emb.get(list_key, []) or [])
        # published references must resolve against the supplied registry
        pub = self.doc.get("definitions", {}).get("published", {}) or {}
        for kind, list_key in (
            ("blueprint", "blueprints"),
            ("process", "processes"),
            ("composite", "composites"),
        ):
            registry = self.published.get(kind, []) if isinstance(self.published.get(kind), list) else []
            reg_by_key = {_def_key(d): d for d in registry if isinstance(d, dict)}
            for i, ref in enumerate(pub.get(list_key, []) or []):
                if not isinstance(ref, dict):
                    self.err("E_SCHEMA", "published definition entry must be a DefRef",
                             f"/definitions/published/{list_key}/{i}")
                    continue
                if _def_key(ref) not in reg_by_key:
                    self.err("E_UNRESOLVED", f"published {kind} reference does not resolve to registry entry",
                             f"/definitions/published/{list_key}/{i}")

    def resolve(self, ref: Any, kind: str, path: str, *, required: bool = True) -> dict | None:
        if not isinstance(ref, dict) or not {"id", "version", "digest"} <= set(ref):
            if required:
                self.err("E_SCHEMA", f"invalid {kind} DefRef", path)
            return None
        key = (kind, ref.get("id"), ref.get("version"), ref.get("digest"))
        found = self.defs.get(key)
        if found:
            return found
        candidates = self.defs_by_idver.get((kind, ref.get("id"), ref.get("version")), [])
        if candidates:
            self.err("E_REF", f"{kind} digest mismatch for {ref.get('id')}@{ref.get('version')}", path)
            return None
        # published registry refs may exist outside embedded; if declared in published list, unresolved
        if required:
            self.err("E_UNRESOLVED", f"unresolved {kind} reference {ref.get('id')}@{ref.get('version')}", path)
        return None

    def resolve_blueprint(self, ref: Any, path: str) -> dict | None:
        return self.resolve(ref, "blueprint", path)

    def ports_of_blueprint(self, bp: dict | None) -> dict[str, dict]:
        if not bp:
            return {}
        key = _def_key(bp)
        if key not in self.bp_ports_cache:
            self.bp_ports_cache[key] = {p.get("id"): p for p in bp.get("ports", []) if isinstance(p, dict)}
        return self.bp_ports_cache[key]

    def blockie_bp(self, blockie_id: str) -> dict | None:
        b = self.blockies.get(blockie_id)
        if not isinstance(b, dict):
            return None
        return self.resolve(b.get("blueprint"), "blueprint", f"/blockies/{blockie_id}/blueprint", required=False)

    # ---------- blockies ----------

    def check_blockies(self) -> None:
        for bid, b in self.blockies.items():
            if not isinstance(b, dict):
                continue
            if b.get("id") != bid:
                self.err("E_REF", "Blockie map key and id disagree", f"/blockies/{bid}/id")
            bp = self.resolve(b.get("blueprint"), "blueprint", f"/blockies/{bid}/blueprint")
            if bp:
                validate_value(bp.get("state", {}).get("type"), b.get("state"), self.diags,
                               f"/blockies/{bid}/state")
                validate_value(bp.get("config", {}).get("type"), b.get("config"), self.diags,
                               f"/blockies/{bid}/config")

    # ---------- composites definitions ----------

    def _check_alias_refs_local(self, aliases: list[dict], folds: list[dict], nodes: dict[str, dict] | None,
                                comp: dict | None, path: str) -> None:
        seen_alias: set[str] = set()
        seen_fold: set[str] = set()
        for fold in folds:
            if not isinstance(fold, dict):
                continue
            fid = fold.get("id")
            if fid in seen_fold:
                self.err("E_REF", f"duplicate fold id {fid}", f"{path}/folds/{fid}")
            seen_fold.add(fid)
        fold_ids = {f.get("id") for f in folds if isinstance(f, dict)}

        for ai, alias in enumerate(aliases):
            if not isinstance(alias, dict):
                continue
            aid = alias.get("id")
            apath = f"{path}/aliases/{ai}"
            if aid in seen_alias:
                self.err("E_REF", f"duplicate alias id {aid}", apath)
            seen_alias.add(aid)
            refs = alias.get("refs", [])
            if alias.get("direction") == "out" and alias.get("kind") == "value" and len(refs) != 1:
                self.err("E_INVARIANT", "value output alias must have exactly one binding", apath)
            if not refs:
                self.err("E_INVARIANT", "alias must have at least one binding", apath)
            for ri, ref in enumerate(refs):
                rpath = f"{apath}/refs/{ri}"
                if not isinstance(ref, dict):
                    continue
                if "fold" in ref:
                    if alias.get("kind") != "value" or alias.get("direction") != "out":
                        self.err("E_INVARIANT", "fold binding is only legal on a value/out alias", rpath)
                    if ref["fold"] not in fold_ids:
                        self.err("E_REF", f"alias references missing fold {ref['fold']}", rpath)
                    continue
                if nodes is not None:
                    node_id = ref.get("node")
                    node = nodes.get(node_id)
                    if node is None:
                        self.err("E_REF", f"alias references missing node {node_id}", rpath)
                        continue
                    self._check_alias_target_local(alias, node, ref, rpath)
                elif comp is not None:
                    self._check_alias_target_entity(alias, comp, ref, rpath)

    def _check_alias_target_local(self, alias: dict, node: dict, ref: dict, path: str) -> None:
        if "blueprint" in node:
            bp = self.resolve(node.get("blueprint"), "blueprint", f"{path}/node/blueprint")
            if not bp:
                return
            port = self.ports_of_blueprint(bp).get(ref.get("port"))
            if ref.get("alias") is not None or ref.get("port") is None or port is None:
                self.err("E_REF", "template alias names undeclared node port", path)
                return
            if node.get("role") == "part":
                self.err("E_INVARIANT", "alias binds a Part node", path)
            if port.get("direction") != alias.get("direction") or port.get("kind") != alias.get("kind"):
                self.err("E_TYPE", "alias direction/kind does not match node port", path)
        else:
            nested = self.resolve(node.get("composite"), "composite", f"{path}/node/composite")
            if not nested:
                return
            if node.get("role") != "member":
                self.err("E_INVARIANT", "nested Composite template node must be role member", path)
            target = next((a for a in nested.get("aliases", []) if a.get("id") == ref.get("alias")), None)
            if ref.get("port") is not None or target is None:
                self.err("E_REF", "template alias names missing nested Composite alias", path)
                return
            if target.get("direction") != alias.get("direction") or target.get("kind") != alias.get("kind"):
                self.err("E_TYPE", "alias direction/kind does not match nested alias", path)

    def _check_alias_target_entity(self, alias: dict, comp: dict, ref: dict, path: str) -> None:
        if "fold" in ref:
            return
        if "blockie" in ref:
            bid = ref.get("blockie")
            port_id = ref.get("port")
            if bid not in self.blockies:
                self.err("E_REF", f"alias references missing Blockie {bid}", path)
                return
            edge = next((m for m in comp.get("members", []) if m.get("entity") == {"blockie": bid}), None)
            if edge is None:
                self.err("E_INVARIANT", f"alias binding for {bid} is not a direct child", path)
                return
            if edge.get("role") == "part":
                self.err("E_INVARIANT", "alias binds a Part", path)
            bp = self.blockie_bp(bid)
            if not bp:
                return
            port = self.ports_of_blueprint(bp).get(port_id)
            if port is None:
                self.err("E_REF", f"alias names undeclared port {port_id} on {bid}", path)
                return
            if port.get("direction") != alias.get("direction") or port.get("kind") != alias.get("kind"):
                self.err("E_TYPE", "alias kind/direction does not match target port", path)
            if alias.get("direction") == "out" and not types_assignable(port.get("type"), alias.get("type")):
                self.err("E_TYPE", "alias type widens child output contract", path)
            if alias.get("direction") == "in" and not types_assignable(alias.get("type"), port.get("type")):
                self.err("E_TYPE", "alias input type not assignable to target port", path)
        elif "composite" in ref:
            cid = ref.get("composite")
            alias_id = ref.get("alias")
            if cid not in self.composites:
                self.err("E_REF", f"alias references missing Composite {cid}", path)
                return
            edge = next((m for m in comp.get("members", []) if m.get("entity") == {"composite": cid}), None)
            if edge is None:
                self.err("E_INVARIANT", f"alias binding for {cid} is not a direct child", path)
                return
            if edge.get("role") != "member":
                self.err("E_INVARIANT", "nested Composite binding must target a role member", path)
            target = next((a for a in self.composites[cid].get("aliases", []) if a.get("id") == alias_id), None)
            if target is None:
                self.err("E_REF", f"alias references missing nested alias {alias_id}", path)
                return
            if target.get("direction") != alias.get("direction") or target.get("kind") != alias.get("kind"):
                self.err("E_TYPE", "alias kind/direction does not match nested alias", path)
        else:
            self.err("E_SCHEMA", "unknown alias binding form", path)

    def _check_folds_common(self, folds: list[dict], path: str, select_type: str,
                            selected_ports: list[tuple[dict | None, str]] | None = None) -> None:
        for fi, fold in enumerate(folds):
            if not isinstance(fold, dict):
                continue
            fpath = f"{path}/folds/{fi}"
            op = fold.get("op")
            if op not in FOLD_OPS:
                self.err("E_SCHEMA", f"unknown fold operation {op}", fpath)
            result = fold.get("resultType")
            selected = fold.get("select", {})
            if selected.get("kind") == "all":
                if selected_ports is not None and not selected_ports and "emptyValue" not in fold:
                    self.err("E_INVARIANT", "empty fold selection requires emptyValue", fpath)
            if "emptyValue" in fold:
                validate_value(result, fold.get("emptyValue"), self.diags, f"{fpath}/emptyValue")
            if selected_ports:
                port_types = []
                for port, ppath in selected_ports:
                    if port is None:
                        continue
                    if port.get("kind") != "value" or port.get("direction") != "out":
                        self.err("E_TYPE", "fold must select a value output", ppath)
                        continue
                    port_types.append(port.get("type"))
                if port_types:
                    ptype = port_types[0]
                    if op == "count":
                        expected = {"kind": "primitive", "name": "integer"}
                        if not _same_type(result, expected):
                            self.err("E_TYPE", "count fold resultType must be integer", fpath)
                    elif op == "collect":
                        expected = {"kind": "array", "items": ptype}
                        if not types_assignable(expected, result) or not types_assignable(result, expected):
                            self.err("E_TYPE", "collect fold resultType must be array<operand>", fpath)
                    elif op in {"sum", "min", "max"}:
                        if not all(types_assignable(t, ptype) and types_assignable(ptype, t) for t in port_types):
                            self.err("E_TYPE", "fold operands must share one type", fpath)
                        if not (types_assignable(ptype, result) and types_assignable(result, ptype)):
                            self.err("E_TYPE", f"{op} fold resultType must match operand type", fpath)
                        pname = ptype.get("name") if isinstance(ptype, dict) and ptype.get("kind") == "primitive" else None
                        if op == "sum" and pname not in NUMERIC_PRIMITIVES:
                            self.err("E_TYPE", "sum fold requires numeric operands", fpath)
                        if op in {"min", "max"} and pname not in ORDERED_PRIMITIVES:
                            self.err("E_TYPE", f"{op} fold requires ordered operands", fpath)

    def check_composite_definitions(self) -> None:
        for i, d in enumerate(self.embedded.get("composites", []) or []):
            path = f"/definitions/embedded/composites/{i}"
            nodes_list = d.get("nodes", []) or []
            nodes: dict[str, dict] = {}
            brain_count = 0
            non_brain = 0
            for n in nodes_list:
                if not isinstance(n, dict):
                    continue
                nid = n.get("id")
                if nid in nodes:
                    self.err("E_REF", f"duplicate template node id {nid}", f"{path}/nodes/{nid}")
                nodes[nid] = n
                role = n.get("role")
                if role == "brain":
                    brain_count += 1
                else:
                    non_brain += 1
                if role in {"brain", "part"} and ("blueprint" not in n or "composite" in n):
                    self.err("E_INVARIANT", f"{role} template node must be a Blueprint node", f"{path}/nodes/{nid}")
                if "blueprint" in n:
                    bp = self.resolve(n.get("blueprint"), "blueprint", f"{path}/nodes/{nid}/blueprint")
                    if bp and "config" in n:
                        validate_value(bp.get("config", {}).get("type"), n.get("config"), self.diags,
                                       f"{path}/nodes/{nid}/config")
                elif "composite" in n:
                    if role != "member":
                        self.err("E_INVARIANT", "nested Composite template node must be role member", f"{path}/nodes/{nid}")
                    self.resolve(n.get("composite"), "composite", f"{path}/nodes/{nid}/composite")
                else:
                    self.err("E_INVARIANT", "template node needs blueprint or composite", f"{path}/nodes/{nid}")
            if brain_count != 1:
                self.err("E_INVARIANT", "Composite definition must have exactly one brain node", path)
            if non_brain < 1:
                self.err("E_INVARIANT", "Composite definition needs at least one non-brain node", path)
            aliases = d.get("aliases", []) or []
            folds = d.get("folds", []) or []
            self._check_alias_refs_local(aliases, folds, nodes, None, path)
            # folds local selection
            for fi, fold in enumerate(folds):
                fpath = f"{path}/folds/{fi}"
                sel = fold.get("select", {})
                selected_nodes = []
                if sel.get("kind") == "all":
                    selected_nodes = [n for n in nodes.values() if n.get("role") == "member"]
                elif sel.get("kind") == "nodes":
                    for nid in sel.get("nodes", []):
                        node = nodes.get(nid)
                        if node is None:
                            self.err("E_REF", f"fold selects unknown node {nid}", fpath)
                        elif node.get("role") != "member":
                            self.err("E_INVARIANT", "fold may select only role member nodes", fpath)
                        else:
                            selected_nodes.append(node)
                selected_ports = []
                for node in selected_nodes:
                    if "blueprint" in node:
                        bp = self.resolve(node.get("blueprint"), "blueprint", f"{fpath}/node/blueprint", required=False)
                        if bp:
                            selected_ports.append((self.ports_of_blueprint(bp).get(fold.get("port")), fpath))
                    else:
                        nested = self.resolve(node.get("composite"), "composite", f"{fpath}/node/composite", required=False)
                        if nested:
                            target = next((a for a in nested.get("aliases", []) if a.get("id") == fold.get("port")), None)
                            if target is None:
                                self.err("E_REF", f"fold selects missing nested alias {fold.get('port')}", fpath)
                            else:
                                selected_ports.append((
                                    {"direction": target.get("direction"), "kind": target.get("kind"), "type": target.get("type")},
                                    fpath,
                                ))
                self._check_folds_common([fold], path, "nodes", selected_ports)
            pres = d.get("presentation")
            if isinstance(pres, dict) and "body" in pres and pres.get("body") not in nodes:
                self.err("E_REF", "template presentation body must name a local node", f"{path}/presentation/body")

    # ---------- composites ----------

    def check_composites(self) -> None:
        # first pass: memberships and parent ownership
        all_entities = set(("blockie", k) for k in self.blockies) | set(("composite", k) for k in self.composites)
        parent: dict[tuple[str, str], tuple[str, str]] = {}
        for cid, comp in self.composites.items():
            if not isinstance(comp, dict):
                continue
            if comp.get("id") != cid:
                self.err("E_REF", "Composite map key and id disagree", f"/composites/{cid}/id")
            cpath = f"/composites/{cid}"
            edges = comp.get("members", []) or []
            brain_edges, nonbrain, seen_entities = [], 0, set()
            for ei, edge in enumerate(edges):
                epath = f"{cpath}/members/{ei}"
                if not isinstance(edge, dict):
                    continue
                er = edge.get("entity")
                ekey = _entity_ref_key(er)
                if ekey is None or ekey not in all_entities:
                    self.err("E_REF", f"membership edge references missing entity {er}", epath)
                    continue
                if ekey in seen_entities:
                    self.err("E_INVARIANT", "duplicate membership edge for entity", epath)
                seen_entities.add(ekey)
                if ekey in parent:
                    self.err("E_INVARIANT", f"entity {ekey} is a member of two Composites", epath)
                parent[ekey] = ("composite", cid)
                role = edge.get("role")
                if role == "brain":
                    brain_edges.append(edge)
                    if ekey[0] != "blockie":
                        self.err("E_INVARIANT", "Brain must be a Blockie", epath)
                else:
                    nonbrain += 1
                    if role == "part":
                        if ekey[0] != "blockie":
                            self.err("E_INVARIANT", "Part must be a Blockie", epath)
                        elif self._blockie_has_active_run(ekey[1]):
                            self.err("E_INVARIANT", "Part hosting an active Run", epath)
                if role == "member" and ekey[0] == "blockie":
                    pass
            if len(brain_edges) != 1:
                self.err("E_INVARIANT", "Composite must have exactly one Brain", cpath)
            if nonbrain < 1:
                self.err("E_INVARIANT", "Composite must have at least one non-Brain child", cpath)
            # template origin checks
            origin = comp.get("origin", {})
            if isinstance(origin, dict) and origin.get("kind") == "template":
                definition = self.resolve(origin.get("definition"), "composite", f"{cpath}/origin/definition")
                member_map = origin.get("memberMap", {}) or {}
                if definition:
                    nodes = {n.get("id"): n for n in definition.get("nodes", []) or [] if isinstance(n, dict)}
                    if len(edges) != len(nodes):
                        self.err("E_INVARIANT", "template-origin membership changed without fork", cpath)
                    for ei, edge in enumerate(edges):
                        prov = edge.get("provenance")
                        tpl_id = prov.get("template") if isinstance(prov, dict) else None
                        node = nodes.get(tpl_id)
                        if node is None:
                            self.err("E_INVARIANT", "template provenance does not match pinned definition", f"{cpath}/members/{ei}")
                            continue
                        if edge.get("role") != node.get("role"):
                            self.err("E_INVARIANT", "template edge role does not match definition node", f"{cpath}/members/{ei}")
                        mapped = member_map.get(tpl_id)
                        if mapped is None or mapped != edge.get("entity"):
                            self.err("E_INVARIANT", "template memberMap is missing/mismatched for edge", f"{cpath}/members/{ei}")
            # presentation
            pres = comp.get("presentation")
            if isinstance(pres, dict):
                if "body" in pres:
                    body_key = _entity_ref_key(pres.get("body"))
                    if body_key not in seen_entities:
                        self.err("E_INVARIANT", "presentation.body is not a direct child", f"{cpath}/presentation/body")
                renderer = pres.get("renderer")
                if isinstance(renderer, dict):
                    for kind in ("blueprint", "process", "composite"):
                        for candidate in self.defs_by_idver.get((kind, renderer.get("id"), renderer.get("version")), []):
                            if candidate.get("digest") == renderer.get("digest"):
                                self.err("E_REF", f"presentation.renderer resolves to a {kind} definition, not a renderer package",
                                         f"{cpath}/presentation/renderer")
            # aliases & folds
            aliases = comp.get("aliases", []) or []
            folds = comp.get("folds", []) or []
            self._check_alias_refs_local(aliases, folds, None, comp, cpath)
            # folds selection + port checks
            for fi, fold in enumerate(folds):
                fpath = f"{cpath}/folds/{fi}"
                if not isinstance(fold, dict):
                    continue
                sel = fold.get("select", {})
                selected_edges: list[dict] = []
                if sel.get("kind") == "all":
                    selected_edges = [e for e in edges if isinstance(e, dict) and e.get("role") == "member"]
                elif sel.get("kind") == "members":
                    for ref in sel.get("members", []):
                        ekey = _entity_ref_key(ref)
                        edge = next((e for e in edges if _entity_ref_key(e.get("entity")) == ekey), None)
                        if edge is None:
                            self.err("E_INVARIANT", "fold selects a non-member entity", fpath)
                        elif edge.get("role") != "member":
                            self.err("E_INVARIANT", "fold may select only role member children", fpath)
                        else:
                            selected_edges.append(edge)
                selected_ports: list[tuple[dict | None, str]] = []
                port_id = fold.get("port")
                for edge in selected_edges:
                    ekey = _entity_ref_key(edge.get("entity"))
                    if ekey is None:
                        continue
                    if ekey[0] == "blockie":
                        bp = self.blockie_bp(ekey[1])
                        if bp:
                            port = self.ports_of_blueprint(bp).get(port_id)
                            if port is None:
                                self.err("E_REF", f"fold selects Member without declared port {port_id}", fpath)
                            else:
                                selected_ports.append((port, fpath))
                    else:
                        nested = self.composites.get(ekey[1], {})
                        target = next((a for a in nested.get("aliases", []) if a.get("id") == port_id), None)
                        if target is None:
                            self.err("E_REF", f"fold selects nested Composite without alias {port_id}", fpath)
                        else:
                            selected_ports.append((
                                {"direction": target.get("direction"), "kind": target.get("kind"), "type": target.get("type")},
                                fpath,
                            ))
                self._check_folds_common([fold], cpath, "members", selected_ports)
            # manager designation
            if "manager" in comp:
                m = comp.get("manager")
                run_id = m.get("run") if isinstance(m, dict) else None
                run = self.runs.get(run_id)
                if run is None:
                    self.err("E_REF", f"manager run {run_id} does not exist", f"{cpath}/manager")
                else:
                    host = run.get("host")
                    edge = next((e for e in edges if e.get("entity") == {"blockie": host}), None)
                    if edge is None or edge.get("role") not in {"brain", "member"}:
                        self.err("E_INVARIANT", "manager host is not a direct Brain/Member", f"{cpath}/manager")
                    if run.get("status") not in ACTIVE_RUN_STATUSES:
                        self.err("E_INVARIANT", "manager run is not occupied", f"{cpath}/manager")
                    grant = run.get("grant")
                    if not isinstance(grant, dict) or grant.get("composite") != cid:
                        self.err("E_INVARIANT", "designated manager lacks a matching grant", f"{cpath}/manager")
            else:
                # no manager: no grant may point at this composite
                for rid, run in self.runs.items():
                    grant = run.get("grant") if isinstance(run, dict) else None
                    if isinstance(grant, dict) and grant.get("composite") == cid:
                        self.err("E_INVARIANT", "grant exists without a designation naming that Run",
                                 f"/runs/{rid}/grant")
        # containment cycle detection
        visiting: set[tuple[str, str]] = set()
        done: set[tuple[str, str]] = set()

        def dfs(node: tuple[str, str]) -> None:
            if node in done:
                return
            if node in visiting:
                self.err("E_INVARIANT", "Composite containment cycle", "/composites")
                return
            visiting.add(node)
            if node[0] == "composite":
                comp = self.composites.get(node[1], {})
                for e in comp.get("members", []) or []:
                    ek = _entity_ref_key(e.get("entity")) if isinstance(e, dict) else None
                    if ek and ek[0] == "composite":
                        dfs(ek)
            visiting.remove(node)
            done.add(node)

        for cid in self.composites:
            dfs(("composite", cid))

    def _blockie_has_active_run(self, bid: str) -> bool:
        return any(
            isinstance(r, dict) and r.get("host") == bid and r.get("status") in ACTIVE_RUN_STATUSES
            for r in self.runs.values()
        )

    def _active_runs_for(self, bid: str) -> list[dict]:
        return [r for r in self.runs.values()
                if isinstance(r, dict) and r.get("host") == bid and r.get("status") in ACTIVE_RUN_STATUSES]

    # ---------- runs ----------

    def check_runs(self) -> None:
        active_per_host: dict[str, int] = {}
        for rid, run in self.runs.items():
            if not isinstance(run, dict):
                continue
            rpath = f"/runs/{rid}"
            if run.get("id") != rid:
                self.err("E_REF", "Run map key and id disagree", f"{rpath}/id")
            host = run.get("host")
            if host not in self.blockies:
                self.err("E_REF", f"run host {host} does not exist", f"{rpath}/host")
                continue
            status = run.get("status")
            if status in ACTIVE_RUN_STATUSES:
                active_per_host[host] = active_per_host.get(host, 0) + 1
            if status == "waiting" and "wait" not in run:
                self.err("E_INVARIANT", "waiting run requires wait", rpath)
            if status != "waiting" and "wait" in run:
                self.err("E_INVARIANT", "wait is legal only while waiting", rpath)
            # host Part check (covers terminal too? Part must be vacant; active check enough per VAL-026)
            parent = self._find_parent_composite(("blockie", host))
            if parent:
                comp = self.composites.get(parent, {})
                edge = next((e for e in comp.get("members", []) if e.get("entity") == {"blockie": host}), None)
                if edge and edge.get("role") == "part" and status in ACTIVE_RUN_STATUSES:
                    self.err("E_INVARIANT", "Part hosts an active Run", rpath)
            definition = self.resolve(run.get("definition"), "process", f"{rpath}/definition")
            if definition:
                bp = self.blockie_bp(host)
                if bp:
                    ports = self.ports_of_blueprint(bp)
                    host_cfg = definition.get("host", {}) or {}
                    claims = host_cfg.get("claims", []) or []
                    for p in claims:
                        port = ports.get(p)
                        if port is None:
                            self.err("E_REF", f"claimed input {p} not declared by host Blueprint", f"{rpath}/definition")
                        elif not (port.get("direction") == "in" and port.get("kind") == "event" and port.get("claimable") is True):
                            self.err("E_INVARIANT", f"claimed input {p} is not a claimable event input", f"{rpath}/definition")
                    for p in host_cfg.get("publishes", []) or []:
                        port = ports.get(p)
                        if port is None:
                            self.err("E_REF", f"published output {p} not declared by host Blueprint", f"{rpath}/definition")
                        elif not (port.get("direction") == "out" and port.get("kind") == "value" and port.get("producer") == "process"):
                            self.err("E_INVARIANT", f"published output {p} is not a producer:process value output", f"{rpath}/definition")
                    for p in host_cfg.get("emits", []) or []:
                        port = ports.get(p)
                        if port is None:
                            self.err("E_REF", f"emitted output {p} not declared by host Blueprint", f"{rpath}/definition")
                        elif not (port.get("direction") == "out" and port.get("kind") == "event"):
                            self.err("E_INVARIANT", f"emitted output {p} is not an event output", f"{rpath}/definition")
                    for p in host_cfg.get("reads", []) or []:
                        port = ports.get(p)
                        if port is None:
                            self.err("E_REF", f"read input {p} not declared by host Blueprint", f"{rpath}/definition")
                        elif not (port.get("direction") == "in" and port.get("kind") == "value"):
                            self.err("E_INVARIANT", f"read port {p} is not a value input", f"{rpath}/definition")
                    for effect_name, decl in (definition.get("effects", {}) or {}).items():
                        if not isinstance(decl, dict):
                            continue
                        cp = decl.get("completionPort")
                        port = ports.get(cp)
                        if port is None or not (port.get("direction") == "in" and port.get("kind") == "event" and port.get("claimable") is True):
                            self.err("E_INVARIANT", f"effect {effect_name} completionPort {cp} is not a claimable event input",
                                     f"{rpath}/definition")
                        if cp not in claims:
                            self.err("E_INVARIANT", f"effect {effect_name} completionPort {cp} is not in host.claims",
                                     f"{rpath}/definition")
                validate_value(definition.get("stateType"), run.get("state"), self.diags, f"{rpath}/state")
            # grant checks
            grant = run.get("grant")
            if isinstance(grant, dict):
                cid = grant.get("composite")
                comp = self.composites.get(cid)
                if comp is None:
                    self.err("E_REF", f"grant references missing Composite {cid}", f"{rpath}/grant")
                else:
                    mgr = comp.get("manager")
                    if not isinstance(mgr, dict) or mgr.get("run") != rid:
                        self.err("E_INVARIANT", "grant exists without a designation naming that Run", f"{rpath}/grant")
                    if grant.get("epoch") != comp.get("designationEpoch"):
                        self.err("E_INVARIANT", "grant epoch differs from Composite designationEpoch", f"{rpath}/grant/epoch")
                    members = {_entity_ref_key(e.get("entity")): e for e in comp.get("members", []) if isinstance(e, dict)}
                    seen_ms: set[Any] = set()
                    for i, ent in enumerate(grant.get("memberSet", []) or []):
                        ek = _entity_ref_key(ent)
                        if ek in seen_ms:
                            self.err("E_INVARIANT", "duplicate memberSet entry", f"{rpath}/grant/memberSet/{i}")
                        seen_ms.add(ek)
                        edge = members.get(ek)
                        if edge is None:
                            self.err("E_INVARIANT", "dispatch target outside memberSet/membership", f"{rpath}/grant/memberSet/{i}")
                        elif edge.get("role") == "part":
                            self.err("E_INVARIANT", "dispatch grant lists a Part", f"{rpath}/grant/memberSet/{i}")
        for host, count in active_per_host.items():
            if count > 1:
                self.err("E_INVARIANT", f"Blockie {host} hosts more than one active Run", f"/blockies/{host}")
        # run parentage acyclic
        for rid in self.runs:
            seen = set()
            cur = rid
            while isinstance(self.runs.get(cur), dict) and self.runs[cur].get("parent"):
                nxt = self.runs[cur]["parent"]
                if nxt in seen or nxt == rid:
                    self.err("E_INVARIANT", "process parentage cycle", f"/runs/{rid}")
                    break
                seen.add(nxt)
                cur = nxt
        # wait reason validity
        for rid, run in self.runs.items():
            if isinstance(run, dict) and isinstance(run.get("wait"), dict):
                reason = run["wait"].get("reason")
                valid = {"inbox", "human_permission", "human_question", "human_auth",
                         "external_service", "timer", "dependency"}
                if reason not in valid:
                    self.err("E_INVARIANT", f"unknown wait reason {reason}", f"/runs/{rid}/wait")

    def _find_parent_composite(self, ekey: tuple[str, str]) -> str | None:
        for cid, comp in self.composites.items():
            if not isinstance(comp, dict):
                continue
            for edge in comp.get("members", []) or []:
                if isinstance(edge, dict) and _entity_ref_key(edge.get("entity")) == ekey:
                    return cid
        return None

    # ---------- entities / connections ----------

    def _find_parent(self, ekey: tuple[str, str]) -> str | None:
        return self._find_parent_composite(ekey)

    def _endpoint_info(self, endpoint: Any) -> dict | None:
        if not isinstance(endpoint, dict):
            return None
        if "blockie" in endpoint:
            bid, port_id = endpoint.get("blockie"), endpoint.get("port")
            if bid not in self.blockies:
                return None
            bp = self.blockie_bp(bid)
            if not bp:
                return None
            port = self.ports_of_blueprint(bp).get(port_id)
            if not port:
                return None
            return {"kind": "blockie", "entity": ("blockie", bid), "port": port,
                    "direction": port.get("direction"), "port_kind": port.get("kind"),
                    "type": port.get("type")}
        if "composite" in endpoint:
            cid, alias_id = endpoint.get("composite"), endpoint.get("alias")
            comp = self.composites.get(cid)
            if not comp:
                return None
            alias = next((a for a in comp.get("aliases", []) if a.get("id") == alias_id), None)
            if not alias:
                return None
            return {"kind": "composite", "entity": ("composite", cid), "alias": alias,
                    "direction": alias.get("direction"), "port_kind": alias.get("kind"),
                    "type": alias.get("type")}
        return None

    def _resolve_output_node(self, endpoint: Any, seen: set | None = None) -> Any:
        """Resolve a value-output endpoint to a graph node key."""
        seen = seen or set()
        marker = ("endpoint", json.dumps(endpoint, sort_keys=True))
        if marker in seen:
            return None
        seen.add(marker)
        if not isinstance(endpoint, dict):
            return None
        if "blockie" in endpoint:
            bid, port_id = endpoint.get("blockie"), endpoint.get("port")
            if bid in self.blockies:
                return ("blockie", bid, port_id)
        if "composite" in endpoint:
            cid, alias_id = endpoint.get("composite"), endpoint.get("alias")
            comp = self.composites.get(cid)
            if comp:
                alias = next((a for a in comp.get("aliases", []) if a.get("id") == alias_id), None)
                if alias and alias.get("direction") == "out":
                    node = None
                    for ref in alias.get("refs", []) or []:
                        if isinstance(ref, dict) and "fold" in ref:
                            return ("fold", cid, ref["fold"])
                        if isinstance(ref, dict) and "blockie" in ref:
                            node = self._resolve_output_node({"blockie": ref["blockie"], "port": ref["port"]}, seen)
                        elif isinstance(ref, dict) and "composite" in ref:
                            node = self._resolve_output_node({"composite": ref["composite"], "alias": ref["alias"]}, seen)
                        if node:
                            return node
        return None

    def _resolve_input_targets(self, endpoint: Any) -> list[tuple[str, str]]:
        """Expand an input endpoint (Blockie port or Composite input alias) to Blockie input targets."""
        if not isinstance(endpoint, dict):
            return []
        if "blockie" in endpoint:
            return [(endpoint.get("blockie"), endpoint.get("port"))]
        if "composite" in endpoint:
            cid, aid = endpoint.get("composite"), endpoint.get("alias")
            comp = self.composites.get(cid)
            if not comp:
                return []
            alias = next((a for a in comp.get("aliases", []) if a.get("id") == aid), None)
            if not alias:
                return []
            targets: list[tuple[str, str]] = []
            for ref in alias.get("refs", []) or []:
                if isinstance(ref, dict) and "blockie" in ref:
                    targets.append((ref["blockie"], ref["port"]))
                elif isinstance(ref, dict) and "composite" in ref:
                    targets.extend(self._resolve_input_targets({"composite": ref["composite"], "alias": ref["alias"]}))
            return targets
        return []

    def check_connections(self) -> None:
        seen_ids: set[str] = set()
        incoming_value_count: dict[tuple[Any, ...], int] = {}
        conns = self.doc.get("connections", []) or []
        for i, conn in enumerate(conns):
            if not isinstance(conn, dict):
                continue
            path = f"/connections/{i}"
            cid = conn.get("id")
            if cid in seen_ids:
                self.err("E_REF", f"duplicate connection id {cid}", path)
            seen_ids.add(cid)
            src, dst = conn.get("from"), conn.get("to")
            sinfo = self._endpoint_info(src)
            dinfo = self._endpoint_info(dst)
            if sinfo is None:
                self.err("E_REF", "connection source endpoint does not resolve", f"{path}/from")
            if dinfo is None:
                self.err("E_REF", "connection target endpoint does not resolve", f"{path}/to")
            if sinfo is None or dinfo is None:
                continue
            if sinfo["direction"] != "out":
                self.err("E_INVARIANT", "connection source must be an output endpoint", f"{path}/from")
            if dinfo["direction"] != "in":
                self.err("E_INVARIANT", "connection target must be an input endpoint", f"{path}/to")
            if sinfo["port_kind"] != dinfo["port_kind"]:
                self.err("E_TYPE", "connection endpoints differ in kind", path)
            elif sinfo["direction"] == "out" and dinfo["direction"] == "in":
                if not types_assignable(sinfo["type"], dinfo["type"]):
                    self.err("E_TYPE", "connection source type not assignable to target type", path)
            # C-47 member port scope
            checked = []
            for info, other in ((sinfo, dinfo), (dinfo, sinfo)):
                if info["kind"] != "blockie":
                    continue
                parent = self._find_parent(info["entity"])
                if parent is None:
                    continue
                other_entity = other.get("entity")
                other_parent = self._find_parent(other_entity)
                if other_entity != ("composite", parent) and other_parent != parent:
                    self.err("E_INVARIANT", "connection addresses a member port from outside its Composite", path)
            # at most one effective producer per value input endpoint
            if dinfo["port_kind"] == "value" and dinfo["direction"] == "in":
                key = ("endpoint", json.dumps(dst, sort_keys=True))
                incoming_value_count[key] = incoming_value_count.get(key, 0) + 1
                if incoming_value_count[key] > 1:
                    self.err("E_INVARIANT", "value input has more than one producer", f"{path}/to")
            # alias value output exactly one effective source enforced elsewhere
        # cycle detection on value dependencies
        adjacency: dict[Any, set[Any]] = {}

        def add_edge(a: Any, b: Any) -> None:
            if a is None or b is None:
                return
            adjacency.setdefault(a, set()).add(b)
            adjacency.setdefault(b, set())

        for conn in conns:
            if not isinstance(conn, dict):
                continue
            src, dst = conn.get("from"), conn.get("to")
            src_info = self._endpoint_info(src)
            dst_info = self._endpoint_info(dst)
            if not src_info or not dst_info or src_info["port_kind"] != "value":
                continue
            if src_info["direction"] != "out" or dst_info["direction"] != "in":
                continue
            source_node = self._resolve_output_node(src)
            for target_bid, target_port in self._resolve_input_targets(dst):
                bp = self.blockie_bp(target_bid)
                if not bp:
                    continue
                for p in bp.get("ports", []) or []:
                    if p.get("direction") == "out" and p.get("kind") == "value" and p.get("producer") == "compute":
                        add_edge(source_node, ("blockie", target_bid, p.get("id")))
        # folds depend on selected member outputs
        for cid, comp in self.composites.items():
            if not isinstance(comp, dict):
                continue
            for fold in comp.get("folds", []) or []:
                if not isinstance(fold, dict):
                    continue
                fnode = ("fold", cid, fold.get("id"))
                sel = fold.get("select", {})
                edges = comp.get("members", []) if isinstance(sel, dict) and sel.get("kind") == "all" else []
                if isinstance(sel, dict) and sel.get("kind") == "members":
                    edges = [{"entity": ref} for ref in sel.get("members", [])]
                for edge in edges:
                    ref = edge.get("entity") if isinstance(edge, dict) else None
                    ekey = _entity_ref_key(ref)
                    if not ekey:
                        continue
                    if ekey[0] == "blockie":
                        node = ("blockie", ekey[1], fold.get("port"))
                    else:
                        nested = self.composites.get(ekey[1], {})
                        target = next((a for a in nested.get("aliases", []) if a.get("id") == fold.get("port")), None)
                        node = None
                        if target:
                            for r in target.get("refs", []):
                                if "blockie" in r:
                                    node = ("blockie", r["blockie"], r["port"])
                                    break
                                if "fold" in r:
                                    node = ("fold", nested.get("id"), r["fold"])
                                    break
                    add_edge(node, fnode)
        color: dict[Any, int] = {}

        def visit(node: Any) -> None:
            color[node] = 1
            for nxt in adjacency.get(node, ()):
                if color.get(nxt) == 1:
                    self.err("E_INVARIANT", "value dependency cycle", "/connections")
                    return
                if color.get(nxt, 0) == 0:
                    visit(nxt)
            color[node] = 2

        for node in list(adjacency):
            if color.get(node, 0) == 0:
                visit(node)

    # ---------- placements & policy ----------

    def check_placements(self) -> None:
        placements = self.doc.get("placements", {}) or {}
        for eid in placements:
            if eid not in self.blockies and eid not in self.composites:
                self.err("E_REF", f"placement key {eid} is not a Blockie or Composite", f"/placements/{eid}")
        # every placement belongs to the derived scope: no check required (no scope field)

    def check_policy(self) -> None:
        policy = self.doc.get("policy")
        if not isinstance(policy, dict):
            return
        seen_roles: set[str] = set()
        for ri, role in enumerate(policy.get("roles", []) or []):
            if not isinstance(role, dict):
                continue
            rid = role.get("id")
            if rid in seen_roles:
                self.err("E_REF", f"duplicate role id {rid}", f"/policy/roles/{ri}/id")
            seen_roles.add(rid)
            for gi, grant in enumerate(role.get("grants", []) or []):
                gpath = f"/policy/roles/{ri}/grants/{gi}"
                if not isinstance(grant, dict):
                    continue
                if grant.get("verb") not in {"deliver", "read", "mutate", "run"}:
                    self.err("E_INVARIANT", f"unknown grant verb {grant.get('verb')}", f"{gpath}/verb")
                scope = grant.get("scope")
                if not isinstance(scope, dict) or len(scope) != 1:
                    self.err("E_SCHEMA", "grant scope must use exactly one scope form", f"{gpath}/scope")
                    continue
                if "entities" in scope:
                    if not isinstance(scope["entities"], list) or not scope["entities"]:
                        self.err("E_SCHEMA", "entities scope must be a non-empty list", f"{gpath}/scope")
                    for ei, ent in enumerate(scope.get("entities", []) or []):
                        ek = _entity_ref_key(ent)
                        if ek is None or (ek[0] == "blockie" and ek[1] not in self.blockies) or (ek[0] == "composite" and ek[1] not in self.composites):
                            self.err("E_REF", "grant entity scope names a missing entity", f"{gpath}/scope/entities/{ei}")
                if "endpoints" in scope:
                    if not isinstance(scope["endpoints"], list) or not scope["endpoints"]:
                        self.err("E_SCHEMA", "endpoints scope must be a non-empty list", f"{gpath}/scope")
                    for ei, ep in enumerate(scope.get("endpoints", []) or []):
                        epath = f"{gpath}/scope/endpoints/{ei}"
                        info = self._endpoint_info(ep)
                        if info is None:
                            self.err("E_REF", "grant endpoint does not resolve", epath)
                            continue
                        if info["kind"] == "blockie":
                            parent = self._find_parent(info["entity"])
                            if parent is not None:
                                self.err("E_INVARIANT", "grant names a child port from outside its Composite", epath)
                        # Composite alias endpoint is public; allowed even nested for explicit endpoint scope.
        # manager grant scopes are separate; handled in runs/composites

    def check_all(self) -> list[Diagnostic]:
        self.index_definitions()
        self.check_blockies()
        self.check_composite_definitions()
        self.check_placements()
        self.check_composites()
        self.check_runs()
        self.check_connections()
        self.check_policy()
        return self.diags


def validate_world(document: dict, published: dict | None = None) -> list[Diagnostic]:
    return Validator(document, published).check_all()


# ---------- authority helpers used by runtime harness ----------

def effective_grants(doc: dict, role_ids: set[str]) -> list[dict]:
    policy = doc.get("policy") or {}
    roles = {r.get("id"): r for r in policy.get("roles", []) or [] if isinstance(r, dict)}
    out: list[dict] = []
    for rid in role_ids:
        role = roles.get(rid)
        if role:
            out.extend(g for g in role.get("grants", []) or [] if isinstance(g, dict))
    return out


def _grant_covers_entity(grant: dict, verb: str, ekey: tuple[str, str]) -> bool:
    if grant.get("verb") != verb:
        return False
    scope = grant.get("scope", {})
    if scope.get("world") is True:
        return True
    if "entities" in scope:
        return any(_entity_ref_key(e) == ekey for e in scope.get("entities", []) or [])
    return False


def _grant_covers_endpoint(grant: dict, verb: str, endpoint: dict, endpoint_owner: tuple[str, str] | None) -> bool:
    if grant.get("verb") != verb:
        return False
    scope = grant.get("scope", {})
    if scope.get("world") is True:
        return True
    if "endpoints" in scope:
        return any(ep == endpoint for ep in scope.get("endpoints", []) or [])
    if "entities" in scope and endpoint_owner is not None:
        return any(_entity_ref_key(e) == endpoint_owner for e in scope.get("entities", []) or [])
    return False


def authorize_event(doc: dict, event: dict, role_ids: set[str], *, owner: bool = False) -> list[Diagnostic]:
    if owner:
        return []
    diags: list[Diagnostic] = []
    endpoint = event.get("endpoint")
    grants = effective_grants(doc, role_ids)
    if not any(g.get("verb") == "deliver" and (g.get("scope", {}).get("world") is True or
               _grant_covers_endpoint(g, "deliver", endpoint, None) or
               ("entities" in g.get("scope", {}) and any(
                   ep_matches_entity_scope(g["scope"]["entities"], endpoint, doc)
                   for _ in [0])))
               for g in grants):
        diags.append(Diagnostic("E_AUTHORITY", "deliver grant does not cover event endpoint", "/event/endpoint"))
    return diags


def ep_matches_entity_scope(entities: list, endpoint: dict, doc: dict) -> bool:
    if not isinstance(endpoint, dict):
        return False
    if "blockie" in endpoint:
        return any(_is_blockie_ref(e) and e["blockie"] == endpoint["blockie"] for e in entities)
    if "composite" in endpoint:
        return any(_is_composite_ref(e) and e["composite"] == endpoint["composite"] for e in entities)
    return False


def authorize_command(doc: dict, command: dict, role_ids: set[str], *, owner: bool = False) -> list[Diagnostic]:
    """Check the BPR operation authority table for the operations exercised by vectors."""
    if owner:
        return []
    op = command.get("operation")
    args = command.get("args", {}) or {}
    grants = effective_grants(doc, role_ids)
    required: list[tuple[str, tuple[str, str]]] = []
    if op == "connect":
        for key in ("from", "to"):
            ep = args.get(key)
            if isinstance(ep, dict) and "blockie" in ep:
                required.append(("mutate", ("blockie", ep["blockie"])))
            elif isinstance(ep, dict) and "composite" in ep:
                required.append(("mutate", ("composite", ep["composite"])))
    elif op == "remove_member":
        required.append(("mutate", ("composite", args.get("composite"))))
    elif op == "add_member":
        required.append(("mutate", ("composite", args.get("composite"))))
        ref = args.get("entity")
        ek = _entity_ref_key(ref)
        if ek:
            required.append(("mutate", ek))
    elif op in {"set_config", "delete_blockie", "set_placement", "clear_placement"}:
        required.append(("mutate", ("blockie", args.get("blockie") or args.get("entity"))))
    elif op in {"designate", "handoff", "set_presentation", "dissolve", "replace_brain", "save_as", "fork"}:
        required.append(("mutate", ("composite", args.get("composite"))))
    elif op in {"attach_run", "cancel_run", "suspend_run", "resume_run", "acknowledge_run"}:
        host = args.get("host")
        if host is None and args.get("run") in (doc.get("runs") or {}):
            host = doc["runs"][args["run"]].get("host")
        required.append(("run", ("blockie", host)))
    elif op in {"set_policy", "register_definition", "create_blockie", "instantiate"}:
        if op in {"create_blockie", "instantiate"} and args.get("parent"):
            required.append(("mutate", ("composite", args.get("parent"))))
        elif op == "instantiate" and args.get("placement") and args.get("placement", {}).get("scope"):
            pass
        else:
            # world scope required
            if not any(g.get("verb") == "mutate" and g.get("scope", {}).get("world") is True for g in grants):
                return [Diagnostic("E_AUTHORITY", f"{op} requires world mutate", "/command")]
            return []
    diags: list[Diagnostic] = []
    for verb, ekey in required:
        if ekey[1] is None or not any(_grant_covers_entity(g, verb, ekey) for g in grants):
            diags.append(Diagnostic("E_AUTHORITY", f"{op} requires {verb} on {ekey}", "/command"))
    return diags


def _load_and_check(paths: list[str]) -> int:
    failed = False
    for raw in paths:
        path = Path(raw)
        doc = json.loads(path.read_text(encoding="utf-8"))
        diags = validate_world(doc)
        if diags:
            failed = True
            print(f"{path}: INVALID ({len(diags)} diagnostics)")
            for d in diags:
                print(f"  - {d}")
        else:
            print(f"{path}: valid")
    return 1 if failed else 0


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("usage: validator.py <world.json> [...]", file=sys.stderr)
        sys.exit(2)
    sys.exit(_load_and_check(sys.argv[1:]))
