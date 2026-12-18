/**
 * Small plain-JSON helpers shared by the reference validator and runtime harness.
 * Values here are ordinary JavaScript values (safe integers as number, larger integers as bigint).
 */

export type Json = any;
export type JsonObject = Record<string, any>;

export function isObj(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asObj(value: unknown): JsonObject {
  return isObj(value) ? value : {};
}

export function asList(value: unknown): Json[] {
  return Array.isArray(value) ? value : [];
}

export function isIntegerValue(value: unknown): value is number | bigint {
  return typeof value === "bigint" || (typeof value === "number" && Number.isInteger(value));
}

export function isNumberValue(value: unknown): value is number | bigint {
  return (
    typeof value === "bigint" || (typeof value === "number" && Number.isFinite(value))
  );
}

export function deepEqual(a: unknown, b: unknown): boolean {
  return stableJson(a) === stableJson(b);
}

export function stableJson(value: unknown): string {
  if (value === undefined) return "undefined";
  if (typeof value === "bigint") return `{"$bigint":"${value.toString()}"}`;
  if (typeof value === "number") {
    if (Object.is(value, -0)) return "0";
    return Number.isFinite(value) ? JSON.stringify(value) : JSON.stringify(String(value));
  }
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  const object = value as JsonObject;
  return (
    "{" +
    Object.keys(object)
      .sort()
      .map((key) => JSON.stringify(key) + ":" + stableJson(object[key]))
      .join(",") +
    "}"
  );
}

export function clone<T>(value: T): T {
  if (typeof structuredClone === "function") return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

/** Key for entity references: `blockie:<id>` or `composite:<id>`. */
export function entityKey(ref: unknown): string | null {
  if (!isObj(ref)) return null;
  const keys = Object.keys(ref);
  if (keys.length === 1 && keys[0] === "blockie" && typeof ref.blockie === "string") {
    return `blockie:${ref.blockie}`;
  }
  if (keys.length === 1 && keys[0] === "composite" && typeof ref.composite === "string") {
    return `composite:${ref.composite}`;
  }
  return null;
}

export function isBlockieRef(ref: unknown): boolean {
  return isObj(ref) && Object.keys(ref).length === 1 && typeof ref.blockie === "string";
}

export function isCompositeRef(ref: unknown): boolean {
  return isObj(ref) && Object.keys(ref).length === 1 && typeof ref.composite === "string";
}

export function defKey(definition: unknown): string {
  if (!isObj(definition)) return "\u0000\u0000\u0000";
  return [definition.id, definition.version, definition.digest]
    .map((part) => (part === undefined ? "\u0000" : `${part}`))
    .join("\u0001");
}

export function idVersionKey(kind: string, id: unknown, version: unknown): string {
  return `${kind}\u0001${id}\u0001${version}`;
}

export function kindKey(kind: string, definition: unknown): string {
  return `${kind}\u0001${defKey(definition)}`;
}
