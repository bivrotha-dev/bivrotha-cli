import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// JSON Schema subset used by the registry (spec 6.2): object/string/integer/number/boolean/array, enum, required.
export interface Schema {
  type?: "object" | "string" | "integer" | "number" | "boolean" | "array";
  title?: string;
  description?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  enum?: (string | number)[];
  format?: string;
  /** EV-59: the value constraints the registry checks; the emitters keep them as written. */
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minItems?: number;
  maxItems?: number;
  /** EV-55: the registry type of a field that has no JSON Schema form of its own (quantity, duration ...). */
  "x-bv-type"?: string;
  "x-bv-of"?: unknown;
  additionalProperties?: boolean;
  "x-version"?: string;
  /** EV-60: the event or attribute is on its way out; the emitters write a @deprecated note. */
  deprecated?: boolean;
  "x-bv-sunset"?: string;
  "x-bv-replacement"?: string;
  /** EV-51: the money field counts toward this revenue stream. */
  "x-bv-revenue"?: { stream: string };
}

/** The doc line of a field that feeds a revenue stream (EV-51), for the emitters. */
export const revenueNote = (s: Schema): string | undefined =>
  s["x-bv-revenue"] ? `Counts as revenue in the stream ${s["x-bv-revenue"].stream}.` : undefined;

/** What GET /schemas says of a deprecated event or attribute (EV-60). */
export interface RowDeprecation {
  since?: string;
  sunset?: string;
  replacement?: string;
}

/** `d` as the JSON Schema keywords of a deprecation. */
export const deprecationKeywords = (d: RowDeprecation): Schema => ({
  deprecated: true,
  ...(d.sunset ? { "x-bv-sunset": d.sunset } : {}),
  ...(d.replacement ? { "x-bv-replacement": d.replacement } : {}),
});

/** The note of a deprecated node, for a doc comment: "Use X instead. Stops being accepted after 2027-03-01." */
export function deprecationNote(s: Schema): string | undefined {
  if (!s.deprecated) return undefined;
  const use = s["x-bv-replacement"] ? `Use ${s["x-bv-replacement"]} instead.` : "";
  const sunset = s["x-bv-sunset"]
    ? `Stops being accepted after ${s["x-bv-sunset"].slice(0, 10)}.`
    : "";
  return [use, sunset].filter(Boolean).join(" ") || "This is deprecated.";
}

/** EV-63: the reserved title of the trait plan, the schema of the traits on identify and traits. */
export const TRAITS = "traits";

/** A row of GET /api/v1/schemas. */
export interface RegistryRow {
  eventName: string;
  version: number;
  status?: string;
  jsonSchema: Schema;
  /** EV-60: the event's deprecation, and the deprecated attributes. */
  deprecated?: RowDeprecation | null;
  deprecatedFields?: Record<string, RowDeprecation>;
}

/** The event's own deprecation and each deprecated attribute, as the keywords `deprecated`, `x-bv-sunset` and `x-bv-replacement` (EV-60). */
function withDeprecations(s: Schema, r: RegistryRow): Schema {
  const props = s.properties
    ? Object.fromEntries(
        Object.entries(s.properties).map(([k, v]) => {
          const d = r.deprecatedFields?.[k];
          return [k, d ? { ...v, ...deprecationKeywords(d) } : v];
        }),
      )
    : undefined;
  return {
    ...s,
    ...(props ? { properties: props } : {}),
    ...(r.deprecated ? deprecationKeywords(r.deprecated) : {}),
  };
}

/**
 * The management API's schema list (rows, `{schemas}` / `{items}`, or bare schemas with `title`) to
 * one schema per event: the latest version, sorted by name. Same rule as `fromRegistry` of
 * `@bivrotha/sdk/codegen`, so both read the registry alike.
 */
export function registryToSchemas(res: unknown): Schema[] {
  const o = res as {
    schemas?: unknown;
    items?: unknown;
    $defs?: Record<string, Schema>;
    "x-bv-traits"?: Schema;
    events?: unknown;
  } | null;
  // EV-64: the tracking-plan bundle (GET /schemas/bundle): each $defs entry is an event's schema,
  // `x-bv-traits` the trait plan, which the emitters know by the title `traits`
  if (o?.$defs && typeof o.$defs === "object")
    return registryToSchemas([
      ...Object.entries(o.$defs).map(([title, d]) => ({ ...d, title })),
      ...(o["x-bv-traits"] ? [{ ...o["x-bv-traits"], title: TRAITS }] : []),
    ]);
  if (o?.events && typeof o.events === "object" && !Array.isArray(o.events))
    throw new Error("a bundle in the registry format holds field lists: fetch format=jsonschema");
  const rows = Array.isArray(res) ? res : (o?.schemas ?? o?.items);
  if (!Array.isArray(rows)) throw new Error("registry response must be an array of schemas");
  const latest = new Map<string, { v: number; s: Schema }>();
  for (const r of rows as (RegistryRow | Schema)[]) {
    const row =
      "eventName" in r
        ? { v: r.version, s: withDeprecations({ ...r.jsonSchema, title: r.eventName }, r) }
        : { v: 0, s: r };
    const name = row.s.title;
    if (!name) continue;
    const cur = latest.get(name);
    if (!cur || row.v >= cur.v) latest.set(name, { v: row.v, s: { type: "object", ...row.s } });
  }
  const out = [...latest.values()].map((x) => x.s);
  return out.sort((a, b) => (a.title ?? "").localeCompare(b.title ?? ""));
}

