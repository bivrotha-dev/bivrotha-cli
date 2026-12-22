import { readFileSync } from "node:fs";
import { aliasFile } from "../alias-pairs.ts";
import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { type Client, client } from "../http.ts";
import { explicitMode, outputMode } from "../output.ts";
import { readBody } from "../resources.ts";
import { consentImport, consentLookup, consentProof } from "./consent-bulk.ts";
import { consentChange } from "./consent-change.ts";
import { consentPolicy } from "./consent-policy.ts";
import { signedFields, snippet, testWebhook } from "./consent-tools.ts";
import type { Env } from "./env.ts";
import { preferencesImport } from "./preferences-import.ts";
import { changeSettings } from "./profile-change-settings.ts";
import { withResyncHint } from "./profile-changes-expired.ts";
import { profileExport } from "./profile-export.ts";
import { stateRules } from "./profile-state-rules.ts";
import { profileUnmerge } from "./profile-unmerge.ts";
import { profileWhyNot } from "./profile-why-not.ts";
import { allPages, asyncQuery } from "./query-large.ts";
import { recommendBatch } from "./recommend-batch.ts";
import { recommendBulk } from "./recommend-bulk.ts";
import { recommendDemand } from "./recommend-demand.ts";
import { recommendExposure } from "./recommend-exposure.ts";
import { recommendReport } from "./recommend-report.ts";
import { recommendSettings } from "./recommend-settings.ts";
import { sensitiveTerms } from "./sensitive-terms.ts";
import { tombstone } from "./tombstone.ts";

const enc = encodeURIComponent;
const purpose = (e: Env) => str(e.args, "--purpose") ?? "personalization";

const PROFILE_USE = `bivrotha profile get <subject> [--explain [display] [--locale es]] [--purpose p] [--include a] [--keys k] [--scope merged|property] [--trait-property <property id>] [--at time]
  [--scope-property <property id>] [--interest-context buy|sell|source|all]
  [--set <computed trait set>] [--interests-limit n] [--interests-prefix p] [--min-score x] [--min-confidence 0..1] [--last-events-limit n]
  [--after-event id [--wait-ms 0..2000]]
bivrotha profile get <subject> --wearer <id>
bivrotha lookup <subject> [--at time] [--purpose p] [--include a] [--keys k] [--min-confidence 0..1]   the profile as it was at a past time
bivrotha profile get <subject> --class A,B   only traits of these classes (A intrinsic, B contributed, C derived)
bivrotha wearer list|get|set|delete <subject> [<id>] [--data '{"label","relation","sizes","halfLifeDays"}']
bivrotha profile changes [--after cursor] [--subject s] [--kinds a,b] [--limit n] [--legacy]
bivrotha profile alias <anonymousId> <accountId>
bivrotha profile get <subject> --panel [--include computed,preferences,groups] [--traits k1,k2] [--top n]
bivrotha profile traits history <subject> [--key k] [--limit n] [--cursor c]
bivrotha profile traits remove <subject> <key>
bivrotha profile alias --file pairs.ndjson|pairs.csv [--dry-run]
bivrotha profile state-rules get|set|clear [--property <id>] [--data '{...}']
bivrotha profile unmerge <subject> <mergeId> [--dry-run] [--yes]
bivrotha profile why-not <subject> <key> [--purpose p]   why a key has no value (interest.<node>, trait.<key>, segment.<id>, ...)
bivrotha profile get <subject> --explain --keys interest.<node> [--explain-after cursor] [--explain-limit n] [--explain-locale es]
bivrotha profile export [--updated-after iso|7d] [--audience id] [--include a,b] [--source first_party] [--out file.ndjson.gz]`;

/**
 * `--explain` is the evidence (explain=1); `--explain display` is one sentence per value for a
 * screen, in `--locale` (MK-98). `--locale` without `--explain display` is a usage error.
 */
export function explainQuery(a: Env["args"]): Record<string, string | number> {
  const loc = str(a, "--locale");
  const display = a.flags.get("--explain") === "display";
  if (loc !== undefined && !display) throw usage("--locale needs --explain display");
  if (loc !== undefined && !/^[A-Za-z0-9_-]{1,35}$/.test(loc))
    throw usage("--locale is a BCP 47 tag such as es or pt-BR");
  if (display) return { explain: "display", ...(loc ? { locale: loc } : {}) };
  // PF-103 / PF-101: sentences beside the evidence, and a page of one interest's evidence
  const el = str(a, "--explain-locale");
  const after = str(a, "--explain-after");
  const lim = str(a, "--explain-limit");
  if ((el !== undefined || after !== undefined || lim !== undefined) && !has(a, "--explain"))
    throw usage("--explain-locale, --explain-after and --explain-limit need --explain");
  if (el !== undefined && !/^[A-Za-z0-9_-]{1,35}$/.test(el))
    throw usage("--explain-locale is a BCP 47 tag such as es or pt-BR");
  if (lim !== undefined && (!/^\d+$/.test(lim) || Number(lim) < 1 || Number(lim) > 100))
    throw usage("--explain-limit is an integer 1..100");
  if (!has(a, "--explain")) return {};
  return {
    explain: 1,
    ...(el ? { explainLocale: el } : {}),
    ...(after ? { explainAfter: after } : {}),
    ...(lim ? { explainLimit: lim } : {}),
  };
}

/** A flag's value; a flag given with no value is a usage error, not a silently ignored option. */
function val(a: Env["args"], flag: string): string | undefined {
  if (a.flags.get(flag) === true) throw usage(`${flag} needs a value`);
  return str(a, flag);
}

/** An integer flag within [lo, hi], or undefined when absent; anything else is a usage error. */
function intFlag(a: Env["args"], flag: string, lo: number, hi: number): string | undefined {
  const v = val(a, flag);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!/^\d+$/.test(v) || n < lo || n > hi) throw usage(`${flag} is an integer ${lo}..${hi}`);
  return v;
}

/**
 * The section options of a profile read as the API's query parameters (PF-6):
 * `--interests-limit 1..500`, `--interests-prefix a/,b/` (up to 10), `--min-score 0..1` and
 * `--last-events-limit 0..50`, `--scope merged|property` (PF-17) and `--trait-property <property id>`
 * (EV-76: read each trait as that property holds it; `--property` is the property of the call).
 */
export function sectionOptions(a: Env["args"]): Record<string, string> {
  const out: Record<string, string> = {};
  const scope = val(a, "--scope");
  if (scope !== undefined) {
    if (scope !== "merged" && scope !== "property") throw usage("--scope is merged or property");
    out.scope = scope;
  }
  const traitProperty = val(a, "--trait-property");
  if (traitProperty !== undefined) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(traitProperty))
      throw usage("--trait-property is a property id (a uuid)");
    out.traitProperty = traitProperty;
  }
  // MK-5: read the person as one named property sees it (a server credential)
  const named = val(a, "--scope-property");
  if (named !== undefined) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(named))
      throw usage("--scope-property is a property id (uuid)");
    out.property = named;
  }
  // MK-6: whose interests the document lists
  const context = val(a, "--interest-context");
  if (context !== undefined) {
    if (!["buy", "sell", "source", "all"].includes(context))
      throw usage("--interest-context is buy, sell, source or all");
    out.interestContext = context;
  }
  // MK-92: one installed set of computed traits
  const set = val(a, "--set");
  if (set !== undefined) {
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(set))
      throw usage("--set is a set name such as listing_priors");
    out.set = set;
  }
  // PF-121: leave out every value held below this confidence now
  const conf = val(a, "--min-confidence");
  if (conf !== undefined) {
    if (!(Number(conf) >= 0 && Number(conf) <= 1) || conf.trim() === "")
      throw usage("--min-confidence is a number 0..1");
    out.minConfidence = conf;
  }
  const limit = intFlag(a, "--interests-limit", 1, 500);
  if (limit) out["interests.limit"] = limit;
  const prefix = val(a, "--interests-prefix");
  if (prefix !== undefined) {
    if (prefix.split(",").filter(Boolean).length > 10)
      throw usage("--interests-prefix takes at most 10 comma-separated prefixes");
    out["interests.prefix"] = prefix;
  }
  const min = val(a, "--min-score");
  if (min !== undefined) {
    if (!(Number(min) >= 0 && Number(min) <= 1) || min.trim() === "")
      throw usage("--min-score is a number 0..1");
    out["interests.minScore"] = min;
  }
  const last = intFlag(a, "--last-events-limit", 0, 50);
  if (last) out["lastEvents.limit"] = last;
  // PF-7: read your own write: wait for the event id a track call answered with
  const after = val(a, "--after-event");
  const wait = intFlag(a, "--wait-ms", 0, 2000);
  if (wait && !after) throw usage("--wait-ms needs --after-event");
  if (after) out.afterEvent = after;
  if (after && wait) out.waitMs = wait;
  return out;
}

