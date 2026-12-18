import { describe, expect, it } from "vitest";
import { Ajv2020 } from "ajv/dist/2020.js";
import { listExampleFiles, loadFixtureDocument, readJson, readRawJson } from "../src/fixtures.js";
import { toJs } from "../src/strict-json.js";
import { authorizeCommand, formatDiagnostic, validateWorld } from "../src/validator.js";

const schema = toJs(readRawJson("schema/blockies-0.schema.json"));
// Ajv is a JSON Schema 2020-12 validator; Effect Schema is used for BTS expressions.
const ajv = new Ajv2020({ allErrors: true, strict: false });
const validateSchema = ajv.compile(schema as object);

describe("positive schema examples", () => {
  const examples = listExampleFiles();

  it("finds the positive examples", () => {
    expect(examples.length).toBeGreaterThanOrEqual(3);
  });

  for (const file of examples) {
    it(`${file} passes JSON Schema and the reference validator`, () => {
      const raw = toJs(readRawJson(`schema/examples/${file}`));
      expect(validateSchema(raw), JSON.stringify(validateSchema.errors)).toBe(true);
      const doc = readJson(`schema/examples/${file}`);
      expect(validateWorld(doc).map(formatDiagnostic)).toEqual([]);
    });
  }
});

describe("schema mutation vectors (SCH-*)", () => {
  const manifest = readJson("schema/fixtures/schema-mutations.json");
  const base = manifest.base as string;

  for (const vector of manifest.vectors as Array<Record<string, any>>) {
    it(`${vector.id} — ${vector.description}`, () => {
      const document = loadFixtureDocument(base, vector.operations ?? []);
      expect(validateSchema(document)).toBe(false);
    });
  }
});

describe("validator mutation vectors (VAL-*)", () => {
  const manifest = readJson("schema/fixtures/validator-mutations.json");

  for (const vector of manifest.document_vectors as Array<Record<string, any>>) {
    it(`${vector.id} — ${vector.description}`, () => {
      const document = loadFixtureDocument(vector.base, vector.operations ?? []);
      const diagnostics = validateWorld(document);
      expect(diagnostics.length, "invalid mutation was accepted").toBeGreaterThan(0);
    });
  }

  for (const vector of manifest.command_vectors as Array<Record<string, any>>) {
    it(`${vector.id} — ${vector.description}`, () => {
      const document = loadFixtureDocument(vector.base, vector.operations ?? []);
      const baseDiags = validateWorld(document);
      expect(baseDiags.map(formatDiagnostic)).toEqual([]);
      const diagnostics = authorizeCommand(document, vector.command, vector.roles ?? []);
      expect(diagnostics.map(formatDiagnostic).length, "command mutation was authorised").toBeGreaterThan(0);
    });
  }
});
