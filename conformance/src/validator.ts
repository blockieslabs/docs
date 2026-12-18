/**
 * Reference validator for the Blockies protocol (0.x drafts).
 *
 * Port of the Python oracle (`docs/scripts/validator.py`) to TypeScript. It validates
 * cross-references, invariants and authority after the JSON Schema pass. It is a reference,
 * not the production A1 engine; diagnostics cite the relevant specification requirements.
 */

import {
  asList,
  asObj,
  clone as _clone,
  deepEqual,
  defKey,
  entityKey,
  idVersionKey,
  isBlockieRef,
  isCompositeRef,
  isIntegerValue,
  isNumberValue,
  isObj,
  kindKey,
  stableJson,
  type Json,
} from "./json-utils.js";

export const ACTIVE_RUN_STATUSES = new Set(["queued", "running", "waiting", "suspended", "cancelling"]);
export const TERMINAL_RUN_STATUSES = new Set(["succeeded", "failed", "cancelled"]);
export const WAIT_HUMAN = new Set(["human_permission", "human_question", "human_auth"]);
export const PRIMITIVES = new Set([
  "null",
  "boolean",
  "integer",
  "number",
  "decimal",
  "string",
  "bytes",
  "date",
  "time",
  "datetime",
  "duration",
]);
export const FOLD_OPS = new Set(["sum", "count", "min", "max", "collect"]);
export const ORDERED_PRIMITIVES = new Set([
  "integer",
  "number",
  "decimal",
  "string",
  "date",
  "time",
  "datetime",
  "duration",
]);
export const NUMERIC_PRIMITIVES = new Set(["integer", "number", "decimal"]);

export interface Diagnostic {
  readonly code: string;
  readonly message: string;
  readonly path: string;
}

export function formatDiagnostic(diagnostic: Diagnostic): string {
  const where = diagnostic.path ? ` at ${diagnostic.path}` : "";
  return `${diagnostic.code}${where}: ${diagnostic.message}`;
}

// ---------- BTS assignability and value validation ----------

export function typesAssignable(src: Json, tgt: Json): boolean {
  if (deepEqual(src, tgt)) return true;
  if (!isObj(src) || !isObj(tgt)) return false;
  const sk = src.kind;
  const tk = tgt.kind;
  if (tk === "unknown") return true;
  if (sk === "unknown") return false;
  if (sk === "primitive" && tk === "primitive") {
    const s = src.name;
    const t = tgt.name;
    if (s === t) return true;
    if (s === "integer" && (t === "number" || t === "decimal")) return true;
    return false;
  }
  if (sk === "literal") return typesAssignable(valueType(src.value), tgt);
  if (sk === "enum") {
    if (tk === "string") return true;
    if (tk === "union") return asList(tgt.variants).every((v) => typesAssignable(src, v));
    return false;
  }
  if (tk === "union") return asList(tgt.variants).some((v) => typesAssignable(src, v));
  if (sk === "union") return asList(src.variants).every((v) => typesAssignable(v, tgt));
  if (sk === "array" && tk === "array") return typesAssignable(src.items, tgt.items);
  if (sk === "map" && tk === "map") return typesAssignable(src.values, tgt.values);
  if (sk === "tuple" && tk === "tuple") {
    const sItems = asList(src.items);
    const tItems = asList(tgt.items);
    return sItems.length === tItems.length && sItems.every((item, i) => typesAssignable(item, tItems[i]));
  }
  if (sk === "record" && tk === "record") {
    const sProps = asObj(src.properties);
    const tProps = asObj(tgt.properties);
    if (!tgt.additional_properties) {
      if (Object.keys(sProps).some((key) => !(key in tProps))) return false;
    }
    for (const [key, tType] of Object.entries(tProps)) {
      if (key in sProps && !typesAssignable(sProps[key], tType)) return false;
    }
    return true;
  }
  return false;
}

export function valueType(value: Json): Json {
  if (value === null) return { kind: "primitive", name: "null" };
  if (typeof value === "boolean") return { kind: "primitive", name: "boolean" };
  if (typeof value === "bigint") return { kind: "primitive", name: "integer" };
  if (typeof value === "number") {
    return { kind: "primitive", name: Number.isInteger(value) ? "integer" : "number" };
  }
  if (typeof value === "string") return { kind: "primitive", name: "string" };
  if (Array.isArray(value)) return { kind: "array", items: { kind: "unknown" } };
  if (isObj(value)) {
    const properties: Record<string, Json> = {};
    for (const [key, item] of Object.entries(value)) properties[key] = valueType(item);
    return { kind: "record", properties, additional_properties: true };
  }
  return { kind: "unknown" };
}

const DECIMAL_RE = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/;

export function validDecimal(value: unknown): boolean {
  return typeof value === "string" && DECIMAL_RE.test(value);
}

export function validateValue(t: Json, value: Json, diags: Diagnostic[], path: string): void {
  if (!isObj(t)) return;
  const kind = t.kind;
  if (kind === "unknown") return;
  if (kind === "primitive") {
    const name = t.name;
    let ok = false;
    if (name === "null") ok = value === null;
    else if (name === "boolean") ok = typeof value === "boolean";
    else if (name === "integer") ok = isIntegerValue(value);
    else if (name === "number") ok = isNumberValue(value);
    else if (name === "decimal") ok = validDecimal(value);
    else if (name === "string" || name === "bytes" || name === "date" || name === "time" || name === "datetime") {
      ok = typeof value === "string";
    } else if (name === "duration") ok = isIntegerValue(value);
    if (!ok) diags.push({ code: "E_TYPE", message: `value does not validate against ${name}`, path });
    return;
  }
  if (kind === "literal") {
    if (!deepEqual(value, t.value)) {
      diags.push({ code: "E_TYPE", message: "value does not match literal", path });
    }
    return;
  }
  if (kind === "enum") {
    if (!asList(t.values).includes(value)) {
      diags.push({ code: "E_TYPE", message: "value not in enum", path });
    }
    return;
  }
  if (kind === "array") {
    if (!Array.isArray(value)) {
      diags.push({ code: "E_TYPE", message: "expected array", path });
      return;
    }
    value.forEach((item, i) => validateValue(t.items, item, diags, `${path}/${i}`));
    return;
  }
  if (kind === "tuple") {
    const items = asList(t.items);
    if (!Array.isArray(value) || value.length !== items.length) {
      diags.push({ code: "E_TYPE", message: "tuple length/shape mismatch", path });
      return;
    }
    value.forEach((item, i) => validateValue(items[i], item, diags, `${path}/${i}`));
    return;
  }
  if (kind === "record") {
    if (!isObj(value)) {
      diags.push({ code: "E_TYPE", message: "expected record", path });
      return;
    }
    const props = asObj(t.properties);
    if (!t.additional_properties) {
      for (const key of Object.keys(value)) {
        if (!(key in props)) {
          diags.push({ code: "E_TYPE", message: `undeclared record property ${key}`, path: `${path}/${key}` });
        }
      }
    }
    for (const [key, propType] of Object.entries(props)) {
      if (key in value) validateValue(propType, value[key], diags, `${path}/${key}`);
    }
    return;
  }
  if (kind === "map") {
    if (!isObj(value)) {
      diags.push({ code: "E_TYPE", message: "expected map", path });
      return;
    }
    for (const [key, item] of Object.entries(value)) {
      validateValue(t.values, item, diags, `${path}/${key}`);
    }
    return;
  }
  if (kind === "union") {
    const variants = asList(t.variants);
    for (let i = 0; i < variants.length; i++) {
      const probe: Diagnostic[] = [];
      validateValue(variants[i], value, probe, path);
      if (
        probe.length === 0 &&
        isObj(value) &&
        Object.keys(value).length === 2 &&
        "variant" in value &&
        "value" in value &&
        value.variant === i
      ) {
        return;
      }
    }
    for (const variant of variants) {
      const probe: Diagnostic[] = [];
      validateValue(variant, value, probe, path);
      if (probe.length === 0) return;
    }
    diags.push({ code: "E_TYPE", message: "value matches no union variant", path });
  }
}

