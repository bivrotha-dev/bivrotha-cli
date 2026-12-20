import { readFileSync } from "node:fs";
import { type Args, CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { readBody } from "../resources.ts";
import type { Env } from "./env.ts";

/** Same floor as the engine (bv-lookalike K_FLOOR) and the API: rejected below, never clamped. */
export const K_FLOOR = 50;
const K_MAX = 1000;
const SCOPES = ["site", "network", "auto"];
const SOURCES = ["segment", "audience", "list", "predicate"];
const TUNE_METRICS = ["top_decile_lift", "auc", "log_loss", "category_hit_rate"];

export const LOOKALIKE_HELP = `bivrotha lookalike config get
bivrotha lookalike config set [--k 50..1000] [--horizon 7..180] [--outcomes conversion,aov,...] [--outcome-events auction_won,...]
  [--network-opt-in | --no-network-opt-in] [--dp-epsilon e | --dp-off]
  [--preset=balanced|cold_start|behaviour|unique_inventory | --weights=A=0.2,F=0.4]
  [--data '{"blockWeights":{..}}']   settings left out keep their value; weights are relative
  (only ratios matter) and a change queues an index rebuild (pendingRebuild in the answer)
bivrotha lookalike index [--no-history]
  The site index: status, rows against rowCap (the capacity your plan commits), lastError of a failed
  build and the last 50 status changes (--no-history leaves them out)
bivrotha lookalike seeds ls
bivrotha lookalike seeds add <name> --source segment|audience|list|predicate --ref <id or predicate>
  [--group-kind <kind>]   seed from groups of that kind (source audience or list of groups)
bivrotha lookalike seeds rm <seedId>
bivrotha lookalike query [--context '{"utm":{"source":"tiktok"},"localHour":21}' | --context @ctx.json]
  [--anonymous-id a | --account-id u] [--consent personalization_site,...] [--scope site|network|auto (default site)]
  [--outcomes conversion,categories,...] [--explain] [--data '{...full request...}']
bivrotha lookalike score --seed <seedId> [--anonymous-id a | --account-id u] [--context '{...}']
  [--explain] [--data '{...full request...}']   one visitor's similarity to a seed (edge POST /v1/lookalike/score)
bivrotha lookalike item-audience --item <itemId> [--catalog default] [--min-cosine 0.6] [--save <name>]
  [--attributes '{"category":"Dresses","brand":"Acme","size":"M"}']   who an item suits: size, arrival
  sources, segment rates, conversion (50 or more people, else insufficient_support); --save creates the audience
bivrotha lookalike budget [--property <propertyId>]
  Today's privacy budget per property: epsilon and answers spent against the daily caps, the level
  (ok, warning from 80%, critical from 95%, exhausted) and when it resets (00:00 UTC).
bivrotha lookalike [query flags]   same as \`lookalike query\`
bivrotha lookalike backtest run [--horizon 7..180] [--preset=cold_start | --weights=A=0.2,F=0.4]
  [--data '{...params...}']   under other block weights the live index and settings are untouched
bivrotha lookalike backtest ls [--auto | --no-auto] [--limit 1..200]
bivrotha lookalike backtest show <backtestId> [--outcomes=all|sizes,best_send_hour,...]
bivrotha lookalike backtest series [--metric=modes.full.top_decile_lift] [--auto | --no-auto] [--limit n]
bivrotha lookalike tune [--metric=top_decile_lift|auc|log_loss|category_hit_rate] [--horizon 7..180]
  [--data '{"candidates":[{"blockWeights":{"F":0.5}}],"sampleMax":2000}']   compares weights, applies none
  What visitors like this one went on to do, from at least ${K_FLOOR} similar past visitors (docs/lookalikes.md).`;

const list = (v: string | undefined) =>
  v
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);

function int(a: Args, flag: string, lo: number, hi: number): number | undefined {
  const v = str(a, flag);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi)
    throw new CliError(`${flag} must be an integer in [${lo}, ${hi}]`, EXIT.USAGE);
  return n;
}

