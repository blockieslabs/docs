/**
 * Strict JSON parser and raw JSON DOM for BENC.
 *
 * JavaScript's JSON.parse cannot be used at this boundary: it silently accepts duplicate
 * object keys, cannot preserve integers outside the safe range, and allows unpaired UTF-16
 * surrogates. The parser keeps integer literals as bigint and rejects duplicates, lone
 * surrogates, and non-finite numbers.
 */

export type JsonNumber =
  | { readonly isInteger: true; readonly value: bigint }
  | { readonly isInteger: false; readonly value: number };

export class JsonObject {
  readonly entries: ReadonlyArray<readonly [string, JsonValue]>;

  constructor(entries: ReadonlyArray<readonly [string, JsonValue]>) {
    this.entries = entries;
  }

  get(key: string): JsonValue | undefined {
    for (const [name, value] of this.entries) {
      if (name === key) return value;
    }
    return undefined;
  }

  has(key: string): boolean {
    return this.entries.some(([name]) => name === key);
  }
}

export type JsonValue =
  | null
  | boolean
  | string
  | JsonNumber
  | ReadonlyArray<JsonValue>
  | JsonObject;

export class JsonParseError extends Error {
  readonly position: number;

  constructor(message: string, position: number) {
    super(`${message} at offset ${position}`);
    this.name = "JsonParseError";
    this.position = position;
  }
}

export class JsonShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JsonShapeError";
  }
}

export function isJsonNumber(value: JsonValue): value is JsonNumber {
  return (
    typeof value === "object" &&
    value !== null &&
    !(value instanceof JsonObject) &&
    !Array.isArray(value) &&
    "value" in value &&
    "isInteger" in value
  );
}

export function isJsonObject(value: JsonValue): value is JsonObject {
  return value instanceof JsonObject;
}

function codeUnitIsHigh(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function codeUnitIsLow(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

export function assertWellFormedString(text: string, path: string): void {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (codeUnitIsHigh(code)) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (!codeUnitIsLow(next)) {
        throw new JsonParseError(`${path}: lone high surrogate`, i);
      }
      i++;
    } else if (codeUnitIsLow(code)) {
      throw new JsonParseError(`${path}: lone low surrogate`, i);
    }
  }
}

class Parser {
  private index = 0;

  constructor(private readonly text: string) {}

  parse(): JsonValue {
    this.skipWhitespace();
    const value = this.parseValue();
    this.skipWhitespace();
    if (this.index !== this.text.length) {
      throw new JsonParseError("unexpected trailing characters", this.index);
    }
    return value;
  }