/**
 * The group list filters (PF-27): `--kind store[,team]`, `--member <subject>` with `--role r`, and
 * `--trait plan=pro[,team]` (repeatable, at most 3) as `filter[trait.<key>]`.
 */
export function groupFilters(a: Env["args"]): Record<string, string> {
  const out: Record<string, string> = {};
  const [kind, member, role] = [val(a, "--kind"), val(a, "--member"), val(a, "--role")];
  if (kind) out.kind = kind;
  if (member) out.member = member;
  if (role) {
    if (!member) throw usage("--role needs --member");
    out.role = role;
  }
  if (a.flags.get("--trait") === true) throw usage("--trait needs key=value");
  const traits = a.all.get("--trait") ?? [];
  if (traits.length > 3) throw usage("--trait is allowed at most 3 times");
  for (const t of traits) {
    const eq = t.indexOf("=");
    if (eq < 1 || eq === t.length - 1) throw usage("--trait key=value[,value]");
    out[`filter[trait.${t.slice(0, eq)}]`] = t.slice(eq + 1);
  }
  return out;
}

/**
 * `profile get <subject> [--explain] [--purpose p] [--include a,b] [--keys k]` (CLI-6, PRO-1,
 * PRO-4), `profile changes` (the change feed, PRO-10) and `profile alias` (merge result, ID-2;
 * `--file` joins many pairs, EV-89).
 */
export async function profile(e: Env): Promise<unknown> {
  const a = e.args;
  if (a.pos[1] === "changes" && a.pos[2] === "settings") return changeSettings(e);
  if (a.pos[1] === "changes") {
    const query = {
      ...(str(a, "--after") ? { after: str(a, "--after") } : {}),
      ...(str(a, "--subject") ? { subject: str(a, "--subject") } : {}),
      ...(val(a, "--kinds") ? { kinds: val(a, "--kinds") } : {}),
      ...(str(a, "--limit") ? { limit: str(a, "--limit") } : {}),
      ...(has(a, "--legacy") ? { names: "legacy" } : {}),
    };
    return client(e.ctx(), e.fetch)
      .edge("GET", "v1/profiles/changes", { query })
      .catch((err: unknown) => {
        throw withResyncHint(err);
      });
  }
  if (a.pos[1] === "unmerge") return profileUnmerge(e);
  if (a.pos[1] === "export") return profileExport(e);
  if (a.pos[1] === "why-not") return profileWhyNot(e);
  if (a.pos[1] === "alias") {
    const file = str(a, "--file");
    // Many pairs: 1000 per request, one line of counts and the pairs that were refused.
    if (file) return aliasFile(client(e.ctx(), e.fetch), file, has(a, "--dry-run"));
    const body = { anonymousId: need(a, 2, PROFILE_USE), accountId: need(a, 3, PROFILE_USE) };
    return client(e.ctx(), e.fetch).edge("POST", "v1/alias", { body });
  }
  if (a.pos[1] === "traits") return traits(e);
  if (a.pos[1] === "state-rules") return stateRules(e);
  if (a.pos[1] === "get") return readProfile(e, need(a, 2, "bivrotha profile get <subject>"));
  // `profile <subject>` is `profile get <subject>`
  if (a.pos[1]) return readProfile(e, a.pos[1]);
  throw usage(PROFILE_USE);
}

/**
 * `lookup <subject> [--at time]` (PF-14): the profile document, as it was at `--at` (an ISO time or
 * a relative "7d"/"24h" ago) when given. A past time is read through the management API, which
 * rebuilds it from history; the edge always answers the current document.
 */
export async function lookup(e: Env): Promise<unknown> {
  return readProfile(e, need(e.args, 1, "bivrotha lookup <subject> [--at time]"));
}

/** The time of `--at` as the API's RFC 3339 `at`; undefined without the flag. */
export function atFlag(a: Env["args"], now = Date.now()): string | undefined {
  const v = val(a, "--at");
  return v === undefined ? undefined : instant(v, 0, now);
}

/** `--class A,B` (PF-Q12): only the traits of these signal classes; A intrinsic, B contributed, C derived. */
export function classFlag(a: Env["args"]): string | undefined {
  const v = val(a, "--class");
  if (v === undefined) return undefined;
  if (!/^[ABC](,[ABC])*$/.test(v)) throw usage("--class is a comma-separated list of A, B, C");
  return v;
}

async function readProfile(e: Env, subject: string): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const at = atFlag(a);
  const cls = classFlag(a);
  // a past time and a class filter are read through the management API; the edge answers the current document
  if (at || cls) {
    return c.mgmt("GET", "profiles", {
      query: {
        subject,
        ...(at ? { at } : {}),
        ...(cls ? { class: cls } : {}),
        purpose: purpose(e),
        ...(c.ctx.property ? { property: c.ctx.property } : {}),
        ...explainQuery(a),
        ...(str(a, "--include") ? { include: str(a, "--include") } : {}),
        ...(str(a, "--keys") ? { keys: str(a, "--keys") } : {}),
        ...sectionOptions(a),
      },
    });
  }
  // PF-16: the support panel (the saved layout unless --include, --traits or --top say otherwise)
  if (has(a, "--panel"))
    return c.mgmt("GET", "profiles/panel", {
      query: {
        subject,
        purpose: purpose(e),
        ...(c.ctx.property ? { property: c.ctx.property } : {}),
        ...(str(a, "--include") ? { include: str(a, "--include") } : {}),
        ...(str(a, "--traits") ? { traits: str(a, "--traits") } : {}),
        ...(str(a, "--top") ? { top: str(a, "--top") } : {}),
      },
    });
  const query = {
    purpose: purpose(e),
    ...explainQuery(a),
    ...(str(a, "--include") ? { include: str(a, "--include") } : {}),
    ...(str(a, "--keys") ? { keys: str(a, "--keys") } : {}),
    ...sectionOptions(a),
    ...(val(a, "--wearer") ? { wearer: val(a, "--wearer") } : {}),
  };
  try {
    return await c.edge("GET", `v1/profiles/${enc(subject)}`, { query });
  } catch (err) {
    // Edges without the one-call profile (PRO-1) still serve features.
    if (!(err instanceof CliError) || (err.code !== EXIT.NOT_FOUND && !/405/.test(err.message)))
      throw err;
    return c.edge("GET", `v1/profiles/${enc(subject)}/features`, { query });
  }
}

const TRAITS_USE =
  "bivrotha profile traits history <subject> [--key k] [--limit n] [--cursor c] | " +
  "bivrotha profile traits remove <subject> <key>";