// ---------- Validator ----------

export class Validator {
  readonly doc: Json;
  readonly diags: Diagnostic[] = [];
  readonly published: Json;
  readonly embedded: Json;
  readonly defs = new Map<string, Json>();
  readonly defsByIdVer = new Map<string, Json[]>();
  readonly parentOf = new Map<string, string>();
  readonly composites: Json;
  readonly blockies: Json;
  readonly runs: Json;
  readonly bpPortsCache = new Map<string, Record<string, Json>>();
  readonly templateWorld: Json;

  constructor(document: Json, published: Json | null = null) {
    this.doc = document;
    this.published = published ?? {};
    this.embedded = asObj(asObj(asObj(document).definitions).embedded);
    this.composites = asObj(asObj(document).composites);
    this.blockies = asObj(asObj(document).blockies);
    this.runs = asObj(asObj(document).runs);
    this.templateWorld = document;
  }

  err(code: string, message: string, path = ""): void {
    this.diags.push({ code, message, path });
  }

  // ---------- definitions ----------

  private indexKind(kind: string, listKey: string, items: Json[]): void {
    const seenIdver = new Set<string>();
    items.forEach((item, i) => {
      const key = kindKey(kind, item);
      if (this.defs.has(key)) {
        this.err(
          "E_REF",
          `duplicate ${kind} definition ${item?.id}@${item?.version}`,
          `/definitions/embedded/${listKey}/${i}`,
        );
      }
      const idver = `${item?.id}\u0000${item?.version}`;
      if (seenIdver.has(idver)) {
        this.err(
          "E_REF",
          `duplicate ${kind} id/version ${idver}`,
          `/definitions/embedded/${listKey}/${i}`,
        );
      }
      seenIdver.add(idver);
      this.defs.set(key, item);
      const ivKey = idVersionKey(kind, item?.id, item?.version);
      const list = this.defsByIdVer.get(ivKey) ?? [];
      list.push(item);
      this.defsByIdVer.set(ivKey, list);
    });
    const pubList = Array.isArray(this.published?.[kind]) ? this.published[kind] : [];
    for (let j = 0; j < pubList.length; j++) {
      const item = Array.isArray(this.published?.[kind]) ? this.published[kind][j] : undefined;
      if (item === null || item === undefined) continue;
      const key = kindKey(kind, item);
      this.defs.set(key, item);
      const ivKey = idVersionKey(kind, item?.id, item?.version);
      const list = this.defsByIdVer.get(ivKey) ?? [];
      list.push(item);
      this.defsByIdVer.set(ivKey, list);
    }
  }

  indexDefinitions(): void {
    const emb = this.embedded;
    for (const [kind, listKey] of [
      ["blueprint", "blueprints"],
      ["process", "processes"],
      ["composite", "composites"],
    ] as const) {
      this.indexKind(kind, listKey, asList(emb[listKey]));
    }
    const pub = asObj(asObj(this.doc?.definitions).published);
    for (const [kind, listKey] of [
      ["blueprint", "blueprints"],
      ["process", "processes"],
      ["composite", "composites"],
    ] as const) {
      const registryRaw = this.published?.[kind];
      const registry = Array.isArray(registryRaw) ? registryRaw : [];
      const regByKey = new Map<string, Json>();
      for (const d of registry) {
        if (isObj(d)) regByKey.set(defKey(d), d);
      }
      asList(pub[listKey]).forEach((ref, i) => {
        if (!isObj(ref)) {
          this.err(
            "E_SCHEMA",
            "published definition entry must be a DefRef",
            `/definitions/published/${listKey}/${i}`,
          );
          return;
        }
        if (!regByKey.has(defKey(ref))) {
          this.err(
            "E_UNRESOLVED",
            `published ${kind} reference does not resolve to registry entry`,
            `/definitions/published/${listKey}/${i}`,
          );
        }
      });
    }
  }

  resolve(ref: Json, kind: string, path: string, required = true): Json | null {
    if (!isObj(ref) || !("id" in ref && "version" in ref && "digest" in ref)) {
      if (required) this.err("E_SCHEMA", `invalid ${kind} DefRef`, path);
      return null;
    }
    const key = kindKey(kind, ref);
    const found = this.defs.get(key);
    if (found) return found;
    const candidates = this.defsByIdVer.get(idVersionKey(kind, ref.id, ref.version)) ?? [];
    if (candidates.length > 0) {
      this.err("E_REF", `${kind} digest mismatch for ${ref.id}@${ref.version}`, path);
      return null;
    }
    if (required) this.err("E_UNRESOLVED", `unresolved ${kind} reference ${ref.id}@${ref.version}`, path);
    return null;
  }

  resolveBlueprint(ref: Json, path: string): Json | null {
    return this.resolve(ref, "blueprint", path);
  }

  portsOfBlueprint(bp: Json | null): Record<string, Json> {
    if (!bp) return {};
    const key = defKey(bp);
    let ports = this.bpPortsCache.get(key);
    if (!ports) {
      ports = {};
      for (const port of asList(bp.ports)) {
        if (isObj(port)) ports[port.id] = port;
      }
      this.bpPortsCache.set(key, ports);
    }
    return ports;
  }

  blockieBp(blockieId: string): Json | null {
    const b = this.blockies[blockieId];
    if (!isObj(b)) return null;
    return this.resolve(b.blueprint, "blueprint", `/blockies/${blockieId}/blueprint`, false);
  }

  // ---------- blockies ----------

  checkBlockies(): void {
    for (const [bid, b] of Object.entries(this.blockies)) {
      if (!isObj(b)) continue;
      if (b.id !== bid) this.err("E_REF", "Blockie map key and id disagree", `/blockies/${bid}/id`);
      const bp = this.resolve(b.blueprint, "blueprint", `/blockies/${bid}/blueprint`);
      if (bp) {
        validateValue(asObj(asObj(bp.state).type), b.state, this.diags, `/blockies/${bid}/state`);
        validateValue(asObj(asObj(bp.config).type), b.config, this.diags, `/blockies/${bid}/config`);
      }
    }
  }

  // ---------- composite definitions ----------

