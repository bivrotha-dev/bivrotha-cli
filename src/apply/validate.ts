import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateEventSchema } from "../schema.ts";
import { adapter, KINDS, type Kind } from "./kinds.ts";
import {
  ConfigError,
  findSecrets,
  type Loaded,
  type LoadOptions,
  loadFull,
  type Part,
  readParts,
} from "./load.ts";
import { configFromRaw } from "./plan.ts";
import type { Path } from "./yaml.ts";

/**
 * `bivrotha config validate` (DX-62) and the first step of `plan` and `apply`: everything that can be
 * checked from the files alone, without the network. Syntax, the document against config.v1.json,
 * each kind adapter's own `check`, secret fields, reference syntax, includes, and names that point at
 * other items of the same file. A problem carries the file, line and column it was written at.
 */

export interface Problem {
  file: string;
  line: number;
  col: number;
  /** Where in the document: `flags[0].rollout_pct`. */
  path: string;
  message: string;
  /** syntax, schema, kind, secret, reference, include, duplicate, schema-file, config */
  rule: string;
}

type S = Record<string, unknown>;
const isObj = (v: unknown): v is S => !!v && typeof v === "object" && !Array.isArray(v);

/** A string that holds a `${...}` reference: its value is not known before apply, so it matches any type. */
const holdsRef = (v: unknown) => typeof v === "string" && v.includes("${");

export const showPath = (p: Path): string =>
  p.reduce<string>(
    (s, x) => (typeof x === "number" ? `${s}[${x}]` : s ? `${s}.${x}` : String(x)),
    "",
  );

const FORMATS: Record<string, RegExp> = {
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  uri: /^[a-z][a-z0-9+.-]*:\/\/\S+$/i,
  email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
};

const deepEq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const typeOk = (v: unknown, t: string): boolean => {
  switch (t) {
    case "string":
      return typeof v === "string";
    case "integer":
      return typeof v === "number" && Number.isInteger(v);
    case "number":
      return typeof v === "number" && Number.isFinite(v);
    case "boolean":
      return typeof v === "boolean";
    case "array":
      return Array.isArray(v);
    case "object":
      return isObj(v);
    case "null":
      return v === null;
    default:
      return true;
  }
};

export interface SchemaIssue {
  path: Path;
  message: string;
}

/**
 * Checks a value against the JSON Schema subset config.v1.json uses: $ref into #/$defs, type (one or a
 * list), enum, const, pattern, format (uuid, uri, email), min/max length, items, number bounds,
 * properties, required, additionalProperties, propertyNames, patternProperties, maxProperties,
 * uniqueItems, anyOf and oneOf. `partial` skips `required` (an overlay holds only the fields it changes).
 */
