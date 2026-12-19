import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { kindsHelp, runConfig } from "./apply/command.ts";
import { type Args, CliError, EXIT, has, need, parseArgs, str, usage } from "./args.ts";
import { api } from "./commands/api.ts";
import { ASPECTS_HELP, aspects } from "./commands/aspects.ts";
import { envCmd, login, logout, use, whoami } from "./commands/auth.ts";
import { exportCmd, promote } from "./commands/config.ts";
import { dev } from "./commands/dev.ts";
import { doctor } from "./commands/doctor.ts";
import type { Env, IO } from "./commands/env.ts";
import { events } from "./commands/events.ts";
import { init } from "./commands/init.ts";
import { LOOKALIKE_HELP, lookalike } from "./commands/lookalike.ts";
import {
  audienceMembers,
  consent,
  flagsEval,
  group,
  preferences,
  profile,
  query,
  recommend,
} from "./commands/lookup.ts";
import { webhooks } from "./commands/webhooks.ts";
import { type Ctx, configDir, osSecrets, readConfig, resolveCtx, type Secrets } from "./ctx.ts";
import { emitJsonSchema, emitProto, emitTypeScript } from "./emit.ts";
import { emitDart, emitGo, emitKotlin, emitPython, emitSwift, trackedNames } from "./emit-langs.ts";
import { FLAGS_HELP, runFlags } from "./flags.ts";
import { client, type Fetch } from "./http.ts";
import { DEFAULT_CATALOG_MAP, formatReport, importSegment } from "./import/segment.ts";
import { importVendor, VENDORS, type Vendor } from "./import/vendors.ts";
import { COMMANDS, completion, updateNotice, VERSION } from "./meta.ts";
import { outputMode, render } from "./output.ts";
import { findResource, RESOURCES, runResource } from "./resources.ts";
import {
  bumpSatisfies,
  diffSchemas,
  importPlan,
  type Schema,
  validateEventSchema,
} from "./schema.ts";

export type { IO };

