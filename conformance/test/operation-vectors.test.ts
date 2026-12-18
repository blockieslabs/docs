import { describe, expect, it } from "vitest";
import { Ajv2020 } from "ajv/dist/2020.js";
import { OpError, defref, fork, instantiate, saveAs } from "../src/document-ops.js";
import { readJson, readRawJson } from "../src/fixtures.js";
import { toJs } from "../src/strict-json.js";
import { formatDiagnostic, authorizeCommand, validateWorld } from "../src/validator.js";

const schema = toJs(readRawJson("schema/blockies-0.schema.json"));
const ajv = new Ajv2020({ allErrors: true, strict: false });
const validateSchema = ajv.compile(schema as object);

function load(name: string): any {
  return readJson(`schema/examples/${name}`);
}

function validate(doc: any): void {
  expect(validateWorld(doc).map(formatDiagnostic)).toEqual([]);
  expect(validateSchema(doc), JSON.stringify(validateSchema.errors)).toBe(true);
}

describe("OP-1 save_as", () => {
  it("saves a grouping as an embedded Composite definition without child identities", () => {
    const saved = saveAs(load("trace-a.json"), "C", "org.example.saved.gauge");
    validate(saved);
    const defs = saved.definitions.embedded.composites.filter(
      (d: any) => d.id === "org.example.saved.gauge",
    );
    expect(defs).toHaveLength(1);
    const d = defs[0];
    expect(d.nodes).toHaveLength(3);
    expect(d.nodes.map((n: any) => n.role).sort()).toEqual(["brain", "part", "part"]);
    expect(JSON.stringify(d)).not.toContain("computerM");
    expect(JSON.stringify(d)).not.toContain("pixelA");
    for (const alias of d.aliases) {
      expect(alias.refs.length).toBeGreaterThan(0);
      expect(alias.refs[0]).toHaveProperty("node");
    }
    for (const node of d.nodes) {
      expect(node).toHaveProperty("config");
      expect(node).toHaveProperty("blueprint");
    }
    expect(d.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("rejects saving a template-origin Composite", () => {
    expect(() => saveAs(load("template-origin.json"), "TplGauge", "bad")).toThrow(OpError);
  });
});

describe("OP-2 instantiate", () => {
  it("instantiates a template definition with fresh IDs and rewrites aliases/presentation", () => {
    const doc = load("template-gauge.json");
    const defn = doc.definitions.embedded.composites[0];
    const ref = defref(defn);
    let n = 0;
    const ids = (kind: string): string => {
      n += 1;
      return `new_${kind}_${n}`;
    };
    const placed = { transform: { translate: [10, 20], scale: 1 } };
    const [newDoc, compId] = instantiate(doc, ref, ids, placed);
    validate(newDoc);
    const comp = newDoc.composites[compId];
    expect(comp).toBeTruthy();
    expect(comp.origin.kind).toBe("template");
    expect(comp.origin.definition).toEqual(ref);
    const memberMap = comp.origin.memberMap;
    expect(Object.keys(memberMap).sort()).toEqual(["brain", "part0"]);
    for (const edge of comp.members) {
      expect(["brain", "part0"]).toContain(edge.provenance.template);
    }
    expect(comp.designationEpoch).toBe(0);
    expect(newDoc.placements[compId]).toEqual(placed);
    const brainId = memberMap.brain.blockie;
    const partId = memberMap.part0.blockie;
    expect(doc.blockies[brainId]).toBeUndefined();
    expect(doc.blockies[partId]).toBeUndefined();
    expect(newDoc.blockies[partId].config).toEqual({ index: 0 });
    expect(comp.aliases[0].refs).toEqual([{ blockie: brainId, port: "count" }]);
    expect(comp.presentation.body).toEqual({ blockie: brainId });
  });

  it("instantiates a definition saved from trace-a", () => {
    const saved = saveAs(load("trace-a.json"), "C", "org.example.saved.gauge");
    const savedDef = saved.definitions.embedded.composites.find(
      (d: any) => d.id === "org.example.saved.gauge",
    );
    let n = 0;
    const ids = (kind: string): string => {
      n += 1;
      return `copy_${kind}_${n}`;
    };
    const [doc2, comp2Id] = instantiate(saved, defref(savedDef), ids);
    validate(doc2);
    const comp2 = doc2.composites[comp2Id];
    expect(comp2.members).toHaveLength(3);
    expect(comp2.aliases).toHaveLength(3);
    expect(JSON.stringify(comp2.members)).not.toContain("computerM");
  });

  it("rejects a missing definition", () => {
    const doc = load("template-gauge.json");
    expect(() =>
      instantiate(doc, { id: "missing", version: "1", digest: "sha256:" + "0".repeat(64) }),
    ).toThrow(OpError);
  });
});

describe("OP-3 fork", () => {
  it("forks a template-origin Composite into a grouping preserving identity/interface", () => {
    const doc = load("template-origin.json");
    const before = structuredClone(doc.composites.TplGauge);
    const forked = fork(doc, "TplGauge");
    validate(forked);
    const comp = forked.composites.TplGauge;
    expect(comp.origin).toEqual({ kind: "grouping" });
    expect(comp.members.every((e: any) => e.provenance === "grouping")).toBe(true);
    expect(comp.members.map((e: any) => e.entity)).toEqual(before.members.map((e: any) => e.entity));
    expect(comp.members.map((e: any) => e.role)).toEqual(before.members.map((e: any) => e.role));
    expect(comp.aliases).toEqual(before.aliases);
    expect(comp.designationEpoch).toBe(before.designationEpoch);
    expect(comp.origin.definition).toBeUndefined();
    expect(comp.origin.memberMap).toBeUndefined();
  });

  it("rejects forking a grouping", () => {
    expect(() => fork(load("trace-a.json"), "C")).toThrow(OpError);
  });
});

describe("OP-4 operation authority", () => {
  const doc = load("trace-a.json");
  doc.policy = {
    roles: [
      {
        id: "composer",
        grants: [{ verb: "mutate", scope: { entities: [{ composite: "C" }] } }],
      },
    ],
  };

  it("mutate on a Composite authorises save_as", () => {
    expect(authorizeCommand(doc, { operation: "save_as", args: { composite: "C" } }, ["composer"])).toEqual([]);
  });

  it("missing mutate rejects save_as", () => {
    expect(
      authorizeCommand(doc, { operation: "save_as", args: { composite: "C" } }, []).length,
    ).toBeGreaterThan(0);
  });

  it("instantiate outside a parent requires world mutate", () => {
    const denied = authorizeCommand(doc, { operation: "instantiate", args: { definition: {} } }, ["composer"]);
    expect(denied.length).toBeGreaterThan(0);
  });
});