/**
 * PF-12: `profile traits history <subject>` lists how a person's traits changed (newest first);
 * `profile traits remove <subject> <key>` removes one (queued as a null for the key; the answer has the event id).
 */
export async function traits(e: Env): Promise<unknown> {
  const a = e.args;
  const sub = a.pos[2];
  if (sub !== "history" && sub !== "remove") throw usage(TRAITS_USE);
  const subject = need(a, 3, TRAITS_USE);
  const c = client(e.ctx(), e.fetch);
  const query = { subject, ...(c.ctx.property ? { property: c.ctx.property } : {}) };
  if (sub === "history")
    return c.mgmt("GET", "profiles/traits/history", {
      query: {
        ...query,
        ...(str(a, "--key") ? { key: str(a, "--key") } : {}),
        ...(str(a, "--limit") ? { limit: str(a, "--limit") } : {}),
        ...(str(a, "--cursor") ? { cursor: str(a, "--cursor") } : {}),
      },
    });
  return c.mgmt("DELETE", "profiles/traits", { query: { ...query, key: need(a, 4, TRAITS_USE) } });
}

/**
 * PF-20: `wearer list <subject>`, `wearer get|set|delete <subject> <id>`; `set` takes
 * `--data '{"label","relation","sizes","halfLifeDays"}'` and changes only that wearer.
 */
export async function wearer(e: Env): Promise<unknown> {
  const a = e.args;
  const use =
    'bivrotha wearer list <subject> | get|set|delete <subject> <wearerId> [--data \'{"label":"Mia","relation":"child","sizes":{"footwear.size_kids":["3Y"]}}\']';
  const sub = a.pos[1];
  const c = client(e.ctx(), e.fetch);
  const subject = need(a, 2, use);
  const base = `v1/profiles/${enc(subject)}/wearers`;
  if (sub === "list") return c.edge("GET", base);
  if (sub !== "get" && sub !== "set" && sub !== "delete") throw usage(use);
  const url = `${base}/${enc(need(a, 3, use))}`;
  if (sub === "get") return c.edge("GET", url);
  if (sub === "delete") return c.edge("DELETE", url);
  return c.edge("PUT", url, { body: readBody(a) });
}

/**
 * PRO-12: `group list [--after c] [--limit n] [--sort s] [--search t] [--kind k] [--member s [--role r]]
 * [--trait key=value]`, `group delete <id>`,
 * `group get <id> [--purpose p] [--limit n] [--after c] [--include traits,aspects,members,rollup,attributed,profile,computed,interests,audiences,predictions,activity]
 * [--cursor c] [--sort s] [--search t] [--wait-rollup]` (rolled-up group profile; --include traits is the cheap read) and
 * `group set <id> --data '{"kind","traits","members"|"addMembers"|"removeMembers"}'`.
 */
export async function group(e: Env): Promise<unknown> {
  const a = e.args;
  const use =
    "bivrotha group list [--after c] [--limit n] [--kind k] [--member s [--role r]] [--trait key=value] | get|set|delete <groupId> [--purpose p] [--limit n] [--data '{...}']";
  const sub = a.pos[1];
  const c = client(e.ctx(), e.fetch);
  if (sub === "list") {
    const query = {
      ...(str(a, "--limit") ? { limit: str(a, "--limit") } : {}),
      ...(str(a, "--after") ? { after: str(a, "--after") } : {}),
      ...(str(a, "--cursor") ? { cursor: str(a, "--cursor") } : {}),
      ...(str(a, "--sort") ? { sort: str(a, "--sort") } : {}),
      ...(str(a, "--search") ? { search: str(a, "--search") } : {}),
      ...groupFilters(a),
    };
    return c.edge("GET", "v1/groups", { query });
  }
  const id = need(a, 2, use);
  if (sub === "delete") return c.edge("DELETE", `v1/groups/${enc(id)}`);
  if (sub === "set") return c.edge("PUT", `v1/groups/${enc(id)}`, { body: readBody(a) });
  if (sub !== "get") throw usage(use);
  const query = {
    ...(str(a, "--purpose") ? { purpose: str(a, "--purpose") } : {}),
    ...(str(a, "--limit") ? { limit: str(a, "--limit") } : {}),
    ...(str(a, "--after") ? { after: str(a, "--after") } : {}),
    // PF-26: the sections to read, the member page, and a roll-up computed inside the call
    ...(str(a, "--include") ? { include: str(a, "--include") } : {}),
    ...(str(a, "--cursor") ? { cursor: str(a, "--cursor") } : {}),
    ...(str(a, "--sort") ? { sort: str(a, "--sort") } : {}),
    ...(str(a, "--search") ? { search: str(a, "--search") } : {}),
    ...(has(a, "--wait-rollup") ? { rollup: "wait" } : {}),
  };
  return c.edge("GET", `v1/groups/${enc(id)}`, { query });
}

const EVALUATE_USE =
  "bivrotha recommend evaluate [--slot <slot>] [--config file.json] [--baseline file.json] [--days 30] [--k 10] [--wait]";
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type Metrics = {
  hitRate: number | null;
  mrr: number | null;
  attributeHitRate: Record<string, number | null>;
  coverage: number | null;
  ownerTop10Share: number | null;
  ownerGini: number | null;
  novelty: number | null;
};
type Evaluation = {
  id: string;
  status: string;
  error: string | null;
  result: { candidate: Metrics; baseline: Metrics; users: number; interactions: number } | null;
};

const num = (v: number | null | undefined, digits = 3) =>
  v === null || v === undefined ? "n/a" : v.toFixed(digits);

/** The two metric sets side by side: one row per number, candidate then baseline. */
export function evaluationTable(r: NonNullable<Evaluation["result"]>): string {
  const { candidate: c, baseline: b } = r;
  const rows: [string, string, string][] = [
    ["hit rate", num(c.hitRate), num(b.hitRate)],
    ["MRR", num(c.mrr), num(b.mrr)],
    ...Object.keys({ ...b.attributeHitRate, ...c.attributeHitRate }).map(
      (k): [string, string, string] => [
        `${k} hit rate`,
        num(c.attributeHitRate[k]),
        num(b.attributeHitRate[k]),
      ],
    ),
    ["coverage", num(c.coverage), num(b.coverage)],
    ["owner top-10 share", num(c.ownerTop10Share), num(b.ownerTop10Share)],
    ["owner gini", num(c.ownerGini), num(b.ownerGini)],
    ["novelty", num(c.novelty, 2), num(b.novelty, 2)],
  ];
  const w = Math.max(...rows.map((x) => x[0].length));
  const head = `${"".padEnd(w)}  candidate  current`;
  return [
    head,
    ...rows.map(([k, x, y]) => `${k.padEnd(w)}  ${x.padEnd(9)}  ${y}`),
    `${r.users} people, ${r.interactions} interactions replayed`,
  ].join("\n");
}

/**
 * `recommend evaluate [--slot s] [--config file.json] [--baseline file.json] [--days n] [--k n]
 * [--wait]` (RC-87): queues an offline evaluation of a slot configuration against the current one
 * (the stored slot, else `popular`) and prints it; --wait polls until it ends and prints the two
 * columns side by side (exit 1 when it failed).
 */