/** Per-command help, printed by `bivrotha <command> --help` (CLI-16). The README reference is generated from this. */
export const COMMAND_HELP: Record<string, string> = {
  login: `bivrotha login [--profile p] [--api url] [--org id] [--token t | --with-token] [--no-device]
  Device-code login when the server offers it, else paste a personal access token.
  The token goes to the OS keychain (macOS keychain, libsecret) or ~/.config/bivrotha/credentials.json (0600).
  CI: skip login and set BIVROTHA_TOKEN, or pass --token.`,
  logout:
    "bivrotha logout [--profile p] [--forget]   remove the stored token (--forget also drops the profile)",
  whoami:
    "bivrotha whoami   profile, API and edge URLs, org, property, environment, and the orgs the token can see",
  use: "bivrotha use org|property|profile <id>   set the context of the current profile\nbivrotha use key <bvk_secret> [--property id]   store the edge secret for a property in the keychain",
  env: "bivrotha env list | set <name> <propertyId> | rm <name>   name environments, then use --env <name> on any command",
  init: "bivrotha init [--property id] [--env dev] [--no-install]\n  Detect the framework, create a property and a key, write the env file, install the SDK, write a snippet, send a test event.",
  doctor:
    "bivrotha doctor [--timeout 15] [--json]\n  Checks token, org, property, domain verification, edge key, clock skew, a test event round trip and the profile read back. Exit 1 on any failure.",
  events: `bivrotha events send <name> [--data '{...}'] [--subject s] [--purpose analytics ...] [--dry-run]
bivrotha events tail [--name e] [--subject s] [--status quarantined]   live, Ctrl-C to stop
bivrotha events get <eventId>              the event's fate (receipt, quarantine or dead letter)
bivrotha events replay <deadLetterId...> | --all
bivrotha events import <file.ndjson|.json> [--limit 100] [--purpose p]   short form: {"event","properties","subject"}
bivrotha events import <file> --backfill [--from mixpanel|posthog|amplitude] [--account-ids]
bivrotha events delete --event-id <id> | --subject <s> | --from <iso> --to <iso> [--name e] [--dry-run]
bivrotha events refund <eventId> [--amount 12.30] [--currency EUR] [--reason r]
bivrotha events refunds [--event-id <id>]   status: applied, pending, rejected or expired
bivrotha events revenue --from <iso> --to <iso> [--subject s]   gross, refunded and net per currency
bivrotha events schema-settings [<event>]   allowed changes and sensitive fields per event
bivrotha events schema-settings set --data '{"eventName":"buy","sensitive":{"email":["support"]}}'
bivrotha events policy [set --data '{"piiMode":"redact","rules":{"*":{"sampleRate":0.5}}}']
bivrotha events traces [--subject s] [--since <iso>] [--limit 100]   live debugger rows`,
  profile: `bivrotha profile get <subject> [--purpose personalization] [--explain] [--include a,b]
  [--keys interest.*]   feature keys or globs
bivrotha profile changes [--after cursor] [--subject s] [--limit 100] [--legacy]   the change feed
bivrotha profile alias <anonymousId> <accountId>   join at login: profileId, merged, eventsMoved`,
  group: `bivrotha group list [--after cursor] [--limit 100]
bivrotha group get <groupId> [--purpose analytics] [--limit 50] [--after cursor]
bivrotha group delete <groupId>
bivrotha group set <groupId> --data '{"kind":"company","traits":{},"addMembers":[{"subject":"u1"}]}'`,
  recommend:
    "bivrotha recommend <subject> --slot <slot> | --catalog <name> [--strategy s] [--item id] [--limit 10] [--body req.json] [--purpose p]",
  flags:
    "bivrotha flags list|get|create|update|delete ...   manage flags (property-scoped: --property or --env)\nbivrotha flags eval <subject> [--name flagKey]   resolved variants for one person",
  preferences: `bivrotha preferences get <subject>                stored preferences
bivrotha preferences history <subject> [--limit 100]  who or what set each value, newest first
bivrotha preferences set <subject> --data '{"newsletter":true}' [--source stated|inferred|network]
bivrotha preferences clear <subject>
bivrotha preferences list|update|delete ...      the definitions (preference-definitions)`,
  audience:
    "bivrotha audience members <audienceId> [--subject s] [--purpose p] [--limit n] [--cursor c]",
  consent:
    "bivrotha consent get <subject>\nbivrotha consent set <subject> --purpose analytics [--purpose ...] [--deny p] [--notice v] [--region EU]\nbivrotha consent revoke <subject> [--purpose p] [--erase]",
  query: `bivrotha query series <event> [--grain hour|day] [--from 7d] [--to now]
bivrotha query funnel signup,activate,purchase [--window 86400] [--from 30d]
bivrotha query retention [--from 2026-12-01] [--limit cohorts]
bivrotha query breakdown [<event>] --by country|attr.plan|flag.key [--measure count|uniques]
bivrotha query content [<click event>] [--key post_id] [--conversion purchase] [--segments id,..]
bivrotha query json '{"event":"purchase","groupBy":["utm_source"],"measure":{"sum":"revenue"}}' | --file q.json
  Output: --output table|json|csv|yaml. Times: ISO 8601 or relative (90m, 24h, 7d).`,
  plan: `bivrotha plan <config.yaml> [--env <name>] [--var k=v]... [--prune] [--on-drift overwrite|adopt|fail]
           [--detailed-exitcode] [--json] [--markdown <file>] [--target kind[/name]]...
           [--out plan.json]
  Diff the config against the live workspace; exit 2 on changes with --detailed-exitcode.
  --target limits the plan to one kind or resource; --out saves it for \`apply --plan\`.
  Secrets only by reference: \${env:NAME}, \${file:./path}, \${vault:kv/data/path#field}. Variables: \${var:name}.
  JSON Schema for editors: https://bivrotha.com/schemas/config.v1.json
Resource kinds:
${kindsHelp()}`,
  apply: `bivrotha apply <config.yaml> (plan flags) [--plan plan.json] [--yes] [--no-lock] [--confirm-env prod] [--source <label>]
  Apply the diff (idempotent); asks first unless --yes; records state for drift. Exit 3: approval needed.`,
  approval: `bivrotha approval request <config.yaml> (plan flags) [--comment <text>]   ask a second person to approve this plan
bivrotha approval approve|reject <id> [--comment <text>]`,
  experiments: FLAGS_HELP.replaceAll("net ", "bivrotha "),
  export:
    "bivrotha export [--out bivrotha.yaml] [--kinds properties,sources,...] [--format yaml|json]\n  Write the live account as config as code. Secrets become ${env:...} references. `pull` is an alias.",
  promote:
    "bivrotha promote <fromEnv> <toEnv> [--kinds schemas,audiences,flags] [--dry-run] [--yes]   copy config between environments (never deletes)",
  generate: `bivrotha generate <schema-dir> --out <dir> [--format ts|swift|kotlin|python|go|dart|json-schema|proto] [--registry <url>] [--watch]
bivrotha generate <schema-dir> --check <src-dir>   exit 1 when code tracks an event that has no schema`,
  schema: `bivrotha schema validate <schema-dir>
bivrotha schema import <plan.json> --out <dir>   Segment/RudderStack tracking plan -> *.schema.json + unmapped report
bivrotha schema compat <old-dir> <new-dir>       exit 1 if a change needs a bigger version bump than declared`,
  import: `bivrotha import segment <export.json> [--out config.json] [--map slug=catalogId]   Segment or RudderStack workspace -> config (dry-run report)
bivrotha import rudderstack|amplitude|mixpanel|posthog|ga4 <file> --out <schema-dir>   event lists -> schemas`,
  dev: "bivrotha dev [--port 8787] [--schemas dir] [--strict] [--json]\n  A local edge: validates envelopes and schemas, prints events, serves receipts. No network, no test property.",
  webhooks: `bivrotha webhooks listen [--port 8788] [--forward-to http://localhost:3000/hook] [--secret s]
bivrotha webhooks verify --secret s --signature 't=..,v1=..' --file body.json [--tolerance 300]
bivrotha webhooks sign --secret s --file body.json
bivrotha webhooks trigger <url> --secret s [--event name] [--data '{...}']
  Secret may come from BIVROTHA_WEBHOOK_SECRET.`,
  lookalike: LOOKALIKE_HELP,
  aspects: ASPECTS_HELP,
  completion: "bivrotha completion bash|zsh|fish",
  api: `bivrotha api GET|POST|PUT|PATCH|DELETE /path[?query] [--data '{...}' | --file f.json|yaml]
  Any management API call (the dashboard's "Copy as CLI" uses this). Org comes from your profile.`,
};

