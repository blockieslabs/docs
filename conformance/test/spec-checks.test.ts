import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { DOCS_ROOT, readJson } from "../src/fixtures.js";

const SPEC_FILES: Record<string, string> = {
  C: "specs/BCM-core-model.md",
  P: "specs/BPS-process.md",
  S: "specs/BCS-composite.md",
  T: "specs/BTS-value-types.md",
  V: "specs/BVS-value-stabilisation.md",
  E: "specs/BFX-effects.md",
  B: "specs/BPR-protocol.md",
  N: "specs/BENC-canonical-encoding.md",
};
const PREFIX_CLASS = Object.keys(SPEC_FILES).join("");
const DEF_RE = new RegExp(`\\*\\*([${PREFIX_CLASS}])-(\\d+[a-z]?)\\.`, "gm");
const REF_RE = new RegExp(`\\b([${PREFIX_CLASS}])-(\\d+[a-z]?)\\b`, "g");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function relativeToRoot(path: string): string {
  return relative(DOCS_ROOT, path).split(sep).join("/");
}

function idKey(prefix: string, suffix: string): [number, string] {
  const match = /^(\d+)([a-z]?)$/.exec(suffix);
  if (!match) throw new Error(`invalid requirement id ${prefix}-${suffix}`);
  return [Number(match[1]), match[2] ?? ""];
}