async function evaluate(e: Env): Promise<unknown> {
  const a = e.args;
  const slot = str(a, "--slot");
  const read = (flag: string) => {
    const f = str(a, flag);
    return f ? (JSON.parse(readFileSync(f, "utf8")) as Record<string, unknown>) : undefined;
  };
  const config = read("--config");
  const baseline = read("--baseline");
  if (!slot && !config) throw usage(EVALUATE_USE);
  const int = (flag: string) => {
    const v = str(a, flag);
    if (v === undefined) return undefined;
    if (!/^\d+$/.test(v)) throw usage(`${flag} <whole number>`);
    return Number(v);
  };
  const c = client(e.ctx(), e.fetch);
  const queued = (await c.mgmt("POST", "recommend/evaluations", {
    body: {
      ...(slot ? { slot } : {}),
      ...(config ? { config } : {}),
      ...(baseline ? { baseline } : {}),
      ...(int("--days") === undefined ? {} : { days: int("--days") }),
      ...(int("--k") === undefined ? {} : { k: int("--k") }),
    },
  })) as { id: string };
  if (!has(a, "--wait")) return queued;
  const timeout = Number(str(a, "--timeout") ?? 1800) * 1000;
  const interval = Number(str(a, "--interval") ?? 3) * 1000;
  const until = Date.now() + timeout;
  for (;;) {
    const ev = (await c.mgmt("GET", `recommend/evaluations/${enc(queued.id)}`)) as Evaluation;
    if (ev.status === "failed")
      throw new CliError(`evaluation ${ev.id} failed${ev.error ? `: ${ev.error}` : ""}`);
    if (ev.status === "done" && ev.result) {
      // a machine format gets the evaluation, the default gets the two columns
      if (explicitMode(a)) return ev;
      e.io.out(evaluationTable(ev.result));
      return 0;
    }
    const left = until - Date.now();
    if (left <= 0)
      throw new CliError(
        `evaluation ${queued.id} is still ${ev.status} after ${timeout / 1000} s (it keeps running)`,
        EXIT.UNAVAILABLE,
      );
    await sleep(Math.min(interval, left));
  }
}

/** `--context '<json object>'` as the lookalike context of a recommend body. */
function contextFlag(a: Env["args"]): Record<string, unknown> | undefined {
  const raw = val(a, "--context");
  if (raw === undefined) return undefined;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw usage("--context takes a JSON object, for example '{\"localHour\":21}'");
  }
  if (!v || typeof v !== "object" || Array.isArray(v))
    throw usage("--context takes a JSON object, for example '{\"localHour\":21}'");
  return v as Record<string, unknown>;
}

/** `--consent personalization_site,...` as `{purposes}`; at most 32 purposes. */
function consentFlag(a: Env["args"]): { purposes: string[] } | undefined {
  const raw = val(a, "--consent");
  if (raw === undefined) return undefined;
  const purposes = raw
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (!purposes.length || purposes.length > 32)
    throw usage(
      "--consent takes 1 to 32 purposes, comma separated: personalization_site,analytics",
    );
  return { purposes };
}

/**
 * `recommend <subject> --slot s | --catalog c [--strategy x] [--item id] [--items a,b,c] [--context json]
 * [--consent purposes] [--body file.json]` (CLI-6, REC-12). A visitor with no subject (the
 * lookalike strategy, from --context alone) leaves the subject out. `recommend evaluate ...`
 * evaluates a configuration offline (RC-87).
 */
export async function recommend(e: Env): Promise<unknown> {
  const a = e.args;
  if (a.pos[1] === "settings") return recommendSettings(e); // MK-45: signal weights, not a subject
  if (a.pos[1] === "evaluate") return evaluate(e);
  if (a.pos[1] === "report") return recommendReport(e); // RC-84: the performance report, not a subject
  if (a.pos[1] === "exposure") return recommendExposure(e); // RC-55: who the impressions went to
  if (a.pos[1] === "demand") return recommendDemand(e); // RC-112: interest against supply, not a subject
  if (a.pos[1] === "batch") return recommendBatch(e); // RC-48: several rails, one call
  if (a.pos[1] === "bulk") return recommendBulk(e); // RC-49: a whole audience, in the background
  const use =
    "bivrotha recommend <subject> --slot <slot> | --catalog <name> [--strategy s] [--item id | --items a,b,c] [--wearer id] [--locale es] [--limit 10] [--context json] [--consent purposes] [--body file.json] [--scope owner] [--preferences @file.json] [--session @file.json] [--simulate @file.json] [--links true|json|@file.json] [--explain] [--why-not id1,id2] [--purpose p]\n" +
    "  --explain adds the stage counters, the score terms of each item and the rules that moved it; --why-not names up to 100 item ids and says, for each, why it is not in the list (server key)\n" +
    EVALUATE_USE;
  const context = contextFlag(a);
  const consent = consentFlag(a);
  const subject = context && !a.pos[1] ? undefined : need(a, 1, use);
  const slot = str(a, "--slot");
  const catalog = str(a, "--catalog");
  if (!slot && !catalog) throw usage(use);
  // --body merges a full recommend body (filters, rules, candidateIds...); flags win.
  const file = str(a, "--body") ?? str(a, "--file");
  const extra = file ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>) : {};
  const opt = (k: string, v: unknown) => (v ? { [k]: v } : {});
  // --scope <owner> stays inside one catalog owner; --preferences / --session take @file.json (or inline JSON).
  const json = (flag: string) => {
    const v = str(a, flag);
    if (!v) return {};
    try {
      const text = v.startsWith("@") ? readFileSync(v.slice(1), "utf8") : v;
      return { [flag.slice(2)]: JSON.parse(text) };
    } catch (err) {
      throw usage(`${flag} must be JSON or @file.json (${(err as Error).message})`);
    }
  };
  const owner = str(a, "--scope");
  // RC-76: the account of one ranking; a server credential, so a public key is refused with 403
  const whyNot = val(a, "--why-not")
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (whyNot && (whyNot.length === 0 || whyNot.length > 100))
    throw usage("--why-not takes 1 to 100 comma-separated item ids");
  return client(e.ctx(), e.fetch).edge("POST", "v1/recommend", {
    body: {
      ...extra,
      ...(owner ? { scope: { owner } } : {}),
      ...json("--preferences"),
      ...json("--session"),
      ...json("--simulate"), // RC-88: a made-up person, server key on a dev or test property
      ...json("--links"), // RC-91: true, or {"onUnavailable":"original","ttlDays":14,...}: clickUrl and imageUrl per item
      ...opt("subject", subject),
      ...opt("slot", slot),
      ...opt("catalog", catalog),
      ...opt("strategy", str(a, "--strategy")),
      ...opt("itemId", str(a, "--item")),
      ...opt(
        "itemIds",
        str(a, "--items")
          ?.split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      ), // RC-57: several anchors
      ...opt("context", context),
      ...opt("consent", consent),
      ...opt("wearer", str(a, "--wearer")),
      ...opt("locale", str(a, "--locale")), // MK-98: the language of reason.text
      ...(has(a, "--explain") ? { explain: true } : {}),
      ...(whyNot ? { whyNot } : {}),
      purpose: purpose(e),
      limit: Number(str(a, "--limit") ?? extra.limit ?? 10),
    },
  });
}

/** `flags eval <subject> [--name key]`: resolved variants for one person. */
export async function flagsEval(e: Env): Promise<unknown> {
  const subject = need(e.args, 2, "bivrotha flags eval <subject> [--name flagKey]");
  const r = await client(e.ctx(), e.fetch).edge("GET", "v1/flags", {
    query: { subject, ...(str(e.args, "--name") ? { key: str(e.args, "--name") } : {}) },
  });
  return r;
}

/** `audience members <id> [--subject s]`: the list, or a yes/no for one subject via the edge. */
export async function audienceMembers(e: Env): Promise<unknown> {
  const id = need(e.args, 2, "bivrotha audience members <audienceId> [--subject s]");
  const c = client(e.ctx(), e.fetch);
  const subject = str(e.args, "--subject");
  // AJ-20: --explain asks why: each rule with the person's own value (also for a non-member)
  if (subject && has(e.args, "--explain"))
    return c.mgmt("GET", `audiences/${enc(id)}/members/${enc(subject)}`, {
      query: { explain: "1" },
    });
  if (subject) return c.edge("GET", `v1/audiences/${enc(id)}/members/${enc(subject)}`);
  return c.mgmt("GET", `audiences/${enc(id)}/members`, {
    query: {
      limit: str(e.args, "--limit"),
      purpose: str(e.args, "--purpose"),
      cursor: str(e.args, "--cursor"),
    },
  });
}

