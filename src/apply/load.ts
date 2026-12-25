import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { readSchemaFile } from "../schema.ts";
import { adapter, KINDS, type Kind } from "./kinds.ts";
import { type Config, configFromRaw } from "./plan.ts";
import { ParseError, type Path, parseDoc, type YamlDoc } from "./yaml.ts";

/**
 * Loads a config file (CFG-3, CFG-4, DX-70):
 *  - `include: [globs]` pulls in more files (YAML, JSON, or `*.schema.json` event schemas), one owner per item;
 *  - `environments: {<env>: <overlay>}` in the file, then a sibling `<file>.<env>.yaml` overlay, merged over the base;
 *  - `orgs: {<org id or name>: {variables}}` in the file: variables of one org of a group, merged over the
 *    base and the environment (OP-101) when the run is for that org;
 *  - variables from `variables:`, the overlays, then `--var k=v`, referenced as `${var:name}`;
 *  - secrets only by reference: `${env:NAME}`, `${file:./path}`, `${vault:kv/data/path#field}`.
 * Fields that hold secrets must be a reference; an inline value is an error, so secrets never land in git.
 */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

export const SECRET_FIELDS =
  /^(secret|password|passwd|apiToken|apiKey|api_key|token|accessToken|privateKey|private_key|clientSecret|client_secret|accessKey|secretKey|dsn|connectionString|credentials|webhookSecret|signingSecret|writeKey)$/;
export const REF = /\$\{(env|file|var|vault):([^}]+)\}/g;
// `{{ secret.NAME }}` is the http.template reference to a secret stored on the destination (IN-38)
const ONLY_REF = /^(\$\{(env|file|vault):[^}]+\}|\{\{\s*secret\.[\w-]+\s*\}\})$/;

/** Deepest include chain: the root file is depth 0. */
export const MAX_INCLUDE_DEPTH = 5;

export interface LoadOptions {
  env?: string | undefined;
  vars?: Record<string, string>;
  /** process.env by default */
  environ?: Record<string, string | undefined>;
  /** fetch for ${vault:...}; global fetch by default */
  http?: typeof fetch;
  /** false: ${env:..}, ${file:..} and ${vault:..} stay as written (validate checks them without reading any). */
  resolveSecrets?: boolean;
  /** Let `include` reach files outside the root file's directory. */
  allowOutside?: boolean;
  /** The org this run is for (OP-101): its `orgs:` block, by id or by name, adds its variables. */
  org?: { id: string; name?: string | undefined } | undefined;
}

/** A problem found while reading config files, with the file and place it was found. */
export class ConfigError extends Error {
  readonly file: string;
  readonly line: number;
  readonly col: number;
  readonly rule: string;
  readonly path: string;
  /** The message without the place. */
  readonly reason: string;
  constructor(
    file: string,
    reason: string,
    o: { line?: number; col?: number; rule?: string; path?: string } = {},
  ) {
    super(`${file}${o.line ? `:${o.line}:${o.col ?? 1}` : ""}: ${reason}`);
    this.reason = reason;
    this.file = file;
    this.line = o.line ?? 1;
    this.col = o.col ?? 1;
    this.rule = o.rule ?? "config";
    this.path = o.path ?? "";
  }
}

export function parseText(text: string): Obj {
  return (parseDoc(text).value ?? {}) as Obj;
}

/** Identity of a list item for overlay merging (same key the plan uses, before property refs resolve). */
export function itemKey(kind: string, it: Obj): string {
  if (!(KINDS as readonly string[]).includes(kind)) return String(it.name);
  const a = adapter(kind as Kind);
  const name = typeof it.name === "string" ? it.name : (a.label?.(it) ?? "");
  return a.key({ ...it, name });
}

/** Overlay merge: maps deep-merge, resource lists merge by item key (`$delete: true` drops one), other lists replace. */
export function mergeOverlay(base: Obj, over: Obj, path = ""): Obj {
  const out: Obj = { ...base };
  for (const [k, v] of Object.entries(over)) {
    const b = out[k];
    if (path === "" && Array.isArray(v) && Array.isArray(b)) {
      const items = new Map((b as Obj[]).map((i) => [itemKey(k, i), i]));
      for (const o of v as Obj[]) {
        const key = itemKey(k, o);
        if (o.$delete === true) items.delete(key);
        else {
          const cur = items.get(key);
          items.set(key, cur ? mergeOverlay(cur, o, `${k}.`) : o);
        }
      }
      out[k] = [...items.values()];
    } else if (isObj(v) && isObj(b)) out[k] = mergeOverlay(b, v, `${path}${k}.`);
    else out[k] = v;
  }
  return out;
}

