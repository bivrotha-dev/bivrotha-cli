import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import {
  type Api,
  applyChanges,
  call,
  fetchLive,
  fetchPolicy,
  sensitive,
} from "../apply/client.ts";
import { formatMarkdown, propertyNames } from "../apply/command.ts";
import { PACKS } from "../apply/kinds/vocabulary.ts";
import { adapter, rowsOf } from "../apply/kinds.ts";
import { type Config, formatPlan, KINDS, type Kind, planDigest } from "../apply/plan.ts";
import { PROMOTABLE, promotePlan, propertyEnvironment, propertyScoped } from "../apply/promote.ts";
import { configSchema } from "../apply/validate.ts";
import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { explicitMode, render, yamlDoc } from "../output.ts";
import type { Env } from "./env.ts";

/** Server-managed fields never written to config (they would show as drift or fail on create). */
const SERVER = new Set([
  "id",
  "orgId",
  "tenantId",
  "propertyId",
  "createdAt",
  "updatedAt",
  "createdBy",
  "updatedBy",
  "deletedAt",
  "version",
  "etag",
  // links and keys the server makes for a resource
  "dashboardUrl",
  // the environment space a property of an isolated org lives in
  "spaceId",
]);

/** What the server assigns to a resource of one kind, which a file cannot state: kind -> fields. */
const ASSIGNED: Record<string, string[]> = {
  properties: ["publicKey"],
  sources: ["publicKey", "keys", "prefix", "expiresAt", "builtIn"],
};

/** Kinds whose items name a property, which the export keeps as `propertyId` (the other kinds drop it). */
const KEEP_PROPERTY = new Set([
  "monitors",
  "networkControls",
  "retention",
  "serviceAccounts",
  "hostnames",
  "keys",
]);

/** Secret-bearing fields of a live row that the export writes as `${env:...}` references: kind -> field. */
const REF_FIELDS: Record<string, string> = { alertChannels: "target" };

/** The fields a kind's schema lists, when it lists them exhaustively (`additionalProperties: false`). */
let schemaDoc: { properties?: Record<string, Record<string, unknown>> } | undefined;
function closedFields(kind: string): Set<string> | null {
  schemaDoc ??= configSchema() as NonNullable<typeof schemaDoc>;
  const s = schemaDoc?.properties?.[kind];
  const items = (s?.type === "array" ? s.items : s) as
    | { additionalProperties?: unknown; properties?: Record<string, unknown> }
    | undefined;
  return items?.additionalProperties === false && items.properties
    ? new Set(Object.keys(items.properties))
    : null;
}

const envName = (...p: string[]) =>
  p
    .join("_")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_|_$/g, "");

/**
 * Live account -> config-as-code (CLI-9). Destination config values come back as digests, so they
 * are written as ${env:...} references (CFG-3) and listed, never as values.
 */
export function toConfig(live: Config): {
  config: Record<string, unknown[] | Record<string, unknown>>;
  secrets: string[];
} {
  const config: Record<string, unknown[] | Record<string, unknown>> = {};
  const secrets: string[] = [];
  // a property is named in the file by its name: an id means nothing in another org
  const propName = new Map(
    (live.properties ?? []).map((p) => [String(p.id), String(p.name)] as const),
  );
  for (const k of KINDS) {
    const rows = live[k];
    if (!rows) continue;
    // a kind that lists its fields exhaustively gets only those: the live row also holds what the
    // server keeps (delivery status, timestamps), which the file would reject
    const closed = closedFields(k);
    const items = rows
      .map((r) => {
        // a kind that is keyed by its property has no `name` of its own (the property is its name)
        const named = !closed || closed.has("name");
        const o: Record<string, unknown> = named ? { name: r.name } : {};
        const prop = typeof r.propertyId === "string" ? propName.get(r.propertyId) : undefined;
        const byName = prop !== undefined && (!closed || closed.has("property"));
        if (byName) {
          o.property = prop;
          if (named && r.name === r.propertyId) o.name = prop;
        }
        for (const [f, v] of Object.entries(r)) {
          if (byName && f === "propertyId") continue;
          if (ASSIGNED[k]?.includes(f)) continue;
          // a sealed secret is never listed back; the file names where its value comes from
          if (k === "warehouseConnections" && f === "secretKeys" && Array.isArray(v)) {
            o.secrets = Object.fromEntries(
              (v as string[]).map((key) => {
                const ref = envName(k, String(r.name), key);
                secrets.push(ref);
                return [key, `\${env:${ref}}`];
              }),
            );
            continue;
          }
          if (SERVER.has(f) && !(f === "propertyId" && KEEP_PROPERTY.has(k))) continue;
          if (f === "name" || v === null || v === undefined) continue;
          if (closed && !closed.has(f)) continue;
          if (REF_FIELDS[k] === f) {
            const ref = envName(k, r.name, f);
            secrets.push(ref);
            o[f] = `\${env:${ref}}`;
            continue;
          }
          if (k === "schemas" && f === "eventName") continue;
          // `settings` of a destination holds its public keys and a secret key's state; `config` has the references
          if (k === "destinations" && f === "settings") continue;
          if (k === "destinations" && f === "config" && v && typeof v === "object") {
            o.config = Object.fromEntries(
              Object.keys(v).map((key) => {
                const ref = envName("DEST", r.name, key);
                secrets.push(ref);
                return [key, `\${env:${ref}}`];
              }),
            );
            continue;
          }
          o[f] = v;
        }
        // a source's secret is sealed and never listed back, yet creating one needs it
        if (k === "connectors") {
          const ref = envName(k, String(r.connector), String(r.sourceKey), "secret");
          secrets.push(ref);
          o.secret = `\${env:${ref}}`;
        }
        return o;
      })
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    // a singleton is one map in the file, with no name
    if (adapter(k).singleton) {
      // an org with no pack installed has no vocabulary to write (a file needs one pack at least)
      if (items[0] && !(k === "vocabulary" && !(items[0].packs as unknown[] | undefined)?.length)) {
        const { name: _n, ...one } = items[0];
        config[k] = one;
      }
    } else config[k] = items;
  }
  return { config, secrets };
}

