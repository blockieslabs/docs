/**
 * BENC — Blockies canonical encoding reference.
 *
 * Pure functions: type-directed canonical data form, JCS bytes (RFC 8785) and definition
 * digests (BENC N-1..N-9). No Effect runtime is used here so the same deterministic code can
 * be mirrored by the Rust A1 core.
 */

import { createHash } from "node:crypto";
import type { BtsType, PrimitiveName } from "./bts.js";
import {
  JsonObject,
  assertWellFormedString,
  fromJs,
  isJsonNumber,
  type JsonNumber,
  type JsonValue,
} from "./strict-json.js";

export class BencError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BencError";
  }
}

const I64_MIN = -(1n << 63n);
const I64_MAX = (1n << 63n) - 1n;
const DECIMAL_RE = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/;
const DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[z]|[+-]\d{2}:\d{2})$/;

const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64URL_INDEX = new Map<string, number>([...B64URL].map((ch, index) => [ch, index]));

function fail(message: string): never {
  throw new BencError(message);
}

function wellFormed(text: string, path: string): void {
  try {
    assertWellFormedString(text, path);
  } catch (error) {
    fail(error instanceof Error ? error.message : `${path}: invalid string`);
  }
}

// ---------- scalar normalisation ----------

export function canonicalDecimal(text: JsonValue, path = "$"): string {
  if (typeof text !== "string" || !DECIMAL_RE.test(text)) {
    fail(`${path}: invalid decimal string`);
  }
  const negative = text.startsWith("-");
  const body = negative ? text.slice(1) : text;
  const dot = body.indexOf(".");
  const wholeRaw = dot === -1 ? body : body.slice(0, dot);
  const fractionRaw = dot === -1 ? "" : (body.slice(dot + 1).replace(/0+$/, ""));
  const whole = wholeRaw.replace(/^0+/, "") || "0";
  if (whole === "0" && fractionRaw === "") return "0";
  return (negative ? "-" : "") + whole + (fractionRaw === "" ? "" : "." + fractionRaw);
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function daysFromCivil(year: number, month: number, day: number): number {
  if (
    !Number.isInteger(year) ||
    year < 0 ||
    year > 9999 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month)
  ) {
    fail("invalid calendar date");
  }
  const y = year - (month <= 2 ? 1 : 0);
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(days: number): readonly [number, number, number] {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  let year = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp + (mp < 10 ? 3 : -9);
  if (month <= 2) year++;
  if (year < 0 || year > 9999) {
    fail("datetime out of canonical range 0000..9999");
  }
  return [year, month, day];
}

function parseDateParts(text: JsonValue, path: string): readonly [number, number, number] {
  if (typeof text !== "string") fail(`${path}: date must be a string`);
  const match = DATE_RE.exec(text);
  if (!match) fail(`${path}: invalid date ${JSON.stringify(text)}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  daysFromCivil(year, month, day);
  return [year, month, day];
}

function parseZone(zone: string, path: string): number {
  if (zone === "Z" || zone === "z") return 0;
  const match = /^([+-])(\d{2}):(\d{2})$/.exec(zone);
  if (!match) fail(`${path}: invalid UTC offset ${JSON.stringify(zone)}`);
  const sign = match[1] === "+" ? 1 : -1;
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  if (hours > 23 || minutes > 59) fail(`${path}: invalid UTC offset ${JSON.stringify(zone)}`);
  return sign * (hours * 3600 + minutes * 60);
}

function parseClock(hh: string, mm: string, ss: string, path: string): number {
  const hours = Number(hh);
  const minutes = Number(mm);
  const seconds = Number(ss);
  if (hours > 23 || minutes > 59 || seconds > 59) {
    fail(`${path}: invalid clock time`);
  }
  return hours * 3600 + minutes * 60 + seconds;
}

function normaliseFraction(fraction: string | undefined): string {
  if (!fraction) return "";
  const trimmed = fraction.replace(/0+$/, "");
  return trimmed === "" ? "" : "." + trimmed;
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

export function canonicalDate(value: JsonValue, path = "$"): string {
  const [year, month, day] = parseDateParts(value, path);
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}

export function canonicalTime(value: JsonValue, path = "$"): string {
  if (typeof value !== "string") fail(`${path}: time must be a string`);
  const match = TIME_RE.exec(value);
  if (!match) fail(`${path}: invalid time ${JSON.stringify(value)}`);
  const zone = match[5]!;
  const secondsOfDay =
    (((parseClock(match[1]!, match[2]!, match[3]!, path) - parseZone(zone, path)) % 86400) + 86400) %
    86400;
  const hours = Math.floor(secondsOfDay / 3600);
  const minutes = Math.floor((secondsOfDay % 3600) / 60);
  const seconds = secondsOfDay % 60;
  return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(seconds, 2)}${normaliseFraction(match[4])}Z`;
}

export function canonicalDatetime(value: JsonValue, path = "$"): string {
  if (typeof value !== "string") fail(`${path}: datetime must be a string`);
  const match = DATETIME_RE.exec(value);
  if (!match) fail(`${path}: invalid datetime ${JSON.stringify(value)}`);
  const days = daysFromCivil(Number(match[1]), Number(match[2]), Number(match[3]));
  const epoch =
    days * 86400 +
    parseClock(match[4]!, match[5]!, match[6]!, path) -
    parseZone(match[8]!, path);
  const outDays = Math.floor(epoch / 86400);
  const secondsOfDay = ((epoch % 86400) + 86400) % 86400;
  const [year, month, day] = civilFromDays(outDays);
  const hours = Math.floor(secondsOfDay / 3600);
  const minutes = Math.floor((secondsOfDay % 3600) / 60);
  const seconds = secondsOfDay % 60;
  return (
    `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}T` +
    `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(seconds, 2)}${normaliseFraction(match[7])}Z`
  );
}

function decodeBase64Url(text: JsonValue, path: string): Uint8Array {
  if (typeof text !== "string") fail(`${path}: bytes must be a base64url string`);
  let raw = text;
  if (raw.includes("=")) {
    const stripped = raw.replace(/=+$/, "");
    const padding = raw.length - stripped.length;
    if (stripped.includes("=") || padding > 2 || raw.length % 4 !== 0) {
      fail(`${path}: invalid base64url padding`);
    }
    raw = stripped;
  }
  if (raw.length % 4 === 1) fail(`${path}: invalid base64url length`);
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of raw) {
    const value = B64URL_INDEX.get(ch);
    if (value === undefined) fail(`${path}: invalid base64url character ${JSON.stringify(ch)}`);
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
      buffer &= (1 << bits) - 1;
    }
  }
  return Uint8Array.from(out);
}

