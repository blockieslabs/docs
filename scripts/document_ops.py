#!/usr/bin/env python3
"""Reference document operations for Blockies conformance (BCS operations).

Implements the three template operations from BCS/0002 fixtures:
- save_as: grouping -> immutable Composite definition (recursive for nested groupings)
- instantiate: Composite definition -> fresh Composite, Blockies, provenance/memberMap
- fork: template-origin Composite -> grouping with identity/provenance preserved

These are deterministic reference helpers, not the production A1 engine.
"""

from __future__ import annotations

import copy
import hashlib
import json
from typing import Any, Callable

OpError = type("OpError", (Exception,), {})


def _canonical_definition_bytes(definition: dict) -> bytes:
    """BENC-style digest preimage: canonical JSON of definition without its own digest."""
    body = {k: v for k, v in definition.items() if k != "digest"}
    return json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def definition_digest(definition: dict) -> str:
    return "sha256:" + hashlib.sha256(_canonical_definition_bytes(definition)).hexdigest()


def defref(definition: dict) -> dict:
    return {"id": definition["id"], "version": definition["version"], "digest": definition["digest"]}


def _find_blueprint(doc: dict, ref: dict) -> dict:
    for bp in doc.get("definitions", {}).get("embedded", {}).get("blueprints", []) or []:
        if (bp.get("id"), bp.get("version"), bp.get("digest")) == (ref.get("id"), ref.get("version"), ref.get("digest")):
            return bp
    raise OpError(f"blueprint not found: {ref}")


def _find_composite_definition(doc: dict, ref: dict) -> dict:
    for d in doc.get("definitions", {}).get("embedded", {}).get("composites", []) or []:
        if (d.get("id"), d.get("version"), d.get("digest")) == (ref.get("id"), ref.get("version"), ref.get("digest")):
            return d
    raise OpError(f"composite definition not found: {ref}")


def _entity_key(ref: dict) -> tuple[str, str]:
    if "blockie" in ref:
        return ("blockie", ref["blockie"])
    if "composite" in ref:
        return ("composite", ref["composite"])
    raise OpError(f"invalid entity ref: {ref}")


def _new_local_id(role: str, counters: dict[str, int]) -> str:
    if role == "brain":
        return "brain"
    counters[role] = counters.get(role, 0) + 1
    return f"{role}_{counters[role] - 1}"