/** Secret fields that hold an inline value instead of a reference: where, and what to say. */
export function findSecrets(v: unknown, path: Path = []): { path: Path; message: string }[] {
  const show = (p: Path) =>
    p.reduce<string>((s, x) => (typeof x === "number" ? `${s}[${x}]` : s ? `${s}.${x}` : x), "");
  const out: { path: Path; message: string }[] = [];
  if (Array.isArray(v))
    v.forEach((x, i) => {
      out.push(...findSecrets(x, [...path, i]));
    });
  else if (isObj(v))
    for (const [k, x] of Object.entries(v)) {
      const p = [...path, k];
      const ref = typeof x === "string" && ONLY_REF.test(x);
      if (SECRET_FIELDS.test(k) && x != null && x !== "" && !ref)
        out.push({
          path: p,
          message: `${show(p)}: secrets must be a reference like "\${env:NAME}", "\${file:./path}" or "\${vault:path#field}", never inline`,
        });
      // Destination and connection configs name their secret fields freely; check by name there too.
      out.push(...findSecrets(x, p));
    }
  return out;
}

/** Throws on a secret field holding an inline value instead of a reference. */
export function checkSecrets(v: unknown, path = ""): void {
  const first = findSecrets(v, path ? [path] : [])[0];
  if (first) throw new Error(first.message);
}

type Resolver = (kind: string, ref: string) => Promise<unknown>;

async function interpolate(v: unknown, r: Resolver): Promise<unknown> {
  if (typeof v === "string") {
    const refs = [...v.matchAll(REF)];
    if (!refs.length) return v;
    // A value that is exactly one reference keeps the referenced value's type (numbers, booleans, lists).
    const one = refs.length === 1 ? refs[0] : undefined;
    if (one && one[0] === v) return r(one[1] as string, one[2] as string);
    let out = v;
    for (const m of refs) out = out.replace(m[0], String(await r(m[1] as string, m[2] as string)));
    return out;
  }
  if (Array.isArray(v)) return Promise.all(v.map((x) => interpolate(x, r)));
  if (isObj(v)) {
    const o: Obj = {};
    for (const [k, x] of Object.entries(v)) o[k] = await interpolate(x, r);
    return o;
  }
  return v;
}

async function vault(ref: string, environ: Record<string, string | undefined>, http: typeof fetch) {
  const [path, field] = ref.split("#");
  const addr = environ.VAULT_ADDR;
  const token = environ.VAULT_TOKEN;
  if (!addr || !token) throw new Error(`\${vault:${ref}}: set VAULT_ADDR and VAULT_TOKEN`);
  const r = await http(`${addr.replace(/\/$/, "")}/v1/${path}`, {
    headers: { "x-vault-token": token },
  });
  if (!r.ok) throw new Error(`\${vault:${ref}}: HTTP ${r.status}`);
  const j = (await r.json()) as { data?: { data?: Obj } & Obj };
  // KV v2 nests the secret under data.data; KV v1 under data.
  const data = (j.data?.data ?? j.data ?? {}) as Obj;
  const val = data[field ?? "value"];
  if (val === undefined) throw new Error(`\${vault:${ref}}: no field "${field ?? "value"}"`);
  return String(val);
}

// --- include (DX-70) ---

/** One file that contributes to the config: the root file, an included file, or an included schema file. */
export interface Part {
  /** Absolute path. */
  file: string;
  /** Path relative to the root file's directory, with `/`; what plan output and errors show. */
  rel: string;
  text: string;
  doc: YamlDoc;
  /** The file's top-level map; for a `*.schema.json` file the `schemas` item built from it. */
  value: Obj;
  /** A `*.schema.json` file (one event schema) rather than a config file. */
  schemaFile: boolean;
  /** Sibling `<name>.<env>.yaml` overlay of an included file, when --env names one. */
  overlay?: { file: string; value: Obj; doc: YamlDoc };
}

const fwd = (p: string) => p.split(sep).join("/");
const siblingOf = (file: string, env: string) => file.replace(/(\.ya?ml|\.json)?$/, `.${env}$1`);
const CONFIG_FILE = /\.(ya?ml|json)$/;
const MAGIC = /[*?]/;