function encodeBase64Url(data: Uint8Array): string {
  let out = "";
  for (let i = 0; i < data.length; i += 3) {
    const chunk = data.slice(i, i + 3);
    let buffer = 0;
    for (const byte of chunk) buffer = (buffer << 8) | byte;
    const bits = chunk.length * 8;
    buffer <<= 24 - bits;
    const chars = Math.ceil(bits / 6);
    for (let j = 0; j < chars; j++) {
      out += B64URL[(buffer >> (18 - 6 * j)) & 0x3f];
    }
  }
  return out;
}

export function canonicalBytesValue(value: JsonValue, path = "$"): string {
  return encodeBase64Url(decodeBase64Url(value, path));
}

export function formatEsNumber(value: number): string {
  if (!Number.isFinite(value)) fail("non-finite number");
  return Object.is(value, -0) ? "0" : String(value);
}

// ---------- JCS string and unknown values ----------

function quote(text: string, path = "$"): string {
  wellFormed(text, path);
  let out = '"';
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    switch (ch) {
      case '"':
        out += '\\"';
        break;
      case "\\":
        out += "\\\\";
        break;
      case "\b":
        out += "\\b";
        break;
      case "\f":
        out += "\\f";
        break;
      case "\n":
        out += "\\n";
        break;
      case "\r":
        out += "\\r";
        break;
      case "\t":
        out += "\\t";
        break;
      default:
        if (code < 0x20) {
          out += `\\u${code.toString(16).padStart(4, "0")}`;
        } else {
          out += ch;
        }
    }
  }
  return out + '"';
}

