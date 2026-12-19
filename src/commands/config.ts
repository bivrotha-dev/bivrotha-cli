import { readFileSync, writeFileSync } from "node:fs";
import { applyChanges, fetchLive, planAgainstLive } from "../apply/client.ts";
import {
  type Change,
  type Config,
  formatPlan,
  KINDS,
  type Kind,
  parseConfig,
} from "../apply/plan.ts";
import { type Args, CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { yamlDoc } from "../output.ts";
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
]);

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
export function toConfig(live: Config): { config: Record<string, unknown[]>; secrets: string[] } {
  const config: Record<string, unknown[]> = {};
  const secrets: string[] = [];
  for (const k of KINDS) {
    const rows = live[k];
    if (!rows) continue;
    config[k] = rows
      .map((r) => {
        const o: Record<string, unknown> = { name: r.name };
        for (const [f, v] of Object.entries(r)) {
          if (SERVER.has(f) || f === "name" || v === null || v === undefined) continue;
          if (k === "schemas" && f === "eventName") continue;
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
        return o;
      })
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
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

export async function exportCmd(e: Env): Promise<unknown> {
  const a = e.args;
  const ctx = e.ctx();
  if (!ctx.token) throw new CliError("not logged in", EXIT.AUTH);
  const kinds = (str(a, "--kinds")?.split(",") ?? [...KINDS]) as Kind[];
  for (const k of kinds)
    if (!(KINDS as readonly string[]).includes(k))
      throw usage(`--kinds: unknown kind ${k} (${KINDS.join(",")})`);
  const live = await fetchLive(
    { base: ctx.apiUrl, token: ctx.token, org: ctx.org, http: e.fetch },
    kinds,
  );
  const { config, secrets } = toConfig(live);
  const json = str(a, "--format") === "json" || /\.json$/.test(str(a, "--out") ?? "");
  const doc = json
    ? `${JSON.stringify(config, null, 2)}\n`
    : `# Exported by \`bivrotha export\` from ${ctx.apiUrl} org ${ctx.org ?? "?"} at ${new Date().toISOString()}\n${yamlDoc(config)}`;
  const out = str(a, "--out");
  if (out) {
    writeFileSync(out, doc);
    e.io.err(
      `wrote ${out}: ${Object.entries(config)
        .map(([k, v]) => `${v.length} ${k}`)
        .join(", ")}\n`,
    );
  } else e.io.out(doc);
  if (secrets.length) e.io.err(`set these before \`bivrotha apply\`: ${secrets.join(" ")}\n`);
  return EXIT.OK;
}

interface PlanFile {
  version: 1;
  createdAt: string;
  api: string;
  org: string | null;
  config: string;
  changes: Change[];
}

const key = (c: Change) => `${c.op} ${c.kind}/${c.name} ${JSON.stringify(c.fields ?? {})}`;

/** Keep only changes for --target kind/name (or kind). Repeatable. */
export function targetFilter(changes: Change[], targets: string[]): Change[] {
  if (!targets.length) return changes;
  return changes.filter((c) => targets.some((t) => t === c.kind || t === `${c.kind}/${c.name}`));
}

/** Same changes, ignoring order: an apply from a plan file refuses to run if live state moved since. */
export function samePlan(a: Change[], b: Change[]): boolean {
  const x = a.map(key).sort();
  const y = b.map(key).sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

/** `plan` and `apply` (CLI-11): --target, --detailed-exitcode, --out plan file, apply --plan, --prune. */
export async function planApply(e: Env, cmd: "plan" | "apply"): Promise<number> {
  const a: Args = e.args;
  const ctx = e.ctx();
  for (const w of ctx.warnings) e.io.err(`warning: ${w}\n`);
  const api = {
    base: ctx.apiUrl,
    token: ctx.token,
    org: ctx.org,
    confirmProd: has(a, "--confirm-prod"),
    http: e.fetch,
  };
  const planPath = cmd === "apply" ? str(a, "--plan") : undefined;
  let saved: PlanFile | undefined;
  let file = a.pos[1];
  if (planPath) {
    saved = JSON.parse(readFileSync(planPath, "utf8")) as PlanFile;
    if (saved.version !== 1)
      throw new CliError(`${planPath}: unknown plan file version`, EXIT.USAGE);
    if (saved.api !== ctx.apiUrl || (saved.org ?? undefined) !== ctx.org)
      throw new CliError(
        `${planPath} was made for ${saved.api} org ${saved.org}; current is ${ctx.apiUrl} org ${ctx.org}`,
        EXIT.USAGE,
      );
    file ??= saved.config;
  }
  if (!file)
    throw usage(
      `bivrotha ${cmd} <config.yaml> [--prune] [--target kind/name]${cmd === "plan" ? " [--out plan.json] [--detailed-exitcode]" : " [--plan plan.json] [--yes]"}`,
    );
  const desired = parseConfig(interpolate(readFileSync(file, "utf8"), e.env));
  const targets = a.all.get("--target") ?? [];
  const changes = targetFilter(await planAgainstLive(api, desired, has(a, "--prune")), targets);
  if (saved && !samePlan(saved.changes, changes))
    throw new CliError(
      "live state or config changed since the plan was saved (drift); run `bivrotha plan --out` again",
      EXIT.INVALID,
    );
  if (!has(a, "--quiet", "-q") || cmd === "plan") {
    if (has(a, "--json") || str(a, "--output") === "json")
      e.io.out(`${JSON.stringify({ changes }, null, 2)}\n`);
    else e.io.out(formatPlan(changes));
  }
  if (cmd === "plan") {
    const out = str(a, "--out");
    if (out) {
      const pf: PlanFile = {
        version: 1,
        createdAt: new Date().toISOString(),
        api: ctx.apiUrl,
        org: ctx.org ?? null,
        config: file,
        changes,
      };
      writeFileSync(out, `${JSON.stringify(pf, null, 2)}\n`);
      e.io.err(`saved plan to ${out}; apply it with: bivrotha apply --plan ${out}\n`);
    }
    return has(a, "--detailed-exitcode") && changes.length ? EXIT.USAGE : EXIT.OK;
  }
  if (!changes.length) return EXIT.OK;
  if (!has(a, "--yes", "-y") && !saved) {
    if (!e.io.confirm)
      throw new CliError("not a terminal: pass --yes to apply without a prompt", EXIT.ERROR);
    const del = changes.filter((c) => c.op === "delete").length;
    const warn = del ? `, including ${del} DELETION(S) that cannot be undone` : "";
    if (!(await e.io.confirm(`Apply ${changes.length} change(s)${warn}?`))) {
      e.io.err("aborted, nothing applied\n");
      return EXIT.ERROR;
    }
  }
  await applyChanges(api, changes);
  if (!has(a, "--quiet", "-q")) e.io.err(`applied ${changes.length} change(s)\n`);
  return EXIT.OK;
}

/** Fields compared when promoting; everything else is environment-specific. */
const PROMOTE: Record<string, { path: string; key: string; put: "collection" | "item" }> = {
  schemas: { path: "schemas", key: "eventName", put: "collection" },
  audiences: { path: "audiences", key: "name", put: "item" },
  flags: { path: "flags", key: "key", put: "collection" },
};

const strip = (r: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(r).filter(([k]) => !SERVER.has(k)));
const stable = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(stable).join(",")}]`
    : v && typeof v === "object"
      ? `{${Object.keys(v)
          .sort()
          .map((k) => `${k}:${stable((v as Record<string, unknown>)[k])}`)
          .join(",")}}`
      : JSON.stringify(v ?? null);

export interface PromoteStep {
  op: "create" | "update";
  kind: string;
  name: string;
  body: Record<string, unknown>;
  id?: string;
}

/** Pure diff for promote: what must change in `to` so it matches `from`. Never deletes. */
export function promotePlan(
  kind: string,
  from: Record<string, unknown>[],
  to: Record<string, unknown>[],
): PromoteStep[] {
  const spec = PROMOTE[kind];
  if (!spec) return [];
  const name = (r: Record<string, unknown>) => String(r[spec.key] ?? r.name ?? r.id);
  const have = new Map(to.map((r) => [name(r), r]));
  const steps: PromoteStep[] = [];
  for (const r of from) {
    const n = name(r);
    const t = have.get(n);
    const body = strip(r);
    if (!t) steps.push({ op: "create", kind, name: n, body });
    else if (stable(body) !== stable(strip(t)))
      steps.push({ op: "update", kind, name: n, body, ...(t.id ? { id: String(t.id) } : {}) });
  }
  return steps;
}

/** `promote <fromEnv> <toEnv> [--kinds schemas,audiences,flags] [--yes]` (CLI-17). */
export async function promote(e: Env): Promise<number> {
  const a = e.args;
  const fromEnv = need(a, 1, "bivrotha promote <fromEnv> <toEnv>");
  const toEnv = need(a, 2, "bivrotha promote <fromEnv> <toEnv>");
  const ctx = e.ctx();
  const envs = ctx.profile.environments ?? {};
  const src = envs[fromEnv]?.property;
  const dst = envs[toEnv]?.property;
  if (!src || !dst)
    throw new CliError(
      `define both environments first: bivrotha env set ${fromEnv} <propertyId>`,
      EXIT.USAGE,
    );
  const c = client(ctx, e.fetch);
  const kinds = str(a, "--kinds")?.split(",") ?? Object.keys(PROMOTE);
  const rows = (j: unknown) =>
    (Array.isArray(j) ? j : ((j as { items?: unknown[] })?.items ?? [])) as Record<
      string,
      unknown
    >[];
  const steps: PromoteStep[] = [];
  for (const k of kinds) {
    const spec = PROMOTE[k];
    if (!spec) throw usage(`--kinds: one of ${Object.keys(PROMOTE).join(",")}`);
    const from = rows(await c.mgmt("GET", spec.path, { query: { propertyId: src } }));
    const to = rows(await c.mgmt("GET", spec.path, { query: { propertyId: dst } }));
    steps.push(...promotePlan(k, from, to));
  }
  for (const s of steps) e.io.out(`${s.op === "create" ? "+" : "~"} ${s.kind}/${s.name}\n`);
  e.io.out(`\nPromote ${fromEnv} -> ${toEnv}: ${steps.length} change(s).\n`);
  if (!steps.length || has(a, "--dry-run")) return EXIT.OK;
  if (!has(a, "--yes", "-y")) {
    if (!e.io.confirm) throw new CliError("not a terminal: pass --yes", EXIT.ERROR);
    if (!(await e.io.confirm(`Promote ${steps.length} change(s) into ${toEnv}?`)))
      return EXIT.ERROR;
  }
  for (const s of steps) {
    const spec = PROMOTE[s.kind];
    if (!spec) continue;
    const q = { propertyId: dst };
    if (spec.put === "collection") await c.mgmt("PUT", spec.path, { query: q, body: s.body });
    else if (s.op === "create") await c.mgmt("POST", spec.path, { query: q, body: s.body });
    else await c.mgmt("PUT", `${spec.path}/${s.id}`, { query: q, body: s.body });
  }
  return EXIT.OK;
}

export const command: Command[] = [
  { names: ["export", "pull"], run: exportCmd },
  { names: ["promote"], run: promote },
];