  private checkAliasRefsLocal(
    aliases: Json[],
    folds: Json[],
    nodes: Record<string, Json> | null,
    comp: Json | null,
    path: string,
  ): void {
    const seenAlias = new Set<string>();
    const seenFold = new Set<string>();
    for (const fold of folds) {
      if (!isObj(fold)) continue;
      const fid = fold.id;
      if (seenFold.has(fid)) this.err("E_REF", `duplicate fold id ${fid}`, `${path}/folds/${fid}`);
      seenFold.add(fid);
    }
    const foldIds = new Set(folds.filter(isObj).map((fold) => fold.id));

    aliases.forEach((alias, ai) => {
      if (!isObj(alias)) return;
      const aid = alias.id;
      const apath = `${path}/aliases/${ai}`;
      if (seenAlias.has(aid)) this.err("E_REF", `duplicate alias id ${aid}`, apath);
      seenAlias.add(aid);
      const refs = alias.refs ?? [];
      if (alias.direction === "out" && alias.kind === "value" && asList(refs).length !== 1) {
        this.err("E_INVARIANT", "value output alias must have exactly one binding", apath);
      }
      if (asList(refs).length === 0) {
        this.err("E_INVARIANT", "alias must have at least one binding", apath);
      }
      asList(refs).forEach((ref, ri) => {
        const rpath = `${apath}/refs/${ri}`;
        if (!isObj(ref)) return;
        if ("fold" in ref) {
          if (alias.kind !== "value" || alias.direction !== "out") {
            this.err("E_INVARIANT", "fold binding is only legal on a value/out alias", rpath);
          }
          if (!foldIds.has(ref.fold)) {
            this.err("E_REF", `alias references missing fold ${ref.fold}`, rpath);
          }
          return;
        }
        if (nodes !== null) {
          const nodeId = ref.node;
          const node = nodes[nodeId];
          if (node === undefined) {
            this.err("E_REF", `alias references missing node ${nodeId}`, rpath);
            return;
          }
          this.checkAliasTargetLocal(alias, node, ref, rpath);
        } else if (comp !== null) {
          this.checkAliasTargetEntity(alias, comp, ref, rpath);
        }
      });
    });
  }

  private checkAliasTargetLocal(alias: Json, node: Json, ref: Json, path: string): void {
    if ("blueprint" in node) {
      const bp = this.resolve(node.blueprint, "blueprint", `${path}/node/blueprint`);
      if (!bp) return;
      const port = this.portsOfBlueprint(bp)[ref.port];
      if (ref.alias !== undefined && ref.alias !== null || ref.port === undefined || ref.port === null || !port) {
        this.err("E_REF", "template alias names undeclared node port", path);
        return;
      }
      if (node.role === "part") this.err("E_INVARIANT", "alias binds a Part node", path);
      if (port.direction !== alias.direction || port.kind !== alias.kind) {
        this.err("E_TYPE", "alias direction/kind does not match node port", path);
      }
    } else {
      const nested = this.resolve(node.composite, "composite", `${path}/node/composite`);
      if (!nested) return;
      if (node.role !== "member") {
        this.err("E_INVARIANT", "nested Composite template node must be role member", path);
      }
      const target = asList(nested.aliases).find((a) => isObj(a) && a.id === ref.alias);
      if ((ref.port !== undefined && ref.port !== null) || !target) {
        this.err("E_REF", "template alias names missing nested Composite alias", path);
        return;
      }
      if (target.direction !== alias.direction || target.kind !== alias.kind) {
        this.err("E_TYPE", "alias direction/kind does not match nested alias", path);
      }
    }
  }

  private checkAliasTargetEntity(alias: Json, comp: Json, ref: Json, path: string): void {
    if ("fold" in ref) return;
    if ("blockie" in ref) {
      const bid = ref.blockie;
      const portId = ref.port;
      if (!(bid in this.blockies)) {
        this.err("E_REF", `alias references missing Blockie ${bid}`, path);
        return;
      }
      const edge = asList(comp.members).find((m) => isObj(m) && deepEqual(m.entity, { blockie: bid }));
      if (!edge) {
        this.err("E_INVARIANT", `alias binding for ${bid} is not a direct child`, path);
        return;
      }
      if (edge.role === "part") this.err("E_INVARIANT", "alias binds a Part", path);
      const bp = this.blockieBp(bid);
      if (!bp) return;
      const port = this.portsOfBlueprint(bp)[portId];
      if (!port) {
        this.err("E_REF", `alias names undeclared port ${portId} on ${bid}`, path);
        return;
      }
      if (port.direction !== alias.direction || port.kind !== alias.kind) {
        this.err("E_TYPE", "alias kind/direction does not match target port", path);
      }
      if (alias.direction === "out" && !typesAssignable(port.type, alias.type)) {
        this.err("E_TYPE", "alias type widens child output contract", path);
      }
      if (alias.direction === "in" && !typesAssignable(alias.type, port.type)) {
        this.err("E_TYPE", "alias input type not assignable to target port", path);
      }
    } else if ("composite" in ref) {
      const cid = ref.composite;
      const aliasId = ref.alias;
      if (!(cid in this.composites)) {
        this.err("E_REF", `alias references missing Composite ${cid}`, path);
        return;
      }
      const edge = asList(comp.members).find((m) => isObj(m) && deepEqual(m.entity, { composite: cid }));
      if (!edge) {
        this.err("E_INVARIANT", `alias binding for ${cid} is not a direct child`, path);
        return;
      }
      if (edge.role !== "member") {
        this.err("E_INVARIANT", "nested Composite binding must target a role member", path);
      }
      const target = asList(this.composites[cid].aliases).find((a) => isObj(a) && a.id === aliasId);
      if (!target) {
        this.err("E_REF", `alias references missing nested alias ${aliasId}`, path);
        return;
      }
      if (target.direction !== alias.direction || target.kind !== alias.kind) {
        this.err("E_TYPE", "alias kind/direction does not match nested alias", path);
      }
    } else {
      this.err("E_SCHEMA", "unknown alias binding form", path);
    }
  }

  private checkFoldsCommon(
    folds: Json[],
    path: string,
    _selectType: string,
    selectedPorts: Array<[Json | null, string]> | null = null,
  ): void {
    folds.forEach((fold, fi) => {
      if (!isObj(fold)) return;
      const fpath = `${path}/folds/${fi}`;
      const op = fold.op;
      if (!FOLD_OPS.has(op)) this.err("E_SCHEMA", `unknown fold operation ${op}`, fpath);
      const result = fold.resultType;
      const selected = asObj(fold.select);
      if (selected.kind === "all") {
        if (selectedPorts !== null && selectedPorts.length === 0 && !("emptyValue" in fold)) {
          this.err("E_INVARIANT", "empty fold selection requires emptyValue", fpath);
        }
      }
      if ("emptyValue" in fold) {
        validateValue(result, fold.emptyValue, this.diags, `${fpath}/emptyValue`);
      }
      if (selectedPorts && selectedPorts.length > 0) {
        const portTypes: Json[] = [];
        for (const [port, ppath] of selectedPorts) {
          if (!port) continue;
          if (port.kind !== "value" || port.direction !== "out") {
            this.err("E_TYPE", "fold must select a value output", ppath);
            continue;
          }
          portTypes.push(port.type);
        }
        if (portTypes.length > 0) {
          const ptype = portTypes[0];
          if (op === "count") {
            const expected = { kind: "primitive", name: "integer" };
            if (!deepEqual(result, expected)) {
              this.err("E_TYPE", "count fold resultType must be integer", fpath);
            }
          } else if (op === "collect") {
            const expected = { kind: "array", items: ptype };
            if (!typesAssignable(expected, result) || !typesAssignable(result, expected)) {
              this.err("E_TYPE", "collect fold resultType must be array<operand>", fpath);
            }
          } else if (op === "sum" || op === "min" || op === "max") {
            if (!portTypes.every((t) => typesAssignable(t, ptype) && typesAssignable(ptype, t))) {
              this.err("E_TYPE", "fold operands must share one type", fpath);
            }
            if (!(typesAssignable(ptype, result) && typesAssignable(result, ptype))) {
              this.err("E_TYPE", `${op} fold resultType must match operand type`, fpath);
            }
            const pname = isObj(ptype) && ptype.kind === "primitive" ? ptype.name : null;
            if (op === "sum" && !NUMERIC_PRIMITIVES.has(pname)) {
              this.err("E_TYPE", "sum fold requires numeric operands", fpath);
            }
            if ((op === "min" || op === "max") && !ORDERED_PRIMITIVES.has(pname)) {
              this.err("E_TYPE", `${op} fold requires ordered operands`, fpath);
            }
          }
        }
      }
    });
  }