/** A value flag written `--flag=value` (a bare `--flag` would leave its value as a positional). */
function value(a: Args, flag: string): string | undefined {
  const v = a.flags.get(flag);
  if (v === true) throw usage(`${flag}=<value>`);
  return v;
}

/** `A=0.2,F=0.4` -> `{A: 0.2, F: 0.4}`; blocks A..F, each 0..1. */
export function weightsFlag(v: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const pair of v.split(",").filter(Boolean)) {
    const [k, x] = pair.split("=").map((s) => s.trim());
    const n = Number(x);
    if (
      !k ||
      !/^[A-F]$/.test(k.toUpperCase()) ||
      x === undefined ||
      x === "" ||
      !(n >= 0 && n <= 1)
    )
      throw new CliError(
        `--weights is A=0.2,F=0.4 (blocks A to F, each 0 to 1): got "${pair}"`,
        EXIT.USAGE,
      );
    out[k.toUpperCase()] = n;
  }
  if (!Object.keys(out).length) throw new CliError("--weights names no block", EXIT.USAGE);
  return out;
}

/** --weights / --preset over the body (a request names one of them). */
function weightsInto(b: Record<string, unknown>, a: Args) {
  const w = value(a, "--weights");
  const p = value(a, "--preset");
  if (w !== undefined)
    b.blockWeights = { ...(b.blockWeights as object | undefined), ...weightsFlag(w) };
  if (p !== undefined) b.blockWeightsPreset = p;
  if (b.blockWeights && b.blockWeightsPreset)
    throw usage("--weights or --preset, not both (nor --data with blockWeights and a preset)");
}

