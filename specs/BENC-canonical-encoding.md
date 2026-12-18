# BENC — Blockies Canonical Encoding

**Version:** 0.1.0-draft
**Status:** Proposed. Normative once ratified.
**Derived from:** decisions 0005 (D-020), 0015 (D-070); `schema/blockies-0.schema.json`.
**Depends on:** BTS (value types and equality).

## 1. Normative language

Requirements are numbered `N-n`. BENC defines the byte form used for digests. It does not change
value equality (T-18): equal BTS values MUST have identical canonical bytes, and different BTS
values MUST differ.

## 2. Canonical value form

**N-1.** A BTS value is first mapped to its canonical JSON data form by type:

- `null`, `boolean`, `string` unchanged; strings are NOT Unicode-normalised (T-18).
- `integer` and finite `number`: JSON number with no `-0` (zero is `0`); non-finite numbers are
  invalid. JSON serialisation follows N-4.
- `decimal`: canonical decimal string with no leading `+`, no exponent, no trailing fractional
  zeros, and `-0` canonicalised to `0`; e.g. `"12.50"` → `"12.5"`.
- `bytes`: base64url without padding.
- `date`: `YYYY-MM-DD`.
- `time`: UTC-normalised time-of-day `HH:MM:SS[.fff]Z` (offsets converted to UTC modulo 24 hours;
  fractional trailing zeros stripped).
- `datetime`: UTC-normalised RFC 3339 instant `YYYY-MM-DDTHH:MM:SS[.fff]Z` (equivalent offsets
  produce identical bytes).
- `duration`: integer milliseconds.
- `array`, `tuple`: JSON arrays with elements canonicalised in order.
- `record`: JSON object with canonicalised property values; absent properties are omitted, and
  `null` remains a present `null` property.
- `map`: JSON object with canonicalised values; key order is normalised by N-4.
- `union`: JSON object `{ "variant": <0-based index>, "value": <canonical variant value> }`.
- `literal`, `enum`: the literal value / string.
- `unknown`: canonical JSON data form of the JSON value using N-4 with no type-specific
  normalisation.

**N-2.** Type-directed normalisation happens before JSON serialisation. Two values equal under
T-18 MUST produce the same canonical data form; statuses (`unavailable`, `stalled`, `error`) are
not values and have no canonical value form.

**N-3.** Canonical encoding MUST be injective over values of a declared type up to T-18 equality
and MUST be idempotent: `canon(canon_value) = canon_value`.

## 3. JSON bytes

**N-4.** The canonical byte sequence is the JSON Canonicalization Scheme (RFC 8785 / JCS) serialisation
of the canonical data form: UTF-8, no insignificant whitespace, object keys sorted by UTF-16 code
unit order, ECMAScript number formatting, minimal string escaping. Strings are not Unicode
normalised.

**N-5.** Duplicate object keys in input are invalid; parsers MUST reject them rather than choose
one. Map keys MUST be strings; map key order in input is irrelevant.

**N-6.** Canonical bytes contain no trailing newline. Encoders and decoders MUST agree byte for
byte; a decoder receiving non-canonical bytes for a digest input MAY accept them only if it
re-canonicalises before hashing.

## 4. Definition digests

**N-7.** A definition digest is `sha256:` followed by lowercase hexadecimal SHA-256 of the
canonical bytes of the definition object with its own top-level `digest` property omitted.
Nested `DefRef` digests are retained.

**N-8.** This rule applies to `Blueprint`, `ProcessDefinition`, and `CompositeDefinition`
embedded or published. The digest field is a commitment to the definition content; an
implementation MUST NOT compute the digest over a form that includes the digest field itself.

**N-9.** A reference digest comparison is bytewise after lowercase normalization of the hex
digits. Digest mismatch rejects at load/attach/instantiate (D-069); an implementation MUST NOT
silently resolve a different version or recompute a stored definition's digest to match a
reference.

## 5. Vectors

**N-10.** Minimum normalisation vectors:

| Input value / type | Canonical data form |
|---|---|
| `"12.50"` as `decimal` | `"12.5"` |
| `"-0"` as `decimal` | `"0"` |
| `{ "b": 1, "a": 2 }` as `record` or `map` | `{ "a": 2, "b": 1 }` (JCS key order) |
| `2025-01-01T02:00:00+02:00` as `datetime` | `2025-01-01T00:00:00Z` |
| `{ "variant": 0, "value": true }` as `union` | `{"variant":0,"value":true}` |
| `{ "a": null }` vs `{}` as `record` | `{"a":null}` vs `{}` (distinct) |
| bytes `[0xfb, 0xff]` | `"-_8"` (base64url, unpadded) |

**N-11.** Digest test vectors should cover each definition kind, field order permutations, and
non-ASCII strings; they are part of the conformance suite.

## 6. Conformance

An implementation claiming BENC conformance MUST: implement BTS canonical data forms, JCS bytes,
duplicate-key rejection, definition digest preimage rules, and the normalisation vectors; and
reject non-canonical/invalid inputs at boundaries as specified.

## 7. Not owned here

Type grammar and equality (BTS). Schema shape (BCM/schema). Whether a World stores a digest of
itself (not part of 0.x document shape).
