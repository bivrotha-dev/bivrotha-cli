import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { adapter, KINDS, type Kind } from "./kinds.ts";
import { type Config, configFromRaw } from "./plan.ts";
import { parseYaml } from "./yaml.ts";

/**
 * Loads a config file (CFG-3, CFG-4):
 *  - `environments: {<env>: <overlay>}` in the file, then a sibling `<file>.<env>.yaml` overlay, merged over the base;
 *  - variables from `variables:`, the overlays, then `--var k=v`, referenced as `${var:name}`;
 *  - secrets only by reference: `${env:NAME}`, `${file:./path}`, `${vault:kv/data/path#field}`.
 * Fields that hold secrets must be a reference; an inline value is an error, so secrets never land in git.
 */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

export const SECRET_FIELDS =
  /^(secret|password|passwd|apiToken|apiKey|api_key|token|accessToken|privateKey|private_key|clientSecret|client_secret|accessKey|secretKey|dsn|connectionString|credentials|webhookSecret|signingSecret|writeKey)$/;
const REF = /\$\{(env|file|var|vault):([^}]+)\}/g;
const ONLY_REF = /^\$\{(env|file|vault):[^}]+\}$/;

export interface LoadOptions {
  env?: string | undefined;
  vars?: Record<string, string>;
  /** process.env by default */
  environ?: Record<string, string | undefined>;
  /** fetch for ${vault:...}; global fetch by default */
  http?: typeof fetch;
}

export function parseText(text: string): Obj {
  const t = text.trimStart();
  return ((t.startsWith("{") ? JSON.parse(text) : parseYaml(text)) ?? {}) as Obj;
}

/** Identity of a list item for overlay merging (same key the plan uses, before property refs resolve). */
function itemKey(kind: string, it: Obj): string {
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

/** Throws on a secret field holding an inline value instead of a reference. */
export function checkSecrets(v: unknown, path = ""): void {
  if (Array.isArray(v))
    v.forEach((x, i) => {
      checkSecrets(x, `${path}[${i}]`);
    });
  else if (isObj(v))
    for (const [k, x] of Object.entries(v)) {
      const p = path ? `${path}.${k}` : k;
      const ref = typeof x === "string" && ONLY_REF.test(x);
      if (SECRET_FIELDS.test(k) && x != null && x !== "" && !ref)
        throw new Error(
          `${p}: secrets must be a reference like "\${env:NAME}", "\${file:./path}" or "\${vault:path#field}", never inline`,
        );
      // Destination and connection configs name their secret fields freely; check by name there too.
      checkSecrets(x, p);
    }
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

/** Merged, interpolated raw document (before it becomes a Config). */
export async function loadRaw(file: string, o: LoadOptions = {}): Promise<Obj> {
  const environ = o.environ ?? process.env;
  let raw = parseText(readFileSync(file, "utf8"));
  checkSecrets(raw);
  const envs = isObj(raw.environments) ? raw.environments : {};
  if (o.env) {
    const sib = file.replace(/(\.ya?ml|\.json)?$/, `.${o.env}$1`);
    const fileOver = sib !== file && existsSync(sib) ? parseText(readFileSync(sib, "utf8")) : null;
    if (!envs[o.env] && !fileOver)
      throw new Error(`environment "${o.env}": no environments.${o.env} block and no ${sib}`);
    if (fileOver) checkSecrets(fileOver);
    if (isObj(envs[o.env])) raw = mergeOverlay(raw, envs[o.env] as Obj);
    if (fileOver) raw = mergeOverlay(raw, fileOver);
  }
  const vars: Obj = { ...(isObj(raw.variables) ? raw.variables : {}), ...(o.vars ?? {}) };
  if (o.env) vars.env ??= o.env;
  const { environments: _e, variables: _v, ...rest } = raw;
  const dir = dirname(resolve(file));
  return (await interpolate(rest, async (kind, ref) => {
    if (kind === "var") {
      if (!(ref in vars)) throw new Error(`\${var:${ref}}: undefined variable`);
      return vars[ref];
    }
    if (kind === "env") {
      const v = environ[ref];
      if (v === undefined) throw new Error(`\${env:${ref}}: environment variable not set`);
      return v;
    }
    if (kind === "file") return readFileSync(resolve(dir, ref), "utf8").trim();
    return vault(ref, environ, o.http ?? fetch);
  })) as Obj;
}

export const loadConfig = async (file: string, o: LoadOptions = {}): Promise<Config> =>
  configFromRaw(await loadRaw(file, o));
