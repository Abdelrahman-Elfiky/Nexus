/**
 * Validator for the restricted JSON Schema subset used by protocol/contracts/v1. The schema files are
 * normative; this and the Dart implementation must accept exactly the same documents. A schema using
 * a keyword that is not implemented here is an error, never silently ignored.
 */
export type Schema = Record<string, unknown>;
export type SchemaRegistry = Record<string, Schema>;

export const SUPPORTED_KEYWORDS = [
  "$id", "$defs", "$ref", "oneOf", "type", "const", "enum", "minLength", "maxLength", "pattern", "minimum", "maximum",
  "items", "minItems", "maxItems", "uniqueItems", "properties", "required", "additionalProperties", "propertyNames", "maxProperties",
] as const;

export class SchemaError extends Error {}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Throws if the schema (recursively) uses anything outside the supported subset. */
export function assertSupportedSchema(schema: unknown): void {
  if (!isObject(schema)) throw new SchemaError("schema must be an object");
  for (const k of Object.keys(schema)) if (!(SUPPORTED_KEYWORDS as readonly string[]).includes(k)) throw new SchemaError(`unsupported keyword ${k}`);
  for (const k of ["items", "propertyNames", "additionalProperties"]) if (isObject(schema[k])) assertSupportedSchema(schema[k]);
  for (const k of ["properties", "$defs"]) if (isObject(schema[k])) Object.values(schema[k] as Schema).forEach(assertSupportedSchema);
  if (Array.isArray(schema.oneOf)) schema.oneOf.forEach(assertSupportedSchema);
}

function typeMatches(type: unknown, v: unknown): boolean {
  switch (type) {
    case "object": return isObject(v);
    case "array": return Array.isArray(v);
    case "string": return typeof v === "string";
    case "boolean": return typeof v === "boolean";
    case "number": return typeof v === "number" && Number.isFinite(v);
    case "integer": return typeof v === "number" && Number.isFinite(v) && Math.floor(v) === v;
    default: throw new SchemaError(`unsupported type ${String(type)}`);
  }
}

/** Returns the path of the first violation, or undefined when the value is valid. */
export function schemaViolation(value: unknown, schema: Schema, registry: SchemaRegistry = {}, root: Schema = schema, path = "$"): string | undefined {
  if (typeof schema.$ref === "string") {
    const ref = schema.$ref;
    const local = ref.startsWith("#/$defs/");
    const target = local ? (root.$defs as SchemaRegistry | undefined)?.[ref.slice(8)] : registry[ref];
    if (!target) throw new SchemaError(`unknown $ref ${ref}`);
    return schemaViolation(value, target, registry, local ? root : target, path);
  }
  if (Array.isArray(schema.oneOf)) {
    const ok = (schema.oneOf as Schema[]).filter((s) => schemaViolation(value, s, registry, root, path) === undefined).length;
    if (ok !== 1) return path;
  }
  if (has(schema, "type") && !typeMatches(schema.type, value)) return path;
  if (has(schema, "const") && value !== schema.const) return path;
  if (Array.isArray(schema.enum) && !(schema.enum as unknown[]).includes(value)) return path;
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) return path;
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) return path;
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(value)) return path;
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) return path;
    if (typeof schema.maximum === "number" && value > schema.maximum) return path;
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) return path;
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) return path;
    if (schema.uniqueItems === true && new Set(value.map((x) => JSON.stringify(x))).size !== value.length) return path;
    if (isObject(schema.items)) {
      for (let i = 0; i < value.length; i++) {
        const bad = schemaViolation(value[i], schema.items, registry, root, `${path}[${i}]`);
        if (bad) return bad;
      }
    }
  }
  if (isObject(value)) {
    const keys = Object.keys(value);
    if (typeof schema.maxProperties === "number" && keys.length > schema.maxProperties) return path;
    for (const r of (schema.required as string[] | undefined) ?? []) if (!has(value, r)) return `${path}.${r}`;
    const props = (schema.properties ?? {}) as Record<string, Schema>;
    for (const k of keys) {
      if (isObject(schema.propertyNames) && schemaViolation(k, schema.propertyNames, registry, root, path)) return `${path}.${k}`;
      const sub = has(props, k) ? props[k] : isObject(schema.additionalProperties) ? schema.additionalProperties : undefined;
      if (sub) {
        const bad = schemaViolation(value[k], sub, registry, root, `${path}.${k}`);
        if (bad) return bad;
      } else if (schema.additionalProperties === false) return `${path}.${k}`;
    }
  }
  return undefined;
}