export function checkJsonSchema(
  value: unknown,
  schema: S,
  o: { root?: S; partial?: boolean } = {},
): SchemaIssue[] {
  const root = o.root ?? schema;
  const out: SchemaIssue[] = [];
  const resolveRef = (s: S): S => {
    if (typeof s.$ref !== "string") return s;
    const m = /^#\/\$defs\/(.+)$/.exec(s.$ref);
    const target = m
      ? ((root.$defs as S | undefined)?.[m[1] as string] as S | undefined)
      : undefined;
    if (!target) throw new Error(`config schema: unresolved ${s.$ref}`);
    const { $ref: _r, ...rest } = s;
    return { ...resolveRef(target), ...rest };
  };
  const walk = (v: unknown, s0: unknown, path: Path): SchemaIssue[] | undefined => {
    if (!isObj(s0)) return undefined;
    const s = resolveRef(s0);
    const here: SchemaIssue[] = [];
    const err = (message: string, p: Path = path) => here.push({ path: p, message });
    // an empty value (`key:`) is "not set"; a reference's value is only known at apply
    if (v === null || v === undefined || holdsRef(v)) return here;
    const types =
      s.type === undefined ? undefined : ([] as string[]).concat(s.type as string | string[]);
    if (types && !types.some((t) => typeOk(v, t))) {
      err(`must be ${types.join(" or ")}`);
      return here;
    }
    if (s.const !== undefined && !deepEq(s.const, v)) err(`must be ${JSON.stringify(s.const)}`);
    if (Array.isArray(s.enum) && !s.enum.some((e) => deepEq(e, v)))
      err(`must be one of ${(s.enum as unknown[]).map((e) => JSON.stringify(e)).join(", ")}`);
    if (typeof v === "string") {
      if (typeof s.minLength === "number" && v.length < s.minLength)
        err(s.minLength === 1 ? "must not be empty" : `must be at least ${s.minLength} characters`);
      if (typeof s.maxLength === "number" && v.length > s.maxLength)
        err(`must be at most ${s.maxLength} characters`);
      if (typeof s.pattern === "string" && !new RegExp(s.pattern).test(v))
        err(`does not match ${s.pattern}`);
      if (typeof s.format === "string" && FORMATS[s.format] && !FORMATS[s.format]?.test(v))
        err(`must be a ${s.format}`);
    }
    if (typeof v === "number") {
      if (typeof s.minimum === "number" && v < s.minimum) err(`must be at least ${s.minimum}`);
      if (typeof s.maximum === "number" && v > s.maximum) err(`must be at most ${s.maximum}`);
      if (typeof s.exclusiveMinimum === "number" && v <= s.exclusiveMinimum)
        err(`must be above ${s.exclusiveMinimum}`);
      if (typeof s.exclusiveMaximum === "number" && v >= s.exclusiveMaximum)
        err(`must be below ${s.exclusiveMaximum}`);
    }
    if (Array.isArray(v)) {
      if (typeof s.minItems === "number" && v.length < s.minItems)
        err(`needs at least ${s.minItems} item(s)`);
      if (typeof s.maxItems === "number" && v.length > s.maxItems)
        err(`allows at most ${s.maxItems} item(s)`);
      if (s.uniqueItems === true && new Set(v.map((x) => JSON.stringify(x))).size !== v.length)
        err("items must be unique");
      if (isObj(s.items))
        v.forEach((x, i) => {
          here.push(...(walk(x, s.items, [...path, i]) ?? []));
        });
    }
    if (isObj(v)) {
      const props = isObj(s.properties) ? s.properties : {};
      const known = (k: string) => k in props;
      if (!o.partial)
        for (const r of (s.required as string[] | undefined) ?? [])
          if (v[r] === undefined || v[r] === null) err("is required", [...path, r]);
      if (typeof s.maxProperties === "number" && Object.keys(v).length > s.maxProperties)
        err(`allows at most ${s.maxProperties} entries`);
      for (const [k, x] of Object.entries(v)) {
        if (o.partial && k === "$delete") continue;
        const p = [...path, k];
        if (isObj(s.propertyNames)) {
          const pn = walk(k, s.propertyNames, p);
          if (pn?.length)
            here.push({
              path: p,
              message: `the key ${JSON.stringify(k)} ${(pn[0] as SchemaIssue).message}`,
            });
        }
        if (known(k)) here.push(...(walk(x, props[k], p) ?? []));
        else {
          const pp = isObj(s.patternProperties)
            ? Object.entries(s.patternProperties).filter(([re]) => new RegExp(re).test(k))
            : [];
          if (pp.length) for (const [, sub] of pp) here.push(...(walk(x, sub, p) ?? []));
          else if (s.additionalProperties === false)
            err(
              path.length === 0
                ? `unknown resource kind "${k}" (known: ${KINDS.join(", ")})`
                : `unknown field "${k}" (known: ${Object.keys(props).join(", ")})`,
              p,
            );
          else if (isObj(s.additionalProperties))
            here.push(...(walk(x, s.additionalProperties, p) ?? []));
        }
      }
    }
    if (Array.isArray(s.anyOf)) {
      const branches = (s.anyOf as unknown[]).map((b) => walk(v, b, path) ?? []);
      if (!branches.some((b) => b.length === 0)) {
        const needs = (s.anyOf as S[]).flatMap((b) =>
          Array.isArray(b.required) ? (b.required as string[]) : [],
        );
        const onlyRequired = (s.anyOf as S[]).every(
          (b) => Array.isArray(b.required) && Object.keys(b).length === 1,
        );
        err(
          onlyRequired
            ? `needs one of: ${needs.join(", ")}`
            : "does not match any of the allowed shapes",
        );
      }
    }
    if (Array.isArray(s.oneOf)) {
      const hits = (s.oneOf as unknown[]).filter(
        (b) => (walk(v, b, path) ?? []).length === 0,
      ).length;
      if (hits !== 1)
        err(
          hits === 0
            ? "does not match any of the allowed shapes"
            : "matches more than one of the allowed shapes",
        );
    }
    return here;
  };
  out.push(...(walk(value, schema, []) ?? []));
  return out;
}

