import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { parseJsonStrict, toJs, type JsonValue } from "./strict-json.js";
import type { Json } from "./json-utils.js";

export const DOCS_ROOT = fileURLToPath(new URL("../../", import.meta.url));

export function readRawJson(relativePath: string): JsonValue {
  return parseJsonStrict(readFileSync(join(DOCS_ROOT, relativePath), "utf8"));
}

export function readJson(relativePath: string): Json {
  return toJs(readRawJson(relativePath)) as Json;
}

export function listExampleFiles(): string[] {
  return readdirSync(join(DOCS_ROOT, "schema", "examples"))
    .filter((name) => name.endsWith(".json"))
    .sort();
}

/** Apply a fixture operation (`set`, `remove`, `append`) to a plain JSON document. */
export function applyOperation(document: Json, operation: Json): Json {
  const path = operation.path;
  if (!Array.isArray(path) || path.length === 0) {
    throw new Error(`fixture operation has invalid path: ${JSON.stringify(operation)}`);
  }
  let parent: Json = document;
  for (const part of path.slice(0, -1)) {
    parent = parent[part];
    if (parent === undefined || parent === null) {
      throw new Error(`fixture operation path missing: ${JSON.stringify(path)}`);
    }
  }
  const last = path[path.length - 1];
  switch (operation.op) {
    case "remove":
      delete parent[last];
      break;
    case "set":
      parent[last] = operation.value;
      break;
    case "append":
      parent[last].push(operation.value);
      break;
    default:
      throw new Error(`fixture operation has unknown op ${JSON.stringify(operation.op)}`);
  }
  return document;
}

export function loadFixtureDocument(relativeBase: string, operations: Json[]): Json {
  const document = readJson(join("schema", relativeBase));
  for (const operation of operations) applyOperation(document, operation);
  return document;
}
