import { type Args, CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { findResource, listAll, listQuery, readBody, runResource } from "../resources.ts";
import type { Env } from "./env.ts";

export const ASPECTS_HELP = `bivrotha aspects list [--search q] [--domain d1,d2] [--type t1,t2] [--sensitivity s] [--origin standard|org] [--sort f] [--limit n] [--all]
bivrotha aspects search <q> [--all]
bivrotha aspects domains
bivrotha aspects types   the closed list of value types, each with its JSON Schema and an example
bivrotha aspects show <key> [--depth 1|2] [--types a,b] [--min-weight 0..1]
  the aspect with its value schema (the shape to send), range, unit, requiresConsent and the relation graph;
  filledBy: sent, derived (from) or counted (event, agg)
bivrotha aspects relations <key> [--depth 1|2] [--types implies,derived_from] [--min-weight 0.4]
  incoming and outgoing relations with weight (-1..1; null for types without one), origin (hand or generated) and rule
bivrotha aspects version   the release number of the standard map
bivrotha aspects changes [--since n] [--change a,b] [--affected] [--limit n] [--all]
  what each release changed (added, removed, merged, retyped, reclassified, purposes_changed, ...);
  --since is the release you last saw, --affected keeps what touches this org
bivrotha aspects override set <key> [--disabled] [--label l] [--purposes a,b] [--explicit-consent true|false]
  [--half-life-days n] [--extra-values a,b] [--value-alias FROM=to ...] [--inferable true|false]
bivrotha aspects override clear <key>
bivrotha aspects custom list [--search q] [--sensitivity s] [--all]
bivrotha aspects custom show <x.name> [--depth 1|2]
bivrotha aspects custom set <x.name> [--data json|@file] [--label l] [--type t] [--values a,b] [--description d]
  [--unit u] [--cardinality one|many] [--pii none|indirect|direct] [--sensitivity s] [--category c]
  [--explicit-consent true|false] [--sources a,b] [--half-life-days n] [--purposes a,b]
  [--relation TYPE:TARGET[:WEIGHT] ...] [--inferable true|false] [--patch]
bivrotha aspects custom delete <x.name>
  The aspects your org defines for itself, named x.<name>: they get a type check, purposes, consent,
  decay, explain and lookalike like the standard ones, and stay out of network vectors. set replaces
  the aspect (--patch changes only the fields you pass); its type cannot change (delete it and set it
  again). --relation takes the type, the target (a standard key or another x.<name>) and, for
  correlates_with, influences and predicts, a weight from -1 to 1: --relation correlates_with:marketplace_seller.other_sales_channels:0.6.
  Deleting stops the mapping; values already stored stay on the profiles as plain traits.
  The standard aspect map with this org's overrides (docs/concepts/aspects.md). override set replaces the
  whole override: a flag you leave out goes back to the standard. --half-life-days is 1 to 3650,
  --extra-values adds enum members (a-z, 0-9, _), --value-alias maps your spelling to a value
  (repeat it; case-insensitive), --inferable false keeps the value out of interest inference.`;

const enc = encodeURIComponent;

/** PUT /aspects/{key}/override body from flags. */
export function overrideBody(a: Args): Record<string, unknown> {
  const b: Record<string, unknown> = {};
  if (has(a, "--disabled")) b.disabled = true;
  const label = str(a, "--label");
  if (label !== undefined) b.label = label || null;
  const p = str(a, "--purposes");
  if (p !== undefined)
    b.purposes = p
      ? p
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : null;
  const ec = str(a, "--explicit-consent");
  if (ec !== undefined) {
    if (ec !== "true" && ec !== "false") throw usage("--explicit-consent true|false");
    b.explicitConsent = ec === "true";
  }
  const h = str(a, "--half-life-days");
  if (h !== undefined) {
    const n = Number(h);
    if (!/^\d+$/.test(h) || n < 1 || n > 3650) throw usage("--half-life-days 1..3650");
    b.halfLifeDays = n;
  }
  const ev = str(a, "--extra-values");
  if (ev !== undefined)
    b.extraValues = ev
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  const aliases = a.all.get("--value-alias");
  if (aliases?.length) {
    const m: Record<string, string> = {};
    for (const x of aliases) {
      const i = x.indexOf("=");
      if (i < 1 || i === x.length - 1) throw usage("--value-alias FROM=to");
      m[x.slice(0, i).trim()] = x.slice(i + 1).trim();
    }
    b.valueAliases = m;
  }
  const inf = str(a, "--inferable");
  if (inf !== undefined) {
    if (inf !== "true" && inf !== "false") throw usage("--inferable true|false");
    b.inferable = inf === "true";
  }
  return b;
}

const list = (v: string) =>
  v
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

/** PUT|PATCH /aspects/custom/{key} body: --data/--file, then the flags on top of it. */
export function customBody(a: Args): Record<string, unknown> {
  const b = readBody(a);
  const text: [string, string][] = [
    ["--label", "label"],
    ["--description", "description"],
    ["--type", "type"],
    ["--unit", "unit"],
    ["--cardinality", "cardinality"],
    ["--pii", "pii"],
    ["--sensitivity", "sensitivity"],
    ["--category", "category"],
  ];
  for (const [flag, field] of text) {
    const v = str(a, flag);
    if (v !== undefined) b[field] = v;
  }
  for (const [flag, field] of [
    ["--values", "values"],
    ["--sources", "sources"],
    ["--purposes", "purposes"],
  ] as const) {
    const v = str(a, flag);
    if (v !== undefined) b[field] = list(v);
  }
  for (const [flag, field] of [
    ["--explicit-consent", "explicitConsent"],
    ["--inferable", "inferable"],
  ] as const) {
    const v = str(a, flag);
    if (v === undefined) continue;
    if (v !== "true" && v !== "false") throw usage(`${flag} true|false`);
    b[field] = v === "true";
  }
  const h = str(a, "--half-life-days");
  if (h !== undefined) {
    const n = Number(h);
    if (!/^\d+$/.test(h) || n < 1 || n > 3650) throw usage("--half-life-days 1..3650");
    b.halfLifeDays = n;
  }
  const rels = a.all.get("--relation");
  if (rels?.length)
    b.relations = rels.map((x) => {
      const [type, to, weight] = x.split(":");
      if (!type || !to || (weight !== undefined && !Number.isFinite(Number(weight))))
        throw usage("--relation TYPE:TARGET[:WEIGHT]");
      return { type, to, ...(weight === undefined ? {} : { weight: Number(weight) }) };
    });
  return b;
}

/** `aspects custom ...`: the aspects the org defines for itself (x.<name>). */
async function custom(e: Env, c: ReturnType<typeof client>): Promise<unknown> {
  const a = e.args;
  const verb = a.pos[2] ?? "list";
  if (verb === "list" || verb === "ls") {
    const q = { ...listQuery(a), sensitivity: str(a, "--sensitivity") };
    return has(a, "--all")
      ? listAll(c, "aspects/custom", q, a, e.io.out)
      : c.mgmt("GET", "aspects/custom", { query: q });
  }
  const what = `bivrotha aspects custom ${verb} <x.name>`;
  const key = need(a, 3, what);
  if (verb === "show" || verb === "get")
    return c.mgmt("GET", `aspects/custom/${enc(key)}`, { query: { depth: str(a, "--depth") } });
  if (verb === "delete" || verb === "rm") return c.mgmt("DELETE", `aspects/custom/${enc(key)}`);
  if (verb === "set" || verb === "put") {
    const body = customBody(a);
    if (!Object.keys(body).length) throw usage(`${what} --data json | --label l --type t ...`);
    return c.mgmt(has(a, "--patch") ? "PATCH" : "PUT", `aspects/custom/${enc(key)}`, { body });
  }
  throw usage("bivrotha aspects custom list|show|set|delete");
}

type Edge = { type: string; weight?: number | null; origin?: string; rule?: string | null };
type Rel = {
  relations?: { out?: (Edge & { to: string })[]; in?: (Edge & { from: string })[] };
};

/** The relation-graph flags of `aspects show|relations` as query parameters. */
export function graphQuery(a: Args): Record<string, string | undefined> {
  const w = str(a, "--min-weight");
  if (w !== undefined && !(Number(w) >= 0 && Number(w) <= 1 && w.trim() !== ""))
    throw usage("--min-weight 0..1");
  const d = str(a, "--depth");
  if (d !== undefined && d !== "1" && d !== "2") throw usage("--depth 1|2");
  return { depth: d, types: str(a, "--types"), minWeight: w };
}

export async function aspects(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const sub = a.pos[1] ?? "list";
  if (sub === "list" || sub === "ls" || sub === "search") {
    const q = {
      ...listQuery(a),
      domain: str(a, "--domain"),
      type: str(a, "--type"),
      sensitivity: str(a, "--sensitivity"),
      origin: str(a, "--origin"),
      ...(sub === "search" ? { search: need(a, 2, "bivrotha aspects search <q>") } : {}),
    };
    return has(a, "--all")
      ? listAll(c, "aspects", q, a, e.io.out)
      : c.mgmt("GET", "aspects", { query: q });
  }
  if (sub === "domains") return c.mgmt("GET", "aspects/domains");
  if (sub === "types") return c.mgmt("GET", "aspects/types");
  if (sub === "custom") return custom(e, c);
  if (sub === "version") {
    const j = (await c.mgmt("GET", "aspects", { query: { limit: "1" } })) as { version?: number };
    return { version: j?.version ?? 0 };
  }
  if (sub === "changes") {
    const q = {
      since: str(a, "--since"),
      change: str(a, "--change"),
      affected: has(a, "--affected") ? "true" : undefined,
      limit: str(a, "--limit"),
      cursor: str(a, "--cursor"),
    };
    return has(a, "--all")
      ? listAll(c, "aspects/changes", q, a, e.io.out)
      : c.mgmt("GET", "aspects/changes", { query: q });
  }
  if (sub === "show" || sub === "get") {
    const key = need(a, 2, "bivrotha aspects show <key> [--depth 1|2] [--types a,b] [--min-weight 0..1]");
    return c.mgmt("GET", `aspects/${enc(key)}`, { query: graphQuery(a) });
  }
  if (sub === "relations") {
    const key = need(a, 2, "bivrotha aspects relations <key> [--depth 1|2] [--types a,b] [--min-weight 0..1]");
    const j = (await c.mgmt("GET", `aspects/${enc(key)}`, { query: graphQuery(a) })) as Rel;
    const edge = (direction: string, aspect: string, r: Edge) => ({
      direction,
      type: r.type,
      aspect,
      weight: r.weight ?? null,
      origin: r.origin ?? "hand",
      rule: r.rule ?? null,
    });
    return {
      items: [
        ...(j?.relations?.out ?? []).map((r) => edge("out", r.to, r)),
        ...(j?.relations?.in ?? []).map((r) => edge("in", r.from, r)),
      ],
    };
  }
  if (sub === "override" && (a.pos[2] === "set" || a.pos[2] === "clear")) {
    const key = need(a, 3, `bivrotha aspects override ${a.pos[2]} <key>`);
    if (a.pos[2] === "clear") return c.mgmt("DELETE", `aspects/${enc(key)}/override`);
    const body = overrideBody(a);
    if (!Object.keys(body).length)
      throw usage(
        "bivrotha aspects override set <key> --disabled | --label l | --purposes a,b | --explicit-consent true|false | --half-life-days n | --extra-values a,b | --value-alias FROM=to | --inferable true|false",
      );
    return c.mgmt("PUT", `aspects/${enc(key)}/override`, { body });
  }
  // Older forms: `override <key> --data '{..}'`, `clear-override <key>`.
  const r = findResource("aspects");
  if (!r) throw new CliError("aspects resource missing", EXIT.ERROR);
  return runResource(c, r, a, e.io.out);
}

export const command: Command = { names: ["aspects", "aspect"], run: aspects };