export const HELP = `bivrotha ${VERSION} - Bivrotha developer CLI (alias: bv; \`net\` is deprecated)

Auth and context
  login, logout, whoami, use org|property|profile|key, env list|set|rm
Start
  init, doctor, dev
Data
  events send|tail|get|replay|import|delete|refund|refunds|revenue|policy|schema-settings|traces,
  profile get|changes|alias, group list|get|set|delete, recommend, flags eval, audience members,
  lookalike query|score|config|seeds|backtest, aspects list|search|show|relations|override,
  consent get|set|revoke, preferences get|history|set|clear,
  query series|funnel|retention|breakdown|content|json
Resources (list|get|create|update|delete, plus actions)
  ${RESOURCES.map((r) => r.name).join(", ")}
  schemas vocabulary install [version] [--merge], keys rotate|revoke <id>, tokens revoke <id>, properties verify <id>, destinations test <id>,
  journeys run <id>, models run <id>, experiments start|stop|results <id>, catalog-feeds run <id>
Config as code
  plan, apply, export (pull), promote, generate, schema validate|import|compat, import <vendor>
Tools
  api <METHOD> /path, webhooks listen|verify|sign|trigger, completion bash|zsh|fish, version

Global flags
  --json, --output table|json|yaml|csv, --quiet, --no-color, --profile p, --env name,
  --org id, --property id, --token t, --api url, --edge url, --help, --version
  Lists: --all (every page, following nextCursor), --sort, --limit, --cursor, --search

Environment (shared with the MCP server and SDKs)
  BIVROTHA_TOKEN, BIVROTHA_API_URL, BIVROTHA_EDGE_URL, BIVROTHA_ORG, BIVROTHA_PROPERTY_ID,
  BIVROTHA_API_KEY, BIVROTHA_PROFILE, BIVROTHA_ENV, BIVROTHA_CONFIG_DIR. NET_* still work for one release.

Exit codes
  0 ok, 1 error, 2 usage (or changes with plan --detailed-exitcode), 3 auth, 4 not found,
  5 invalid request, 6 service unavailable, 7 approval needed

Run \`bivrotha <command> --help\` for details.`;

