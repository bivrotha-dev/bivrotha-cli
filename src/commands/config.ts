import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import {
  type Api,
  applyChanges,
  fetchLive,
  fetchPolicy,
  planAgainstLive,
  sensitive,
} from "../apply/client.ts";
import { formatMarkdown } from "../apply/command.ts";
import {
  type Change,
  type Config,
  formatPlan,
  KINDS,
  type Kind,
  parseConfig,
  planDigest,
} from "../apply/plan.ts";
import { PROMOTABLE, promotePlan, propertyEnvironment, propertyScoped } from "../apply/promote.ts";
import { type Args, CliError, EXIT, has, need, str, usage } from "../args.ts";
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

/**
 * The files of `export --split`: one `<kind>.<ext>` per kind and one `schemas/<event>.schema.json` per
 * schema that is nothing but its JSON Schema (the schema's title is the event name), as paths relative
 * to the output directory, plus the root file text that includes them (paths relative to the root file).
 */
export function splitFiles(
  config: Record<string, unknown[]>,
  o: { dir: string; root: string; json: boolean; header: string },
): { files: Map<string, string>; root: string } {
  const files = new Map<string, string>();
  const ext = o.json ? "json" : "yaml";
  const doc = (v: unknown) =>
    o.json ? `${JSON.stringify(v, null, 2)}\n` : `${o.header}${yamlDoc(v)}`;
  for (const [kind, items] of Object.entries(config)) {
    let rest = items;
    if (kind === "schemas") {
      rest = [];
      for (const it of items as Record<string, unknown>[]) {
        const js = it.jsonSchema as { title?: unknown } | undefined;
        const onlySchema = Object.keys(it).every((k) => k === "name" || k === "jsonSchema");
        if (onlySchema && js && typeof js === "object" && js.title === it.name)
          files.set(`schemas/${String(it.name)}.schema.json`, `${JSON.stringify(js, null, 2)}\n`);
        else rest.push(it);
      }
    }
    if (rest.length) files.set(`${kind}.${ext}`, doc({ [kind]: rest }));
  }
  const rel = relative(dirname(o.root), o.dir).split("\\").join("/") || ".";
  const include = [`${rel}/*.${ext}`];
  if ([...files.keys()].some((f) => f.startsWith("schemas/")))
    include.push(`${rel}/schemas/*.schema.json`);
  return { files, root: doc({ version: 1, include }) };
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
  const header = `# Exported by \`bivrotha export\` from ${ctx.apiUrl} org ${ctx.org ?? "?"} at ${new Date().toISOString()}\n`;
  const out = str(a, "--out");
  const dir = str(a, "--split");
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
          .map(([k, v]) => `${v.length} ${k}`)
          .join(", ")}\n`,
      );
    } else e.io.out(doc);
  }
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
  { names: ["promote"], run: promote },
];