/** ${env:NAME} -> value. Missing variables are an error, never an empty string (CFG-3). */
export function interpolate(text: string, env: Record<string, string | undefined>): string {
  const missing = new Set<string>();
  const out = text.replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, n: string) => {
    const v = env[n];
    if (v === undefined) missing.add(n);
    // JSON-escape the value body so quotes in secrets cannot break the document.
    return v === undefined ? "" : JSON.stringify(v).slice(1, -1);
  });
  if (missing.size)
    throw new CliError(`config references unset variables: ${[...missing].join(", ")}`, EXIT.USAGE);
  return out;
}

/**
 * The files of `export --split`: one `<kind>.<ext>` per kind and one `schemas/<event>.schema.json` per
 * schema that is nothing but its JSON Schema (the schema's title is the event name), as paths relative
 * to the output directory, plus the root file text that includes them (paths relative to the root file).
 */
export function splitFiles(
  config: Record<string, unknown[] | Record<string, unknown>>,
  o: { dir: string; root: string; json: boolean; header: string },
): { files: Map<string, string>; root: string } {
  const files = new Map<string, string>();
  const ext = o.json ? "json" : "yaml";
  const doc = (v: unknown) =>
    o.json ? `${JSON.stringify(v, null, 2)}\n` : `${o.header}${yamlDoc(v)}`;
  for (const [kind, items] of Object.entries(config)) {
    let rest = items;
    if (kind === "schemas" && Array.isArray(items)) {
      rest = [];
      for (const it of items as Record<string, unknown>[]) {
        const js = it.jsonSchema as { title?: unknown } | undefined;
        const onlySchema = Object.keys(it).every((k) => k === "name" || k === "jsonSchema");
        if (onlySchema && js && typeof js === "object" && js.title === it.name)
          files.set(`schemas/${String(it.name)}.schema.json`, `${JSON.stringify(js, null, 2)}\n`);
        else rest.push(it);
      }
    }
    if (!Array.isArray(rest) || rest.length) files.set(`${kind}.${ext}`, doc({ [kind]: rest }));
  }
  const rel = relative(dirname(o.root), o.dir).split("\\").join("/") || ".";
  const include = [`${rel}/*.${ext}`];
  if ([...files.keys()].some((f) => f.startsWith("schemas/")))
    include.push(`${rel}/schemas/*.schema.json`);
  return { files, root: doc({ version: 1, include }) };
}

/** The export without its first line (`# Exported by ... at <time>`), so two exports of one state compare equal. */
const body = (t: string) => (t.startsWith("# Exported by ") ? t.slice(t.indexOf("\n") + 1) : t);

/**
 * Files under `dir` that an export would not write (`--check`): a kind that left the account must
 * show up as a difference, not only a kind that changed.
 */
function strayFiles(dir: string, written: Set<string>): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    if (!existsSync(d)) return;
    for (const name of readdirSync(d)) {
      const abs = join(d, name);
      const rel = relative(dir, abs).split("\\").join("/");
      if (statSync(abs).isDirectory()) walk(abs);
      else if (/\.(ya?ml|json)$/.test(name) && !written.has(rel)) out.push(rel);
    }
  };
  walk(dir);
  return out;
}

