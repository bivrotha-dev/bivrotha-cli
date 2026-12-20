import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { type Args, CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client, errorText, exitFor } from "../http.ts";
import { findResource, listAll, listQuery, readBody, runResource } from "../resources.ts";
import type { Env } from "./env.ts";

export const ASPECTS_HELP = `bivrotha aspects list [--search q] [--domain d1,d2] [--sensitivity s1,s2] [--origin standard|org] [--sort f] [--limit n] [--all]
  [--type enum,multi_enum] [--sources declared] [--purposes advertising] [--pii none,indirect]
  [--explicit-consent true|false] [--overridden true|false] [--enabled true|false] [--fed-by interest]
  [--subject-kind person|group] [--computed rule,event,none] [--auto] [--fields key,type,values] [--relations]
  --subject-kind group keeps the aspects a group (a store, company or account) can hold as a trait.
  --fed-by interest keeps the affinity aspects that are read-only projections of the person's interests.
  --origin standard|org keeps the map's aspects or the org's own (x.<name>).
  Filters (comma = any of; the answer keeps the aspects that match all filters). --purposes reads the
  purposes this org has after its overrides. --search is a substring over key, label, description,
  aliases, synonyms and enum values; --fields keeps only those fields of each item; --relations adds
  each aspect's relations. --sort takes key, domain, label, type, cardinality, pii, sensitivity,
  category, halfLifeDays (- for descending). --computed keeps the aspects the platform computes from
  other aspects (rule), fills from standard events (event) or leaves to you (none); --auto is the
  event ones.
bivrotha aspects folds   every standard event fill (no login): which events fill which aspects with no set-up
bivrotha aspects search <q> [--limit n] [--domain d1,d2] [--sensitivity s]
  Ranked search over the map: <q> is a word, a phrase or a sentence. Each hit has a score (0 to 1) and
  a reason (which fields matched which words). Use "aspects list --search" for a plain substring filter.
bivrotha aspects export [--index] [--no-relations] [--out file]
  The whole standard map, no login: NDJSON (a _map header line, then one aspect per line with its
  relations) or, with --index, [key, label, type, sensitivity] per aspect. With --out the file is
  written and its ETag kept in <file>.etag, so the next run sends If-None-Match and answers
  "changed: false" without downloading when the map has not changed.
bivrotha aspects domains
bivrotha aspects domain override <domain> [--purposes a,b|null] [--personalization] [--disabled]
bivrotha aspects domain override clear <domain>
  Sets what this org reads of a whole aspect domain (the same as "aspect-domains set|off|on"): --purposes
  the purposes of every aspect of the domain without an override (null = the standard ones),
  --personalization lets a restricted domain (risk_fraud, trust_safety) enter personalisation, --disabled
  switches the domain off. clear removes the whole setting.
bivrotha aspects types  the closed list of value types, each with its JSON Schema and an example
bivrotha aspects sizes [--domain footwear|tops|bottoms|dresses|outerwear|vintage_offsets] [--scale mens|womens|kids]
  the size conversion table behind the size type, one size in every system per row; without --domain every domain
  (--scale needs --domain)
bivrotha aspects show <key> [--depth 1|2] [--types a,b] [--min-weight 0..1]
  the aspect with its value schema (the shape to send), range, unit, requiresConsent and the relation graph;
  computed: rule (the platform computes it; rule names the rule and its inputs), event (a standard
  event fills it; filledFrom lists them) or none (you send it); filledBy: sent, derived (from) or counted (event, agg);
  taxonomyNode and fedBy: the network node an affinity aspect stands for and the interests it is read from (null for any other aspect)
bivrotha aspects relations <key> [--depth 1|2] [--types implies,derived_from] [--min-weight 0.4]
  incoming and outgoing relations with weight (-1..1; null for types without one), origin (hand or generated) and rule
bivrotha aspects coverage [--domain d1,d2] [--held] [--min-profiles n] [--sort -profiles] [--limit n] [--cursor c] [--all]
bivrotha aspects coverage refresh   count now instead of at the next 6-hourly run (a background job, see "jobs get <id>")
  which aspects your org actually holds: per aspect the profiles with a live value, split by source (declared,
  observed, inferred), the median confidence and the events dropped in the last 30 days (consent, explicitConsent,
  type, disabled). --held keeps the aspects some profile holds or some event was dropped for. An aspect held by
  fewer than 10 profiles (50 when sensitive or special) shows null counts and suppressed true; its drops are
  still given. --sort takes aspect, domain, profiles, medianConfidence, dropped (default -profiles).
bivrotha aspects usage [--property id] [--event e] [--key aspect.key] [--outcome o] [--days 1..90] [--limit n] [--cursor c] [--all]
  which fields of your events were read as which aspects, how (key, alias, domain_object, annotation) and what
  became of their values: accepted, coerced, consent_dropped, explicit_consent_dropped, type_rejected, disabled,
  ignored_mode, ignored_schema_field, matched_history. Set the event's mapping mode with
  "events schema-settings set --event e --aspects explicit" or the property's with "events policy set --aspects-mode explicit".
bivrotha aspects usage scan [--days 1..90]   count the fields of the events you stored in the last days (default 30) into the report
bivrotha aspects version   the release number of the standard map
bivrotha aspects changes [--since n] [--change a,b] [--affected] [--limit n] [--all]
  what each release changed (added, removed, merged, retyped, reclassified, purposes_changed, ...);
  --since is the release you last saw, --affected keeps what touches this org
bivrotha aspects override set <key> [--disabled] [--label l] [--purposes a,b] [--explicit-consent true|false]
  [--half-life-days n] [--extra-values a,b] [--value-alias FROM=to ...] [--inferable true|false]
bivrotha aspects override clear <key>
  The standard aspect map with this org's overrides (docs/concepts/aspects.md). override set replaces the
  whole override: a flag you leave out goes back to the standard. --half-life-days is 1 to 3650,
  --extra-values adds enum members (a-z, 0-9, _), --value-alias maps your spelling to a value
  (repeat it; case-insensitive), --inferable false keeps the value out of interest inference.
bivrotha aspects suggest --event <name> | --fields <file.json> [--limit n]
  Suggest standard aspects for the fields you send, so you keep your own field names: --event takes the
  fields of a registered event schema, --fields a JSON file ([{"name":"shipMode","sampleValues":["self"],
  "description":"..."}], or {"fields":[...]}). Per field: up to --limit (1 to 10, default 3) candidates
  with confidence, reason and valueMap. Deterministic, nothing is saved.
bivrotha aspects map list [--event e] [--aspect key] [--limit n] [--all]
bivrotha aspects map set <event|*> <sourcePath> <aspect> [--value-map FROM=to ...] [--unit u] [--data json|@file]
bivrotha aspects map rm <event|*> <sourcePath> <aspect>
  The stored mapping from a field of your events (a JSON pointer like /shipMode) to a standard aspect:
  the engine reads the field as the aspect and your event keeps its field. --value-map turns your
  values into the aspect's enum values (repeat it); --unit is the unit of your numbers (inch, lb,
  currency_minor, percent, fahrenheit, ...), converted to the aspect's. An aspect the event sends
  itself wins over a mapping. set replaces the mapping of the same event, field and aspect.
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
bivrotha aspects propose --file p.json | --data json
bivrotha aspects proposals list [--status pending|accepted|rejected|duplicate|withdrawn] [--kind k] [--all]
bivrotha aspects proposals show <id>
bivrotha aspects proposals withdraw <id>
  Proposes a change to the standard map: {"kind":"new_value","key":"marketplace_buyer.preferred_item_condition",
  "values":["new_with_tags"],"reason":"resale condition"}. kind is new_aspect (aspect: {key, label,
  description, type, sources, halfLifeDays, ...}), new_value (key, values, valueAliases), merge
  (canonical, duplicates) or relation (from, type, to, weight). The same change again shows the
  proposal that exists; show tells the reviewer's answer, the resolved key and the release that
  carried it. Until it is accepted use an org value (override --extra-values) or aspects custom set.
bivrotha aspects question <key>... [--locale en]
  The question that asks for each aspect (up to 50 keys; no login): wording, input, options, unit,
  range, consent and how to write the answer. A locale without wording answers in en.`;