/** The config schema shipped with the CLI (schema/config.v1.json). */
export function configSchema(): S {
  return JSON.parse(
    readFileSync(fileURLToPath(new URL("../../schema/config.v1.json", import.meta.url)), "utf8"),
  ) as S;
}

/** `${...}` that is not a valid reference: `${env:}`, `${secret:x}`, an unclosed brace. */
const BAD_REF = /\$\{(?!(?:env|file|var|vault):[^}]+\})/;
function badRefs(v: unknown, path: Path = []): { path: Path; text: string }[] {
  if (typeof v === "string") {
    const m = BAD_REF.exec(v);
    return m ? [{ path, text: v.slice(m.index, m.index + 24) }] : [];
  }
  if (Array.isArray(v)) return v.flatMap((x, i) => badRefs(x, [...path, i]));
  if (isObj(v)) return Object.entries(v).flatMap(([k, x]) => badRefs(x, [...path, k]));
  return [];
}

/** Names that point at another item: field of a kind -> the kind it names, by item name. */
const REFERENCES: { kind: Kind; field: string; target: Kind }[] = [
  { kind: "flags", field: "audience", target: "audiences" },
  { kind: "experiments", field: "flagKey", target: "flags" },
  { kind: "recommendationSlots", field: "flagKey", target: "flags" },
  { kind: "recommendationSlots", field: "catalog", target: "catalog" },
  { kind: "catalogFeeds", field: "catalog", target: "catalog" },
  { kind: "warehouseExports", field: "connection", target: "warehouseConnections" },
  { kind: "warehouseModels", field: "connectionId", target: "warehouseConnections" },
];
const UUID = FORMATS.uuid as RegExp;

export interface ValidateOptions extends LoadOptions {
  /** Override the schema (tests). */
  schema?: S;
  /** An include glob that matched nothing. */
  onWarning?: (message: string) => void;
}

/**
 * Every problem of a config file and the files it includes. Reads only local files and never needs a
 * secret: references are checked for syntax and left as written.
 */