  checkCompositeDefinitions(): void {
    asList(this.embedded.composites).forEach((d, i) => {
      const path = `/definitions/embedded/composites/${i}`;
      if (!isObj(d)) return;
      const nodes: Record<string, Json> = {};
      let brainCount = 0;
      let nonBrain = 0;
      for (const n of asList(d.nodes)) {
        if (!isObj(n)) continue;
        const nid = n.id;
        if (nid in nodes) this.err("E_REF", `duplicate template node id ${nid}`, `${path}/nodes/${nid}`);
        nodes[nid] = n;
        const role = n.role;
        if (role === "brain") brainCount++;
        else nonBrain++;
        if ((role === "brain" || role === "part") && (!("blueprint" in n) || "composite" in n)) {
          this.err("E_INVARIANT", `${role} template node must be a Blueprint node`, `${path}/nodes/${nid}`);
        }
        if ("blueprint" in n) {
          const bp = this.resolve(n.blueprint, "blueprint", `${path}/nodes/${nid}/blueprint`);
          if (bp && "config" in n) {
            validateValue(asObj(asObj(bp.config).type), n.config, this.diags, `${path}/nodes/${nid}/config`);
          }
        } else if ("composite" in n) {
          if (role !== "member") {
            this.err("E_INVARIANT", "nested Composite template node must be role member", `${path}/nodes/${nid}`);
          }
          this.resolve(n.composite, "composite", `${path}/nodes/${nid}/composite`);
        } else {
          this.err("E_INVARIANT", "template node needs blueprint or composite", `${path}/nodes/${nid}`);
        }
      }
      if (brainCount !== 1) this.err("E_INVARIANT", "Composite definition must have exactly one brain node", path);
      if (nonBrain < 1) this.err("E_INVARIANT", "Composite definition needs at least one non-brain node", path);
      const aliases = asList(d.aliases);
      const folds = asList(d.folds);
      this.checkAliasRefsLocal(aliases, folds, nodes, null, path);
      folds.forEach((fold, fi) => {
        if (!isObj(fold)) return;
        const fpath = `${path}/folds/${fi}`;
        const sel = asObj(fold.select);
        let selectedNodes: Json[] = [];
        if (sel.kind === "all") {
          selectedNodes = Object.values(nodes).filter((n) => n.role === "member");
        } else if (sel.kind === "nodes") {
          for (const nid of asList(sel.nodes)) {
            const node = nodes[nid];
            if (node === undefined) this.err("E_REF", `fold selects unknown node ${nid}`, fpath);
            else if (node.role !== "member") {
              this.err("E_INVARIANT", "fold may select only role member nodes", fpath);
            } else selectedNodes.push(node);
          }
        }
        const selectedPorts: Array<[Json | null, string]> = [];
        for (const node of selectedNodes) {
          if ("blueprint" in node) {
            const bp = this.resolve(node.blueprint, "blueprint", `${fpath}/node/blueprint`, false);
            if (bp) selectedPorts.push([this.portsOfBlueprint(bp)[fold.port] ?? null, fpath]);
          } else {
            const nested = this.resolve(node.composite, "composite", `${fpath}/node/composite`, false);
            if (nested) {
              const target = asList(nested.aliases).find((a) => isObj(a) && a.id === fold.port);
              if (!target) this.err("E_REF", `fold selects missing nested alias ${fold.port}`, fpath);
              else {
                selectedPorts.push([
                  { direction: target.direction, kind: target.kind, type: target.type },
                  fpath,
                ]);
              }
            }
          }
        }
        this.checkFoldsCommon([fold], path, "nodes", selectedPorts);
      });
      const pres = d.presentation;
      if (isObj(pres) && "body" in pres && !(pres.body in nodes)) {
        this.err("E_REF", "template presentation body must name a local node", `${path}/presentation/body`);
      }
    });
  }

  // ---------- composites ----------