def save_as(doc: dict, composite_id: str, definition_id: str, version: str = "1.0.0") -> dict:
    """Save a grouping Composite as an embedded immutable Composite definition."""
    doc = copy.deepcopy(doc)
    comp = doc.get("composites", {}).get(composite_id)
    if not isinstance(comp, dict):
        raise OpError(f"Composite {composite_id} does not exist")
    origin = comp.get("origin", {})
    if origin.get("kind") != "grouping":
        raise OpError("save_as requires origin grouping")

    embedded = doc.setdefault("definitions", {}).setdefault("embedded", {})
    embedded.setdefault("composites", [])

    def save_composite(cid: str, def_id: str, stack: tuple[str, ...]) -> dict:
        if cid in stack:
            raise OpError("recursive Composite save")
        c = doc["composites"][cid]
        if c.get("origin", {}).get("kind") != "grouping":
            raise OpError("nested template instances are referenced, not re-saved")
        nodes: list[dict] = []
        entity_to_node: dict[tuple[str, str], dict] = {}
        counters: dict[str, int] = {}
        for edge in c.get("members", []) or []:
            ref = edge.get("entity", {})
            key = _entity_key(ref)
            local = _new_local_id(edge.get("role", "member"), counters)
            if key[0] == "blockie":
                blockie = doc.get("blockies", {}).get(key[1])
                if not isinstance(blockie, dict):
                    raise OpError(f"missing member Blockie {key[1]}")
                node = {
                    "id": local,
                    "role": edge["role"],
                    "blueprint": copy.deepcopy(blockie["blueprint"]),
                    "config": copy.deepcopy(blockie.get("config", {})),
                }
                entity_to_node[key] = {"node": local, "kind": "blockie"}
            else:
                nested = doc["composites"].get(key[1])
                if not isinstance(nested, dict):
                    raise OpError(f"missing member Composite {key[1]}")
                if nested.get("origin", {}).get("kind") == "template":
                    nested_ref = copy.deepcopy(nested["origin"]["definition"])
                    kind = "composite"
                else:
                    nested_def = save_composite(key[1], f"{def_id}.{local}", stack + (cid,))
                    nested_ref = defref(nested_def)
                    kind = "composite"
                node = {"id": local, "role": "member", "composite": nested_ref}
                entity_to_node[key] = {"node": local, "kind": "composite"}
            nodes.append(node)

        aliases = []
        for alias in c.get("aliases", []) or []:
            new_refs = []
            for ref in alias.get("refs", []) or []:
                if "fold" in ref:
                    new_refs.append({"fold": ref["fold"]})
                elif "blockie" in ref:
                    target = entity_to_node.get(("blockie", ref["blockie"]))
                    if target is None:
                        raise OpError("alias references an entity outside the Composite")
                    new_refs.append({"node": target["node"], "port": ref["port"]})
                elif "composite" in ref:
                    target = entity_to_node.get(("composite", ref["composite"]))
                    if target is None:
                        raise OpError("alias references an entity outside the Composite")
                    new_refs.append({"node": target["node"], "alias": ref["alias"]})
                else:
                    raise OpError(f"unknown alias binding {ref}")
            aliases.append({
                "id": alias["id"],
                "direction": alias["direction"],
                "kind": alias["kind"],
                "type": copy.deepcopy(alias["type"]),
                "refs": new_refs,
            })

        folds = []
        for fold in c.get("folds", []) or []:
            sel = fold.get("select", {})
            if sel.get("kind") == "all":
                new_sel = {"kind": "all"}
            else:
                nodes_sel = []
                for member_ref in sel.get("members", []) or []:
                    target = entity_to_node.get(_entity_key(member_ref))
                    if target is None:
                        raise OpError("fold selects an entity outside the Composite")
                    nodes_sel.append(target["node"])
                new_sel = {"kind": "nodes", "nodes": nodes_sel}
            new_fold = {
                "id": fold["id"],
                "op": fold["op"],
                "select": new_sel,
                "port": fold["port"],
                "resultType": copy.deepcopy(fold["resultType"]),
            }
            if "emptyValue" in fold:
                new_fold["emptyValue"] = copy.deepcopy(fold["emptyValue"])
            folds.append(new_fold)

        definition: dict[str, Any] = {
            "id": def_id,
            "version": version,
            "nodes": nodes,
            "aliases": aliases,
            "folds": folds,
        }
        pres = c.get("presentation")
        if isinstance(pres, dict):
            new_pres = {"label": pres["label"]}
            if "renderer" in pres:
                new_pres["renderer"] = copy.deepcopy(pres["renderer"])
            if "body" in pres:
                target = entity_to_node.get(_entity_key(pres["body"]))
                if target is None:
                    raise OpError("presentation body is not a direct child")
                new_pres["body"] = target["node"]
            definition["presentation"] = new_pres
        definition["digest"] = definition_digest(definition)
        embedded["composites"].append(definition)
        return definition

    saved = save_composite(composite_id, definition_id, ())
    return doc


def fork(doc: dict, composite_id: str) -> dict:
    """Fork a template-origin Composite into a grouping, preserving identities."""
    doc = copy.deepcopy(doc)
    comp = doc.get("composites", {}).get(composite_id)
    if not isinstance(comp, dict):
        raise OpError(f"Composite {composite_id} does not exist")
    if comp.get("origin", {}).get("kind") != "template":
        raise OpError("fork requires origin template")
    comp["origin"] = {"kind": "grouping"}
    for edge in comp.get("members", []) or []:
        edge["provenance"] = "grouping"
    return doc