export async function exportCmd(e: Env): Promise<unknown> {
  const a = e.args;
  const ctx = e.ctx();
  if (!ctx.token) throw new CliError("not logged in", EXIT.AUTH);
  const kinds = (str(a, "--kinds")?.split(",") ?? [...KINDS]) as Kind[];
  for (const k of kinds)
    if (!(KINDS as readonly string[]).includes(k))
      throw usage(`--kinds: unknown kind ${k} (${KINDS.join(",")})`);
  const api: Api = { base: ctx.apiUrl, token: ctx.token, org: ctx.org, http: e.fetch };
  // an explicit --property keeps that property's resources only (the profile's default does not scope an export)
  const scope = str(a, "--property");
  const names = scope ? await propertyNames(api, scope) : undefined;
  // a per-property kind is listed for the properties it is asked about: every property, or the scoped one
  const ids = (
    rowsOf(await call(api, "GET", "properties").catch(() => [])) as { id?: string; name?: string }[]
  )
    .filter((p) => !names || names.has(String(p.id)))
    .map((p) => String(p.id));
  const seed: Config = {
    ...Object.fromEntries(
      kinds
        .filter((k) => adapter(k).property)
        .map((k) => [k, ids.map((id) => ({ name: id, propertyId: id }))]),
    ),
    // the packs an org installs are read by asking about each of them
    ...(kinds.includes("vocabulary") ? { vocabulary: [{ name: "default", packs: PACKS }] } : {}),
  };
  let live = await fetchLive(api, kinds, seed);
  if (names) {
    live = Object.fromEntries(
      Object.entries(live)
        .filter(([k]) => adapter(k as Kind).property)
        .map(([k, rows]) => [
          k,
          (rows ?? []).filter((r) =>
            [r.propertyId, r.property].some((v) => typeof v === "string" && names.has(v)),
          ),
        ]),
    ) as Config;
  }
  const { config, secrets } = toConfig(live);
  const json = str(a, "--format") === "json" || /\.json$/.test(str(a, "--out") ?? "");
  const header = `# Exported by \`bivrotha export\` from ${ctx.apiUrl} org ${ctx.org ?? "?"} at ${new Date().toISOString()}\n`;
  const out = str(a, "--out");
  const dir = str(a, "--split");
  if (has(a, "--check")) {
    // the files an export would write, against the ones on disk
    const want = new Map<string, string>();
    if (dir) {
      const root = out ?? (json ? "bivrotha.json" : "bivrotha.yaml");
      const sp = splitFiles(config, { dir, root, json, header });
      want.set(root, sp.root);
      for (const [f, text] of sp.files) want.set(join(dir, f), text);
    } else
      want.set(
        out ?? (json ? "bivrotha.json" : "bivrotha.yaml"),
        json ? `${JSON.stringify(config, null, 2)}\n` : `${header}${yamlDoc(config)}`,
      );
    const differ: { file: string; why: string }[] = [];
    for (const [f, text] of want) {
      if (!existsSync(f)) differ.push({ file: f, why: "missing" });
      else if (body(readFileSync(f, "utf8")) !== body(text))
        differ.push({ file: f, why: "differs" });
    }
    if (dir)
      for (const f of strayFiles(
        dir,
        new Set([...want.keys()].map((k) => relative(dir, k).split("\\").join("/"))),
      ))
        differ.push({ file: join(dir, f), why: "not in the account" });
    const mode = explicitMode(a);
    if (mode && mode !== "table")
      e.io.out(render({ schemaVersion: 1, ok: !differ.length, differ }, mode));
    else if (differ.length) {
      for (const d of differ) e.io.err(`${d.file}: ${d.why}\n`);
      e.io.err("the files do not match the live account; run `bivrotha export` to refresh them\n");
    } else e.io.out("ok: the files match the live account\n");
    return differ.length ? EXIT.USAGE : EXIT.OK;
  }
  if (dir) {
    const root = out ?? (json ? "bivrotha.json" : "bivrotha.yaml");
    const sp = splitFiles(config, { dir, root, json, header });
    for (const [f, text] of sp.files) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), text);
    }
    mkdirSync(dirname(root) || ".", { recursive: true });
    writeFileSync(root, sp.root);
    e.io.err(`wrote ${root} and ${sp.files.size} file(s) under ${dir}/\n`);
  } else {
    const doc = json ? `${JSON.stringify(config, null, 2)}\n` : `${header}${yamlDoc(config)}`;
    if (out) {
      writeFileSync(out, doc);
      e.io.err(
        `wrote ${out}: ${Object.entries(config)
          .map(([k, v]) => `${Array.isArray(v) ? v.length : 1} ${k}`)
          .join(", ")}\n`,
      );
    } else e.io.out(doc);
  }
  if (secrets.length) e.io.err(`set these before \`bivrotha apply\`: ${secrets.join(" ")}\n`);
  return EXIT.OK;
}