function loadDir(dir: string): Schema[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".schema.json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as Schema);
}

async function fetchRegistry(url: string, f: Fetch): Promise<Schema[]> {
  const r = await f(url);
  if (!r.ok) throw new Error(`registry ${url}: HTTP ${r.status}`);
  const j = (await r.json()) as unknown;
  if (!Array.isArray(j)) throw new Error("registry response must be an array of schemas");
  return j as Schema[];
}

const EMITTERS: Record<string, [string, (s: Schema[]) => string]> = {
  ts: ["events.ts", emitTypeScript],
  swift: ["BivrothaEvents.swift", emitSwift],
  kotlin: ["BivrothaEvents.kt", (s) => emitKotlin(s)],
  python: ["bivrotha_events.py", emitPython],
  go: ["events.go", (s) => emitGo(s)],
  dart: ["bivrotha_events.dart", emitDart],
  "json-schema": ["events.schema.json", emitJsonSchema],
  proto: ["events.proto", (s) => emitProto(s)],
};

const SRC_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|swift|kt|py|go|dart|vue|svelte)$/;
const SKIP_DIR = new Set(["node_modules", ".git", "dist", "build", ".next", "vendor", "Pods"]);
function walk(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    if (SKIP_DIR.has(f)) continue;
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (SRC_EXT.test(f)) out.push(p);
  }
  return out;
}

async function generate(a: Args, e: Env): Promise<number> {
  const dir = a.pos[1];
  const registry = str(a, "--registry");
  const check = str(a, "--check");
  if (!dir && !registry)
    throw usage("bivrotha generate <schema-dir> --out <dir> | --check <src-dir>");
  const load = async () => {
    const schemas = registry ? await fetchRegistry(registry, e.fetch) : loadDir(dir ?? "");
    const bad = schemas.flatMap((s) => validateEventSchema(s).map((x) => `${s.title}: ${x}`));
    if (bad.length) throw new CliError(`invalid schemas:\n${bad.join("\n")}`, EXIT.INVALID);
    return schemas;
  };
  if (check) {
    const known = new Set((await load()).map((s) => s.title));
    const missing: string[] = [];
    for (const f of walk(check))
      for (const n of trackedNames(readFileSync(f, "utf8")))
        if (!known.has(n)) missing.push(`${f}: tracks "${n}", which has no schema`);
    if (missing.length) {
      e.io.err(`${missing.join("\n")}\n`);
      return EXIT.ERROR;
    }
    e.io.out(`ok: every tracked event has a schema (${known.size} schemas)\n`);
    return EXIT.OK;
  }
  const out = str(a, "--out");
  if (!out) throw usage("bivrotha generate <schema-dir> --out <dir>");
  const format = str(a, "--format") ?? "ts";
  const em = EMITTERS[format];
  if (!em) throw usage(`--format: one of ${Object.keys(EMITTERS).join(", ")}`);
  const once = async () => {
    const schemas = await load();
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, em[0]), em[1](schemas));
    e.io.out(`wrote ${join(out, em[0])} (${schemas.length} schemas)\n`);
  };
  await once();
  if (!has(a, "--watch") || !dir) return EXIT.OK;
  e.io.err(`watching ${dir}; Ctrl-C to stop\n`);
  // Poll mtimes: fs.watch misses edits on some editors and network filesystems.
  let last = "";
  const stamp = () =>
    readdirSync(dir)
      .filter((f) => f.endsWith(".schema.json"))
      .map((f) => `${f}:${statSync(join(dir, f)).mtimeMs}`)
      .join("|");
  last = stamp();
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      const s = stamp();
      if (s === last) return;
      last = s;
      once().catch((err) => e.io.err(`${err instanceof Error ? err.message : err}\n`));
    }, 500);
    process.on("SIGINT", () => {
      clearInterval(timer);
      resolve(EXIT.OK);
    });
  });
}