describe("requirement identifiers", () => {
  const defined = new Set<string>();
  const errors: string[] = [];

  for (const [prefix, relativePath] of Object.entries(SPEC_FILES)) {
    const text = readFileSync(join(DOCS_ROOT, relativePath), "utf8");
    const found: Array<[string, string, number]> = [];
    DEF_RE.lastIndex = 0;
    for (let match = DEF_RE.exec(text); match !== null; match = DEF_RE.exec(text)) {
      const p = match[1]!;
      const suffix = match[2]!;
      if (p !== prefix) {
        errors.push(`${relativePath}: definition ${p}-${suffix} has the wrong prefix for this file`);
      }
      const rid = `${p}-${suffix}`;
      if (defined.has(rid)) errors.push(`${relativePath}: duplicate requirement definition ${rid}`);
      defined.add(rid);
      const line = text.slice(0, match.index).split("\n").length;
      found.push([p, suffix, line]);
    }
    let last: [number, string] | null = null;
    for (const [p, suffix, line] of found) {
      const key = idKey(p, suffix);
      if (
        last !== null &&
        (key[0] < last[0] || (key[0] === last[0] && key[1] < last[1]))
      ) {
        errors.push(`${relativePath}:${line}: requirement ${p}-${suffix} is out of order`);
      }
      last = key;
    }
  }

  it("finds requirement definitions and validates uniqueness/order/prefix", () => {
    expect(defined.size).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  it("marks every ratified specification with a release version", () => {
    const errors: string[] = [];
    for (const relativePath of Object.values(SPEC_FILES)) {
      const text = readFileSync(join(DOCS_ROOT, relativePath), "utf8");
      if (!/\*\*Version:\*\* \d+\.\d+\.\d+\r?\n/.test(text)) {
        errors.push(`${relativePath}: version is not a release version`);
      }
      if (!/\*\*Status:\*\* Ratified 2026-12-18 \(decision 0016\)\./.test(text)) {
        errors.push(`${relativePath}: status is not Ratified (decision 0016)`);
      }
      if (/-draft/.test(text.split("\n").slice(0, 8).join("\n"))) {
        errors.push(`${relativePath}: header still says draft`);
      }
    }
    const benc = readJson("schema/fixtures/benc-vectors.json");
    if (benc.spec !== "BENC 0.1.0") errors.push("benc-vectors.json does not name BENC 0.1.0");
    expect(errors).toEqual([]);
  });

  it("resolves every requirement reference in living documents", () => {
    const referenceErrors: string[] = [];
    const seen = new Set<string>();
    const dirs = ["specs", "schema", "traces", "architecture", "performance", "html"];
    for (const dir of dirs) {
      for (const path of walk(join(DOCS_ROOT, dir))) {
        if (!path.endsWith(".md") && !path.endsWith(".html")) continue;
        if (dir !== "html" && !path.endsWith(".md")) continue;
        if (path.split(sep).includes("vendor") || seen.has(path)) continue;
        seen.add(path);
        const text = readFileSync(path, "utf8");
        REF_RE.lastIndex = 0;
        for (let match = REF_RE.exec(text); match !== null; match = REF_RE.exec(text)) {
          const rid = match[0];
          if (!defined.has(rid)) {
            const line = text.slice(0, match.index).split("\n").length;
            referenceErrors.push(`${relativeToRoot(path)}:${line}: unknown requirement ${rid}`);
          }
        }
      }
    }
    expect(referenceErrors).toEqual([]);
  });
});

describe("JSON Schema structural checks", () => {
  const schema = readJson("schema/blockies-0.schema.json");

  function collectRefs(node: unknown, refs: string[] = []): string[] {
    if (Array.isArray(node)) {
      for (const item of node) collectRefs(item, refs);
    } else if (node && typeof node === "object") {
      for (const [key, value] of Object.entries(node)) {
        if (key === "$ref" && typeof value === "string") refs.push(value);
        else collectRefs(value, refs);
      }
    }
    return refs;
  }

  it("resolves every local $ref and has no orphaned $defs", () => {
    const defs = schema.$defs ?? {};
    const used = new Set<string>();
    const errors: string[] = [];
    for (const ref of collectRefs(schema)) {
      if (ref.startsWith("#/$defs/")) {
        const name = ref.slice("#/$defs/".length);
        used.add(name);
        if (!(name in defs)) errors.push(`unresolved $ref ${ref}`);
      }
    }
    for (const name of Object.keys(defs).sort()) {
      if (!used.has(name) && name !== "World") errors.push(`$def ${name} is not referenced`);
    }
    expect(errors).toEqual([]);
  });

  it("does not reintroduce retired or derived fields", () => {
    const placement = schema.$defs?.Placement?.properties ?? {};
    expect("scope" in placement).toBe(false);
    const alias = schema.$defs?.Alias ?? {};
    expect("ref" in (alias.properties ?? {})).toBe(false);
    expect(alias.required ?? []).toContain("refs");
  });
});

describe("guide drift", () => {
  const stalePatterns: Array<[RegExp, string]> = [
    [/four kinds of thing/, "C-1 has three runtime kinds and three definition kinds"],
    [/four entity kinds/, "C-1 has three runtime entity kinds"],
    [/two definitions/, "there are three definition kinds"],
    [/four roles/, "Manager is a designation, not a membership role"],
    [/gauge-frame-2d|gauge-segment-2d|rounded-rect-2d|cell-1x1/, "D-052 geometry descriptor"],
    [/Backstage|Aggregated/, "not part of the 0.x placement schema"],
    [/"ref"\s*:\s*\{/, "D-048 alias bindings use refs[]"],
  ];

  it("has no stale concept vocabulary", () => {
    const errors: string[] = [];
    for (const path of walk(join(DOCS_ROOT, "html", "concepts"))) {
      if (!path.endsWith(".html")) continue;
      const text = readFileSync(path, "utf8");
      for (const [pattern, reason] of stalePatterns) {
        if (pattern.test(text)) {
          errors.push(`${relativeToRoot(path)}: stale guide pattern /${pattern.source}/ (${reason})`);
        }
      }
    }
    expect(errors).toEqual([]);
  });

  it("lists every recorded decision on the decisions page", () => {
    const htmlText = readFileSync(join(DOCS_ROOT, "html", "decisions.html"), "utf8");
    const ids = new Set<string>();
    for (const path of readdirSync(join(DOCS_ROOT, "decisions"))) {
      if (!path.endsWith(".md")) continue;
      const text = readFileSync(join(DOCS_ROOT, "decisions", path), "utf8");
      for (const match of text.matchAll(/\bD-(\d{3})\b/g)) ids.add(match[1]!);
    }
    const missing = [...ids].sort().filter((num) => !htmlText.includes(`id="d-${num}"`));
    expect(missing).toEqual([]);
  });
});