  checkComposites(): void {
    const allEntities = new Set<string>([
      ...Object.keys(this.blockies).map((k) => `blockie:${k}`),
      ...Object.keys(this.composites).map((k) => `composite:${k}`),
    ]);
    const parent = new Map<string, string>();
    for (const [cid, comp] of Object.entries(this.composites)) {
      if (!isObj(comp)) continue;
      if (comp.id !== cid) this.err("E_REF", "Composite map key and id disagree", `/composites/${cid}/id`);
      const cpath = `/composites/${cid}`;
      const edges = asList(comp.members);
      const brainEdges: Json[] = [];
      let nonbrain = 0;
      const seenEntities = new Set<string>();
      edges.forEach((edge, ei) => {
        const epath = `${cpath}/members/${ei}`;
        if (!isObj(edge)) return;
        const er = edge.entity;
        const ekey = entityKey(er);
        if (ekey === null || !allEntities.has(ekey)) {
          this.err("E_REF", `membership edge references missing entity ${stableJson(er)}`, epath);
          return;
        }
        if (seenEntities.has(ekey)) {
          this.err("E_INVARIANT", "duplicate membership edge for entity", epath);
        }
        seenEntities.add(ekey);
        if (parent.has(ekey)) {
          this.err("E_INVARIANT", `entity ${ekey} is a member of two Composites`, epath);
        }
        parent.set(ekey, `composite:${cid}`);
        const role = edge.role;
        if (role === "brain") {
          brainEdges.push(edge);
          if (!ekey.startsWith("blockie:")) this.err("E_INVARIANT", "Brain must be a Blockie", epath);
        } else {
          nonbrain++;
          if (role === "part") {
            if (!ekey.startsWith("blockie:")) this.err("E_INVARIANT", "Part must be a Blockie", epath);
            else if (this.blockieHasActiveRun(ekey.slice("blockie:".length))) {
              this.err("E_INVARIANT", "Part hosting an active Run", epath);
            }
          }
        }
      });
      if (brainEdges.length !== 1) this.err("E_INVARIANT", "Composite must have exactly one Brain", cpath);
      if (nonbrain < 1) this.err("E_INVARIANT", "Composite must have at least one non-Brain child", cpath);

      const origin = asObj(comp.origin);
      if (origin.kind === "template") {
        const definition = this.resolve(origin.definition, "composite", `${cpath}/origin/definition`);
        const memberMap = asObj(origin.memberMap);
        if (definition) {
          const nodes: Record<string, Json> = {};
          for (const n of asList(definition.nodes)) if (isObj(n)) nodes[n.id] = n;
          if (edges.length !== Object.keys(nodes).length) {
            this.err("E_INVARIANT", "template-origin membership changed without fork", cpath);
          }
          edges.forEach((edge, ei) => {
            if (!isObj(edge)) return;
            const prov = edge.provenance;
            const tplId = isObj(prov) ? prov.template : undefined;
            const node = nodes[tplId];
            if (node === undefined) {
              this.err(
                "E_INVARIANT",
                "template provenance does not match pinned definition",
                `${cpath}/members/${ei}`,
              );
              return;
            }
            if (edge.role !== node.role) {
              this.err("E_INVARIANT", "template edge role does not match definition node", `${cpath}/members/${ei}`);
            }
            const mapped = memberMap[tplId];
            if (mapped === undefined || !deepEqual(mapped, edge.entity)) {
              this.err(
                "E_INVARIANT",
                "template memberMap is missing/mismatched for edge",
                `${cpath}/members/${ei}`,
              );
            }
          });
        }
      }

      const pres = comp.presentation;
      if (isObj(pres)) {
        if ("body" in pres) {
          const bodyKey = entityKey(pres.body);
          if (bodyKey === null || !seenEntities.has(bodyKey)) {
            this.err("E_INVARIANT", "presentation.body is not a direct child", `${cpath}/presentation/body`);
          }
        }
        const renderer = pres.renderer;
        if (isObj(renderer)) {
          for (const kind of ["blueprint", "process", "composite"]) {
            for (const candidate of this.defsByIdVer.get(idVersionKey(kind, renderer.id, renderer.version)) ?? []) {
              if (candidate.digest === renderer.digest) {
                this.err(
                  "E_REF",
                  `presentation.renderer resolves to a ${kind} definition, not a renderer package`,
                  `${cpath}/presentation/renderer`,
                );
              }
            }
          }
        }
      }

      const aliases = asList(comp.aliases);
      const folds = asList(comp.folds);
      this.checkAliasRefsLocal(aliases, folds, null, comp, cpath);

      folds.forEach((fold, fi) => {
        if (!isObj(fold)) return;
        const fpath = `${cpath}/folds/${fi}`;
        const sel = asObj(fold.select);
        let selectedEdges: Json[] = [];
        if (sel.kind === "all") {
          selectedEdges = edges.filter((e) => isObj(e) && e.role === "member");
        } else if (sel.kind === "members") {
          for (const ref of asList(sel.members)) {
            const ekey = entityKey(ref);
            const edge = edges.find((e) => isObj(e) && entityKey(e.entity) === ekey);
            if (!edge) this.err("E_INVARIANT", "fold selects a non-member entity", fpath);
            else if (edge.role !== "member") {
              this.err("E_INVARIANT", "fold may select only role member children", fpath);
            } else selectedEdges.push(edge);
          }
        }
        const selectedPorts: Array<[Json | null, string]> = [];
        const portId = fold.port;
        for (const edge of selectedEdges) {
          const ekey = entityKey(edge.entity);
          if (ekey === null) continue;
          if (ekey.startsWith("blockie:")) {
            const bp = this.blockieBp(ekey.slice("blockie:".length));
            if (bp) {
              const port = this.portsOfBlueprint(bp)[portId];
              if (!port) this.err("E_REF", `fold selects Member without declared port ${portId}`, fpath);
              else selectedPorts.push([port, fpath]);
            }
          } else {
            const nested = asObj(this.composites[ekey.slice("composite:".length)]);
            const target = asList(nested.aliases).find((a) => isObj(a) && a.id === portId);
            if (!target) {
              this.err("E_REF", `fold selects nested Composite without alias ${portId}`, fpath);
            } else {
              selectedPorts.push([
                { direction: target.direction, kind: target.kind, type: target.type },
                fpath,
              ]);
            }
          }
        }
        this.checkFoldsCommon([fold], cpath, "members", selectedPorts);
      });

      if ("manager" in comp) {
        const m = comp.manager;
        const runId = isObj(m) ? m.run : undefined;
        const run = this.runs[runId];
        if (!isObj(run)) {
          this.err("E_REF", `manager run ${runId} does not exist`, `${cpath}/manager`);
        } else {
          const host = run.host;
          const edge = edges.find((e) => isObj(e) && deepEqual(e.entity, { blockie: host }));
          if (!edge || (edge.role !== "brain" && edge.role !== "member")) {
            this.err("E_INVARIANT", "manager host is not a direct Brain/Member", `${cpath}/manager`);
          }
          if (!ACTIVE_RUN_STATUSES.has(run.status)) {
            this.err("E_INVARIANT", "manager run is not occupied", `${cpath}/manager`);
          }
          const grant = run.grant;
          if (!isObj(grant) || grant.composite !== cid) {
            this.err("E_INVARIANT", "designated manager lacks a matching grant", `${cpath}/manager`);
          }
        }
      } else {
        for (const [rid, run] of Object.entries(this.runs)) {
          const grant = isObj(run) ? run.grant : undefined;
          if (isObj(grant) && grant.composite === cid) {
            this.err("E_INVARIANT", "grant exists without a designation naming that Run", `/runs/${rid}/grant`);
          }
        }
      }
    }

    // containment cycle detection
    const visiting = new Set<string>();
    const done = new Set<string>();
    const dfs = (node: string): void => {
      if (done.has(node)) return;
      if (visiting.has(node)) {
        this.err("E_INVARIANT", "Composite containment cycle", "/composites");
        return;
      }
      visiting.add(node);
      if (node.startsWith("composite:")) {
        const comp = asObj(this.composites[node.slice("composite:".length)]);
        for (const e of asList(comp.members)) {
          const ek = isObj(e) ? entityKey(e.entity) : null;
          if (ek && ek.startsWith("composite:")) dfs(ek);
        }
      }
      visiting.delete(node);
      done.add(node);
    };
    for (const cid of Object.keys(this.composites)) dfs(`composite:${cid}`);
  }

  private blockieHasActiveRun(bid: string): boolean {
    return Object.values(this.runs).some(
      (r) => isObj(r) && r.host === bid && ACTIVE_RUN_STATUSES.has(r.status),
    );
  }

  private activeRunsFor(bid: string): Json[] {
    return Object.values(this.runs).filter(
      (r) => isObj(r) && r.host === bid && ACTIVE_RUN_STATUSES.has(r.status),
    );
  }

  // ---------- runs ----------

