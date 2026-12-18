# BTS — Blockies Value Type System

**Version:** 0.1.0-draft
**Status:** Proposed. Normative once ratified.
**Derived from:** decisions 0005 (D-020), 0014, 0015; `schema/0001-minimal-model.md`.
**Depends on:** BCM (entities, validation passes).

## 1. Normative language

Requirements are numbered `T-n`. Value types are not Blueprints: a value type describes the shape
of a value; a Blueprint describes a Blockie.

## 2. Type expressions

A value type is a closed JSON expression.

**T-1.** The primitive type names are `null`, `boolean`, `integer`, `number`, `decimal`,
`string`, `bytes`, `date`, `time`, `datetime`, and `duration`.

**T-2.** A primitive type expression is `{ "kind": "primitive", "name": <primitive> }`.

**T-3.** A composite type expression is exactly one of:

```ts
type BtsType =
  | { kind: "primitive"; name: PrimitiveName }
  | { kind: "array"; items: BtsType }
  | { kind: "tuple"; items: BtsType[] }
  | { kind: "record"; properties: Record<string, BtsType>; additional_properties: boolean }
  | { kind: "map"; values: BtsType }
  | { kind: "union"; variants: BtsType[] }
  | { kind: "literal"; value: BtsValue }
  | { kind: "enum"; values: string[] }
  | { kind: "unknown" };
```

**T-4.** `unknown` accepts any JSON value; it must be narrowed before semantic operations that
require a concrete type. Type expressions with unknown `kind`, missing required fields, duplicate
enum values, or non-finite numeric literals are invalid and reject the document.

**T-5.** A `record` with `additional_properties: false` accepts only its declared keys. Absent
properties and properties explicitly set to `null` are different values.

**T-6.** A `union` has one or more variants and is untagged in source syntax; a union value is
encoded as `{ "variant": <0-based index>, "value": <variant value> }`. A union whose variants are
not uniquely decodable at a given value is a validation error at authoring.

**T-7.** A `literal` type accepts exactly its declared value; an `enum` accepts exactly the listed
strings.

## 3. Values and wire encoding

**T-8.** A value of a primitive type is encoded as follows:

| Type | Encoding |
|---|---|
| `null` | JSON `null` |
| `boolean` | JSON `true` / `false` |
| `integer` | JSON number with no fractional part, within the signed 64-bit range |
| `number` | finite JSON number (IEEE-754 binary64 semantics); `-0` equals `0` |
| `decimal` | canonical decimal string: optional `-`, digits, optional `.` and digits; no exponent, no leading plus, no trailing fractional zeros, `-0` canonicalises to `0` |
| `string` | JSON string; exact scalar sequence, no Unicode normalisation |
| `bytes` | base64url string without padding |
| `date` | `YYYY-MM-DD` |
| `time` | `HH:MM:SS` with optional fractional seconds and `Z` or offset |
| `datetime` | RFC 3339 instant string |
| `duration` | integer milliseconds |

**T-9.** Arrays and tuples encode as JSON arrays; tuple length must match exactly. Records encode
as JSON objects keyed by property name. Maps encode as JSON objects with string keys; key order is
insignificant for value equality but canonical encoding sorts keys (BENC). Unions encode as
specified in T-6.

**T-10.** The runtime repertoire of a port is a value or a non-value status: `available`,
`unavailable`, `stalled`, or `error` (BVS). A non-value status is never encoded as a value of a
user type and never coerced into one.

**T-11.** State or configuration that fails to validate against its declared type rejects the
document or step result (BCM C-51, BPS P-6). Values are never coerced, defaulted, truncated, or
partially applied.

## 4. Assignability

Assignability is directional: `S <: T` means every value of type `S` is accepted by target `T`.

**T-12.** Assignability is reflexive and transitive. `null <: null`; `integer <: number`;
`integer <: decimal`; `boolean <: boolean`; string-like primitives (`string`, `bytes`, `date`,
`time`, `datetime`, `duration`) are assignable only to themselves. `number` is not assignable to
`integer` or `decimal`, and `decimal` is not assignable to `number`.

**T-13.** A `literal` type is assignable to the type of its literal value, and a value's literal
type is assignable to that type. An `enum` is assignable to `string` and to a union containing its
values.

**T-14.** `S[] <: T[]` iff `S <: T`. Tuple assignability requires equal length and element-wise
assignability. `map<S> <: map<T>` iff `S <: T`.

**T-15.** Record `S <: T` iff every property required by `T` exists in `S` with a property type
assignable to `T`'s, and if `T.additional_properties` is `false`, `S` declares no extra
properties (or also closes its record and its keys are a subset). Property order is irrelevant.

**T-16.** `S <: union(V...)` iff `S <: V` for at least one variant. `union(S...) <: T` iff every
`S <: T`. `unknown` is a top type: every type is assignable to `unknown`, and `unknown` is
assignable only to `unknown` (narrowing is a runtime type check).

**T-17.** A port connection, alias assertion, fold selection, and step/effect value must satisfy
assignability in the direction the value flows. An alias type MUST NOT widen the child port's
contract (BCS S-37).

## 5. Equality

**T-18.** Equality is typed and evaluated between values of the same declared type; comparing
across types is a validation error. Equality gates propagation and generation-change detection
(D-020).

| Type | Equal when |
|---|---|
| `null`, `boolean` | identical |
| `integer`, `number` | numerically equal; `-0` equals `0` |
| `decimal` | numerically equal; scale is representation metadata (`"12.50"` equals `"12.5"`) |
| `string` | exact scalar sequence, no Unicode normalisation |
| `bytes` | same byte sequence |
| `date`, `time` | same calendar date / time-of-day value |
| `datetime` | same instant (offsets normalised) |
| `duration` | same integer milliseconds |
| `array`, `tuple` | element-wise, order significant |
| `record` | property-wise; absent ≠ `null` |
| `map` | key-wise, key order insignificant |
| `union`, `literal`, `enum` | underlying variant/literal value |
| `unknown` | structural over the serialised form |

**T-19.** Status changes always propagate, even when a value is unchanged: any transition among
`available`, `unavailable`, `stalled`, and `error` is observable.

## 6. Validation passes

**T-20.** Structural/type-expression validation belongs to the cross-reference pass of BCM C-48.
Type mismatch on stored Blockie state or config rejects the document (C-51). Step state is
validated after every step; failure is a contract violation (BPS P-6/P-25).

## 7. Conformance

An implementation claiming BTS conformance MUST: parse and reject malformed type expressions;
validate values without coercion; implement the equality table including decimal and datetime
equivalence; implement directional assignability; keep non-value statuses outside user values;
and pass the BTS vectors in the conformance suite.

## 8. Not owned here

Canonical byte encoding and digest computation (BENC). Compute evaluation and status propagation
(BVS). Blueprint structure and ports (BCM/BPS).