function segmentRe(seg: string): RegExp {
  const esc = seg
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]");
  return new RegExp(`^${esc}$`);
}

/** Files matching a glob of `*`, `?` and `**` segments under `base`, in byte order. Dot files only by name. */
export function expandGlob(base: string, pattern: string): string[] {
  const segs = pattern.split("/").filter((s) => s !== "" && s !== ".");
  const out: string[] = [];
  const walk = (dir: string, i: number) => {
    if (i === segs.length) {
      if (existsSync(dir) && statSync(dir).isFile()) out.push(dir);
      return;
    }
    const seg = segs[i] as string;
    if (seg === "**") {
      walk(dir, i + 1);
      if (!existsSync(dir) || !statSync(dir).isDirectory()) return;
      for (const d of readdirSync(dir).sort())
        if (!d.startsWith(".") && statSync(join(dir, d)).isDirectory()) walk(join(dir, d), i);
      return;
    }
    if (!MAGIC.test(seg)) {
      const p = join(dir, seg);
      if (existsSync(p)) walk(p, i + 1);
      return;
    }
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return;
    const re = segmentRe(seg);
    for (const name of readdirSync(dir).sort())
      if (!name.startsWith(".") && re.test(name)) walk(join(dir, name), i + 1);
  };
  walk(isAbsolute(pattern) ? "/" : base, 0);
  return [...new Set(out)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Reads the root file and everything it includes, root first, includes in pattern then path order. */
export function readParts(
  rootFile: string,
  o: Pick<LoadOptions, "env" | "allowOutside">,
  /** Called for a problem that does not stop reading (a missing include, a bad pattern); default throws it. */
  report: (e: ConfigError) => void = (e) => {
    throw e;
  },
  warn: (m: string) => void = () => {},
): Part[] {
  const rootAbs = resolve(rootFile);
  const rootDir = dirname(rootAbs);
  const rootReal = realpathSync(rootDir);
  const rel = (abs: string) => fwd(relative(rootDir, abs)) || fwd(abs);
  const parts: Part[] = [];
  const seen = new Set<string>();

  const read = (abs: string): { text: string; doc: YamlDoc } => {
    const text = readFileSync(abs, "utf8");
    try {
      return { text, doc: parseDoc(text) };
    } catch (e) {
      if (e instanceof ParseError)
        throw new ConfigError(rel(abs), e.reason, { line: e.line, col: e.col, rule: "syntax" });
      throw e;
    }
  };

  const visit = (abs: string, depth: number, stack: string[]) => {
    if (stack.includes(abs))
      throw new ConfigError(rel(abs), `include cycle: ${[...stack, abs].map(rel).join(" -> ")}`, {
        rule: "include",
      });
    if (depth > MAX_INCLUDE_DEPTH)
      throw new ConfigError(rel(abs), `include nested deeper than ${MAX_INCLUDE_DEPTH} levels`, {
        rule: "include",
      });
    seen.add(abs);
    const { text, doc } = read(abs);
    const value = (doc.value ?? {}) as Obj;
    if (!isObj(doc.value ?? {}))
      throw new ConfigError(rel(abs), "a config file is a map of resource kinds", {
        rule: "syntax",
      });
    const part: Part = { file: abs, rel: rel(abs), text, doc, value, schemaFile: false };
    if (depth > 0 && o.env) {
      const sib = siblingOf(abs, o.env);
      if (sib !== abs && existsSync(sib)) {
        const s = read(sib);
        part.overlay = { file: sib, value: (s.doc.value ?? {}) as Obj, doc: s.doc };
      }
    }
    parts.push(part);
    const inc = value.include;
    if (inc === undefined || inc === null) return;
    if (!Array.isArray(inc))
      throw new ConfigError(rel(abs), "include must be a list of paths or globs", {
        ...doc.at(["include"]),
        rule: "include",
        path: "include",
      });
    for (const [i, pat] of inc.entries()) {
      const at = doc.at(["include", i]);
      const problem = (reason: string) =>
        report(
          new ConfigError(rel(abs), reason, {
            ...(at ?? {}),
            rule: "include",
            path: `include[${i}]`,
          }),
        );
      if (typeof pat !== "string" || pat === "") {
        problem("include entries are non-empty strings");
        continue;
      }
      const glob = MAGIC.test(pat);
      const found = expandGlob(dirname(abs), pat);
      if (!found.length) {
        if (glob) warn(`${rel(abs)}: include "${pat}" matched no files`);
        else problem(`include "${pat}": no such file`);
        continue;
      }
      for (const f of found) {
        if (!o.allowOutside) {
          const inside = relative(rootReal, realpathSync(f));
          if (inside.startsWith("..") || isAbsolute(inside)) {
            problem(
              `include "${pat}" reaches outside ${rootDir}; pass --allow-outside to allow it`,
            );
            break;
          }
        }
        if (f === abs && glob) continue; // a glob that matches the including file itself
        if (seen.has(f) && !stack.includes(f) && f !== abs) continue; // matched by two patterns
        if (f.endsWith(".schema.json")) {
          if (seen.has(f)) continue;
          seen.add(f);
          let s: ReturnType<typeof readSchemaFile>;
          try {
            s = readSchemaFile(f);
          } catch (e) {
            throw new ConfigError(rel(f), (e as Error).message, { rule: "schema-file" });
          }
          if (typeof s.title !== "string" || s.title === "")
            throw new ConfigError(
              rel(f),
              `a schema file needs a "title" (the event name): ${rel(f)}`,
              {
                rule: "schema-file",
              },
            );
          const text2 = readFileSync(f, "utf8");
          parts.push({
            file: f,
            rel: rel(f),
            text: text2,
            doc: parseDoc(text2),
            value: { schemas: [{ name: s.title, jsonSchema: s }] },
            schemaFile: true,
          });
        } else if (CONFIG_FILE.test(f)) {
          // `slots.prod.yaml` beside `slots.yaml` is the overlay of --env prod, not a file of its own
          if (glob && isOverlayName(f)) continue;
          visit(f, depth + 1, [...stack, abs]);
        } else if (!glob)
          problem(
            `include "${pat}": only .yaml, .yml, .json and .schema.json files can be included`,
          );
      }
    }
  };
  visit(rootAbs, 0, []);
  return parts;
}

/** `name.<word>.yaml` when `name.yaml` exists beside it. */
function isOverlayName(f: string): boolean {
  const m = /^(.*)\.[^./]+(\.ya?ml|\.json)$/.exec(f);
  return !!m && [".yaml", ".yml", ".json"].some((x) => existsSync(`${m[1]}${x}`));
}

// --- merge ---

export interface ItemLoc {
  part: Part;
  /** Index in the part's list for the kind (0 for a singleton map). */
  index: number;
}

/** Combines two files' values: items of one kind may not be defined twice. */
function mergeInclude(
  base: Obj,
  part: Part,
  value: Obj,
  origins: Map<string, string>,
  locs: Map<string, ItemLoc>,
  fail: (e: ConfigError) => void,
): Obj {
  const out: Obj = { ...base };
  for (const [k, v] of Object.entries(value)) {
    if (k === "include" || v === null || v === undefined) continue;
    if (k === "version") {
      if (out.version !== undefined && out.version !== v)
        fail(
          new ConfigError(
            part.rel,
            `version ${String(v)} does not match the root file's version ${String(out.version)}`,
            {
              ...(part.doc.at(["version"]) ?? {}),
              rule: "include",
              path: "version",
            },
          ),
        );
      out.version ??= v;
      continue;
    }
    if (k === "$schema") {
      out.$schema ??= v;
      continue;
    }
    if (k === "variables" || k === "environments" || k === "orgs") {
      const cur = out[k];
      if (!isObj(cur) || !isObj(v)) {
        out[k] = v;
        continue;
      }
      // overlays keep their own item lists, merged by identity; variables deep-merge
      out[k] =
        k === "variables"
          ? mergeOverlay(cur, v, "x.")
          : Object.fromEntries(
              [...new Set([...Object.keys(cur), ...Object.keys(v)])].map((e) => [
                e,
                isObj(cur[e]) && isObj(v[e])
                  ? mergeOverlay(cur[e] as Obj, v[e] as Obj)
                  : (v[e] ?? cur[e]),
              ]),
            );
      continue;
    }
    if (!(KINDS as readonly string[]).includes(k)) {
      out[k] = v;
      continue;
    }
    const list = Array.isArray(v) ? v : [v];
    const have = out[k];
    const merged: unknown[] = have === undefined ? [] : Array.isArray(have) ? [...have] : [have];
    list.forEach((it, index) => {
      if (!isObj(it)) {
        merged.push(it);
        return;
      }
      const key = itemKey(k, it);
      const id = `${k}/${key}`;
      const prior = origins.get(id);
      if (prior !== undefined)
        fail(
          new ConfigError(
            part.rel,
            `${k}/${typeof it.name === "string" ? it.name : key} defined in both ${prior} and ${part.rel}`,
            {
              ...(part.doc.at(Array.isArray(v) ? [k, index] : [k]) ?? {}),
              rule: "duplicate",
              path: `${k}[${index}]`,
            },
          ),
        );
      else {
        origins.set(id, part.rel);
        locs.set(id, { part, index });
      }
      merged.push(it);
    });
    // a singleton kind written as a map stays a map while one file defines it
    out[k] = have === undefined && !Array.isArray(v) ? v : merged;
  }
  return out;
}

/** What loadFull returns: the merged document and where each piece came from. */
export interface Loaded {
  /** Merged, interpolated document (before it becomes a Config). */
  raw: Obj;
  /** `${kind}/${key}` -> the file that defines the item, relative to the root file's directory. */
  origins: Map<string, string>;
  /** `${kind}/${key}` -> the item's file and list index. */
  locs: Map<string, ItemLoc>;
  parts: Part[];
  /** Non-fatal notes (an include glob that matched nothing). */
  warnings: string[];
  /** Root `<file>.<env>.yaml`, when --env names an existing one. */
  rootOverlay?: { file: string; value: Obj; doc: YamlDoc };
  /** Where the effective value of one field of an item was written (highest layer first). */
  locate(kind: Kind, item: Obj, field: string): FieldLocation | undefined;
}

export interface FieldLocation {
  /** Absolute path of the file to edit. */
  file: string;
  /** Map that holds the kind: [] for the file's top level, ["environments", env] for an overlay block. */
  under: string[];
}

/**
 * Merged, interpolated raw document with the origin of each item. `report` receives problems that
 * do not stop loading (used by `config validate`); by default every problem throws.
 */
export async function loadFull(
  file: string,
  o: LoadOptions = {},
  report: (e: ConfigError) => void = (e) => {
    throw e;
  },
): Promise<Loaded> {
  const environ = o.environ ?? process.env;
  const warnings: string[] = [];
  const parts = readParts(file, o, report, (m) => warnings.push(m));
  const root = parts[0] as Part;
  for (const p of parts) {
    if (p.schemaFile) continue;
    for (const s of findSecrets(p.value))
      report(
        new ConfigError(p.rel, s.message, {
          ...(p.doc.at(s.path) ?? {}),
          rule: "secret",
          path: s.path.join("."),
        }),
      );
    if (p.overlay) {
      for (const s of findSecrets(p.overlay.value))
        report(
          new ConfigError(fwd(relative(dirname(root.file), p.overlay.file)), s.message, {
            ...(p.overlay.doc.at(s.path) ?? {}),
            rule: "secret",
            path: s.path.join("."),
          }),
        );
      p.value = mergeOverlay(p.value, p.overlay.value);
    }
  }
  const origins = new Map<string, string>();
  const locs = new Map<string, ItemLoc>();
  let raw: Obj = {};
  for (const p of parts) raw = mergeInclude(raw, p, p.value, origins, locs, report);

  let overlayFound = false;
  let rootOverlay: Loaded["rootOverlay"];
  if (o.env) {
    const envs = isObj(raw.environments) ? raw.environments : {};
    const sib = siblingOf(resolve(file), o.env);
    if (sib !== resolve(file) && existsSync(sib)) {
      const text = readFileSync(sib, "utf8");
      const doc = parseDoc(text);
      const value = (doc.value ?? {}) as Obj;
      for (const s of findSecrets(value))
        report(
          new ConfigError(fwd(relative(dirname(root.file), sib)), s.message, {
            ...(doc.at(s.path) ?? {}),
            rule: "secret",
            path: s.path.join("."),
          }),
        );
      rootOverlay = { file: sib, value, doc };
    }
    overlayFound = parts.some((p) => p.overlay) || !!envs[o.env] || !!rootOverlay;
    if (!overlayFound)
      throw new Error(`environment "${o.env}": no environments.${o.env} block and no ${sib}`);
    if (isObj(envs[o.env])) raw = mergeOverlay(raw, envs[o.env] as Obj);
    if (rootOverlay) raw = mergeOverlay(raw, rootOverlay.value);
  }
  // OP-101: the variables of this run's org, over the base and the environment (as environments merge)
  const orgBlocks = isObj(raw.orgs) ? raw.orgs : {};
  const forOrg = [o.org?.id, o.org?.name].flatMap((k) =>
    k !== undefined && isObj(orgBlocks[k]) ? [orgBlocks[k] as Obj] : [],
  );
  for (const b of forOrg.reverse())
    if (isObj(b.variables)) raw = mergeOverlay(raw, { variables: b.variables });
  const vars: Obj = { ...(isObj(raw.variables) ? raw.variables : {}), ...(o.vars ?? {}) };
  if (o.env) vars.env ??= o.env;
  const { environments: _e, variables: _v, include: _i, orgs: _o, ...rest } = raw;
  const dir = dirname(resolve(file));
  const secrets = o.resolveSecrets !== false;
  const out = (await interpolate(rest, async (kind, ref) => {
    if (kind === "var") {
      if (!(ref in vars)) throw new Error(`\${var:${ref}}: undefined variable`);
      return vars[ref];
    }
    if (!secrets) return `\${${kind}:${ref}}`;
    if (kind === "env") {
      const v = environ[ref];
      if (v === undefined) throw new Error(`\${env:${ref}}: environment variable not set`);
      return v;
    }
    if (kind === "file") return readFileSync(resolve(dir, ref), "utf8").trim();
    return vault(ref, environ, o.http ?? fetch);
  })) as Obj;

  const env = o.env;
  const locate: Loaded["locate"] = (kind, item, field) => {
    const keys = new Set<string>();
    for (const i of [item, { ...item, propertyId: undefined }])
      try {
        keys.add(itemKey(kind, i));
      } catch {}
    const has = (v: Obj | undefined): boolean => {
      const list = v?.[kind];
      const items = Array.isArray(list) ? list : isObj(list) ? [list] : [];
      return items.some((i) => isObj(i) && keys.has(itemKey(kind, i)) && Object.hasOwn(i, field));
    };
    const layers: { file: string; under: string[]; value: Obj | undefined }[] = [];
    if (env) {
      if (rootOverlay) layers.push({ file: rootOverlay.file, under: [], value: rootOverlay.value });
      for (const p of [...parts].reverse()) {
        const envs = baseOf(p).environments;
        const block = isObj(envs) ? envs[env] : undefined;
        if (isObj(block)) layers.push({ file: p.file, under: ["environments", env], value: block });
      }
      for (const p of [...parts].reverse())
        if (p.overlay) layers.push({ file: p.overlay.file, under: [], value: p.overlay.value });
    }
    for (const p of [...parts].reverse())
      if (!p.schemaFile) layers.push({ file: p.file, under: [], value: baseOf(p) });
    const hit = layers.find((l) => has(l.value));
    return hit ? { file: hit.file, under: hit.under } : undefined;
  };
  return {
    raw: out,
    origins,
    locs,
    parts,
    warnings,
    ...(rootOverlay ? { rootOverlay } : {}),
    locate,
  };
}

/** The part's own value without its sibling overlay (loadFull merged that into `value`). */
function baseOf(p: Part): Obj {
  return (p.doc.value ?? {}) as Obj;
}

/** Merged, interpolated raw document (before it becomes a Config). */
export async function loadRaw(file: string, o: LoadOptions = {}): Promise<Obj> {
  return (await loadFull(file, o)).raw;
}

export const loadConfig = async (file: string, o: LoadOptions = {}): Promise<Config> =>
  configFromRaw(await loadRaw(file, o));

/** The config and where each item came from. */
export async function loadWithOrigins(
  file: string,
  o: LoadOptions = {},
): Promise<{ config: Config; loaded: Loaded }> {
  const loaded = await loadFull(file, o);
  return { config: configFromRaw(loaded.raw), loaded };
}

/** The file that defines an item of a plan (its `desired`), as printed after the change. */
export function originOf(origins: Map<string, string>, kind: Kind, d: Obj): string | undefined {
  const a = adapter(kind);
  for (const i of [d, { ...d, propertyId: undefined }]) {
    const hit = origins.get(`${kind}/${a.key(i as never)}`);
    if (hit) return hit;
  }
  return undefined;
}