function sortedEntries(object: JsonObject): ReadonlyArray<readonly [string, JsonValue]> {
  return [...object.entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function numberToText(number: JsonNumber, path: string): string {
  if (number.isInteger) return number.value.toString(10);
  return formatEsNumber(number.value);
}

function encodeUnknown(value: JsonValue, path: string): string {
  if (value === null) return "null";
  if (value === true) return "true";
  if (value === false) return "false";
  if (typeof value === "string") return quote(value, path);
  if (isJsonNumber(value)) return numberToText(value, path);
  if (Array.isArray(value)) {
    return "[" + value.map((item, i) => encodeUnknown(item, `${path}[${i}]`)).join(",") + "]";
  }
  if (value instanceof JsonObject) {
    return (
      "{" +
      sortedEntries(value)
        .map(([key, item]) => `${quote(key, `${path}.<key>`)}:${encodeUnknown(item, `${path}.${key}`)}`)
        .join(",") +
      "}"
    );
  }
  fail(`${path}: unsupported JSON value`);
}

function requireInteger(value: JsonValue, what: string): bigint {
  if (!isJsonNumber(value) || !value.isInteger) {
    fail(`${what} must be an integer`);
  }
  return value.value;
}

function checkI64(integer: bigint, what: string): bigint {
  if (integer < I64_MIN || integer > I64_MAX) {
    fail(`${what} outside signed 64-bit range`);
  }
  return integer;
}

function plainJsonEqual(raw: JsonValue, plain: unknown): boolean {
  if (plain === null || typeof plain === "boolean" || typeof plain === "string") {
    return raw === plain;
  }
  if (typeof plain === "number") {
    if (!isJsonNumber(raw)) return false;
    if (raw.isInteger) return Number(raw.value) === plain && Number.isFinite(plain);
    return raw.value === plain;
  }
  if (Array.isArray(plain)) {
    return (
      Array.isArray(raw) &&
      raw.length === plain.length &&
      raw.every((item, index) => plainJsonEqual(item, plain[index]))
    );
  }
  if (typeof plain === "object") {
    if (!(raw instanceof JsonObject)) return false;
    const keys = Object.keys(plain as Record<string, unknown>);
    if (raw.entries.length !== keys.length) return false;
    return keys.every((key) => {
      const item = raw.get(key);
      return item !== undefined && plainJsonEqual(item, (plain as Record<string, unknown>)[key]);
    });
  }
  return false;
}

// ---------- type-directed encoding ----------

function encodePrimitive(name: PrimitiveName, value: JsonValue, path: string): string {
  switch (name) {
    case "null":
      if (value !== null) fail(`${path}: expected null`);
      return "null";
    case "boolean":
      if (typeof value !== "boolean") fail(`${path}: expected boolean`);
      return value ? "true" : "false";
    case "integer":
      return checkI64(requireInteger(value, `${path} (integer)`), path).toString(10);
    case "number": {
      if (!isJsonNumber(value)) fail(`${path}: expected number`);
      const asNumber = value.isInteger ? Number(value.value) : value.value;
      if (!Number.isFinite(asNumber)) fail(`${path}: non-finite number`);
      return formatEsNumber(asNumber);
    }
    case "decimal":
      return quote(canonicalDecimal(value, path), path);
    case "string":
      if (typeof value !== "string") fail(`${path}: expected string`);
      return quote(value, path);
    case "bytes":
      return quote(canonicalBytesValue(value, path), path);
    case "date":
      return quote(canonicalDate(value, path), path);
    case "time":
      return quote(canonicalTime(value, path), path);
    case "datetime":
      return quote(canonicalDatetime(value, path), path);
    case "duration":
      return checkI64(requireInteger(value, `${path} (duration)`), path).toString(10);
  }
}

function encodeTyped(type: BtsType, value: JsonValue, path: string): string {
  switch (type.kind) {
    case "unknown":
      return encodeUnknown(value, path);
    case "primitive":
      return encodePrimitive(type.name, value, path);
    case "literal":
      if (!plainJsonEqual(value, type.value)) fail(`${path}: value does not match literal`);
      return encodeUnknown(value, path);
    case "enum":
      if (typeof value !== "string" || !type.values.includes(value)) {
        fail(`${path}: value not in enum`);
      }
      return quote(value, path);
    case "array":
      if (!Array.isArray(value)) fail(`${path}: expected array`);
      return "[" + value.map((item, i) => encodeTyped(type.items, item, `${path}[${i}]`)).join(",") + "]";
    case "tuple":
      if (!Array.isArray(value) || value.length !== type.items.length) {
        fail(`${path}: tuple length mismatch`);
      }
      return (
        "[" +
        type.items
          .map((itemType, i) => encodeTyped(itemType, value[i]!, `${path}[${i}]`))
          .join(",") +
        "]"
      );
    case "record": {
      if (!(value instanceof JsonObject)) fail(`${path}: expected record`);
      if (!type.additional_properties) {
        for (const [key] of value.entries) {
          if (!Object.prototype.hasOwnProperty.call(type.properties, key)) {
            fail(`${path}: undeclared record property ${JSON.stringify(key)}`);
          }
        }
      }
      return (
        "{" +
        sortedEntries(value)
          .map(([key, item]) => {
            const propType = Object.prototype.hasOwnProperty.call(type.properties, key)
              ? type.properties[key]!
              : ({ kind: "unknown" } as const);
            return `${quote(key, `${path}.<key>`)}:${encodeTyped(propType, item, `${path}.${key}`)}`;
          })
          .join(",") +
        "}"
      );
    }
    case "map": {
      if (!(value instanceof JsonObject)) fail(`${path}: expected map`);
      return (
        "{" +
        sortedEntries(value)
          .map(
            ([key, item]) =>
              `${quote(key, `${path}.<key>`)}:${encodeTyped(type.values, item, `${path}.${key}`)}`,
          )
          .join(",") +
        "}"
      );
    }
    case "union": {
      if (!(value instanceof JsonObject) || value.entries.length !== 2 || !value.has("variant") || !value.has("value")) {
        fail(`${path}: union value must be {variant, value}`);
      }
      const index = Number(requireInteger(value.get("variant")!, `${path}.variant`));
      if (!Number.isSafeInteger(index) || index < 0 || index >= type.variants.length) {
        fail(`${path}: union variant index out of range`);
      }
      const payload = encodeTyped(type.variants[index]!, value.get("value")!, `${path}.value`);
      return `{"value":${payload},"variant":${index}}`;
    }
  }
}

/** Canonical UTF-8 bytes of a typed BTS value (BENC N-1..N-6). */
export function canonicalBytes(type: BtsType, value: JsonValue): Uint8Array {
  return new TextEncoder().encode(encodeTyped(type, value, "$"));
}

export function canonicalText(type: BtsType, value: JsonValue): string {
  return new TextDecoder().decode(canonicalBytes(type, value));
}

/** BENC definition digest: sha256 over canonical JSON with own top-level digest omitted (N-7). */
export function definitionDigest(definition: JsonValue): string {
  if (!(definition instanceof JsonObject)) fail("definition must be an object");
  const body = new JsonObject(definition.entries.filter(([key]) => key !== "digest"));
  const preimage = encodeUnknown(body, "$");
  return "sha256:" + createHash("sha256").update(preimage, "utf8").digest("hex");
}

/** Helper: convert an ordinary JS JSON value to the raw JsonValue used by the canonicaliser. */
export function rawFromJs(value: unknown): JsonValue {
  return fromJs(value);
}
