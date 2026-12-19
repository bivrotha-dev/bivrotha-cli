import { readFileSync } from "node:fs";
import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { type Client, client } from "../http.ts";
import { explicitMode } from "../output.ts";
import { readBody } from "../resources.ts";
import type { Env } from "./env.ts";
import { tombstone } from "./tombstone.ts";

const enc = encodeURIComponent;
const purpose = (e: Env) => str(e.args, "--purpose") ?? "personalization";

const PROFILE_USE = `bivrotha profile get <subject> [--explain] [--purpose p] [--include a] [--keys k]
bivrotha profile changes [--after cursor] [--subject s] [--limit n] [--legacy]
bivrotha profile alias <anonymousId> <accountId>`;

/**
 * `profile get <subject> [--explain] [--purpose p] [--include a,b] [--keys k]` (CLI-6, PRO-1,
 * PRO-4), `profile changes` (the change feed, PRO-10) and `profile alias` (merge result, ID-2).
 */
export async function profile(e: Env): Promise<unknown> {
  const a = e.args;
  if (a.pos[1] === "changes") {
    const query = {
      ...(str(a, "--after") ? { after: str(a, "--after") } : {}),
      ...(str(a, "--subject") ? { subject: str(a, "--subject") } : {}),
      ...(str(a, "--limit") ? { limit: str(a, "--limit") } : {}),
      ...(has(a, "--legacy") ? { names: "legacy" } : {}),
    };
    return client(e.ctx(), e.fetch).edge("GET", "v1/profiles/changes", { query });
  }
  if (a.pos[1] === "alias") {
    const body = { anonymousId: need(a, 2, PROFILE_USE), accountId: need(a, 3, PROFILE_USE) };
    return client(e.ctx(), e.fetch).edge("POST", "v1/alias", { body });
  }
  if (a.pos[1] !== "get") throw usage(PROFILE_USE);
  const subject = need(a, 2, "bivrotha profile get <subject>");
  const c = client(e.ctx(), e.fetch);
  const query = {
    purpose: purpose(e),
    ...(has(a, "--explain") ? { explain: 1 } : {}),
    ...(str(a, "--include") ? { include: str(a, "--include") } : {}),
    ...(str(a, "--keys") ? { keys: str(a, "--keys") } : {}),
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

/**
 * PRO-12: `group list [--after c] [--limit n]`, `group delete <id>`,
 * `group get <id> [--purpose p] [--limit n] [--after c]` (rolled-up group profile) and
 * `group set <id> --data '{"kind","traits","members"|"addMembers"|"removeMembers"}'`.
 */
export async function group(e: Env): Promise<unknown> {
  const a = e.args;
  const use =
    "bivrotha group list [--after c] [--limit n] | get|set|delete <groupId> [--purpose p] [--limit n] [--data '{...}']";
  const sub = a.pos[1];
  const c = client(e.ctx(), e.fetch);
  if (sub === "list") {
    const query = {
      ...(str(a, "--limit") ? { limit: str(a, "--limit") } : {}),
      ...(str(a, "--after") ? { after: str(a, "--after") } : {}),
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

/**
 * `recommend <subject> --slot s | --catalog c [--strategy x] [--item id] [--body file.json]`
 * (CLI-6, REC-12); `recommend evaluate ...` evaluates a configuration offline (RC-87).
 */
export async function recommend(e: Env): Promise<unknown> {
  const a = e.args;
  if (a.pos[1] === "evaluate") return evaluate(e);
  const use =
    "bivrotha recommend <subject> --slot <slot> | --catalog <name> [--strategy s] [--item id] [--body file.json]\n" +
    EVALUATE_USE;
  const subject = need(a, 1, use);
  const slot = str(a, "--slot");
  const catalog = str(a, "--catalog");
  if (!slot && !catalog) throw usage(use);
  // --body merges a full recommend body (filters, rules, candidateIds...); flags win.
  const file = str(a, "--body") ?? str(a, "--file");
  const extra = file ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>) : {};
  const opt = (k: string, v: string | undefined) => (v ? { [k]: v } : {});
  return client(e.ctx(), e.fetch).edge("POST", "v1/recommend", {
    body: {
      ...extra,
      subject,
      ...opt("slot", slot),
      ...opt("catalog", catalog),
      ...opt("strategy", str(a, "--strategy")),
      ...opt("itemId", str(a, "--item")),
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
  if (subject) return c.edge("GET", `v1/segments/${enc(id)}/membership/${enc(subject)}`);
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
 * and `consent tombstone get|lift <subject>` (tombstone.ts).
 */
export async function consent(e: Env): Promise<unknown> {
  const a = e.args;
  if (a.pos[1] === "tombstone") return tombstone(e);
  const sub = need(a, 1, "bivrotha consent get|set|revoke <subject>");
  const subject = need(a, 2, `bivrotha consent ${sub} <subject>`);
  const c: Client = client(e.ctx(), e.fetch);
  const path = `v1/consent/${enc(subject)}`;
  const ps = a.all.get("--purpose") ?? [];
  if (sub === "get") return c.edge("GET", path);
  if (sub === "set") {
    const deny = a.all.get("--deny") ?? [];
    if (!ps.length && !deny.length)
      throw usage(
        "bivrotha consent set <subject> --purpose analytics [--purpose ...] [--deny advertising]",
      );
    // The edge takes grant/deny lists (or a purposes map); a purposes array is rejected.
    return c.edge("PUT", path, {
      body: {
        grant: ps,
        deny,
        ...(str(a, "--notice") ? { noticeVersion: str(a, "--notice") } : {}),
        ...(str(a, "--region") ? { region: str(a, "--region") } : {}),
      },
    });
  }
  if (sub === "revoke")
    return c.edge("DELETE", path, {
      query: {
        ...(ps.length ? { purposes: ps.join(",") } : {}),
        ...(a.flags.has("--erase") ? { erase: "true" } : {}),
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

const QUERY_USAGE = "bivrotha query series|funnel|retention|paths|breakdown|content|json";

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

/** The scope flags every `query` subcommand takes: `--property id[,id]` (repeatable), `--audience id`, `--filter`. */
function scopeFlags(a: Env["args"]) {
  const property = (a.all.get("--property") ?? []).join(",");
  const filters = (a.all.get("--filter") ?? []).map(filterOf);
  return {
    ...(property ? { propertyId: property } : {}),
    ...(str(a, "--audience") ? { audienceId: str(a, "--audience") } : {}),
    ...(filters.length ? { filters } : {}),
  };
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
  const scope = scopeFlags(a);
  const ask = async (
    method: string,
    path: string,
    query: Record<string, string | undefined>,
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
    const { filters, ...ids } = scope;
    return ask("GET", path, {
      ...query,
      ...ids,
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
    if (steps.length < 2 || steps.length > 5)
      throw usage("bivrotha query funnel step1,step2[,..5] [--window 86400] [--by dim]");
    return get("analytics/funnel", {
      steps: steps.join(","),
      from,
      to,
      windowSeconds: str(a, "--window"),
      by: str(a, "--by"),
    });
  }
  if (kind === "retention")
    return get("analytics/retention", {
      from: from.slice(0, 10),
      cohorts: str(a, "--limit"),
      by: str(a, "--by"),
    });
  if (kind === "paths") {
    const event = str(a, "--event") ?? a.pos[2];
    if (!event)
      throw usage(
        "bivrotha query paths <event> [--direction next|prev] [--steps 1..3] [--limit n] [--by dim]",
      );
    return get("analytics/paths", {
      event,
      direction: str(a, "--direction"),
      steps: str(a, "--steps"),
      limit: str(a, "--limit"),
      from,
      to,
      by: str(a, "--by"),
    });
  }
  if (kind === "breakdown") {
    const by = str(a, "--by");
    if (!by)
      throw usage(
        "bivrotha query breakdown [<event>] --by country|attr.plan|flag.key [--measure count|uniques]",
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
    });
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
    const { propertyId, ...rest } = scope;
    const flags = {
      ...rest,
      ...(propertyId ? { propertyId: propertyId.split(",") } : {}),
      ...(str(a, "--by") ? { by: str(a, "--by") } : {}),
    };
    // retention and ltv count cohort days from `from`; the other kinds take the range
    const range =
      body.kind === "retention" || body.kind === "ltv" ? { from: from.slice(0, 10) } : { from, to };
    return ask("POST", "analytics/query", {}, { ...range, ...flags, ...body });
  }
  throw usage(QUERY_USAGE);
}

const PREF_USE =
  "bivrotha preferences get|history|set|clear <subject> [--data '{\"key\":value}'] " +
  "[--source stated|inferred|network] [--limit n]";

/**
 * PREF-1/PREF-5: a subject's stored preferences. `history` lists who or what set each value.
 * `preferences list|update|delete` still manage the definitions (see preference-definitions).
 */
export async function preferences(e: Env): Promise<unknown> {
  const a = e.args;
  const sub = a.pos[1];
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
  if (sub === "clear") return c.mgmt("DELETE", path, { query });
  if (sub === "set") {
    const source = str(a, "--source");
    if (source && !["stated", "inferred", "network"].includes(source))
      throw usage("--source stated|inferred|network");
    const body = readBody(a);
    // Accept either the bare values map or the full {values, source, confidence} body.
    const values = (body.values ?? body) as Record<string, unknown>;
    return c.mgmt("PUT", path, {
      query,
      body: { ...(body.values ? body : { values }), ...(source ? { source } : {}) },
    });
  }
  throw usage(PREF_USE);
}

export const command: Command[] = [
  { names: ["profile", "profiles"], run: profile },
  { names: ["recommend"], run: recommend, complete: { recommend: ["evaluate"] } },
  { names: ["group", "groups"], run: group },
  { names: ["consent"], run: consent },
  {
    names: ["preferences", "prefs"],
    // get|history|set|clear <subject>; list|update|delete stay on preference-definitions
    when: (a) => ["get", "history", "set", "clear"].includes(a.pos[1] ?? ""),
    run: preferences,
  },
  { names: ["audience", "audiences"], when: (a) => a.pos[1] === "members", run: audienceMembers },
  { names: ["query"], run: query },
];