function json(v: string, flag: string): Record<string, unknown> {
  try {
    const j = JSON.parse(v) as unknown;
    if (j && typeof j === "object" && !Array.isArray(j)) return j as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new CliError(`${flag} must be a JSON object`, EXIT.USAGE);
}

/** PUT body for `config set`: --data first, flags win. */
export function configBody(a: Args): Record<string, unknown> {
  const b: Record<string, unknown> = { ...readBody(a) };
  const k = int(a, "--k", 0, Number.MAX_SAFE_INTEGER);
  if (k !== undefined) b.k = k;
  if (
    b.k !== undefined &&
    (!Number.isInteger(b.k) || (b.k as number) < K_FLOOR || (b.k as number) > K_MAX)
  )
    throw new CliError(
      `k must be an integer in [${K_FLOOR}, ${K_MAX}] (privacy floor)`,
      EXIT.INVALID,
    );
  const h = int(a, "--horizon", 7, 180);
  if (h !== undefined) b.horizonDays = h;
  const outcomes = list(str(a, "--outcomes"));
  if (outcomes) b.outcomes = outcomes;
  const outcomeEvents = list(str(a, "--outcome-events"));
  if (outcomeEvents) b.outcomeEvents = outcomeEvents;
  if (has(a, "--network-opt-in")) b.networkOptIn = true;
  if (has(a, "--no-network-opt-in")) b.networkOptIn = false;
  const eps = str(a, "--dp-epsilon");
  if (eps !== undefined) {
    const e = Number(eps);
    if (!(e > 0)) throw new CliError("--dp-epsilon must be > 0", EXIT.USAGE);
    b.dpEpsilon = e;
  }
  if (has(a, "--dp-off")) b.dpEpsilon = null;
  weightsInto(b, a);
  if (!Object.keys(b).length)
    throw usage("bivrotha lookalike config set --k 100 (or other settings)");
  return b;
}

/** The edge-shaped query body (docs/specs/design/lookalike.md section 5): --data first, flags win. */
export function queryBody(a: Args): Record<string, unknown> {
  const b: Record<string, unknown> = { ...readBody(a) };
  const ctx = str(a, "--context");
  if (ctx !== undefined) {
    b.context = ctx.startsWith("@")
      ? json(readFileSync(ctx.slice(1), "utf8"), "--context")
      : json(ctx, "--context");
  }
  const anon = str(a, "--anonymous-id");
  const acct = str(a, "--account-id");
  if (anon && acct) throw usage("--anonymous-id or --account-id, not both");
  if (anon) b.subject = { anonymousId: anon };
  if (acct) b.subject = { accountId: acct };
  const consent = list(str(a, "--consent"));
  if (consent) b.consent = { purposes: consent };
  const scope = str(a, "--scope");
  if (scope !== undefined) {
    if (!SCOPES.includes(scope)) throw usage(`--scope ${SCOPES.join("|")}`);
    b.scope = scope;
  }
  const outcomes = list(str(a, "--outcomes"));
  if (outcomes) b.outcomes = outcomes;
  if (has(a, "--explain")) b.explain = true;
  return b;
}

/** `backtest show --outcomes`: only the per-outcome metrics, for `all` or the named outcomes. */
export function outcomesOf(b: unknown, which: string): unknown {
  const run = b as {
    id?: string;
    status?: string;
    result?: { outcomes?: Record<string, unknown> };
  };
  const all = run.result?.outcomes ?? {};
  const names = which === "all" ? Object.keys(all) : (list(which) ?? []);
  const missing = names.filter((n) => !(n in all));
  return {
    id: run.id,
    status: run.status,
    outcomes: Object.fromEntries(names.filter((n) => n in all).map((n) => [n, all[n]])),
    ...(missing.length ? { notReported: missing } : {}),
  };
}

/** POST body of `backtest run`: --data first, flags win; weights as `config set`. */
export function backtestBody(a: Args): Record<string, unknown> {
  const b: Record<string, unknown> = { ...readBody(a) };
  const h = int(a, "--horizon", 7, 180);
  if (h !== undefined) b.horizonDays = h;
  weightsInto(b, a);
  return b;
}

/** POST body of `tune`: --data first (candidates, sampleMax), --metric and --horizon win. */
export function tuneBody(a: Args): Record<string, unknown> {
  const b: Record<string, unknown> = { ...readBody(a) };
  const h = int(a, "--horizon", 7, 180);
  if (h !== undefined) b.horizonDays = h;
  const m = value(a, "--metric");
  if (m !== undefined) {
    if (!TUNE_METRICS.includes(m)) throw usage(`--metric=${TUNE_METRICS.join("|")}`);
    b.metric = m;
  }
  return b;
}

/** List query of `backtest ls` and `backtest series`: --auto / --no-auto, --limit. */
function listQuery(a: Args, max: number): Record<string, string> {
  const q: Record<string, string> = {};
  if (has(a, "--auto")) q.auto = "true";
  if (has(a, "--no-auto")) q.auto = "false";
  const n = int(a, "--limit", 1, max);
  if (n !== undefined) q.limit = String(n);
  return q;
}

/** POST body of `item-audience`: --item or --attributes (one of them), --catalog, --min-cosine, --save. */
export function itemAudienceBody(a: Args): Record<string, unknown> {
  const b: Record<string, unknown> = { ...readBody(a) };
  const item = str(a, "--item");
  const attrs = str(a, "--attributes");
  const catalog = str(a, "--catalog");
  const cos = str(a, "--min-cosine");
  const save = str(a, "--save");
  if (item) b.itemId = item;
  if (attrs) {
    try {
      b.attributes = JSON.parse(attrs);
    } catch {
      throw usage("--attributes must be a JSON object");
    }
  }
  if (catalog) b.catalog = catalog;
  if (cos !== undefined) {
    const n = Number(cos);
    if (!Number.isFinite(n) || n < 0 || n > 1) throw usage("--min-cosine must be between 0 and 1");
    b.minCosine = n;
  }
  if (save) b.save = { name: save };
  if ((b.itemId === undefined) === (b.attributes === undefined))
    throw usage("bivrotha lookalike item-audience --item <itemId> | --attributes '{...}'");
  return b;
}

export async function lookalike(e: Env): Promise<unknown> {
  const a = e.args;
  const c = () => client(e.ctx(), e.fetch);
  // Bare `lookalike --context ...` is a query.
  const sub =
    a.pos[1] ??
    (a.flags.size
      ? "query"
      : need(
          a,
          1,
          "bivrotha lookalike query|score|item-audience|budget|config|index|seeds|backtest|tune",
        ));
  const verb = a.pos[2];
  if (sub === "config") {
    if (verb === "get") return c().mgmt("GET", "lookalike/config");
    if (verb === "set") return c().mgmt("PUT", "lookalike/config", { body: configBody(a) });
    throw usage("bivrotha lookalike config get|set");
  }
  if (sub === "index")
    return c().mgmt("GET", "lookalike/index", {
      query: has(a, "--no-history") ? { history: "0" } : {},
    });
  if (sub === "seeds" || sub === "seed") {
    if (verb === "ls" || verb === "list") return c().mgmt("GET", "lookalike/seeds");
    if (verb === "add" || verb === "create") {
      const name = need(a, 3, "bivrotha lookalike seeds add <name> --source s --ref r");
      const source = str(a, "--source");
      const ref = str(a, "--ref");
      if (!source || !SOURCES.includes(source) || !ref)
        throw usage(
          `bivrotha lookalike seeds add <name> --source ${SOURCES.join("|")} --ref <ref>`,
        );
      // MK-4: a seed of groups names the kind; a seed of people has none
      const groupKind = str(a, "--group-kind");
      return c().mgmt("POST", "lookalike/seeds", {
        body: { name, source, ref, ...(groupKind ? { unit: "group", groupKind } : {}) },
      });
    }
    if (verb === "rm" || verb === "delete") {
      const id = need(a, 3, "bivrotha lookalike seeds rm <seedId>");
      return c().mgmt("DELETE", `lookalike/seeds/${encodeURIComponent(id)}`);
    }
    throw usage("bivrotha lookalike seeds ls|add|rm");
  }
  if (sub === "score") {
    const { scope: _s, outcomes: _o, consent: _c, ...b } = queryBody(a);
    const seed = str(a, "--seed") ?? b.seed;
    if (!seed)
      throw usage("bivrotha lookalike score --seed <seedId> [--anonymous-id a | --account-id u]");
    return c().edge("POST", "v1/lookalike/score", { body: { ...b, seed } });
  }
  if (sub === "item-audience" || sub === "item") {
    const body = itemAudienceBody(a);
    return c().mgmt("POST", "lookalike/item-audience", { body });
  }
  if (sub === "budget") {
    const property = str(a, "--property");
    return c().mgmt("GET", "lookalike/budget", { query: property ? { propertyId: property } : {} });
  }
  if (sub === "query") return c().mgmt("POST", "lookalike/query", { body: queryBody(a) });
  if (sub === "tune") return c().mgmt("POST", "lookalike/tune", { body: tuneBody(a) });
  if (sub === "backtest" || sub === "backtests") {
    if (verb === "run") return c().mgmt("POST", "lookalike/backtests", { body: backtestBody(a) });
    if (verb === "ls" || verb === "list")
      return c().mgmt("GET", "lookalike/backtests", { query: listQuery(a, 200) });
    if (verb === "series") {
      const metric = value(a, "--metric");
      return c().mgmt("GET", "lookalike/backtests/series", {
        query: { ...(metric ? { metric } : {}), ...listQuery(a, 500) },
      });
    }
    if (verb === "show" || verb === "get") {
      const id = need(a, 3, "bivrotha lookalike backtest show <backtestId> [--outcomes=all]");
      const b = await c().mgmt("GET", `lookalike/backtests/${encodeURIComponent(id)}`);
      const only = a.flags.get("--outcomes");
      return only === undefined ? b : outcomesOf(b, only === true ? "all" : only);
    }
    throw usage("bivrotha lookalike backtest run|ls|show|series");
  }
  throw usage("bivrotha lookalike query|score|budget|config|index|seeds|backtest|tune");
}

export const command: Command = { names: ["lookalike", "lookalikes"], run: lookalike };