function schemaCmd(a: Args, e: Env): number {
  const sub = a.pos[1];
  if (sub === "validate") {
    const d = need(a, 2, "bivrotha schema validate <schema-dir>");
    const errs = loadDir(d).flatMap((s) => validateEventSchema(s).map((x) => `${s.title}: ${x}`));
    if (errs.length) {
      e.io.err(`${errs.join("\n")}\n`);
      return EXIT.ERROR;
    }
    e.io.out("ok\n");
    return EXIT.OK;
  }
  if (sub === "import") {
    const f = need(a, 2, "bivrotha schema import <plan.json> --out <dir>");
    const out = str(a, "--out");
    if (!out) throw usage("bivrotha schema import <plan.json> --out <dir>");
    return writeSchemas(e, importPlan(JSON.parse(readFileSync(f, "utf8"))), out);
  }
  if (sub === "compat") {
    const oldDir = need(a, 2, "bivrotha schema compat <old-dir> <new-dir>");
    const newDir = need(a, 3, "bivrotha schema compat <old-dir> <new-dir>");
    const oldS = new Map(loadDir(oldDir).map((s) => [s.title, s]));
    const next = loadDir(newDir);
    let fail = 0;
    for (const n of next) {
      const o = oldS.get(n.title);
      if (!o) continue;
      const { level, reasons } = diffSchemas(o, n);
      const ok = bumpSatisfies(o["x-version"] ?? "1.0.0", n["x-version"] ?? "1.0.0", level);
      e.io.out(`${n.title}: ${level}${ok ? "" : " (version bump insufficient)"}\n`);
      for (const r of reasons) e.io.out(`  ${r}\n`);
      if (!ok) fail = 1;
    }
    for (const t of oldS.keys())
      if (!next.some((n) => n.title === t)) {
        e.io.err(`${t}: removed (old versions must stay readable)\n`);
        fail = 1;
      }
    return fail;
  }
  throw usage("bivrotha schema validate|import|compat");
}

function writeSchemas(e: Env, r: { schemas: Schema[]; unmapped: string[] }, out: string): number {
  mkdirSync(out, { recursive: true });
  for (const s of r.schemas)
    writeFileSync(join(out, `${s.title}.schema.json`), `${JSON.stringify(s, null, 2)}\n`);
  e.io.out(`imported ${r.schemas.length} schemas\n`);
  for (const u of r.unmapped) e.io.out(`unmapped ${u}\n`);
  return EXIT.OK;
}

function importCmd(a: Args, e: Env): number {
  const vendor = need(a, 1, `bivrotha import ${VENDORS.join("|")} <file>`);
  const file = need(a, 2, `bivrotha import ${vendor} <file>`);
  const text = readFileSync(file, "utf8");
  // A Segment workspace export (sources, destinations) becomes config as code; Segment tracking plans go through `schema import`.
  if (vendor === "segment") {
    const map = { ...DEFAULT_CATALOG_MAP };
    for (const m of a.all.get("--map") ?? []) {
      const [k, v] = m.split("=");
      if (k && v) map[k] = v;
    }
    const r = importSegment(JSON.parse(text), map);
    e.io.out(formatReport(r));
    const out = str(a, "--out");
    if (out) writeFileSync(out, `${JSON.stringify(r.config, null, 2)}\n`);
    return EXIT.OK;
  }
  if (!(VENDORS as readonly string[]).includes(vendor))
    throw usage(`bivrotha import ${VENDORS.join("|")} <file>`);
  const out = str(a, "--out");
  if (!out) throw usage(`bivrotha import ${vendor} <file> --out <schema-dir>`);
  return writeSchemas(e, importVendor(vendor as Vendor, text), out);
}