/**
 * `consent get|set|revoke <subject> [--purpose p ...] [--source s] [--receipt r]` (CON-4, CON-6)
 * `consent tombstone get|lift <subject>` (tombstone.ts), `consent change <changeId>` (consent-change.ts), `consent test-webhook` and `consent snippet`
 * (consent-tools.ts), `consent sensitive-terms [check]` (sensitive-terms.ts), and `consent resolve`,
 * `consent groups list` and `consent settings history|show|activate` (consent-policy.ts), and `consent import|lookup|proof` (consent-bulk.ts).
 */
export async function consent(e: Env): Promise<unknown> {
  const a = e.args;
  if (a.pos[1] === "tombstone") return tombstone(e);
  if (a.pos[1] === "change") return consentChange(e);
  if (a.pos[1] === "import") return consentImport(e);
  if (a.pos[1] === "lookup") return consentLookup(e);
  if (a.pos[1] === "proof") return consentProof(e);
  if (a.pos[1] === "test-webhook") return testWebhook(e);
  if (a.pos[1] === "snippet") return snippet(e);
  if (a.pos[1] === "sensitive-terms") return sensitiveTerms(e);
  if (["resolve", "groups", "settings"].includes(a.pos[1] ?? "")) return consentPolicy(e);
  const sub = need(
    a,
    1,
    "bivrotha consent get|set|revoke <subject> | import | lookup | proof | test-webhook | snippet | sensitive-terms | resolve | groups | settings",
  );
  const subject = need(a, 2, `bivrotha consent ${sub} <subject>`);
  const c: Client = client(e.ctx(), e.fetch);
  const path = `v1/consent/${enc(subject)}`;
  const ps = a.all.get("--purpose") ?? [];
  // CS-13, CS-15: --scope property|org names where the answer holds; --wait answers once it is in
  // force (--timeout <seconds>, at most 10, how long to wait)
  const scope = str(a, "--scope");
  if (scope !== undefined && scope !== "property" && scope !== "org" && !scope.startsWith("group:"))
    throw usage("--scope is property, org or group:<id>");
  const timeout = str(a, "--timeout");
  const wait = a.flags.has("--wait")
    ? { wait: "1", ...(timeout ? { waitMs: String(Math.round(Number(timeout) * 1000)) } : {}) }
    : {};
  if (sub === "get") {
    const doc = (await c.edge("GET", path, {
      query: {
        ...(str(a, "--property") ? { propertyId: str(a, "--property") } : {}),
        ...(str(a, "--region") ? { region: str(a, "--region") } : {}),
      },
    })) as { state?: Record<string, Record<string, unknown>> } | null;
    // CS-16: a table shows one row per purpose; --json keeps the whole document
    if (outputMode(a) === "table" && doc?.state)
      return {
        rows: Object.entries(doc.state).map(([purpose, s]) => ({
          purpose,
          value: s.value,
          at: s.at,
          source: s.source,
        })),
      };
    return doc;
  }
  if (sub === "set") {
    const deny = a.all.get("--deny") ?? [];
    // CS-4: --gpc stores the person's Global Privacy Control signal, --no-gpc clears it
    const gpc = a.flags.has("--gpc") ? true : a.flags.has("--no-gpc") ? false : undefined;
    // CS-62: --age-band stores the person's band (server key only); --guardian-ref and
    // --guardian-method record a parent's answer as a parental receipt
    const band = str(a, "--age-band");
    if (band && !["under_13", "13_15", "16_17", "adult", "unknown"].includes(band))
      throw usage("--age-band is under_13, 13_15, 16_17, adult or unknown");
    const gRef = str(a, "--guardian-ref");
    const gMethod = str(a, "--guardian-method");
    if (!!gRef !== !!gMethod) throw usage("--guardian-ref and --guardian-method go together");
    if (!ps.length && !deny.length && gpc === undefined && !band)
      throw usage(
        "bivrotha consent set <subject> --purpose analytics [--purpose ...] [--deny advertising] [--gpc|--no-gpc] [--age-band 13_15 [--guardian-ref g-77 --guardian-method email]] [--region CA-QC] [--scope property|org] [--wait [--timeout 5]]",
      );
    // The edge takes grant/deny lists (or a purposes map); a purposes array is rejected.
    // --sign-key <pem> --kid <kid> signs the write (CS-23): it answers verified "pending".
    return c.edge("PUT", path, {
      query: wait,
      body: {
        ...(ps.length || deny.length ? { grant: ps, deny } : {}),
        ...(gpc === undefined ? {} : { gpc }),
        ...(band ? { ageBand: band } : {}),
        ...(gRef && gMethod ? { guardian: { ref: gRef, method: gMethod } } : {}),
        ...(str(a, "--notice") ? { noticeVersion: str(a, "--notice") } : {}),
        ...(str(a, "--region") ? { region: str(a, "--region") } : {}),
        ...(scope ? { scope } : {}),
        ...signedFields(e, subject, ps, deny, str(a, "--notice") ?? "api"),
      },
    });
  }
  if (sub === "revoke")
    return c.edge("DELETE", path, {
      query: {
        ...(ps.length ? { purposes: ps.join(",") } : {}),
        ...(a.flags.has("--erase") ? { erase: "true" } : {}),
        ...(scope ? { scope } : {}),
        ...(a.flags.has("--all-properties") ? { allProperties: "true" } : {}),
        ...wait,
      },
    });
  throw usage("bivrotha consent get|set|revoke <subject>");
}

const DAY = 86_400_000;
/** Accept ISO instants, dates, or relative "7d"/"24h"; default window is the last 7 days. */
export function instant(v: string | undefined, fallback: number, now = Date.now()): string {
  if (!v) return new Date(now - fallback).toISOString();
  const m = /^(\d+)([dhm])$/.exec(v);
  if (m) {
    const n = Number(m[1]);
    const unit = m[2] === "d" ? DAY : m[2] === "h" ? 3_600_000 : 60_000;
    return new Date(now - n * unit).toISOString();
  }
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new CliError(`not a time: ${v}`, EXIT.USAGE);
  return d.toISOString();
}

const QUERY_USAGE =
  "bivrotha query series|funnel|retention|paths|active|breakdown|content|attribution|attribution-paths|events|attributes|explain|subscriptions|time-to-convert|search-gaps|json";
const EXPLAIN_USAGE =
  "bivrotha query explain --report <id> [--from 7d --to now] [--compare-from 14d --compare-to 7d] [--dimensions country,utm_campaign] [--top 1..20]\n" +
  'bivrotha query explain --definition \'{"kind":"series","params":{"event":"signup_completed"}}\' [same flags]\n' +
  "  Why a number changed: the report's figure for two periods (default: the equally long period just before),\n" +
  "  split by the values of each dimension. Contributors, the top two dimensions crossed, and what is left unexplained.";
const SUBSCRIPTIONS_USAGE =
  "bivrotha query subscriptions [--by plan|channel] [--grain month|week] [--from 180d --to now] [--currency USD] [--property <id>]\n" +
  "  Subscription metrics from the subscription events: per currency, recurring revenue per period with its movements\n" +
  "  (new, reactivated, expansion, contraction, churned), trial conversion and paid churn per cohort.";