  checkRuns(): void {
    const activePerHost = new Map<string, number>();
    for (const [rid, run] of Object.entries(this.runs)) {
      if (!isObj(run)) continue;
      const rpath = `/runs/${rid}`;
      if (run.id !== rid) this.err("E_REF", "Run map key and id disagree", `${rpath}/id`);
      const host = run.host;
      if (!(host in this.blockies)) {
        this.err("E_REF", `run host ${host} does not exist`, `${rpath}/host`);
        continue;
      }
      const status = run.status;
      if (ACTIVE_RUN_STATUSES.has(status)) {
        activePerHost.set(host, (activePerHost.get(host) ?? 0) + 1);
      }
      if (status === "waiting" && !("wait" in run)) {
        this.err("E_INVARIANT", "waiting run requires wait", rpath);
      }
      if (status !== "waiting" && "wait" in run) {
        this.err("E_INVARIANT", "wait is legal only while waiting", rpath);
      }
      const parent = this.findParentComposite(`blockie:${host}`);
      if (parent) {
        const comp = asObj(this.composites[parent]);
        const edge = asList(comp.members).find((e) => isObj(e) && deepEqual(e.entity, { blockie: host }));
        if (edge && edge.role === "part" && ACTIVE_RUN_STATUSES.has(status)) {
          this.err("E_INVARIANT", "Part hosts an active Run", rpath);
        }
      }
      const definition = this.resolve(run.definition, "process", `${rpath}/definition`);
      if (definition) {
        const bp = this.blockieBp(host);
        if (bp) {
          const ports = this.portsOfBlueprint(bp);
          const hostCfg = asObj(definition.host);
          const claims = asList(hostCfg.claims);
          for (const p of claims) {
            const port = ports[p];
            if (!port) {
              this.err("E_REF", `claimed input ${p} not declared by host Blueprint`, `${rpath}/definition`);
            } else if (!(port.direction === "in" && port.kind === "event" && port.claimable === true)) {
              this.err("E_INVARIANT", `claimed input ${p} is not a claimable event input`, `${rpath}/definition`);
            }
          }
          for (const p of asList(hostCfg.publishes)) {
            const port = ports[p];
            if (!port) {
              this.err("E_REF", `published output ${p} not declared by host Blueprint`, `${rpath}/definition`);
            } else if (!(port.direction === "out" && port.kind === "value" && port.producer === "process")) {
              this.err("E_INVARIANT", `published output ${p} is not a producer:process value output`, `${rpath}/definition`);
            }
          }
          for (const p of asList(hostCfg.emits)) {
            const port = ports[p];
            if (!port) {
              this.err("E_REF", `emitted output ${p} not declared by host Blueprint`, `${rpath}/definition`);
            } else if (!(port.direction === "out" && port.kind === "event")) {
              this.err("E_INVARIANT", `emitted output ${p} is not an event output`, `${rpath}/definition`);
            }
          }
          for (const p of asList(hostCfg.reads)) {
            const port = ports[p];
            if (!port) {
              this.err("E_REF", `read input ${p} not declared by host Blueprint`, `${rpath}/definition`);
            } else if (!(port.direction === "in" && port.kind === "value")) {
              this.err("E_INVARIANT", `read port ${p} is not a value input`, `${rpath}/definition`);
            }
          }
          for (const [effectName, decl] of Object.entries(asObj(definition.effects))) {
            if (!isObj(decl)) continue;
            const cp = decl.completionPort;
            const port = ports[cp];
            if (
              !port ||
              !(port.direction === "in" && port.kind === "event" && port.claimable === true)
            ) {
              this.err(
                "E_INVARIANT",
                `effect ${effectName} completionPort ${cp} is not a claimable event input`,
                `${rpath}/definition`,
              );
            }
            if (!claims.includes(cp)) {
              this.err(
                "E_INVARIANT",
                `effect ${effectName} completionPort ${cp} is not in host.claims`,
                `${rpath}/definition`,
              );
            }
          }
        }
        validateValue(definition.stateType, run.state, this.diags, `${rpath}/state`);
      }
      const grant = run.grant;
      if (isObj(grant)) {
        const cid = grant.composite;
        const comp = this.composites[cid];
        if (!comp) {
          this.err("E_REF", `grant references missing Composite ${cid}`, `${rpath}/grant`);
        } else {
          const mgr = comp.manager;
          if (!isObj(mgr) || mgr.run !== rid) {
            this.err("E_INVARIANT", "grant exists without a designation naming that Run", `${rpath}/grant`);
          }
          if (grant.epoch !== comp.designationEpoch) {
            this.err("E_INVARIANT", "grant epoch differs from Composite designationEpoch", `${rpath}/grant/epoch`);
          }
          const members = new Map<string, Json>();
          for (const e of asList(comp.members)) {
            if (isObj(e)) {
              const ek = entityKey(e.entity);
              if (ek !== null) members.set(ek, e);
            }
          }
          const seenMs = new Set<string | null>();
          asList(grant.memberSet).forEach((ent, i) => {
            const ek = entityKey(ent);
            if (seenMs.has(ek)) {
              this.err("E_INVARIANT", "duplicate memberSet entry", `${rpath}/grant/memberSet/${i}`);
            }
            seenMs.add(ek);
            const edge = ek === null ? undefined : members.get(ek);
            if (!edge) {
              this.err("E_INVARIANT", "dispatch target outside memberSet/membership", `${rpath}/grant/memberSet/${i}`);
            } else if (edge.role === "part") {
              this.err("E_INVARIANT", "dispatch grant lists a Part", `${rpath}/grant/memberSet/${i}`);
            }
          });
        }
      }
    }
    for (const [host, count] of activePerHost) {
      if (count > 1) this.err("E_INVARIANT", `Blockie ${host} hosts more than one active Run`, `/blockies/${host}`);
    }
    for (const rid of Object.keys(this.runs)) {
      const seen = new Set<string>();
      let cur: string | undefined = rid;
      while (cur !== undefined && isObj(this.runs[cur]) && this.runs[cur].parent) {
        const nxt: string = this.runs[cur].parent;
        if (seen.has(nxt) || nxt === rid) {
          this.err("E_INVARIANT", "process parentage cycle", `/runs/${rid}`);
          break;
        }
        seen.add(nxt);
        cur = nxt;
      }
    }
    for (const [rid, run] of Object.entries(this.runs)) {
      if (isObj(run) && isObj(run.wait)) {
        const reason = run.wait.reason;
        const valid = new Set([
          "inbox",
          "human_permission",
          "human_question",
          "human_auth",
          "external_service",
          "timer",
          "dependency",
        ]);
        if (!valid.has(reason)) {
          this.err("E_INVARIANT", `unknown wait reason ${reason}`, `/runs/${rid}/wait`);
        }
      }
    }
  }

  private findParentComposite(ekey: string): string | null {
    for (const [cid, comp] of Object.entries(this.composites)) {
      if (!isObj(comp)) continue;
      for (const edge of asList(comp.members)) {
        if (isObj(edge) && entityKey(edge.entity) === ekey) return cid;
      }
    }
    return null;
  }

  private findParent(ekey: string): string | null {
    return this.findParentComposite(ekey);
  }

  // ---------- entities / connections ----------

  private endpointInfo(endpoint: Json): Json | null {
    if (!isObj(endpoint)) return null;
    if ("blockie" in endpoint) {
      const bid = endpoint.blockie;
      const portId = endpoint.port;
      if (!(bid in this.blockies)) return null;
      const bp = this.blockieBp(bid);
      if (!bp) return null;
      const port = this.portsOfBlueprint(bp)[portId];
      if (!port) return null;
      return {
        kind: "blockie",
        entity: `blockie:${bid}`,
        port,
        direction: port.direction,
        port_kind: port.kind,
        type: port.type,
      };
    }
    if ("composite" in endpoint) {
      const cid = endpoint.composite;
      const aliasId = endpoint.alias;
      const comp = this.composites[cid];
      if (!comp) return null;
      const alias = asList(comp.aliases).find((a) => isObj(a) && a.id === aliasId);
      if (!alias) return null;
      return {
        kind: "composite",
        entity: `composite:${cid}`,
        alias,
        direction: alias.direction,
        port_kind: alias.kind,
        type: alias.type,
      };
    }
    return null;
  }

  private resolveOutputNode(endpoint: Json, seen: Set<string> = new Set()): string | null {
    const marker = `endpoint:${stableJson(endpoint)}`;
    if (seen.has(marker)) return null;
    seen.add(marker);
    if (!isObj(endpoint)) return null;
    if ("blockie" in endpoint) {
      const bid = endpoint.blockie;
      const portId = endpoint.port;
      if (bid in this.blockies) return JSON.stringify(["blockie", bid, portId]);
    }
    if ("composite" in endpoint) {
      const cid = endpoint.composite;
      const aliasId = endpoint.alias;
      const comp = this.composites[cid];
      if (comp) {
        const alias = asList(comp.aliases).find((a) => isObj(a) && a.id === aliasId);
        if (alias && alias.direction === "out") {
          let node: string | null = null;
          for (const ref of asList(alias.refs)) {
            if (isObj(ref) && "fold" in ref) return JSON.stringify(["fold", cid, ref.fold]);
            if (isObj(ref) && "blockie" in ref) {
              node = this.resolveOutputNode({ blockie: ref.blockie, port: ref.port }, seen);
            } else if (isObj(ref) && "composite" in ref) {
              node = this.resolveOutputNode({ composite: ref.composite, alias: ref.alias }, seen);
            }
            if (node) return node;
          }
        }
      }
    }
    return null;
  }

