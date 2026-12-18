/**
 * Reference document operations for Blockies conformance (BCS operations).
 *
 * - save_as: grouping -> immutable Composite definition (recursive for nested groupings)
 * - instantiate: Composite definition -> fresh Composite/Blockies + provenance/memberMap
 * - fork: template-origin Composite -> grouping with identity/provenance preserved
 */

import { clone, deepEqual, entityKey, isObj, type Json } from "./json-utils.js";
import { definitionDigest, rawFromJs } from "./benc.js";

export class OpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpError";
  }
}

export function defref(definition: Json): Json {
  return { id: definition.id, version: definition.version, digest: definition.digest };
}

export function digestDefinition(definition: Json): string {
  return definitionDigest(rawFromJs(definition));
}

function findBlueprint(doc: Json, ref: Json): Json {
  for (const bp of doc?.definitions?.embedded?.blueprints ?? []) {
    if (bp.id === ref?.id && bp.version === ref?.version && bp.digest === ref?.digest) return bp;
  }
  throw new OpError(`blueprint not found: ${JSON.stringify(ref)}`);
}

function findCompositeDefinition(doc: Json, ref: Json): Json {
  for (const d of doc?.definitions?.embedded?.composites ?? []) {
    if (d.id === ref?.id && d.version === ref?.version && d.digest === ref?.digest) return d;
  }
  throw new OpError(`composite definition not found: ${JSON.stringify(ref)}`);
}

function entityParts(ref: Json): readonly [string, string] {
  if (isObj(ref) && typeof ref.blockie === "string" && Object.keys(ref).length === 1) {
    return ["blockie", ref.blockie];
  }
  if (isObj(ref) && typeof ref.composite === "string" && Object.keys(ref).length === 1) {
    return ["composite", ref.composite];
  }
  throw new OpError(`invalid entity ref: ${JSON.stringify(ref)}`);
}

function entityKeyOrThrow(ref: Json): string {
  const parts = entityParts(ref);
  return `${parts[0]}:${parts[1]}`;
}

function newLocalId(role: string, counters: Record<string, number>): string {
  if (role === "brain") return "brain";
  counters[role] = (counters[role] ?? 0) + 1;
  return `${role}_${counters[role] - 1}`;
}