const UNIT_USAGE = "--unit is subject, item, or group:<kind> such as group:store";
const SEARCH_GAPS_USAGE =
  "bivrotha query search-gaps [--threshold 0] [--by category,brand,size] [--k 10] [--limit 50] [--include-queries] [--from 30d --to now] [--property <id>]\n" +
  "  Unmet demand: the searches that found at most --threshold results, by category, brand and size, each row about at\n" +
  "  least --k distinct people (the rest are counted as suppressed). --include-queries lists the raw texts that many people typed.";
const CATALOGUE_USAGE =
  "bivrotha query events [--from 30d --to now] [--property <id>[,<id>]] [--limit n]\n" +
  "bivrotha query attributes <event> [--from 30d --to now] [--property <id>[,<id>]] [--top 1..25]\n" +
  "  The events with count, first and last seen and a 7-day trend; and what one event carries: each\n" +
  "  attribute's type, fill rate, distinct and most frequent values (only values 5 or more sampled events\n" +
  "  carry), whether it is sensitive (no values kept) and whether the event's schema declares it.";
const ATTRIBUTION_USAGE =
  "bivrotha query attribution [--touch marketing,partner] [--conversion <event>] [--where dim:op:value]... [--value-attr revenue|attr.<key>]\n" +
  "  [--group-by channel|source|campaign|code|touch_type|touch_id|link|meta.<key>]\n" +
  "  [--link <ref>] [--source url|attribute|event|code|link] [--include-exposure]\n" +
  "  [--channel <sales-channel>] [--by channel]\n" +
  "  [--model first|last|linear|position_based|time_decay] [--half-life-days 1..90]\n" +
  "  [--window-days 1..90] [--days 1..90 | --from 7d --to now] [--property <id>[,<id>]] [--currency EUR] [--tz America/New_York]\n" +
  "bivrotha query attribution-paths [the same] [--channel c] [--campaign c] [--limit 1..200]\n" +
  "  Any event is a conversion; --where and --value-attr read the conversions from the events themselves.";

/** `--filter dim:op:value` (repeatable): `country:eq:DE`, `utm_source:in:google,bing`, `attr.price:gt:10`, `attr.plan:exists`. */
function filterOf(v: string): Record<string, unknown> {
  const [dim, op, ...rest] = v.split(":");
  const raw = rest.join(":");
  if (!dim || !op || (op === "exists") !== (rest.length === 0))
    throw usage("--filter dim:op:value (op eq|neq|in|contains|gt|lt), or dim:exists");
  if (op === "exists") return { dim, op };
  const value = op === "in" ? raw.split(",") : op === "gt" || op === "lt" ? Number(raw) : raw;
  return { dim, op, value };
}

/**
 * `audience history <id> [--from YYYY-MM-DD --to YYYY-MM-DD | --days n]`: the daily size history
 * (up to 800 days) of one audience (AJ-24).
 */
export async function audienceHistory(e: Env): Promise<unknown> {
  const id = need(e.args, 2, "bivrotha audience history <audienceId> [--from d --to d | --days n]");
  const from = str(e.args, "--from");
  const to = str(e.args, "--to");
  const days = str(e.args, "--days");
  if ((from || to) && days) throw usage("--days does not go with --from and --to");
  const out = (await client(e.ctx(), e.fetch).mgmt("GET", `audiences/${enc(id)}`, {
    query: { from, to, historyDays: days },
  })) as { history?: unknown };
  return out.history ?? [];
}

/** The scope flags every `query` subcommand takes: `--property id[,id]` (repeatable), `--group id`, `--audience id`, `--filter`. */
function scopeFlags(a: Env["args"], countBys: string[] = ["person", "subject"], dataSource = true) {
  const property = (a.all.get("--property") ?? []).join(",");
  const filters = (a.all.get("--filter") ?? []).map(filterOf);
  // EV-100: whether imported history counts (the attribution report's --source is its touch source)
  const source = dataSource ? str(a, "--source") : undefined;
  if (source !== undefined && !["any", "live", "backfill"].includes(source))
    throw usage("--source is any, live or backfill");
  return {
    ...(property ? { propertyId: property } : {}),
    ...(str(a, "--group") ? { group: str(a, "--group") } : {}),
    ...(str(a, "--audience") ? { audienceId: str(a, "--audience") } : {}),
    ...(filters.length ? { filters } : {}),
    ...(source ? { source } : {}),
    // AJ-89, AJ-90, AJ-91: the zone days are cut in, what people figures count, point-in-time reads
    ...(str(a, "--tz") ? { tz: str(a, "--tz") } : {}),
    ...(str(a, "--count-by") ? { countBy: enumFlag(a, "--count-by", countBys) } : {}),
    // AJ-107: count people (subject) or the groups of a kind (group:store)
    ...(str(a, "--unit") ? { unit: unitFlag(str(a, "--unit") as string) } : {}),
    ...(str(a, "--trait-at") ? { traitAt: enumFlag(a, "--trait-at", ["event", "latest"]) } : {}),
    ...(str(a, "--segment-at")
      ? { segmentAt: enumFlag(a, "--segment-at", ["event", "latest"]) }
      : {}),
    // AJ-96, EV-67: events accepted without a profile; raw counts of sampled events
    ...(has(a, "--include-anonymous") ? { includeAnonymous: true } : {}),
    ...(has(a, "--unweighted") ? { weighted: false } : {}),
  };
}

function unitFlag(v: string): string {
  if (!/^(subject|item|group:[a-z][a-z0-9_]{0,31})$/.test(v)) throw usage(UNIT_USAGE);
  return v;
}

function enumFlag(a: Env["args"], flag: string, values: string[]): string {
  const v = str(a, flag) as string;
  if (!values.includes(v)) throw usage(`${flag} is ${values.join(" or ")}`);
  return v;
}

/** Says on stderr how fresh an enveloped answer is, so stdout stays the data. */
function freshness(e: Env, out: unknown): void {
  const m = (out as { meta?: Record<string, unknown> } | null)?.meta;
  if (!m) return;
  const notes = [
    m.partial ? "the last buckets are still filling" : "",
    m.rowsTruncated ? "rows cut by the limit" : "",
  ];
  e.io.err(
    `data up to ${m.rolledUpTo ?? m.asOf}${notes
      .filter(Boolean)
      .map((n) => `; ${n}`)
      .join("")}\n`,
  );
}

/**
 * `query series|funnel|retention|paths|breakdown|content|json` (CLI-7, AN-1..AN-4). Output follows
 * --output (table/json/csv). Every call asks for the envelope (`{ rows, meta }`) and prints
 * `data up to <time>` on stderr.
 */