export interface Deps {
  env?: Record<string, string | undefined>;
  fetch?: Fetch;
  secrets?: Secrets;
  dir?: string;
  tty?: boolean;
  stdin?: string;
}

async function dispatch(e: Env): Promise<unknown> {
  const a = e.args;
  const cmd = a.pos[0] ?? "";
  switch (cmd) {
    case "api":
      return api(e);
    case "login":
      return login(e, a);
    case "logout":
      return logout(e, a);
    case "whoami":
      return whoami(e);
    case "use":
      return use(e, a);
    case "env":
      return envCmd(e, a);
    case "init":
      return init(e);
    case "doctor":
      return doctor(e);
    case "dev":
      return dev(e);
    case "events":
      return events(e);
    case "profile":
    case "profiles":
      return profile(e);
    case "recommend":
      return recommend(e);
    case "lookalike":
    case "lookalikes":
      return lookalike(e);
    case "aspects":
    case "aspect":
      return aspects(e);
    case "group":
    case "groups":
      return group(e);
    case "consent":
      return consent(e);
    case "preferences":
    case "prefs":
      // get|history|set|clear <subject>; list|update|delete stay on preference-definitions
      if (["get", "history", "set", "clear"].includes(a.pos[1] ?? "")) return preferences(e);
      break;
    case "audience":
      if (a.pos[1] === "members") return audienceMembers(e);
      break;
    case "audiences":
      if (a.pos[1] === "members") return audienceMembers(e);
      break;
    case "flags":
    case "flag":
    case "experiments": {
      if (cmd !== "experiments" && a.pos[1] === "eval") return flagsEval(e);
      // Plain CRUD (and the experiment design verbs) go through the resource table.
      const fancy =
        cmd === "experiments" ? ["list", "results", "start", "stop"] : ["list", "get", "kill"];
      if (!fancy.includes(a.pos[1] ?? "")) {
        const res = findResource(cmd === "experiments" ? "experiments" : "flags");
        if (res) return runResource(client(e.ctx(), e.fetch), res, a, e.io.out);
      }
      // flag CRUD, kill switch and experiments (flags.ts) take the raw argument list
      const ctx = e.ctx();
      const argv = [
        ...a.pos.slice(1),
        ...[...a.flags].flatMap(([k, v]) => (v === true ? [k] : [k, v])),
      ];
      return runFlags(cmd === "experiments" ? "experiments" : "flags", argv, e.io, {
        base: ctx.apiUrl,
        token: ctx.token,
        org: ctx.org,
        http: e.fetch,
      });
    }
    case "query":
      return query(e);
    case "plan":
    case "apply":
    case "approval": {
      // config as code (apply/command.ts); the CLI profile supplies api, token and org unless flags or env do
      // --env here names a config environment overlay, which the profile may not know: fall back to env/flags
      let ctx: Partial<Ctx> = {};
      try {
        ctx = e.ctx();
      } catch {}
      const argv = [
        ...a.pos.slice(1),
        ...[...a.all].flatMap(([k, vs]) => vs.flatMap((v) => [k, v])),
      ];
      for (const [k, v] of a.flags) if (v === true) argv.push(k);
      return runConfig(cmd, argv, e.io, {
        ...(ctx.apiUrl ? { base: ctx.apiUrl } : {}),
        token: ctx.token,
        org: ctx.org,
      });
    }
    case "export":
    case "pull":
      return exportCmd(e);
    case "promote":
      return promote(e);
    case "generate":
      return generate(a, e);
    case "schemas":
      // POST /schemas/vocabulary installs the standard event vocabulary into the org
      if (a.pos[1] === "vocabulary" && a.pos[2] === "install")
        return client(e.ctx(), e.fetch).mgmt("POST", "schemas/vocabulary", {
          query: { version: a.pos[3], merge: has(a, "--merge") ? "true" : undefined },
        });
      break;
    case "schema":
      if (a.pos[1] === "validate" || a.pos[1] === "import" || a.pos[1] === "compat")
        return schemaCmd(a, e);
      break;
    case "import":
      return importCmd(a, e);
    case "webhooks":
    case "webhook":
      return webhooks(e);
    case "completion":
      e.io.out(
        completion(
          need(a, 1, "bivrotha completion bash|zsh|fish"),
          RESOURCES.map((r) => r.name),
        ),
      );
      return EXIT.OK;
    case "version":
      e.io.out(`${VERSION}\n`);
      return EXIT.OK;
  }
  const r = findResource(cmd);
  if (r) return runResource(client(e.ctx(), e.fetch), r, a, e.io.out);
  throw new CliError(`unknown command: ${a.pos.join(" ")}\n\n${HELP}`, EXIT.USAGE);
}