  private skipWhitespace(): void {
    while (this.index < this.text.length) {
      const ch = this.text.charCodeAt(this.index);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        this.index++;
      } else {
        break;
      }
    }
  }

  private parseValue(): JsonValue {
    if (this.index >= this.text.length) {
      throw new JsonParseError("unexpected end of input", this.index);
    }
    const ch = this.text[this.index];
    switch (ch) {
      case "{":
        return this.parseObject();
      case "[":
        return this.parseArray();
      case '"':
        return this.parseString();
      case "t":
        this.expectKeyword("true");
        return true;
      case "f":
        this.expectKeyword("false");
        return false;
      case "n":
        this.expectKeyword("null");
        return null;
      default:
        if (ch === "-" || (ch !== undefined && ch >= "0" && ch <= "9")) {
          return this.parseNumber();
        }
        throw new JsonParseError(`unexpected character ${JSON.stringify(ch)}`, this.index);
    }
  }

  private expectKeyword(keyword: string): void {
    if (!this.text.startsWith(keyword, this.index)) {
      throw new JsonParseError(`expected ${keyword}`, this.index);
    }
    this.index += keyword.length;
  }

  private parseObject(): JsonObject {
    this.index++; // {
    this.skipWhitespace();
    const entries: Array<readonly [string, JsonValue]> = [];
    const seen = new Set<string>();
    if (this.text[this.index] === "}") {
      this.index++;
      return new JsonObject(entries);
    }
    for (;;) {
      this.skipWhitespace();
      if (this.text[this.index] !== '"') {
        throw new JsonParseError("expected object key string", this.index);
      }
      const keyPosition = this.index;
      const key = this.parseString();
      if (seen.has(key)) {
        throw new JsonParseError(`duplicate object key ${JSON.stringify(key)}`, keyPosition);
      }
      seen.add(key);
      this.skipWhitespace();
      if (this.text[this.index] !== ":") {
        throw new JsonParseError("expected ':' after object key", this.index);
      }
      this.index++;
      this.skipWhitespace();
      entries.push([key, this.parseValue()]);
      this.skipWhitespace();
      const ch = this.text[this.index];
      if (ch === ",") {
        this.index++;
        continue;
      }
      if (ch === "}") {
        this.index++;
        return new JsonObject(entries);
      }
      throw new JsonParseError("expected ',' or '}' in object", this.index);
    }
  }

  private parseArray(): ReadonlyArray<JsonValue> {
    this.index++; // [
    this.skipWhitespace();
    const items: JsonValue[] = [];
    if (this.text[this.index] === "]") {
      this.index++;
      return items;
    }
    for (;;) {
      this.skipWhitespace();
      items.push(this.parseValue());
      this.skipWhitespace();
      const ch = this.text[this.index];
      if (ch === ",") {
        this.index++;
        continue;
      }
      if (ch === "]") {
        this.index++;
        return items;
      }
      throw new JsonParseError("expected ',' or ']' in array", this.index);
    }
  }

  private parseString(): string {
    this.index++; // opening quote
    let out = "";
    for (;;) {
      if (this.index >= this.text.length) {
        throw new JsonParseError("unterminated string", this.index);
      }
      const ch = this.text[this.index]!;
      const code = ch.charCodeAt(0);
      if (ch === '"') {
        this.index++;
        return out;
      }
      if (code < 0x20) {
        throw new JsonParseError("unescaped control character in string", this.index);
      }
      if (ch !== "\\") {
        out += ch;
        this.index++;
        continue;
      }
      this.index++;
      if (this.index >= this.text.length) {
        throw new JsonParseError("unterminated escape", this.index);
      }
      const escape = this.text[this.index]!;
      this.index++;
      switch (escape) {
        case '"':
          out += '"';
          break;
        case "\\":
          out += "\\";
          break;
        case "/":
          out += "/";
          break;
        case "b":
          out += "\b";
          break;
        case "f":
          out += "\f";
          break;
        case "n":
          out += "\n";
          break;
        case "r":
          out += "\r";
          break;
        case "t":
          out += "\t";
          break;
        case "u": {
          const unit = this.parseHex4();
          if (codeUnitIsHigh(unit)) {
            if (this.text[this.index] !== "\\" || this.text[this.index + 1] !== "u") {
              throw new JsonParseError("lone high surrogate escape", this.index);
            }
            this.index += 2;
            const low = this.parseHex4();
            if (!codeUnitIsLow(low)) {
              throw new JsonParseError("high surrogate not followed by low surrogate", this.index);
            }
            out += String.fromCodePoint(((unit - 0xd800) << 10) + (low - 0xdc00) + 0x10000);
          } else if (codeUnitIsLow(unit)) {
            throw new JsonParseError("lone low surrogate escape", this.index);
          } else {
            out += String.fromCharCode(unit);
          }
          break;
        }
        default:
          throw new JsonParseError(`invalid escape \\${escape}`, this.index);
      }
    }
  }

  private parseHex4(): number {
    if (this.index + 4 > this.text.length) {
      throw new JsonParseError("incomplete unicode escape", this.index);
    }
    const hex = this.text.slice(this.index, this.index + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
      throw new JsonParseError("invalid unicode escape", this.index);
    }
    this.index += 4;
    return Number.parseInt(hex, 16);
  }

  private parseNumber(): JsonNumber {
    const start = this.index;
    if (this.text[this.index] === "-") this.index++;
    if (this.text[this.index] === "0") {
      this.index++;
      const next = this.text[this.index];
      if (next !== undefined && next >= "0" && next <= "9") {
        throw new JsonParseError("leading zeros are not allowed", this.index);
      }
    } else if (this.text[this.index] !== undefined && this.text[this.index]! >= "1" && this.text[this.index]! <= "9") {
      while (this.text[this.index] !== undefined && this.text[this.index]! >= "0" && this.text[this.index]! <= "9") {
        this.index++;
      }
    } else {
      throw new JsonParseError("invalid number", this.index);
    }
    let isInteger = true;
    if (this.text[this.index] === ".") {
      isInteger = false;
      this.index++;
      if (this.text[this.index] === undefined || this.text[this.index]! < "0" || this.text[this.index]! > "9") {
        throw new JsonParseError("expected digit after decimal point", this.index);
      }
      while (this.text[this.index] !== undefined && this.text[this.index]! >= "0" && this.text[this.index]! <= "9") {
        this.index++;
      }
    }
    if (this.text[this.index] === "e" || this.text[this.index] === "E") {
      isInteger = false;
      this.index++;
      if (this.text[this.index] === "+" || this.text[this.index] === "-") this.index++;
      if (this.text[this.index] === undefined || this.text[this.index]! < "0" || this.text[this.index]! > "9") {
        throw new JsonParseError("expected exponent digits", this.index);
      }
      while (this.text[this.index] !== undefined && this.text[this.index]! >= "0" && this.text[this.index]! <= "9") {
        this.index++;
      }
    }
    const raw = this.text.slice(start, this.index);
    if (isInteger) {
      return { isInteger: true, value: BigInt(raw) };
    }
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      throw new JsonParseError("non-finite number", start);
    }
    return { isInteger: false, value };
  }
}

