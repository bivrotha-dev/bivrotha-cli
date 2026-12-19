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

export const LOOKALIKE_HELP = `bivrotha lookalike config get
bivrotha lookalike config set [--k 50..1000] [--horizon 7..180] [--outcomes conversion,aov,...]
  [--network-opt-in | --no-network-opt-in] [--dp-epsilon e | --dp-off] [--data '{"blockWeights":{..}}']
bivrotha lookalike seeds ls
bivrotha lookalike seeds add <name> --source segment|audience|list|predicate --ref <id or predicate>
bivrotha lookalike seeds rm <seedId>
bivrotha lookalike query [--context '{"utm":{"source":"tiktok"},"localHour":21}' | --context @ctx.json]
  [--anonymous-id a | --account-id u] [--consent personalization_site,...] [--scope site|network|auto]
  [--outcomes conversion,categories,...] [--explain] [--data '{...full request...}']
bivrotha lookalike score --seed <seedId> [--anonymous-id a | --account-id u] [--context '{...}']
  [--data '{...full request...}']   one visitor's similarity to a seed (edge POST /v1/lookalike/score)
bivrotha lookalike [query flags]   same as \`lookalike query\`
bivrotha lookalike backtest run [--data '{...params...}']
bivrotha lookalike backtest show <backtestId>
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
  if (has(a, "--network-opt-in")) b.networkOptIn = true;
  if (has(a, "--no-network-opt-in")) b.networkOptIn = false;
  const eps = str(a, "--dp-epsilon");
  if (eps !== undefined) {
    const e = Number(eps);
    if (!(e > 0)) throw new CliError("--dp-epsilon must be > 0", EXIT.USAGE);
    b.dpEpsilon = e;
  }
  if (has(a, "--dp-off")) b.dpEpsilon = null;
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

export async function lookalike(e: Env): Promise<unknown> {
  const a = e.args;
  const c = () => client(e.ctx(), e.fetch);
  // Bare `lookalike --context ...` is a query.
  const sub =
    a.pos[1] ??
    (a.flags.size ? "query" : need(a, 1, "bivrotha lookalike query|score|config|seeds|backtest"));
  const verb = a.pos[2];
  if (sub === "config") {
    if (verb === "get") return c().mgmt("GET", "lookalike/config");
    if (verb === "set") return c().mgmt("PUT", "lookalike/config", { body: configBody(a) });
    throw usage("bivrotha lookalike config get|set");
  }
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
      return c().mgmt("POST", "lookalike/seeds", { body: { name, source, ref } });
    }
    if (verb === "rm" || verb === "delete") {
      const id = need(a, 3, "bivrotha lookalike seeds rm <seedId>");
      return c().mgmt("DELETE", `lookalike/seeds/${encodeURIComponent(id)}`);
    }
    throw usage("bivrotha lookalike seeds ls|add|rm");
  }
  if (sub === "score") {
    const { scope: _s, outcomes: _o, explain: _x, consent: _c, ...b } = queryBody(a);
    const seed = str(a, "--seed") ?? b.seed;
    if (!seed)
      throw usage("bivrotha lookalike score --seed <seedId> [--anonymous-id a | --account-id u]");
    return c().edge("POST", "v1/lookalike/score", { body: { ...b, seed } });
  }
  if (sub === "query") return c().mgmt("POST", "lookalike/query", { body: queryBody(a) });
  if (sub === "backtest" || sub === "backtests") {
    if (verb === "run") return c().mgmt("POST", "lookalike/backtests", { body: readBody(a) });
    if (verb === "show" || verb === "get") {
      const id = need(a, 3, "bivrotha lookalike backtest show <backtestId>");
      return c().mgmt("GET", `lookalike/backtests/${encodeURIComponent(id)}`);
    }
    throw usage("bivrotha lookalike backtest run|show");
  }
  throw usage("bivrotha lookalike query|score|config|seeds|backtest");
}

export const command: Command = { names: ["lookalike", "lookalikes"], run: lookalike };
