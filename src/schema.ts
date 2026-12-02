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
  additionalProperties?: boolean;
  "x-version"?: string;
}

const TYPES = ["object", "string", "integer", "number", "boolean", "array"];
export const MAX_DEPTH = 8;

export function validateSchema(s: unknown, path = "$", depth = 1): string[] {
  const errs: string[] = [];
  if (typeof s !== "object" || s === null || Array.isArray(s)) return [`${path}: not an object`];
  const o = s as Schema;
  if (depth > MAX_DEPTH) return [`${path}: nesting deeper than ${MAX_DEPTH}`];
  if (!o.type || !TYPES.includes(o.type)) errs.push(`${path}: unsupported or missing type`);
  if (o.enum && (!Array.isArray(o.enum) || o.enum.length === 0)) errs.push(`${path}: empty enum`);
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

/** True when `next` is a legal version for the given change relative to `prev`. */
export function bumpSatisfies(prev: string, next: string, level: Change): boolean {
  const p = parseSemver(prev);
  const n = parseSemver(next);
  if (!p || !n) return false;
  if (level === "major") return n[0] > p[0];
  if (level === "minor") return n[0] > p[0] || (n[0] === p[0] && n[1] > p[1]);
  return true;
}