/** Parse JSON text strictly. Throws JsonParseError on any violation. */
export function parseJsonStrict(text: string): JsonValue {
  return new Parser(text).parse();
}

/** Build a JsonValue from an ordinary JavaScript value. Used by tests and generated fixtures. */
export function fromJs(value: unknown, path = "$"): JsonValue {
  if (value === null) return null;
  if (typeof value === "boolean" || typeof value === "string") {
    if (typeof value === "string") assertWellFormedString(value, path);
    return value;
  }
  if (typeof value === "bigint") return { isInteger: true, value };
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new JsonShapeError(`${path}: non-finite number`);
    }
    if (Number.isInteger(value) && Number.isSafeInteger(value)) {
      return { isInteger: true, value: BigInt(value) };
    }
    return { isInteger: false, value };
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => fromJs(item, `${path}[${index}]`));
  }
  if (typeof value === "object" && value !== null) {
    const entries: Array<readonly [string, JsonValue]> = [];
    for (const [key, item] of Object.entries(value)) {
      assertWellFormedString(key, `${path}.<key>`);
      entries.push([key, fromJs(item, `${path}.${key}`)]);
    }
    return new JsonObject(entries);
  }
  throw new JsonShapeError(`${path}: unsupported JSON value ${typeof value}`);
}

/** Convert raw JSON to ordinary JavaScript values (safe integers as number, larger ints as bigint). */
export function toJs(value: JsonValue): unknown {
  if (isJsonNumber(value)) {
    if (value.isInteger) {
      return value.value >= BigInt(Number.MIN_SAFE_INTEGER) && value.value <= BigInt(Number.MAX_SAFE_INTEGER)
        ? Number(value.value)
        : value.value;
    }
    return value.value;
  }
  if (Array.isArray(value)) return value.map(toJs);
  if (value instanceof JsonObject) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of value.entries) out[key] = toJs(item);
    return out;
  }
  return value;
}

export function getRequiredField(object: JsonObject, key: string, what: string): JsonValue {
  const value = object.get(key);
  if (value === undefined) {
    throw new JsonShapeError(`${what}: missing required field ${JSON.stringify(key)}`);
  }
  return value;
}

export function getStringField(object: JsonObject, key: string, what: string): string {
  const value = getRequiredField(object, key, what);
  if (typeof value !== "string") {
    throw new JsonShapeError(`${what}: field ${JSON.stringify(key)} must be a string`);
  }
  return value;
}

export function getArrayField(object: JsonObject, key: string, what: string): ReadonlyArray<JsonValue> {
  const value = getRequiredField(object, key, what);
  if (!Array.isArray(value)) {
    throw new JsonShapeError(`${what}: field ${JSON.stringify(key)} must be an array`);
  }
  return value;
}
