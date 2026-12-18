/**
 * BTS value type expressions modelled with Effect Schema.
 *
 * Effect Schema is used for the structural grammar (T-2..T-7). BENC's canonical byte rules
 * are intentionally a separate pure module; Schema encodes typed values, not JCS bytes.
 */

import { Schema } from "effect";

export const PRIMITIVE_NAMES = [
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
] as const;

export type PrimitiveName = (typeof PRIMITIVE_NAMES)[number];

export type PlainJson =
  | null
  | boolean
  | number
  | string
  | ReadonlyArray<PlainJson>
  | { readonly [key: string]: PlainJson };

export interface BtsPrimitive {
  readonly kind: "primitive";
  readonly name: PrimitiveName;
}

export interface BtsArray {
  readonly kind: "array";
  readonly items: BtsType;
}

export interface BtsTuple {
  readonly kind: "tuple";
  readonly items: ReadonlyArray<BtsType>;
}

export interface BtsRecord {
  readonly kind: "record";
  readonly properties: Readonly<Record<string, BtsType>>;
  readonly additional_properties: boolean;
}

export interface BtsMap {
  readonly kind: "map";
  readonly values: BtsType;
}

export interface BtsUnion {
  readonly kind: "union";
  readonly variants: ReadonlyArray<BtsType>;
}

export interface BtsLiteral {
  readonly kind: "literal";
  readonly value: PlainJson;
}

export interface BtsEnum {
  readonly kind: "enum";
  readonly values: ReadonlyArray<string>;
}

export interface BtsUnknown {
  readonly kind: "unknown";
}

export type BtsType =
  | BtsPrimitive
  | BtsArray
  | BtsTuple
  | BtsRecord
  | BtsMap
  | BtsUnion
  | BtsLiteral
  | BtsEnum
  | BtsUnknown;

const PrimitiveNameSchema = Schema.Literals(PRIMITIVE_NAMES);

export const BtsTypeSchema: Schema.Codec<BtsType, BtsType, never, never> = Schema.suspend(
  (): Schema.Codec<BtsType, BtsType, never, never> =>
    Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("primitive"),
      name: PrimitiveNameSchema,
    }),
    Schema.Struct({
      kind: Schema.Literal("array"),
      items: BtsTypeSchema,
    }),
    Schema.Struct({
      kind: Schema.Literal("tuple"),
      items: Schema.Array(BtsTypeSchema),
    }),
    Schema.Struct({
      kind: Schema.Literal("record"),
      properties: Schema.Record(Schema.String, BtsTypeSchema),
      additional_properties: Schema.Boolean,
    }),
    Schema.Struct({
      kind: Schema.Literal("map"),
      values: BtsTypeSchema,
    }),
    Schema.Struct({
      kind: Schema.Literal("union"),
      variants: Schema.Array(BtsTypeSchema),
    }),
    Schema.Struct({
      kind: Schema.Literal("literal"),
      value: Schema.Json,
    }),
    Schema.Struct({
      kind: Schema.Literal("enum"),
      values: Schema.Array(Schema.String),
    }),
      Schema.Struct({
        kind: Schema.Literal("unknown"),
      }),
    ]),
) as Schema.Codec<BtsType, BtsType, never, never>;

function validateSemantics(type: BtsType): void {
  switch (type.kind) {
    case "primitive":
    case "unknown":
    case "literal":
      return;
    case "array":
      validateSemantics(type.items);
      return;
    case "map":
      validateSemantics(type.values);
      return;
    case "tuple":
      for (const item of type.items) validateSemantics(item);
      return;
    case "record":
      for (const property of Object.values(type.properties)) validateSemantics(property);
      return;
    case "union":
      if (type.variants.length === 0) {
        throw new Error("union must have one or more variants");
      }
      for (const variant of type.variants) validateSemantics(variant);
      return;
    case "enum": {
      if (type.values.length === 0) {
        throw new Error("enum must list at least one value");
      }
      if (new Set(type.values).size !== type.values.length) {
        throw new Error("enum values must be unique");
      }
      return;
    }
  }
}

/** Parse and validate a BTS type expression (T-2..T-7). */
export function parseBtsType(input: unknown): BtsType {
  const decoded = Schema.decodeUnknownSync(BtsTypeSchema)(input, { onExcessProperty: "error" });
  validateSemantics(decoded);
  return decoded;
}

/** Type guard for primitive names. */
export function isPrimitiveName(name: string): name is PrimitiveName {
  return (PRIMITIVE_NAMES as ReadonlyArray<string>).includes(name);
}