export async function query(e: Env): Promise<unknown> {
  const a = e.args;
  const kind = need(a, 1, QUERY_USAGE);
  const c = client(e.ctx(), e.fetch);
  const from = instant(str(a, "--from"), 7 * DAY);
  const to = instant(str(a, "--to"), 0);
  // a funnel can also count sessions and groups (AJ-87)
  const scope = scopeFlags(
    a,
    kind === "funnel" ? ["person", "subject", "session", "group"] : ["person", "subject"],
    !kind.startsWith("attribution"),
  );
  const ask = async (
    method: string,
    path: string,
    query: Record<string, string | string[] | undefined>,
    body?: unknown,
  ) => {
    const out = await c.mgmt(method, path, {
      query: { ...query, envelope: "1" },
      ...(body === undefined ? {} : { body }),
    });
    freshness(e, out);
    return out;
  };
  /** A GET route: the scope goes in the query string, filters as JSON. */
  const get = (path: string, query: Record<string, string | undefined>) => {
    const { filters, includeAnonymous, weighted, ...ids } = scope;
    return ask("GET", path, {
      ...query,
      ...ids,
      ...(includeAnonymous ? { includeAnonymous: "1" } : {}),
      ...(weighted === false ? { weighted: "false" } : {}),
      ...(filters ? { filters: JSON.stringify(filters) } : {}),
    });
  };
  if (kind === "series") {
    const event = str(a, "--event") ?? a.pos[2];
    if (!event)
      throw usage("bivrotha query series <event> [--grain hour|day] [--from 7d] [--to now]");
    const grain = str(a, "--grain") ?? "day";
    if (!["h", "d", "hour", "day"].includes(grain)) throw usage("--grain is hour or day");
    return get("analytics/series", { event, grain, from, to, by: str(a, "--by") });
  }
  if (kind === "funnel") {
    const steps = (str(a, "--steps") ?? a.pos.slice(2).join(",")).split(",").filter(Boolean);
    if (steps.length < 2 || steps.length > 10)
      throw usage(
        "bivrotha query funnel step1,step2[,..10] [--window 86400] [--step-windows 3600,,600] [--order sequence|strict|any] [--exclude ev,..] [--match-on attr.key] [--interval day|week|month] [--count-by person|subject|session|group] [--by dim | --group-by group:<kind>] [--unit item [--key item_id,channel] [--price-bands 10,25,50]]",
      );
    return get("analytics/funnel", {
      steps: steps.join(","),
      from,
      to,
      windowSeconds: str(a, "--window"),
      stepWindows: str(a, "--step-windows"),
      order: str(a, "--order"),
      exclude: str(a, "--exclude"),
      matchOn: str(a, "--match-on"),
      interval: str(a, "--interval"),
      by: str(a, "--by") ?? str(a, "--group-by"),
      key: str(a, "--key"),
      priceBands: str(a, "--price-bands"),
    });
  }
  if (kind === "retention")
    return get("analytics/retention", {
      from: from.slice(0, 10),
      cohorts: str(a, "--limit"),
      periods: str(a, "--periods"),
      startEvent: str(a, "--start"),
      returnEvent: str(a, "--return"),
      grain: str(a, "--grain"),
      mode: str(a, "--mode"),
      cohortBy: str(a, "--cohort-by"),
      by: str(a, "--by"),
    });
  if (kind === "paths") {
    const event = str(a, "--event") ?? a.pos[2];
    if (!event)
      throw usage(
        "bivrotha query paths <event> [--prev | --direction next|prev] [--steps 1..10] [--limit n] [--exclude page_view,..] [--label attr.key] [--within seconds] [--graph] [--by dim]",
      );
    return get("analytics/paths", {
      event,
      direction: a.flags.has("--prev") ? "prev" : str(a, "--direction"),
      steps: str(a, "--steps"),
      limit: str(a, "--limit"),
      exclude: str(a, "--exclude"),
      label: str(a, "--label"),
      withinSeconds: str(a, "--within"),
      ...(a.flags.has("--graph") ? { format: "graph" } : {}),
      from,
      to,
      by: str(a, "--by"),
    });
  }
  if (kind === "active")
    // daily, weekly and monthly active people and their ratios; the default range is 28 days
    return ask("GET", "analytics/active", {
      events: str(a, "--events"),
      from: str(a, "--from") ? from : undefined,
      to: str(a, "--to") ? to : undefined,
      windowDays: str(a, "--window-days"),
      propertyId: scope.propertyId,
    });
  if (kind === "breakdown") {
    const by = str(a, "--by");
    if (!by)
      throw usage(
        "bivrotha query breakdown [<event>] --by country|attr.plan|flag.key [--measure count|uniques|per_person|sum:revenue|avg:attr.x|min:|max:|median:|p90:|p99:|distinct:attr.x]",
      );
    return get("analytics/breakdown", {
      event: str(a, "--event") ?? a.pos[2],
      by,
      measure: str(a, "--measure"),
      from,
      to,
    });
  }
  if (kind === "content")
    // Best content by audience; default range 30 days like the route. It takes one property and no filters.
    return ask("GET", "analytics/content", {
      event: str(a, "--event") ?? a.pos[2],
      contentKey: str(a, "--key"),
      conversion: str(a, "--conversion"),
      segments: str(a, "--segments"),
      limit: str(a, "--limit"),
      from: str(a, "--from") ? from : instant(undefined, 30 * DAY),
      to,
      propertyId: scope.propertyId,
      group: scope.group,
    });
  if (kind === "events")
    return ask("GET", "analytics/events", {
      from: str(a, "--from") ? from : undefined,
      to: str(a, "--to") ? to : undefined,
      propertyId: scope.propertyId,
      limit: str(a, "--limit"),
    });
  if (kind === "attributes") {
    const event = str(a, "--event") ?? a.pos[2];
    if (!event) throw usage(CATALOGUE_USAGE);
    return ask("GET", `analytics/events/${enc(event)}/attributes`, {
      from: str(a, "--from") ? from : undefined,
      to: str(a, "--to") ? to : undefined,
      propertyId: scope.propertyId,
      top: str(a, "--top"),
    });
  }
  if (kind === "subscriptions") {
    // AJ-99: recurring revenue and its movements, trial conversion and paid churn
    const by = str(a, "--by");
    if (by !== undefined && !["plan", "channel"].includes(by)) throw usage(SUBSCRIPTIONS_USAGE);
    const grain = str(a, "--grain");
    if (grain !== undefined && !["month", "week"].includes(grain)) throw usage(SUBSCRIPTIONS_USAGE);
    return ask("GET", "analytics/subscriptions", {
      by,
      grain,
      currency: str(a, "--currency"),
      from: str(a, "--from") ? from : undefined,
      to: str(a, "--to") ? to : undefined,
      propertyId: scope.propertyId,
    });
  }
  if (kind === "time-to-convert") {
    // AJ-107: how long people (or groups, with --unit) take from one event to the goal
    const start = str(a, "--start") ?? a.pos[2];
    if (!start)
      throw usage(
        "bivrotha query time-to-convert <start-event> [--goal <event>] [--window 86400] [--unit subject|item|group:<kind>] [--key item_id] [--price-bands 10,25,50] [--cohort day|week|month] [--within 30,60,90] [--by dim]",
      );
    return get("analytics/time-to-convert", {
      start,
      goal: str(a, "--goal") ?? a.pos[3],
      windowSeconds: str(a, "--window"),
      key: str(a, "--key"),
      priceBands: str(a, "--price-bands"),
      cohort: str(a, "--cohort"),
      within: str(a, "--within"),
      by: str(a, "--by"),
      from,
      to,
    });
  }
  if (kind === "search-gaps") {
    // MK-35: unmet demand, the searches that found few results
    const by = str(a, "--by");
    if (by !== undefined && !by.split(",").every((x) => ["category", "brand", "size"].includes(x)))
      throw usage(SEARCH_GAPS_USAGE);
    return ask("GET", "analytics/search-gaps", {
      threshold: str(a, "--threshold"),
      by,
      k: str(a, "--k"),
      limit: str(a, "--limit"),
      includeQueries: has(a, "--include-queries") ? "true" : undefined,
      from: str(a, "--from") ? from : undefined,
      to: str(a, "--to") ? to : undefined,
      propertyId: scope.propertyId,
    });
  }
  if (kind === "explain") {
    // AJ-109: the change of a saved report (or a definition) between two periods, by dimension value
    const report = str(a, "--report") ?? a.pos[2];
    const definition = str(a, "--definition");
    if (!report === !definition) throw usage(EXPLAIN_USAGE);
    let def: unknown;
    try {
      def = definition === undefined ? undefined : JSON.parse(definition);
    } catch {
      throw new CliError("--definition needs a JSON object", EXIT.USAGE);
    }
    const dims = str(a, "--dimensions");
    return c.mgmt("POST", "analytics/explain", {
      body: {
        report: report ?? { definition: def },
        from,
        to,
        ...(str(a, "--compare-from") ? { compareFrom: instant(str(a, "--compare-from"), 0) } : {}),
        ...(str(a, "--compare-to") ? { compareTo: instant(str(a, "--compare-to"), 0) } : {}),
        ...(dims ? { dimensions: dims.split(",").filter(Boolean) } : {}),
        ...(str(a, "--top") ? { top: Number(str(a, "--top")) } : {}),
      },
    });
  }
  if (kind === "attribution" || kind === "attribution-paths") {
    // MK-53, MK-54, AJ-98: conversions credited to touches. The route takes no group or filter; the
    // default range is its own (30 days), a range only when --from is given. --where narrows the
    // conversions (any event is one), so it is not the scope's --filter.
    const groupBy = str(a, "--group-by");
    if (
      groupBy &&
      !["channel", "source", "campaign", "code", "touch_type", "touch_id", "link"].includes(
        groupBy,
      ) &&
      !/^meta\.[A-Za-z0-9_.-]{1,64}$/.test(groupBy)
    )
      throw usage(ATTRIBUTION_USAGE);
    const split = str(a, "--by");
    if (split && split !== "channel") throw usage(ATTRIBUTION_USAGE);
    const where = a.all.get("--where") ?? [];
    const paths = kind === "attribution-paths";
    return ask("GET", paths ? "analytics/attribution/paths" : "analytics/attribution", {
      model: str(a, "--model"),
      halfLifeDays: str(a, "--half-life-days"),
      by: split,
      windowDays: str(a, "--window-days"),
      touch: str(a, "--touch"),
      conversion: str(a, "--conversion"),
      ...(where.length ? { where } : {}),
      valueAttr: str(a, "--value-attr"),
      groupBy,
      link: str(a, "--link"),
      source: str(a, "--source"),
      includeExposure: has(a, "--include-exposure") ? "true" : undefined,
      days: str(a, "--days"),
      ...(str(a, "--from") ? { from, to } : {}),
      propertyId: scope.propertyId,
      currency: str(a, "--currency"),
      tz: scope.tz,
      channel: str(a, "--channel"),
      ...(paths ? { campaign: str(a, "--campaign"), limit: str(a, "--limit") } : {}),
    });
  }
  if (kind === "json" || kind === "sql") {
    // `sql` is the old name; there is no SQL endpoint, the JSON query (POST /analytics/query) replaces it.
    const raw = str(a, "--file")
      ? readFileSync(str(a, "--file") as string, "utf8")
      : a.pos.slice(2).join(" ");
    if (!raw)
      throw usage(
        `bivrotha query json '{"event":"purchase","groupBy":["country"]}' | --file q.json`,
      );
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      throw new CliError(
        "query json needs a JSON object (see docs/analytics.md, POST /analytics/query)",
        EXIT.USAGE,
      );
    }
    const { propertyId, group, ...rest } = scope;
    const flags = {
      ...rest,
      ...(group ? { groupId: group } : {}),
      ...(propertyId ? { propertyId: propertyId.split(",") } : {}),
      ...(str(a, "--by") ? { by: str(a, "--by") } : {}),
    };
    // retention and ltv count cohort days from `from`; the other kinds take the range
    const range =
      body.kind === "retention" || body.kind === "ltv" ? { from: from.slice(0, 10) } : { from, to };
    const full = { ...range, ...flags, ...body };
    // AJ-102: --async queues a job and downloads its file; --all follows nextCursor
    if (has(a, "--async")) return asyncQuery(e, c, full);
    if (has(a, "--all")) return (await allPages(c, full)).rows;
    return ask("POST", "analytics/query", {}, full);
  }
  throw usage(QUERY_USAGE);
}