export function saveAs(doc: Json, compositeId: string, definitionId: string, version = "1.0.0"): Json {
  const out = clone(doc);
  const comp = out?.composites?.[compositeId];
  if (!isObj(comp)) throw new OpError(`Composite ${compositeId} does not exist`);
  if (comp.origin?.kind !== "grouping") throw new OpError("save_as requires origin grouping");

  out.definitions ??= {};
  out.definitions.embedded ??= {};
  out.definitions.embedded.composites ??= [];
  const embedded = out.definitions.embedded;

  const saveComposite = (cid: string, defId: string, stack: string[]): Json => {
    if (stack.includes(cid)) throw new OpError("recursive Composite save");
    const c = out.composites[cid];
    if (c?.origin?.kind !== "grouping") {
      throw new OpError("nested template instances are referenced, not re-saved");
    }
    const nodes: Json[] = [];
    const entityToNode = new Map<string, { node: string; kind: string }>();
    const counters: Record<string, number> = {};
    for (const edge of c.members ?? []) {
      const ref = edge?.entity ?? {};
      const key = entityParts(ref);
      const local = newLocalId(edge.role ?? "member", counters);
      if (key[0] === "blockie") {
        const blockie = out.blockies?.[key[1]];
        if (!isObj(blockie)) throw new OpError(`missing member Blockie ${key[1]}`);
        const node: Json = {
          id: local,
          role: edge.role,
          blueprint: clone(blockie.blueprint),
          config: clone(blockie.config ?? {}),
        };
        entityToNode.set(`blockie:${key[1]}`, { node: local, kind: "blockie" });
        nodes.push(node);
      } else {
        const nested = out.composites?.[key[1]];
        if (!isObj(nested)) throw new OpError(`missing member Composite ${key[1]}`);
        let nestedRef: Json;
        if (nested.origin?.kind === "template") {
          nestedRef = clone(nested.origin.definition);
        } else {
          const nestedDef = saveComposite(key[1], `${defId}.${local}`, [...stack, cid]);
          nestedRef = defref(nestedDef);
        }
        const node: Json = { id: local, role: "member", composite: nestedRef };
        entityToNode.set(`composite:${key[1]}`, { node: local, kind: "composite" });
        nodes.push(node);
      }
    }

    const aliases: Json[] = [];
    for (const alias of c.aliases ?? []) {
      const newRefs: Json[] = [];
      for (const ref of alias.refs ?? []) {
        if ("fold" in ref) {
          newRefs.push({ fold: ref.fold });
        } else if ("blockie" in ref) {
          const target = entityToNode.get(`blockie:${ref.blockie}`);
          if (!target) throw new OpError("alias references an entity outside the Composite");
          newRefs.push({ node: target.node, port: ref.port });
        } else if ("composite" in ref) {
          const target = entityToNode.get(`composite:${ref.composite}`);
          if (!target) throw new OpError("alias references an entity outside the Composite");
          newRefs.push({ node: target.node, alias: ref.alias });
        } else {
          throw new OpError(`unknown alias binding ${JSON.stringify(ref)}`);
        }
      }
      aliases.push({
        id: alias.id,
        direction: alias.direction,
        kind: alias.kind,
        type: clone(alias.type),
        refs: newRefs,
      });
    }

    const folds: Json[] = [];
    for (const fold of c.folds ?? []) {
      const sel = fold.select ?? {};
      let newSel: Json;
      if (sel.kind === "all") {
        newSel = { kind: "all" };
      } else {
        const selected: string[] = [];
        for (const memberRef of sel.members ?? []) {
          const target = entityToNode.get(entityKeyOrThrow(memberRef));
          if (!target) throw new OpError("fold selects an entity outside the Composite");
          selected.push(target.node);
        }
        newSel = { kind: "nodes", nodes: selected };
      }
      const newFold: Json = {
        id: fold.id,
        op: fold.op,
        select: newSel,
        port: fold.port,
        resultType: clone(fold.resultType),
      };
      if ("emptyValue" in fold) newFold.emptyValue = clone(fold.emptyValue);
      folds.push(newFold);
    }

    const definition: Json = {
      id: defId,
      version,
      nodes,
      aliases,
      folds,
    };
    const pres = c.presentation;
    if (isObj(pres)) {
      const newPres: Json = { label: pres.label };
      if ("renderer" in pres) newPres.renderer = clone(pres.renderer);
      if ("body" in pres) {
        const target = entityToNode.get(entityKeyOrThrow(pres.body));
        if (!target) throw new OpError("presentation body is not a direct child");
        newPres.body = target.node;
      }
      definition.presentation = newPres;
    }
    definition.digest = digestDefinition(definition);
    embedded.composites.push(definition);
    return definition;
  };

  saveComposite(compositeId, definitionId, []);
  return out;
}

export function fork(doc: Json, compositeId: string): Json {
  const out = clone(doc);
  const comp = out?.composites?.[compositeId];
  if (!isObj(comp)) throw new OpError(`Composite ${compositeId} does not exist`);
  if (comp.origin?.kind !== "template") throw new OpError("fork requires origin template");
  comp.origin = { kind: "grouping" };
  for (const edge of comp.members ?? []) edge.provenance = "grouping";
  return out;
}