  private resolveInputTargets(endpoint: Json): Array<[Json, Json]> {
    if (!isObj(endpoint)) return [];
    if ("blockie" in endpoint) return [[endpoint.blockie, endpoint.port]];
    if ("composite" in endpoint) {
      const cid = endpoint.composite;
      const aid = endpoint.alias;
      const comp = this.composites[cid];
      if (!comp) return [];
      const alias = asList(comp.aliases).find((a) => isObj(a) && a.id === aid);
      if (!alias) return [];
      const targets: Array<[Json, Json]> = [];
      for (const ref of asList(alias.refs)) {
        if (isObj(ref) && "blockie" in ref) {
          targets.push([ref.blockie, ref.port]);
        } else if (isObj(ref) && "composite" in ref) {
          targets.push(...this.resolveInputTargets({ composite: ref.composite, alias: ref.alias }));
        }
      }
      return targets;
    }
    return [];
  }

  checkConnections(): void {
    const seenIds = new Set<string>();
    const incomingValueCount = new Map<string, number>();
    const conns = asList(this.doc.connections);
    conns.forEach((conn, i) => {
      if (!isObj(conn)) return;
      const path = `/connections/${i}`;
      const cid = conn.id;
      if (seenIds.has(cid)) this.err("E_REF", `duplicate connection id ${cid}`, path);
      seenIds.add(cid);
      const src = conn.from;
      const dst = conn.to;
      const sinfo = this.endpointInfo(src);
      const dinfo = this.endpointInfo(dst);
      if (!sinfo) this.err("E_REF", "connection source endpoint does not resolve", `${path}/from`);
      if (!dinfo) this.err("E_REF", "connection target endpoint does not resolve", `${path}/to`);
      if (!sinfo || !dinfo) return;
      if (sinfo.direction !== "out") {
        this.err("E_INVARIANT", "connection source must be an output endpoint", `${path}/from`);
      }
      if (dinfo.direction !== "in") {
        this.err("E_INVARIANT", "connection target must be an input endpoint", `${path}/to`);
      }
      if (sinfo.port_kind !== dinfo.port_kind) {
        this.err("E_TYPE", "connection endpoints differ in kind", path);
      } else if (sinfo.direction === "out" && dinfo.direction === "in") {
        if (!typesAssignable(sinfo.type, dinfo.type)) {
          this.err("E_TYPE", "connection source type not assignable to target type", path);
        }
      }
      for (const [info, other] of [
        [sinfo, dinfo],
        [dinfo, sinfo],
      ] as const) {
        if (info.kind !== "blockie") continue;
        const parent = this.findParent(info.entity);
        if (parent === null) continue;
        const otherParent = this.findParent(other.entity);
        if (other.entity !== `composite:${parent}` && otherParent !== parent) {
          this.err(
            "E_INVARIANT",
            "connection addresses a member port from outside its Composite",
            path,
          );
        }
      }
      if (dinfo.port_kind === "value" && dinfo.direction === "in") {
        const key = `endpoint:${stableJson(dst)}`;
        incomingValueCount.set(key, (incomingValueCount.get(key) ?? 0) + 1);
        if ((incomingValueCount.get(key) ?? 0) > 1) {
          this.err("E_INVARIANT", "value input has more than one producer", `${path}/to`);
        }
      }
    });

    const adjacency = new Map<string, Set<string>>();
    const addEdge = (a: string | null, b: string | null): void => {
      if (!a || !b) return;
      if (!adjacency.has(a)) adjacency.set(a, new Set());
      if (!adjacency.has(b)) adjacency.set(b, new Set());
      adjacency.get(a)!.add(b);
    };
    for (const conn of conns) {
      if (!isObj(conn)) continue;
      const src = conn.from;
      const dst = conn.to;
      const srcInfo = this.endpointInfo(src);
      const dstInfo = this.endpointInfo(dst);
      if (!srcInfo || !dstInfo || srcInfo.port_kind !== "value") continue;
      if (srcInfo.direction !== "out" || dstInfo.direction !== "in") continue;
      const sourceNode = this.resolveOutputNode(src);
      for (const [targetBid, targetPort] of this.resolveInputTargets(dst)) {
        const bp = this.blockieBp(targetBid);
        if (!bp) continue;
        for (const p of asList(bp.ports)) {
          if (isObj(p) && p.direction === "out" && p.kind === "value" && p.producer === "compute") {
            addEdge(sourceNode, JSON.stringify(["blockie", targetBid, p.id]));
          }
        }
      }
    }
    for (const [cid, comp] of Object.entries(this.composites)) {
      if (!isObj(comp)) continue;
      for (const fold of asList(comp.folds)) {
        if (!isObj(fold)) continue;
        const fnode = JSON.stringify(["fold", cid, fold.id]);
        const sel = asObj(fold.select);
        let edges: Json[] = sel.kind === "all" ? asList(comp.members) : [];
        if (sel.kind === "members") edges = asList(sel.members).map((ref) => ({ entity: ref }));
        for (const edge of edges) {
          const ref = isObj(edge) ? edge.entity : null;
          const ekey = entityKey(ref);
          if (!ekey) continue;
          let node: string | null = null;
          if (ekey.startsWith("blockie:")) {
            node = JSON.stringify(["blockie", ekey.slice("blockie:".length), fold.port]);
          } else {
            const nested = asObj(this.composites[ekey.slice("composite:".length)]);
            const target = asList(nested.aliases).find((a) => isObj(a) && a.id === fold.port);
            if (target) {
              for (const r of asList(target.refs)) {
                if (isObj(r) && "blockie" in r) {
                  node = JSON.stringify(["blockie", r.blockie, r.port]);
                  break;
                }
                if (isObj(r) && "fold" in r) {
                  node = JSON.stringify(["fold", nested.id, r.fold]);
                  break;
                }
              }
            }
          }
          addEdge(node, fnode);
        }
      }
    }
    const color = new Map<string, number>();
    const visit = (node: string): void => {
      color.set(node, 1);
      for (const nxt of adjacency.get(node) ?? []) {
        if (color.get(nxt) === 1) {
          this.err("E_INVARIANT", "value dependency cycle", "/connections");
          return;
        }
        if ((color.get(nxt) ?? 0) === 0) visit(nxt);
      }
      color.set(node, 2);
    };
    for (const node of [...adjacency.keys()]) {
      if ((color.get(node) ?? 0) === 0) visit(node);
    }
  }

  // ---------- placements & policy ----------

  checkPlacements(): void {
    const placements = asObj(this.doc.placements);
    for (const eid of Object.keys(placements)) {
      if (!(eid in this.blockies) && !(eid in this.composites)) {
        this.err("E_REF", `placement key ${eid} is not a Blockie or Composite`, `/placements/${eid}`);
      }
    }
  }