type PrefWarning = { key: string; value: string; suggestion?: string };

const PREF_USE =
  "bivrotha preferences get|history|set|clear <subject> [--data '{\"key\":value}'] " +
  "[--source stated|inferred|network|all] [--limit n]\n" +
  "bivrotha preferences import <file.ndjson|file.csv> [--source stated] [--actor a] " +
  "[--set-at-column set_at]";

/**
 * PREF-1/PREF-5: a subject's stored preferences. `history` lists who or what set each value.
 * `preferences list|update|delete` still manage the definitions (see preference-definitions).
 */
export async function preferences(e: Env): Promise<unknown> {
  const a = e.args;
  const sub = a.pos[1];
  if (sub === "import") return preferencesImport(e);
  const subject = need(a, 2, PREF_USE);
  const c = client(e.ctx(), e.fetch);
  const query = {
    subject,
    ...(c.ctx.property ? { property: c.ctx.property } : {}),
  };
  const path = "profiles/preferences";
  if (sub === "get") return c.mgmt("GET", path, { query });
  if (sub === "history")
    return c.mgmt("GET", path, { query: { ...query, history: 1, limit: str(a, "--limit") } });
  if (sub === "clear") {
    // PF-80: stated by default; inferred, network or all (or a list) clear those sources
    const source = str(a, "--source");
    if (source && !/^(all|(stated|inferred|network)(,(stated|inferred|network))*)$/.test(source))
      throw usage("--source stated|inferred|network|all");
    return c.mgmt("DELETE", path, { query: { ...query, ...(source ? { source } : {}) } });
  }
  if (sub === "set") {
    const source = str(a, "--source");
    if (source && !["stated", "inferred", "network"].includes(source))
      throw usage("--source stated|inferred|network");
    const body = readBody(a);
    // Accept either the bare values map or the full {values, source, confidence} body.
    const values = (body.values ?? body) as Record<string, unknown>;
    const out = (await c.mgmt("PUT", path, {
      query,
      body: { ...(body.values ? body : { values }), ...(source ? { source } : {}) },
    })) as { warnings?: PrefWarning[] } | null;
    // PF-28: entries that look like a node but are not one are saved and reported, not rejected
    for (const w of out?.warnings ?? [])
      e.io.err(
        `warning: ${w.key} "${w.value}" is not an interest node (a network node is dotted, a ` +
          `private one is private/<kind>/<value>)${w.suggestion ? `; did you mean ${w.suggestion}?` : ""}\n`,
      );
    return out;
  }
  throw usage(PREF_USE);
}

export const command: Command[] = [
  {
    names: ["profile", "profiles"],
    // `profiles flags` and `profiles flag-keys` are their own command files (MK-102)
    when: (a) => a.pos[1] !== "flags" && a.pos[1] !== "flag-keys",
    run: profile,
  },
  {
    names: ["lookup"],
    run: lookup,
    summary: "lookup <subject> [--at time]  a profile now, or as it was at a past time",
    help: {
      lookup: `bivrotha lookup <subject> [--at <time>] [--purpose p] [--include a,b] [--keys k]
  The profile document. With --at (an ISO time such as 2026-12-01T10:00:00Z, or 7d / 24h ago) it is
  rebuilt as it was then, inside the org's event retention window; the answer carries at, asOf and
  historical.{complete, since}. flags, identities and groups are current-only and left out.`,
    },
  },
  { names: ["recommend"], run: recommend, complete: { recommend: ["evaluate", "batch", "bulk"] } },
  { names: ["group", "groups"], run: group },
  { names: ["wearer", "wearers"], run: wearer },
  { names: ["consent"], run: consent },
  {
    names: ["preferences", "prefs"],
    // get|history|set|clear <subject> and import <file>; list|update|delete stay on preference-definitions
    when: (a) => ["get", "history", "set", "clear", "import"].includes(a.pos[1] ?? ""),
    run: preferences,
  },
  { names: ["audience", "audiences"], when: (a) => a.pos[1] === "members", run: audienceMembers },
  { names: ["audience", "audiences"], when: (a) => a.pos[1] === "history", run: audienceHistory },
  { names: ["query"], run: query },
];
