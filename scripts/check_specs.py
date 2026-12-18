#!/usr/bin/env python3
"""Check the Blockies normative documents for structural drift.

Checks:
  1. Requirement identifiers in BCM/BPS/BCS are unique and appear in ascending order.
  2. Every C-n / P-n / S-n reference in living documents resolves to a definition.
  3. The JSON Schema parses, all local $ref targets exist, and no $def is orphaned.
  4. Example worlds validate against the schema when `jsonschema` is installed.

Historical documents (reviews, decisions, archived handoff references) are intentionally excluded
from the reference sweep because they preserve the numbering in force when they were written.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

SPEC_FILES = {
    "C": ROOT / "specs" / "BCM-core-model.md",
    "P": ROOT / "specs" / "BPS-process.md",
    "S": ROOT / "specs" / "BCS-composite.md",
    "T": ROOT / "specs" / "BTS-value-types.md",
    "V": ROOT / "specs" / "BVS-value-stabilisation.md",
    "E": ROOT / "specs" / "BFX-effects.md",
    "B": ROOT / "specs" / "BPR-protocol.md",
    "N": ROOT / "specs" / "BENC-canonical-encoding.md",
}

LIVING_GLOBS = [
    "specs/*.md",
    "schema/*.md",
    "traces/*.md",
    "architecture/*.md",
    "performance/*.md",
    "html/**/*.html",
]

PREFIX_CLASS = "".join(SPEC_FILES.keys())
DEF_RE = re.compile(rf"\*\*([{PREFIX_CLASS}])-(\d+[a-z]?)\.", re.MULTILINE)
REF_RE = re.compile(rf"\b([{PREFIX_CLASS}])-(\d+[a-z]?)\b")

errors: list[str] = []


def fail(message: str) -> None:
    errors.append(message)


def id_key(prefix: str, suffix: str) -> tuple[int, str]:
    match = re.match(r"(\d+)([a-z]?)", suffix)
    assert match
    return int(match.group(1)), match.group(2)


def check_requirements() -> set[str]:
    defined: set[str] = set()
    for prefix, path in SPEC_FILES.items():
        text = path.read_text(encoding="utf-8")
        found = []
        for match in DEF_RE.finditer(text):
            p, suffix = match.group(1), match.group(2)
            if p != prefix:
                fail(f"{path}: definition {p}-{suffix} has the wrong prefix for this file")
            rid = f"{p}-{suffix}"
            if rid in defined:
                fail(f"{path}: duplicate requirement definition {rid}")
            defined.add(rid)
            found.append((p, suffix, text.count("\n", 0, match.start()) + 1))
        last: tuple[int, str] | None = None
        for p, suffix, line in found:
            key = id_key(p, suffix)
            if last is not None and key < last:
                fail(f"{path}:{line}: requirement {p}-{suffix} is out of order")
            last = key
    if not defined:
        fail("no requirement definitions found")
    return defined


def check_references(defined: set[str]) -> None:
    seen_paths: set[Path] = set()
    for pattern in LIVING_GLOBS:
        for path in sorted(ROOT.glob(pattern)):
            if path in seen_paths or "vendor" in path.parts:
                continue
            seen_paths.add(path)
            text = path.read_text(encoding="utf-8")
            for match in REF_RE.finditer(text):
                rid = match.group(0)
                if rid not in defined:
                    line = text.count("\n", 0, match.start()) + 1
                    fail(f"{path.relative_to(ROOT)}:{line}: unknown requirement {rid}")


def collect_refs(node: object) -> list[str]:
    refs: list[str] = []
    if isinstance(node, dict):
        for key, value in node.items():
            if key == "$ref" and isinstance(value, str):
                refs.append(value)
            else:
                refs.extend(collect_refs(value))
    elif isinstance(node, list):
        for value in node:
            refs.extend(collect_refs(value))
    return refs


def check_schema() -> dict:
    path = ROOT / "schema" / "blockies-0.schema.json"
    try:
        schema = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        fail(f"{path.relative_to(ROOT)}: invalid JSON: {exc}")
        return {}
    defs = schema.get("$defs", {})
    if not isinstance(defs, dict):
        fail(f"{path.relative_to(ROOT)}: $defs must be an object")
        return schema

    refs = collect_refs(schema)
    used_defs: set[str] = set()
    for ref in refs:
        if ref.startswith("#/$defs/"):
            name = ref[len("#/$defs/"):]
            used_defs.add(name)
            if name not in defs:
                fail(f"{path.relative_to(ROOT)}: unresolved $ref {ref}")

    # Root ref is in $defs too; report orphaned definitions as drift.
    for name in sorted(defs):
        if name not in used_defs and name != "World":
            fail(f"{path.relative_to(ROOT)}: $def {name} is not referenced")

    # Key retired/derived fields must not return to the schema.
    placement = defs.get("Placement", {}).get("properties", {})
    if "scope" in placement:
        fail("schema: Placement.scope is derived from membership and must not be stored (D-051)")
    alias = defs.get("Alias", {})
    if "ref" in alias.get("properties", {}):
        fail("schema: Alias still has singular ref; use refs (D-048)")
    if "refs" not in alias.get("required", []):
        fail("schema: Alias.refs must be required")
    return schema


def apply_operation(document: object, operation: dict) -> object:
    path = operation.get("path", [])
    if not isinstance(path, list) or not path:
        fail(f"fixture operation has invalid path: {operation}")
        return document
    parent = document
    for part in path[:-1]:
        try:
            parent = parent[part]  # type: ignore[index]
        except (KeyError, IndexError, TypeError):
            fail(f"fixture operation path missing: {path}")
            return document
    last = path[-1]
    kind = operation.get("op")
    try:
        if kind == "remove":
            del parent[last]  # type: ignore[union-attr]
        elif kind == "set":
            parent[last] = operation["value"]  # type: ignore[index]
        elif kind == "append":
            parent[last].append(operation["value"])  # type: ignore[union-attr]
        else:
            fail(f"fixture operation has unknown op {kind!r}")
    except (KeyError, IndexError, TypeError, AttributeError):
        fail(f"fixture operation failed at {path}: {operation}")
    return document


def check_examples(schema: dict) -> None:
    examples = sorted((ROOT / "schema" / "examples").glob("*.json"))
    if not examples:
        fail("schema/examples has no fixture documents")
        return
    manifest_path = ROOT / "schema" / "fixtures" / "schema-mutations.json"
    manifest = None
    if manifest_path.exists():
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            fail(f"{manifest_path.relative_to(ROOT)}: invalid JSON: {exc}")
    try:
        import jsonschema  # type: ignore
    except ImportError:
        print("note: jsonschema not installed; skipping example and mutation validation")
        return
    validator_cls = jsonschema.validators.validator_for(schema)
    validator_cls.check_schema(schema)
    validator = validator_cls(schema)
    for path in examples:
        try:
            document = json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            fail(f"{path.relative_to(ROOT)}: invalid JSON: {exc}")
            continue
        for err in sorted(validator.iter_errors(document), key=lambda e: list(e.absolute_path)):
            location = "/".join(str(part) for part in err.absolute_path) or "<root>"
            fail(f"{path.relative_to(ROOT)}: schema violation at {location}: {err.message}")

    if manifest:
        base_path = ROOT / "schema" / manifest.get("base", "")
        if not base_path.exists():
            fail(f"{manifest_path.relative_to(ROOT)}: base fixture missing: {manifest.get('base')}")
            return
        base = json.loads(base_path.read_text(encoding="utf-8"))
        for vector in manifest.get("vectors", []):
            document = json.loads(json.dumps(base))
            for operation in vector.get("operations", []):
                document = apply_operation(document, operation)
            if not list(validator.iter_errors(document)):
                fail(f"schema fixture {vector.get('id')}: mutation was accepted by the schema")


def load_fixture_document(relative: str, operations: list[dict]) -> dict:
    path = ROOT / "schema" / relative
    document = json.loads(path.read_text(encoding="utf-8"))
    for operation in operations:
        document = apply_operation(document, operation)
    return document


def check_validator_vectors() -> int:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import validator  # type: ignore

    examples = sorted((ROOT / "schema" / "examples").glob("*.json"))
    for path in examples:
        doc = json.loads(path.read_text(encoding="utf-8"))
        diags = validator.validate_world(doc)
        if diags:
            fail(f"{path.relative_to(ROOT)}: validator rejected positive example: {diags[0]}")

    manifest_path = ROOT / "schema" / "fixtures" / "validator-mutations.json"
    if not manifest_path.exists():
        fail("schema/fixtures/validator-mutations.json is missing")
        return 0
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    count = 0
    for vector in manifest.get("document_vectors", []):
        count += 1
        doc = load_fixture_document(vector["base"], vector.get("operations", []))
        diags = validator.validate_world(doc)
        if not diags:
            fail(f"validator fixture {vector.get('id')}: invalid mutation was accepted")
    for vector in manifest.get("command_vectors", []):
        count += 1
        doc = load_fixture_document(vector["base"], vector.get("operations", []))
        base_diags = validator.validate_world(doc)
        if base_diags:
            fail(f"validator fixture {vector.get('id')}: premise document is invalid: {base_diags[0]}")
            continue
        diags = validator.authorize_command(doc, vector["command"], set(vector.get("roles", [])))
        if not diags:
            fail(f"validator fixture {vector.get('id')}: command mutation was authorised")
    return count


def check_guide_drift() -> None:
    guide = ROOT / "html" / "concepts"
    stale_concept_patterns = {
        r"four kinds of thing": "C-1 has three runtime kinds and three definition kinds",
        r"four entity kinds": "C-1 has three runtime entity kinds",
        r"two definitions": "there are three definition kinds",
        r"four roles": "Manager is a designation, not a membership role",
        r"gauge-frame-2d|gauge-segment-2d|rounded-rect-2d|cell-1x1": "D-052 geometry descriptor",
        r"Backstage|Aggregated": "not part of the 0.x placement schema",
        r'"ref"\s*:\s*\{': "D-048 alias bindings use refs[]",
    }
    for path in sorted(guide.glob("*.html")):
        text = path.read_text(encoding="utf-8")
        for pattern, reason in stale_concept_patterns.items():
            if re.search(pattern, text):
                fail(f"{path.relative_to(ROOT)}: stale guide pattern /{pattern}/ ({reason})")

    decisions_dir = ROOT / "decisions"
    decisions_html = ROOT / "html" / "decisions.html"
    if decisions_html.exists():
        html_text = decisions_html.read_text(encoding="utf-8")
        ids: set[str] = set()
        for path in sorted(decisions_dir.glob("*.md")):
            ids.update(re.findall(r"\bD-(\d{3})\b", path.read_text(encoding="utf-8")))
        for num in sorted(ids):
            if f'id="d-{num}"' not in html_text:
                fail(f"html/decisions.html: missing decision entry D-{num}")


def main() -> int:
    defined = check_requirements()
    check_references(defined)
    check_guide_drift()
    schema = check_schema()
    if schema:
        check_examples(schema)
    validator_count = check_validator_vectors()
    if errors:
        print(f"spec check failed ({len(errors)} error{'s' if len(errors) != 1 else ''}):")
        for err in errors:
            print(f"  - {err}")
        return 1
    print(
        f"spec check passed: {len(defined)} requirements, "
        f"{len(list((ROOT / 'schema' / 'examples').glob('*.json')))} example(s), "
        f"{validator_count} validator vector(s)"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