  checkPolicy(): void {
    const policy = this.doc.policy;
    if (!isObj(policy)) return;
    const seenRoles = new Set<string>();
    asList(policy.roles).forEach((role, ri) => {
      if (!isObj(role)) return;
      const rid = role.id;
      if (seenRoles.has(rid)) this.err("E_REF", `duplicate role id ${rid}`, `/policy/roles/${ri}/id`);
      seenRoles.add(rid);
      asList(role.grants).forEach((grant, gi) => {
        const gpath = `/policy/roles/${ri}/grants/${gi}`;
        if (!isObj(grant)) return;
        if (!new Set(["deliver", "read", "mutate", "run"]).has(grant.verb)) {
          this.err("E_INVARIANT", `unknown grant verb ${grant.verb}`, `${gpath}/verb`);
        }
        const scope = grant.scope;
        if (!isObj(scope) || Object.keys(scope).length !== 1) {
          this.err("E_SCHEMA", "grant scope must use exactly one scope form", `${gpath}/scope`);
          return;
        }
        if ("entities" in scope) {
          if (!Array.isArray(scope.entities) || scope.entities.length === 0) {
            this.err("E_SCHEMA", "entities scope must be a non-empty list", `${gpath}/scope`);
          }
          asList(scope.entities).forEach((ent, ei) => {
            const ek = entityKey(ent);
            if (
              ek === null ||
              (ek.startsWith("blockie:") && !(ek.slice("blockie:".length) in this.blockies)) ||
              (ek.startsWith("composite:") && !(ek.slice("composite:".length) in this.composites))
            ) {
              this.err("E_REF", "grant entity scope names a missing entity", `${gpath}/scope/entities/${ei}`);
            }
          });
        }
        if ("endpoints" in scope) {
          if (!Array.isArray(scope.endpoints) || scope.endpoints.length === 0) {
            this.err("E_SCHEMA", "endpoints scope must be a non-empty list", `${gpath}/scope`);
          }
          asList(scope.endpoints).forEach((ep, ei) => {
            const epath = `${gpath}/scope/endpoints/${ei}`;
            const info = this.endpointInfo(ep);
            if (!info) {
              this.err("E_REF", "grant endpoint does not resolve", epath);
              return;
            }
            if (info.kind === "blockie") {
              const parent = this.findParent(info.entity);
              if (parent !== null) {
                this.err("E_INVARIANT", "grant names a child port from outside its Composite", epath);
              }
            }
          });
        }
      });
    });
  }

  checkAll(): Diagnostic[] {
    this.indexDefinitions();
    this.checkBlockies();
    this.checkCompositeDefinitions();
    this.checkPlacements();
    this.checkComposites();
    this.checkRuns();
    this.checkConnections();
    this.checkPolicy();
    return this.diags;
  }
}

export function validateWorld(document: Json, published: Json | null = null): Diagnostic[] {
  return new Validator(document, published).checkAll();
}

// ---------- authority helpers used by the runtime harness ----------

export function effectiveGrants(doc: Json, roleIds: Iterable<string>): Json[] {
  const roles = new Map<string, Json>();
  for (const r of asList(asObj(asObj(doc).policy).roles)) {
    if (isObj(r)) roles.set(r.id, r);
  }
  const out: Json[] = [];
  for (const rid of roleIds) {
    const role = roles.get(rid);
    if (role) out.push(...asList(role.grants).filter(isObj));
  }
  return out;
}

export function grantCoversEntity(grant: Json, verb: string, ekey: string): boolean {
  if (!isObj(grant) || grant.verb !== verb) return false;
  const scope = asObj(grant.scope);
  if (scope.world === true) return true;
  if ("entities" in scope) {
    return asList(scope.entities).some((e) => entityKey(e) === ekey);
  }
  return false;
}

export function grantCoversEndpoint(
  grant: Json,
  verb: string,
  endpoint: Json,
  endpointOwner: string | null,
): boolean {
  if (!isObj(grant) || grant.verb !== verb) return false;
  const scope = asObj(grant.scope);
  if (scope.world === true) return true;
  if ("endpoints" in scope) return asList(scope.endpoints).some((ep) => deepEqual(ep, endpoint));
  if ("entities" in scope && endpointOwner !== null) {
    return asList(scope.entities).some((e) => entityKey(e) === endpointOwner);
  }
  return false;
}

export function epMatchesEntityScope(entities: Json[], endpoint: Json, _doc: Json): boolean {
  if (!isObj(endpoint)) return false;
  if ("blockie" in endpoint) {
    return entities.some((e) => isBlockieRef(e) && e.blockie === endpoint.blockie);
  }
  if ("composite" in endpoint) {
    return entities.some((e) => isCompositeRef(e) && e.composite === endpoint.composite);
  }
  return false;
}

export function authorizeEvent(doc: Json, event: Json, roleIds: Iterable<string>, owner = false): Diagnostic[] {
  if (owner) return [];
  const diags: Diagnostic[] = [];
  const endpoint = event?.endpoint;
  const grants = effectiveGrants(doc, roleIds);
  if (
    !grants.some(
      (g) =>
        g.verb === "deliver" &&
        (asObj(g.scope).world === true ||
          grantCoversEndpoint(g, "deliver", endpoint, null) ||
          ("entities" in asObj(g.scope) && epMatchesEntityScope(asList(asObj(g.scope).entities), endpoint, doc))),
    )
  ) {
    diags.push({
      code: "E_AUTHORITY",
      message: "deliver grant does not cover event endpoint",
      path: "/event/endpoint",
    });
  }
  return diags;
}

export function authorizeCommand(
  doc: Json,
  command: Json,
  roleIds: Iterable<string>,
  owner = false,
): Diagnostic[] {
  if (owner) return [];
  const op = command?.operation;
  const args = asObj(command?.args);
  const grants = effectiveGrants(doc, roleIds);
  const required: Array<[string, string]> = [];
  if (op === "connect") {
    for (const key of ["from", "to"]) {
      const ep = args[key];
      if (isObj(ep) && "blockie" in ep) {
        required.push(["mutate", `blockie:${ep.blockie}`]);
      } else if (isObj(ep) && "composite" in ep) {
        required.push(["mutate", `composite:${ep.composite}`]);
      }
    }
  } else if (op === "remove_member") {
    required.push(["mutate", `composite:${args.composite}`]);
  } else if (op === "add_member") {
    required.push(["mutate", `composite:${args.composite}`]);
    const ek = entityKey(args.entity);
    if (ek) required.push(["mutate", ek]);
  } else if (["set_config", "delete_blockie", "set_placement", "clear_placement"].includes(op)) {
    required.push(["mutate", `blockie:${args.blockie ?? args.entity}`]);
  } else if (
    ["designate", "handoff", "set_presentation", "dissolve", "replace_brain", "save_as", "fork"].includes(op)
  ) {
    required.push(["mutate", `composite:${args.composite}`]);
  } else if (
    ["attach_run", "cancel_run", "suspend_run", "resume_run", "acknowledge_run"].includes(op)
  ) {
    let host = args.host;
    if (host === undefined && args.run in asObj(doc.runs)) host = asObj(doc.runs)[args.run]?.host;
    required.push(["run", `blockie:${host}`]);
  } else if (["set_policy", "register_definition", "create_blockie", "instantiate"].includes(op)) {
    if ((op === "create_blockie" || op === "instantiate") && args.parent) {
      required.push(["mutate", `composite:${args.parent}`]);
    } else if (op === "instantiate" && args.placement && asObj(args.placement).scope) {
      // explicit placement scope; no world mutate required
    } else {
      if (!grants.some((g) => g.verb === "mutate" && asObj(g.scope).world === true)) {
        return [
          { code: "E_AUTHORITY", message: `${op} requires world mutate`, path: "/command" },
        ];
      }
      return [];
    }
  }
  const diags: Diagnostic[] = [];
  for (const [verb, ekey] of required) {
    if (
      ekey.endsWith(":undefined") ||
      !grants.some((g) => grantCoversEntity(g, verb, ekey))
    ) {
      diags.push({ code: "E_AUTHORITY", message: `${op} requires ${verb} on ${ekey}`, path: "/command" });
    }
  }
  return diags;
}

export { _clone as clone };