const enc = encodeURIComponent;
const SIZE_SCALES = ["mens", "womens", "kids"];
const SIZE_DOMAINS = ["footwear", "tops", "bottoms", "dresses", "outerwear", "vintage_offsets"];

const USAGE_OUTCOMES = [
  "accepted",
  "coerced",
  "consent_dropped",
  "explicit_consent_dropped",
  "type_rejected",
  "disabled",
  "ignored_mode",
  "ignored_schema_field",
  "matched_history",
];

/** --days of `aspects usage`, checked like the API (a whole number, 1 to 90). */
function usageDays(a: Args): string | undefined {
  const d = str(a, "--days");
  if (d !== undefined && (!/^\d+$/.test(d) || Number(d) < 1 || Number(d) > 90))
    throw usage("--days 1..90");
  return d;
}

/** GET /aspects/usage query from flags. */
export function usageQuery(a: Args): Record<string, string | undefined> {
  const outcome = str(a, "--outcome");
  if (outcome !== undefined && !USAGE_OUTCOMES.includes(outcome))
    throw usage(`--outcome ${USAGE_OUTCOMES.join("|")}`);
  return {
    ...listQuery(a),
    propertyId: str(a, "--property"),
    event: str(a, "--event"),
    key: str(a, "--key"),
    outcome,
    days: usageDays(a),
  };
}