const TYPES = ["object", "string", "integer", "number", "boolean", "array"];
export const MAX_DEPTH = 8;
/** The longest `pattern` the registry takes. */
export const MAX_PATTERN = 256;

/** The bounds of a schema that cannot hold (EV-59), the same refusals the registry makes. */
function constraintErrors(o: Schema, path: string): string[] {
  const errs: string[] = [];
  const pairs = [
    ["minimum", "maximum"],
    ["minLength", "maxLength"],
    ["minItems", "maxItems"],
  ] as const;
  for (const [lo, hi] of pairs) {
    const a = o[lo];
    const b = o[hi];
    if (a !== undefined && b !== undefined && a > b) errs.push(`${path}: ${lo} is above ${hi}`);
  }
  if (o.pattern !== undefined) {
    if (o.pattern.length > MAX_PATTERN) errs.push(`${path}: pattern is longer than ${MAX_PATTERN}`);
    try {
      new RegExp(o.pattern);
    } catch {
      errs.push(`${path}: pattern does not compile`);
    }
  }
  return errs;
}

export function validateSchema(s: unknown, path = "$", depth = 1): string[] {
  const errs: string[] = [];
  if (typeof s !== "object" || s === null || Array.isArray(s)) return [`${path}: not an object`];
  const o = s as Schema;
  if (depth > MAX_DEPTH) return [`${path}: nesting deeper than ${MAX_DEPTH}`];
  if (!o.type || !TYPES.includes(o.type)) errs.push(`${path}: unsupported or missing type`);
  if (o.enum && (!Array.isArray(o.enum) || o.enum.length === 0)) errs.push(`${path}: empty enum`);
  errs.push(...constraintErrors(o, path));
  if (o.type === "array") {
    if (o.items) errs.push(...validateSchema(o.items, `${path}[]`, depth + 1));
    else errs.push(`${path}: array needs items`);
  }
  if (o.type === "object") {
    const props = o.properties ?? {};
    for (const [k, v] of Object.entries(props))
      errs.push(...validateSchema(v, `${path}.${k}`, depth + 1));
    for (const r of o.required ?? [])
      if (!(r in props)) errs.push(`${path}: required "${r}" not in properties`);
  }
  return errs;
}

export function validateEventSchema(s: unknown): string[] {
  const errs = validateSchema(s);
  const o = s as Schema;
  if (!o?.title || !/^[a-z][a-z0-9_]*$/.test(o.title))
    errs.push("$: title must be snake_case event name");
  if (o?.type !== "object") errs.push("$: root must be an object");
  const v = o?.["x-version"];
  if (v !== undefined && !parseSemver(v)) errs.push(`$: x-version "${v}" is not semver`);
  return errs;
}