export async function run(argv: string[], io: IO, deps: Deps = {}): Promise<number> {
  let a: Args;
  try {
    a = parseArgs(argv);
  } catch (err) {
    io.err(`${err instanceof Error ? err.message : err}\n`);
    return EXIT.USAGE;
  }
  const cmd = a.pos[0];
  if (has(a, "--version", "-v") && !cmd) {
    io.out(`${VERSION}\n`);
    return EXIT.OK;
  }
  if (
    !cmd ||
    cmd === "help" ||
    (has(a, "--help", "-h") && !COMMAND_HELP[cmd] && !findResource(cmd))
  ) {
    const topic = cmd === "help" ? a.pos[1] : undefined;
    io.out(`${(topic && COMMAND_HELP[topic]) || HELP}\n`);
    return EXIT.OK;
  }
  if (has(a, "--help", "-h")) {
    const r = findResource(cmd);
    const extra = r
      ? `bivrotha ${r.name} ${[...r.verbs, ...Object.keys(r.actions ?? {})].join("|")} [id] [--data '{...}' | --file f.json|yaml]${r.property ? "  (property-scoped: --property or --env)" : ""}${r.note ? `\n  ${r.note}` : ""}${Object.entries(
          r.why ?? {},
        )
          .map(([v, w]) => `\n  no ${v}: ${w}`)
          .join("")}`
      : "";
    io.out(`${[COMMAND_HELP[cmd], extra].filter(Boolean).join("\n")}\n`);
    return EXIT.OK;
  }
  const env = deps.env ?? process.env;
  const dir = deps.dir ?? configDir(env);
  const quiet = has(a, "--quiet", "-q");
  const out: IO = { ...io, err: (s) => (quiet && !s.startsWith("error") ? undefined : io.err(s)) };
  let cached: Ctx | undefined;
  let secrets: Secrets | undefined;
  const sec = () => (secrets ??= deps.secrets ?? osSecrets(dir));
  // Lazy: keychain tools are only probed when a command actually needs a secret.
  const lazy: Secrets = {
    get kind() {
      return sec().kind;
    },
    get: (k) => sec().get(k),
    set: (k, v) => sec().set(k, v),
    delete: (k) => sec().delete(k),
  };
  const e: Env = {
    io: out,
    args: a,
    env,
    dir,
    fetch: deps.fetch ?? ((...x: Parameters<Fetch>) => fetch(...x)),
    secrets: lazy,
    tty: deps.tty ?? !!process.stdout.isTTY,
    stdin: deps.stdin,
    ctx() {
      if (cached) return cached;
      cached = resolveCtx(a, env, readConfig(dir), lazy);
      for (const w of cached.warnings) out.err(`warning: ${w}\n`);
      cached.warnings.length = 0;
      return cached;
    },
    baseCtx: resolveCtx(parseArgs([]), {}, { profiles: {} }),
  };
  const notice =
    e.tty && cmd !== "completion" && !quiet
      ? updateNotice(dir, env, e.fetch).catch(() => undefined)
      : undefined;
  let code: number;
  try {
    const res = await dispatch(e);
    if (typeof res === "number") code = res;
    else {
      if (res !== undefined && !quiet) io.out(render(res, outputMode(a)));
      code = EXIT.OK;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg) io.err(`error: ${msg}\n`);
    code = err instanceof CliError ? err.code : EXIT.ERROR;
  }
  const n = await notice;
  if (n) io.err(`\n${n}\n`);
  return code;
}

export { COMMANDS };