/** GET /aspects/coverage query from flags. */
export function coverageQuery(a: Args): Record<string, string | undefined> {
  const min = str(a, "--min-profiles");
  if (min !== undefined && !/^\d{1,9}$/.test(min)) throw usage("--min-profiles n (0 or more)");
  return {
    sort: str(a, "--sort"),
    limit: str(a, "--limit"),
    cursor: str(a, "--cursor"),
    domain: str(a, "--domain"),
    minProfiles: min,
    held: has(a, "--held") ? "true" : undefined,
  };
}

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

/** POST /aspects/suggest body: `--event name`, or `--fields file.json` (a list of fields or `{fields}`). */
export function suggestBody(a: Args): Record<string, unknown> {
  const event = str(a, "--event");
  const file = str(a, "--fields");
  if ((event === undefined) === (file === undefined))
    throw usage("bivrotha aspects suggest --event <name> | --fields <file.json> [--limit n]");
  const body: Record<string, unknown> = {};
  if (event !== undefined) body.event = event;
  else {
    let doc: unknown;
    try {
      doc = JSON.parse(readFileSync(file as string, "utf8"));
    } catch (err) {
      throw usage(`--fields ${file}: ${err instanceof Error ? err.message : String(err)}`);
    }
    const fields = Array.isArray(doc) ? doc : (doc as { fields?: unknown } | null)?.fields;
    if (!Array.isArray(fields) || !fields.length)
      throw usage(
        "--fields: a JSON file with a list of {name, sampleValues?, description?, type?}",
      );
    body.fields = fields;
  }
  const limit = str(a, "--limit");
  if (limit !== undefined) {
    const n = Number(limit);
    if (!/^\d+$/.test(limit) || n < 1 || n > 10) throw usage("--limit 1..10");
    body.limit = n;
  }
  return body;
}

/** PUT /aspects/mappings body: the three names, then --value-map FROM=to (repeat), --unit, on top of --data. */
export function mappingBody(a: Args, event: string, sourcePath: string, aspect: string) {
  const body: Record<string, unknown> = { ...readBody(a), event, sourcePath, aspect };
  const pairs = a.all.get("--value-map");
  if (pairs?.length) {
    const m: Record<string, string> = {};
    for (const x of pairs) {
      const i = x.indexOf("=");
      if (i < 1 || i === x.length - 1) throw usage("--value-map FROM=to");
      m[x.slice(0, i).trim()] = x.slice(i + 1).trim();
    }
    body.valueMap = m;
  }
  const unit = str(a, "--unit");
  if (unit !== undefined) body.unit = unit || null;
  return body;
}

