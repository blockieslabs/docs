import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BencError, canonicalBytes, canonicalText, definitionDigest } from "../src/benc.js";
import { parseBtsType } from "../src/bts.js";
import {
  getArrayField,
  getRequiredField,
  getStringField,
  isJsonNumber,
  isJsonObject,
  JsonObject,
  JsonParseError,
  parseJsonStrict,
  toJs,
  type JsonValue,
} from "../src/strict-json.js";

const fixturePath = new URL("../../schema/fixtures/benc-vectors.json", import.meta.url);
const fixture = parseJsonStrict(readFileSync(fixturePath, "utf8"));

function expectObject(value: JsonValue, what: string): JsonObject {
  if (!(value instanceof JsonObject)) throw new Error(`${what} must be an object`);
  return value;
}

describe("BENC normalisation vectors", () => {
  const vectors = getArrayField(expectObject(fixture, "fixture"), "normalise", "fixture");

  for (const rawVector of vectors) {
    const vector = expectObject(rawVector, "normalise vector");
    const id = getStringField(vector, "id", "normalise vector");
    const description = getStringField(vector, "description", id);
    const bytes = getStringField(vector, "bytes", id);
    const type = parseBtsType(toJs(getRequiredField(vector, "type", id)));
    const input = getRequiredField(vector, "input", id);

    it(`${id} — ${description}`, () => {
      expect(canonicalText(type, input)).toBe(bytes);

      // N-3 idempotence: canonical bytes parse to a value that canonicalises identically.
      const reparsed = parseJsonStrict(bytes);
      expect(canonicalText(type, reparsed)).toBe(bytes);

      // canonical field documents the data form; bytes are the byte-level oracle.
      const canonical = getRequiredField(vector, "canonical", id);
      expect(canonical).toBeDefined();
    });
  }
});

describe("BENC rejection vectors", () => {
  const rejectObject = expectObject(fixture, "fixture");
  const vectors = getArrayField(rejectObject, "reject", "fixture");

  for (const rawVector of vectors) {
    const vector = expectObject(rawVector, "reject vector");
    const id = getStringField(vector, "id", "reject vector");
    const description = getStringField(vector, "description", id);
    const type = parseBtsType(toJs(getRequiredField(vector, "type", id)));

    it(`${id} — ${description}`, () => {
      expect(() => {
        const raw = vector.get("raw");
        if (raw !== undefined) {
          if (typeof raw !== "string") throw new Error(`${id}: raw must be a string`);
          const value = parseJsonStrict(raw);
          canonicalBytes(type, value);
        } else {
          const input = getRequiredField(vector, "input", id);
          canonicalBytes(type, input);
        }
      }).toThrow();
    });
  }
});

describe("BTS type expression rejection vectors", () => {
  const vectors = getArrayField(expectObject(fixture, "fixture"), "rejectTypes", "fixture");

  for (const rawVector of vectors) {
    const vector = expectObject(rawVector, "rejectTypes vector");
    const id = getStringField(vector, "id", "rejectTypes vector");
    const description = getStringField(vector, "description", id);

    it(`${id} — ${description}`, () => {
      expect(() => parseBtsType(toJs(getRequiredField(vector, "type", id)))).toThrow();
    });
  }
});

describe("BENC definition digest vectors", () => {
  const vectors = getArrayField(expectObject(fixture, "fixture"), "digests", "fixture");

  for (const rawVector of vectors) {
    const vector = expectObject(rawVector, "digest vector");
    const id = getStringField(vector, "id", "digest vector");
    const expected = getStringField(vector, "digest", id);
    const definitions = getArrayField(vector, "definitions", id);

    it(`${id} — ${getStringField(vector, "description", id)}`, () => {
      expect(definitions.length).toBeGreaterThan(0);
      for (const definition of definitions) {
        expect(definitionDigest(definition)).toBe(expected);
      }
    });
  }
});

describe("strict JSON parser guards", () => {
  it("preserves integer literals outside the safe range", () => {
    const value = parseJsonStrict("9007199254740993");
    expect(isJsonNumber(value)).toBe(true);
    if (isJsonNumber(value)) {
      expect(value.isInteger).toBe(true);
      if (value.isInteger) expect(value.value).toBe(9007199254740993n);
    }
  });

  it("rejects duplicate keys, lone surrogates and non-finite numbers", () => {
    expect(() => parseJsonStrict('{"a":1,"a":2}')).toThrow(JsonParseError);
    expect(() => parseJsonStrict('"\\ud800"')).toThrow(JsonParseError);
    expect(() => parseJsonStrict("1e999")).toThrow(JsonParseError);
  });

  it("rejects malformed JSON at the exact offset", () => {
    expect(() => parseJsonStrict("[1, 2,]")).toThrow(/offset/);
  });
});

describe("BENC error type", () => {
  it("is a BencError for canonicalisation failures", () => {
    const type = parseBtsType({ kind: "primitive", name: "decimal" });
    const value = parseJsonStrict('"12."');
    expect(() => canonicalBytes(type, value)).toThrow(BencError);
  });
});