/** `promote <fromEnv> <toEnv> [--kinds ...] [--dry-run] [--yes] [--confirm-env prod]` (CLI-17, DX-66). */
export async function promote(e: Env): Promise<number> {
  const a = e.args;
  const usageText = "bivrotha promote <fromEnv> <toEnv>";
  const fromEnv = need(a, 1, usageText);
  const toEnv = need(a, 2, usageText);
  const ctx = e.ctx();
  const envs = ctx.profile.environments ?? {};
  const src = envs[fromEnv]?.property;
  const dst = envs[toEnv]?.property;
  if (!src || !dst)
    throw new CliError(
      `define both environments first: bivrotha env set ${fromEnv} <propertyId>`,
      EXIT.USAGE,
    );
  if (!ctx.token) throw new CliError("not logged in", EXIT.AUTH);
  const asked = str(a, "--kinds")?.split(",");
  for (const k of asked ?? [])
    if (!(PROMOTABLE as readonly string[]).includes(k))
      throw usage(`--kinds: one of ${PROMOTABLE.join(",")}`);
  const kinds = (asked as Kind[] | undefined) ?? PROMOTABLE.filter(propertyScoped);
  const api: Api = {
    base: ctx.apiUrl,
    token: ctx.token,
    org: ctx.org,
    http: e.fetch,
    confirmEnv: str(a, "--confirm-env"),
  };
  const { changes, kept, shared } = await promotePlan(api, src, dst, kinds);
  const mode = explicitMode(a);
  const bare = changes.map(({ desired: _d, live: _l, ...c }) => c);
  if (mode && mode !== "table")
    e.io.out(
      render({ schemaVersion: 1, from: fromEnv, to: toEnv, changes: bare, kept, shared }, mode),
    );
  else {
    e.io.out(
      changes.length ? formatPlan(changes) : `No changes. ${toEnv} already matches ${fromEnv}.\n`,
    );
    for (const k of kept)
      e.io.out(
        k.value === undefined
          ? `kept: ${k.kind}/${k.name}.${k.field} is environment-specific; ${toEnv} has none, so it is not copied\n`
          : `kept: ${k.kind}/${k.name}.${k.field} is environment-specific; ${toEnv} keeps ${JSON.stringify(k.value)}\n`,
      );
    for (const k of shared)
      e.io.out(`${k}: shared by every property of the org, there is nothing to promote\n`);
    e.io.out(`\nPromote ${fromEnv} -> ${toEnv}: ${changes.length} change(s).\n`);
  }
  const md = str(a, "--markdown");
  if (md) writeFileSync(md, formatMarkdown(changes, { digest: planDigest(changes), env: toEnv }));
  if (!changes.length) return EXIT.OK;
  if (has(a, "--dry-run")) return has(a, "--detailed-exitcode") ? EXIT.USAGE : EXIT.OK;
  const policy = await fetchPolicy(api);
  const gated = policy.requireApproval ? sensitive(policy, changes) : [];
  if (gated.length)
    throw new CliError(
      `${gated.map((g) => `${g.kind}/${g.name}`).join(", ")} need a second approver: promote cannot request one; use \`bivrotha plan\` and \`approval request\``,
      EXIT.APPROVAL,
    );
  const env = await propertyEnvironment(api, dst);
  if (env === undefined)
    throw new CliError(`${toEnv}: property ${dst} is not in this org`, EXIT.NOT_FOUND);
  if (env === "prod" && api.confirmEnv !== "prod")
    throw new CliError(
      `${toEnv} is a prod property: pass --confirm-env prod to change it`,
      EXIT.USAGE,
    );
  if (!has(a, "--yes", "-y")) {
    if (!e.io.confirm) throw new CliError("not a terminal: pass --yes", EXIT.ERROR);
    if (!(await e.io.confirm(`Promote ${changes.length} change(s) into ${toEnv}?`)))
      return EXIT.ERROR;
  }
  await applyChanges(api, changes);
  e.io.err(`promoted ${changes.length} change(s) into ${toEnv}\n`);
  return EXIT.OK;
}

export const command: Command[] = [
  { names: ["export", "pull"], run: exportCmd },
  // `promote --from <property> --to <property>` is commands/promote.ts
  { names: ["promote"], when: (a) => !has(a, "--from") && !has(a, "--to"), run: promote },
];