export async function validateConfig(file: string, o: ValidateOptions = {}): Promise<Problem[]> {
  const problems: Problem[] = [];
  const rootDir = dirname(resolve(file));
  const show = (abs: string) => relative(rootDir, abs).split("\\").join("/") || abs;
  const add = (p: Problem) => problems.push(p);
  const fromError = (e: ConfigError) =>
    add({ file: e.file, line: e.line, col: e.col, path: e.path, message: e.reason, rule: e.rule });
  const schema = o.schema ?? configSchema();

  let parts: Part[];
  try {
    parts = readParts(file, o, fromError, o.onWarning);
  } catch (e) {
    if (e instanceof ConfigError) {
      fromError(e);
      return sortProblems(problems);
    }
    throw e;
  }

  // 1. each file on its own: where a problem is written is where it is reported
  for (const p of parts) {
    const at = (path: Path) => p.doc.at(path) ?? { line: 1, col: 1 };
    const push = (path: Path, message: string, rule: string) =>
      add({ file: p.rel, ...at(path), path: showPath(path), message, rule });
    if (p.schemaFile) {
      for (const m of validateEventSchema(JSON.parse(p.text))) push([], m, "schema-file");
      continue;
    }
    for (const i of checkJsonSchema(p.value, schema)) push(i.path, i.message, "schema");
    for (const s of findSecrets(p.value))
      push(s.path, s.message.slice(s.message.indexOf(": ") + 2), "secret");
    for (const b of badRefs(p.value))
      push(
        b.path,
        `malformed reference "${b.text}": use \${env:NAME}, \${file:path}, \${vault:path#field} or \${var:name}`,
        "reference",
      );
    for (const k of KINDS) {
      const v = p.value[k];
      if (v === undefined || v === null) continue;
      const items = Array.isArray(v) ? v : [v];
      items.forEach((it, i) => {
        if (!isObj(it)) return;
        try {
          configFromRaw({ [k]: [it] });
        } catch (e) {
          push(
            Array.isArray(v) ? [k, i] : [k],
            (e as Error).message.replace(new RegExp(`^${k}: `), ""),
            "kind",
          );
        }
      });
    }
    // the --env overlays hold only the fields they change
    const overlays: { doc: Part["doc"]; value: unknown; file: string; under: Path }[] = [];
    if (o.env) {
      const block = isObj(p.value.environments) ? p.value.environments[o.env] : undefined;
      if (block)
        overlays.push({ doc: p.doc, value: block, file: p.rel, under: ["environments", o.env] });
      if (p.overlay)
        overlays.push({
          doc: p.overlay.doc,
          value: p.overlay.value,
          file: show(p.overlay.file),
          under: [],
        });
    }
    for (const ov of overlays)
      for (const i of checkJsonSchema(ov.value, schema, { partial: true })) {
        const path = [...ov.under, ...i.path];
        add({
          file: ov.file,
          ...(ov.doc.at(path) ?? { line: 1, col: 1 }),
          path: showPath(path),
          message: i.message,
          rule: "schema",
        });
      }
  }

  // 2. the files together: duplicates, the merged document, names that point at other items
  let loaded: Loaded | undefined;
  try {
    loaded = await loadFull(file, { ...o, resolveSecrets: false }, (e) => {
      // include and secret problems were reported above already (secrets) or are new (duplicates)
      if (e.rule === "duplicate" || e.rule === "include") fromError(e);
    });
  } catch (e) {
    if (e instanceof ConfigError) fromError(e);
    else
      add({
        file: show(resolve(file)),
        line: 1,
        col: 1,
        path: "",
        message: (e as Error).message,
        rule: "config",
      });
  }
  if (loaded && problems.length === 0)
    try {
      crossReferences(configFromRaw(loaded.raw), loaded, add, show);
    } catch (e) {
      add({
        file: show(resolve(file)),
        line: 1,
        col: 1,
        path: "",
        message: (e as Error).message,
        rule: "config",
      });
    }
  // an include problem is reported once even when readParts and loadFull both meet it
  const seen = new Set<string>();
  return sortProblems(problems).filter((p) => {
    const k = `${p.file}:${p.line}:${p.col}:${p.path}:${p.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** A name that points at an item the file manages but does not define. Kinds the file leaves out are not checked. */
function crossReferences(
  cfg: ReturnType<typeof configFromRaw>,
  loaded: Loaded,
  add: (p: Problem) => void,
  show: (abs: string) => string,
): void {
  const names = (k: Kind) => (cfg[k] ? new Set(cfg[k]?.map((i) => i.name)) : undefined);
  const refs = [
    ...REFERENCES,
    // every property-scoped item names its property
    ...KINDS.filter((k) => adapter(k).property && k !== "properties").flatMap((k) => [
      { kind: k, field: "property", target: "properties" as Kind },
    ]),
  ];
  for (const r of refs) {
    const known = names(r.target);
    if (!known) continue;
    cfg[r.kind]?.forEach((it) => {
      const v = it[r.field];
      if (typeof v !== "string" || v === "" || holdsRef(v) || UUID.test(v)) return;
      // a property may also be named by one of its domains
      if (r.target === "properties" && v.includes(".")) return;
      if (known.has(v)) return;
      const loc = loaded.locs.get(
        `${r.kind}/${adapter(r.kind).key({ ...it, propertyId: undefined } as never)}`,
      );
      const path: Path = loc ? [r.kind, loc.index, r.field] : [r.kind, r.field];
      add({
        file: loc ? loc.part.rel : show(loaded.parts[0]?.file ?? ""),
        ...(loc?.part.doc.at(path) ?? { line: 1, col: 1 }),
        path: showPath(path),
        message: `${r.kind}/${it.name} names ${r.target.replace(/s$/, "")} "${v}", which ${r.target} does not define`,
        rule: "reference",
      });
    });
  }
}

export function sortProblems(ps: Problem[]): Problem[] {
  return [...ps].sort(
    (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) || a.line - b.line || a.col - b.col,
  );
}

/** `file:line:col path message`, one line per problem. */
export const formatProblem = (p: Problem): string =>
  `${p.file}:${p.line}:${p.col} ${p.path ? `${p.path} ` : ""}${p.message}`;