/** `aspects map ...`: the stored field-to-aspect mappings. */
async function mappings(e: Env, c: ReturnType<typeof client>): Promise<unknown> {
  const a = e.args;
  const verb = a.pos[2] ?? "list";
  if (verb === "list" || verb === "ls") {
    const q = { ...listQuery(a), event: str(a, "--event"), aspect: str(a, "--aspect") };
    return has(a, "--all")
      ? listAll(c, "aspects/mappings", q, a, e.io.out)
      : c.mgmt("GET", "aspects/mappings", { query: q });
  }
  const what = `bivrotha aspects map ${verb} <event|*> <sourcePath> <aspect>`;
  const [event, sourcePath, aspect] = [need(a, 3, what), need(a, 4, what), need(a, 5, what)];
  if (verb === "set" || verb === "put")
    return c.mgmt("PUT", "aspects/mappings", { body: mappingBody(a, event, sourcePath, aspect) });
  if (verb === "rm" || verb === "delete")
    return c.mgmt("DELETE", "aspects/mappings", { query: { event, sourcePath, aspect } });
  throw usage("bivrotha aspects map list|set|rm");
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

/** `aspects proposals list|show|withdraw`: the org's proposals to change the standard map (PF-48). */
async function proposals(e: Env, c: ReturnType<typeof client>): Promise<unknown> {
  const a = e.args;
  const verb = a.pos[2] ?? "list";
  if (verb === "list" || verb === "ls") {
    const q = { ...listQuery(a), status: str(a, "--status"), kind: str(a, "--kind") };
    return has(a, "--all")
      ? listAll(c, "aspects/proposals", q, a, e.io.out)
      : c.mgmt("GET", "aspects/proposals", { query: q });
  }
  const key = need(a, 3, `bivrotha aspects proposals ${verb} <id>`);
  if (verb === "show" || verb === "get") return c.mgmt("GET", `aspects/proposals/${enc(key)}`);
  if (verb === "withdraw" || verb === "delete" || verb === "rm")
    return c.mgmt("DELETE", `aspects/proposals/${enc(key)}`);
  throw usage("bivrotha aspects proposals list|show|withdraw");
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

/**
 * `aspects export`: the public copy of the map (GET /aspects.ndjson or /aspects/index), no token.
 * With `--out file` the ETag is kept in `<file>.etag` and sent back as If-None-Match, so an unchanged
 * map is a 304 and the file is left alone.
 */
async function exportMap(e: Env): Promise<unknown> {
  const a = e.args;
  const index = has(a, "--index");
  const path = index
    ? "aspects/index"
    : `aspects.ndjson${has(a, "--no-relations") ? "?relations=0" : ""}`;
  const url = `${e.ctx().apiUrl}/api/v1/${path}`;
  const file = str(a, "--out");
  const tagFile = file ? `${file}.etag` : null;
  const known = file && tagFile && existsSync(file) && existsSync(tagFile);
  const headers: Record<string, string> = { "user-agent": "bivrotha-cli" };
  if (known && tagFile) headers["if-none-match"] = readFileSync(tagFile, "utf8").trim();
  let res: Awaited<ReturnType<typeof e.fetch>>;
  try {
    res = await e.fetch(url, { headers });
  } catch (err) {
    throw new CliError(
      `GET ${url}: ${err instanceof Error ? err.message : String(err)}`,
      EXIT.UNAVAILABLE,
    );
  }
  if (res.status === 304) return { file, etag: headers["if-none-match"], changed: false };
  const text = await res.text();
  if (!res.ok)
    throw new CliError(`GET ${url}: ${errorText(res.status, text)}`, exitFor(res.status));
  if (!file || !tagFile) {
    e.io.out(text);
    return EXIT.OK;
  }
  writeFileSync(file, text);
  const etag = res.headers.get("etag");
  if (etag) writeFileSync(tagFile, `${etag}\n`);
  return { file, etag, bytes: Buffer.byteLength(text), changed: true };
}

export async function aspects(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const sub = a.pos[1] ?? "list";
  if (sub === "search") {
    const q = need(a, 2, "bivrotha aspects search <q> [--limit n] [--domain d] [--sensitivity s]");
    return c.mgmt("GET", "aspects/search", {
      query: {
        q,
        limit: str(a, "--limit"),
        domain: str(a, "--domain"),
        sensitivity: str(a, "--sensitivity"),
      },
    });
  }
  if (sub === "list" || sub === "ls") {
    const q = {
      ...listQuery(a),
      domain: str(a, "--domain"),
      type: str(a, "--type"),
      sensitivity: str(a, "--sensitivity"),
      origin: str(a, "--origin"),
      sources: str(a, "--sources"),
      purposes: str(a, "--purposes"),
      pii: str(a, "--pii"),
      explicitConsent: str(a, "--explicit-consent"),
      subjectKind: str(a, "--subject-kind"),
      overridden: str(a, "--overridden"),
      enabled: str(a, "--enabled"),
      computed: str(a, "--computed"),
      filled: has(a, "--auto") ? "auto" : undefined,
      fedBy: str(a, "--fed-by"),
      fields: str(a, "--fields"),
      relations: has(a, "--relations") ? "1" : undefined,
    };
    return has(a, "--all")
      ? listAll(c, "aspects", q, a, e.io.out)
      : c.mgmt("GET", "aspects", { query: q });
  }
  if (sub === "propose") {
    const body = readBody(a);
    if (!Object.keys(body).length)
      throw usage('bivrotha aspects propose --file p.json | --data \'{"kind":"new_value",...}\'');
    return c.mgmt("POST", "aspects/proposals", { body });
  }
  if (sub === "proposals") return proposals(e, c);
  if (sub === "question" || sub === "questions") {
    const keys = a.pos.slice(2);
    if (!keys.length) throw usage("bivrotha aspects question <key>... [--locale en]");
    return c.mgmt("GET", "aspects/questions", {
      query: { keys: keys.join(","), locale: str(a, "--locale") },
    });
  }
  if (sub === "export") return exportMap(e);
  if (sub === "folds") return c.mgmt("GET", "aspects/folds");
  if (sub === "domains") return c.mgmt("GET", "aspects/domains");
  if (sub === "types") return c.mgmt("GET", "aspects/types");
  if (sub === "sizes") {
    const scale = str(a, "--scale");
    if (scale !== undefined && !SIZE_SCALES.includes(scale))
      throw usage(`--scale ${SIZE_SCALES.join("|")}`);
    const domain = str(a, "--domain");
    if (domain !== undefined)
      return c.mgmt("GET", "aspects/size-conversions", { query: { domain, scale } });
    // no domain: the whole table, one answer per domain
    if (scale !== undefined) throw usage("--scale needs --domain");
    const out: Record<string, unknown> = {};
    for (const d of SIZE_DOMAINS)
      out[d] = await c.mgmt("GET", "aspects/size-conversions", { query: { domain: d } });
    return out;
  }
  if (sub === "suggest") return c.mgmt("POST", "aspects/suggest", { body: suggestBody(a) });
  if (sub === "map" || sub === "mappings") return mappings(e, c);
  if (sub === "custom") return custom(e, c);
  if (sub === "coverage") {
    if (a.pos[2] === "refresh") return c.mgmt("POST", "aspects/coverage/refresh");
    const q = coverageQuery(a);
    return has(a, "--all")
      ? listAll(c, "aspects/coverage", q, a, e.io.out)
      : c.mgmt("GET", "aspects/coverage", { query: q });
  }
  if (sub === "usage") {
    if (a.pos[2] === "scan") {
      const days = usageDays(a);
      return c.mgmt("POST", "aspects/usage/scan", {
        body: { days: days === undefined ? 30 : Number(days) },
      });
    }
    const q = usageQuery(a);
    return has(a, "--all")
      ? listAll(c, "aspects/usage", q, a, e.io.out)
      : c.mgmt("GET", "aspects/usage", { query: q });
  }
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
    const key = need(
      a,
      2,
      "bivrotha aspects show <key> [--depth 1|2] [--types a,b] [--min-weight 0..1]",
    );
    return c.mgmt("GET", `aspects/${enc(key)}`, { query: graphQuery(a) });
  }
  if (sub === "relations") {
    const key = need(
      a,
      2,
      "bivrotha aspects relations <key> [--depth 1|2] [--types a,b] [--min-weight 0..1]",
    );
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
  if (sub === "domain" && a.pos[2] === "override") {
    const clear = a.pos[3] === "clear";
    const form =
      "bivrotha aspects domain override <domain> [--purposes a,b|null] [--personalization] [--disabled]";
    const domain = need(
      a,
      clear ? 4 : 3,
      clear ? "bivrotha aspects domain override clear <domain>" : form,
    );
    if (clear) return c.mgmt("DELETE", `aspects/domains/${enc(domain)}/override`);
    const p = str(a, "--purposes");
    const body: Record<string, unknown> = {};
    if (has(a, "--disabled")) body.disabled = true;
    if (p !== undefined)
      body.purposes =
        p && p !== "null"
          ? p
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : null;
    if (has(a, "--personalization")) body.personalization = true;
    if (!Object.keys(body).length) throw usage(form);
    return c.mgmt("PUT", `aspects/domains/${enc(domain)}/override`, { body });
  }
  // Older forms: `override <key> --data '{..}'`, `clear-override <key>`.
  const r = findResource("aspects");
  if (!r) throw new CliError("aspects resource missing", EXIT.ERROR);
  return runResource(c, r, a, e.io.out);
}

export const command: Command = { names: ["aspects", "aspect"], run: aspects };