export type Semver = [number, number, number];
export function parseSemver(v: string): Semver | null {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export type Change = "none" | "minor" | "major";

/** Compare two schemas: additive = minor, breaking = major. Returns the required bump and reasons. */
export function diffSchemas(
  a: Schema,
  b: Schema,
  path = "$",
): { level: Change; reasons: string[] } {
  const reasons: string[] = [];
  let level: Change = "none";
  const bump = (l: Change, why: string) => {
    reasons.push(`${l}: ${path} ${why}`);
    if (l === "major" || level === "none") level = l;
  };
  if (a.type !== b.type) {
    bump("major", `type ${a.type} -> ${b.type}`);
    return { level, reasons };
  }
  if (a.enum || b.enum) {
    const ao = a.enum ?? [];
    const bo = b.enum ?? [];
    if (ao.some((x) => !bo.includes(x))) bump("major", "enum value removed");
    else if (bo.some((x) => !ao.includes(x))) bump("minor", "enum value added");
  }
  constraintDiff(a, b, bump);
  if (a.type === "array" && a.items && b.items) merge(diffSchemas(a.items, b.items, `${path}[]`));
  if (a.type === "object") {
    const ap = a.properties ?? {};
    const bp = b.properties ?? {};
    const areq = new Set(a.required ?? []);
    const breq = new Set(b.required ?? []);
    for (const k of Object.keys(ap)) {
      const nb = bp[k];
      if (!nb) bump("major", `property "${k}" removed`);
      else {
        const sub = ap[k];
        if (sub) merge(diffSchemas(sub, nb, `${path}.${k}`));
        if (!areq.has(k) && breq.has(k)) bump("major", `"${k}" became required`);
        else if (areq.has(k) && !breq.has(k)) bump("minor", `"${k}" became optional`);
      }
    }
    for (const k of Object.keys(bp)) {
      if (k in ap) continue;
      bump(
        breq.has(k) ? "major" : "minor",
        `property "${k}" added${breq.has(k) ? " (required)" : ""}`,
      );
    }
    const aa = a.additionalProperties !== false;
    const ba = b.additionalProperties !== false;
    if (aa && !ba) bump("major", "additionalProperties closed");
    else if (!aa && ba) bump("minor", "additionalProperties opened");
  }
  return { level, reasons };

  function merge(r: { level: Change; reasons: string[] }) {
    reasons.push(...r.reasons);
    if (r.level === "major" || (r.level === "minor" && level === "none")) level = r.level;
  }
}

/** EV-59: adding or tightening a constraint is major, removing or relaxing one is minor. */
function constraintDiff(a: Schema, b: Schema, bump: (l: Change, why: string) => void) {
  const rules = [
    ["minimum", 1],
    ["minLength", 1],
    ["minItems", 1],
    ["maximum", -1],
    ["maxLength", -1],
    ["maxItems", -1],
  ] as const;
  for (const [k, dir] of rules) {
    const x = a[k];
    const y = b[k];
    if (x === y) continue;
    if (y === undefined) bump("minor", `${k} removed`);
    else if (x === undefined || (y - x) * dir > 0) bump("major", `${k} ${x ?? "none"} -> ${y}`);
    else bump("minor", `${k} ${x} -> ${y}`);
  }
  if (a.pattern !== b.pattern)
    bump(
      b.pattern === undefined ? "minor" : "major",
      `pattern ${a.pattern ?? "none"} -> ${b.pattern ?? "none"}`,
    );
}

/** True when `next` is a legal version for the given change relative to `prev`. */
export function bumpSatisfies(prev: string, next: string, level: Change): boolean {
  const p = parseSemver(prev);
  const n = parseSemver(next);
  if (!p || !n) return false;
  if (level === "major") return n[0] > p[0];
  if (level === "minor") return n[0] > p[0] || (n[0] === p[0] && n[1] > p[1]);
  return true;
}

const SEG_TYPES: Record<string, Schema["type"]> = {
  string: "string",
  integer: "integer",
  number: "number",
  boolean: "boolean",
  array: "array",
  object: "object",
};

/** Segment Protocols / RudderStack tracking plan JSON -> event schemas plus a `where: why` report of what did not convert. */
// Segment/RudderStack plans are loosely shaped JSON; fields are narrowed where used.
// biome-ignore lint/suspicious/noExplicitAny: external untyped plan JSON
type PlanNode = Record<string, any>;

export function importPlan(plan: unknown): { schemas: Schema[]; unmapped: string[] } {
  const p = plan as { rules?: { events?: unknown[] }; events?: unknown[] };
  const events = p?.rules?.events ?? p?.events;
  if (!Array.isArray(events))
    return { schemas: [], unmapped: ["plan: no rules.events array found"] };
  const schemas: Schema[] = [];
  const unmapped: string[] = [];
  for (const ev of events as PlanNode[]) {
    const name: unknown = ev?.name;
    if (typeof name !== "string") {
      unmapped.push("event: missing name");
      continue;
    }
    const title = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
    const rules = ev.rules ?? ev;
    for (const sec of ["context", "traits"])
      if (Object.keys(rules.properties?.[sec]?.properties ?? {}).length)
        unmapped.push(`${name}.${sec}: section not modeled`);
    const props = rules.properties?.properties;
    const properties: Record<string, Schema> = {};
    for (const [k, v] of Object.entries<PlanNode>(props?.properties ?? {})) {
      const t = Array.isArray(v?.type) ? v.type.filter((x: string) => x !== "null") : [v?.type];
      const type = t.length === 1 ? SEG_TYPES[t[0]] : undefined;
      if (!type || type === "object" || (type === "array" && !SEG_TYPES[v.items?.type])) {
        unmapped.push(`${name}.${k}: unsupported type`);
        continue;
      }
      properties[k] =
        type === "array"
          ? { type, items: { type: SEG_TYPES[v.items.type] as NonNullable<Schema["type"]> } }
          : { type };
    }
    const required = ((props?.required ?? []) as string[]).filter((r) => r in properties);
    schemas.push({ type: "object", title, description: ev.description, properties, required });
  }
  return { schemas, unmapped };
}

/** One event schema file (`*.schema.json`). */
export function readSchemaFile(path: string): Schema {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Schema;
  } catch (e) {
    throw new Error(`${path}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Every *.schema.json of a directory, by file name. */
export function loadDir(dir: string): Schema[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".schema.json"))
    .sort()
    .map((f) => readSchemaFile(join(dir, f)));
}