def instantiate(doc: dict, definition_ref: dict, id_factory: Callable[[str], str] | None = None,
                placement: dict | None = None) -> tuple[dict, str]:
    """Instantiate a template definition with fresh IDs; returns (new_world, composite_id)."""
    doc = copy.deepcopy(doc)
    counter = {"n": 0}

    def default_ids(kind: str) -> str:
        counter["n"] += 1
        return f"inst_{kind}_{counter['n']}"

    make_id = id_factory or default_ids

    def instantiate_def(ref: dict) -> tuple[str, dict]:
        definition = _find_composite_definition(doc, ref)
        comp_id = make_id("composite")
        members = []
        member_map: dict[str, dict] = {}
        node_entity: dict[str, dict] = {}
        for node in definition.get("nodes", []) or []:
            if "blueprint" in node:
                bp = _find_blueprint(doc, node["blueprint"])
                bid = make_id("blockie")
                initial_state = copy.deepcopy(bp.get("state", {}).get("initial"))
                config = copy.deepcopy(node["config"]) if "config" in node else copy.deepcopy(bp.get("config", {}).get("defaults"))
                doc.setdefault("blockies", {})[bid] = {
                    "id": bid,
                    "blueprint": copy.deepcopy(node["blueprint"]),
                    "config": config,
                    "state": initial_state,
                }
                entity = {"blockie": bid}
            else:
                nested_ref = node.get("composite")
                nested_id, _ = instantiate_def(nested_ref)
                entity = {"composite": nested_id}
            node_entity[node["id"]] = entity
            member_map[node["id"]] = copy.deepcopy(entity)
            members.append({
                "entity": copy.deepcopy(entity),
                "role": node["role"],
                "provenance": {"template": node["id"]},
            })

        aliases = []
        for alias in definition.get("aliases", []) or []:
            new_refs = []
            for ref in alias.get("refs", []) or []:
                if "fold" in ref:
                    new_refs.append({"fold": ref["fold"]})
                elif "node" in ref and "alias" in ref:
                    entity = node_entity.get(ref["node"])
                    if not entity or "composite" not in entity:
                        raise OpError("template alias alias-ref does not name a Composite node")
                    new_refs.append({"composite": entity["composite"], "alias": ref["alias"]})
                elif "node" in ref and "port" in ref:
                    entity = node_entity.get(ref["node"])
                    if not entity or "blockie" not in entity:
                        raise OpError("template alias port-ref does not name a Blockie node")
                    new_refs.append({"blockie": entity["blockie"], "port": ref["port"]})
                else:
                    raise OpError(f"unknown template alias binding {ref}")
            aliases.append({
                "id": alias["id"],
                "direction": alias["direction"],
                "kind": alias["kind"],
                "type": copy.deepcopy(alias["type"]),
                "refs": new_refs,
            })

        folds = []
        for fold in definition.get("folds", []) or []:
            sel = fold.get("select", {})
            if sel.get("kind") == "all":
                new_sel = {"kind": "all"}
            else:
                members_sel = []
                for node_id in sel.get("nodes", []) or []:
                    entity = node_entity.get(node_id)
                    if entity is None:
                        raise OpError(f"template fold selects unknown node {node_id}")
                    members_sel.append(copy.deepcopy(entity))
                new_sel = {"kind": "members", "members": members_sel}
            new_fold = {
                "id": fold["id"],
                "op": fold["op"],
                "select": new_sel,
                "port": fold["port"],
                "resultType": copy.deepcopy(fold["resultType"]),
            }
            if "emptyValue" in fold:
                new_fold["emptyValue"] = copy.deepcopy(fold["emptyValue"])
            folds.append(new_fold)

        composite: dict[str, Any] = {
            "id": comp_id,
            "origin": {
                "kind": "template",
                "definition": defref(definition),
                "memberMap": member_map,
            },
            "designationEpoch": 0,
            "members": members,
            "aliases": aliases,
            "folds": folds,
        }
        pres = definition.get("presentation")
        if isinstance(pres, dict):
            new_pres: dict[str, Any] = {"label": pres["label"]}
            if "renderer" in pres:
                new_pres["renderer"] = copy.deepcopy(pres["renderer"])
            if "body" in pres:
                entity = node_entity.get(pres["body"])
                if entity is None:
                    raise OpError("template presentation body is not a node")
                new_pres["body"] = copy.deepcopy(entity)
            composite["presentation"] = new_pres

        doc.setdefault("composites", {})[comp_id] = composite
        return comp_id, composite

    new_id, _ = instantiate_def(definition_ref)
    if placement is not None:
        doc.setdefault("placements", {})[new_id] = copy.deepcopy(placement)
    return doc, new_id