export function instantiate(
  doc: Json,
  definitionRef: Json,
  idFactory: ((kind: string) => string) | null = null,
  placement: Json | null = null,
): [Json, string] {
  const out = clone(doc);
  const counter = { n: 0 };
  const makeId =
    idFactory ??
    ((kind: string): string => {
      counter.n += 1;
      return `inst_${kind}_${counter.n}`;
    });

  const instantiateDef = (ref: Json): [string, Json] => {
    const definition = findCompositeDefinition(out, ref);
    const compId = makeId("composite");
    const members: Json[] = [];
    const memberMap: Record<string, Json> = {};
    const nodeEntity = new Map<string, Json>();
    for (const node of definition.nodes ?? []) {
      let entity: Json;
      if ("blueprint" in node) {
        const bp = findBlueprint(out, node.blueprint);
        const bid = makeId("blockie");
        const initialState = clone(bp?.state?.initial);
        const config =
          "config" in node ? clone(node.config) : clone(bp?.config?.defaults);
        out.blockies ??= {};
        out.blockies[bid] = {
          id: bid,
          blueprint: clone(node.blueprint),
          config,
          state: initialState,
        };
        entity = { blockie: bid };
      } else {
        const [nestedId] = instantiateDef(node.composite);
        entity = { composite: nestedId };
      }
      nodeEntity.set(node.id, entity);
      memberMap[node.id] = clone(entity);
      members.push({
        entity: clone(entity),
        role: node.role,
        provenance: { template: node.id },
      });
    }

    const aliases: Json[] = [];
    for (const alias of definition.aliases ?? []) {
      const newRefs: Json[] = [];
      for (const ref of alias.refs ?? []) {
        if ("fold" in ref) {
          newRefs.push({ fold: ref.fold });
        } else if ("node" in ref && "alias" in ref) {
          const entity = nodeEntity.get(ref.node);
          if (!entity || !("composite" in entity)) {
            throw new OpError("template alias alias-ref does not name a Composite node");
          }
          newRefs.push({ composite: entity.composite, alias: ref.alias });
        } else if ("node" in ref && "port" in ref) {
          const entity = nodeEntity.get(ref.node);
          if (!entity || !("blockie" in entity)) {
            throw new OpError("template alias port-ref does not name a Blockie node");
          }
          newRefs.push({ blockie: entity.blockie, port: ref.port });
        } else {
          throw new OpError(`unknown template alias binding ${JSON.stringify(ref)}`);
        }
      }
      aliases.push({
        id: alias.id,
        direction: alias.direction,
        kind: alias.kind,
        type: clone(alias.type),
        refs: newRefs,
      });
    }

    const folds: Json[] = [];
    for (const fold of definition.folds ?? []) {
      const sel = fold.select ?? {};
      let newSel: Json;
      if (sel.kind === "all") {
        newSel = { kind: "all" };
      } else {
        const selected: Json[] = [];
        for (const nodeId of sel.nodes ?? []) {
          const entity = nodeEntity.get(nodeId);
          if (!entity) throw new OpError(`template fold selects unknown node ${nodeId}`);
          selected.push(clone(entity));
        }
        newSel = { kind: "members", members: selected };
      }
      const newFold: Json = {
        id: fold.id,
        op: fold.op,
        select: newSel,
        port: fold.port,
        resultType: clone(fold.resultType),
      };
      if ("emptyValue" in fold) newFold.emptyValue = clone(fold.emptyValue);
      folds.push(newFold);
    }

    const composite: Json = {
      id: compId,
      origin: {
        kind: "template",
        definition: defref(definition),
        memberMap,
      },
      designationEpoch: 0,
      members,
      aliases,
      folds,
    };
    const pres = definition.presentation;
    if (isObj(pres)) {
      const newPres: Json = { label: pres.label };
      if ("renderer" in pres) newPres.renderer = clone(pres.renderer);
      if ("body" in pres) {
        const entity = nodeEntity.get(pres.body);
        if (!entity) throw new OpError("template presentation body is not a node");
        newPres.body = clone(entity);
      }
      composite.presentation = newPres;
    }
    out.composites ??= {};
    out.composites[compId] = composite;
    return [compId, composite];
  };

  const [newId] = instantiateDef(definitionRef);
  if (placement !== null) {
    out.placements ??= {};
    out.placements[newId] = clone(placement);
  }
  return [out, newId];
}

export { entityKey, deepEqual };
