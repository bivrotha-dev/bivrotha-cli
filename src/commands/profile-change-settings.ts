import { has, str, usage } from "../args.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const CHANGE_SETTINGS_HELP = `bivrotha profiles changes settings get
bivrotha profiles changes settings set [--mode delta|band|percentile] [--score-delta 0.1]
  [--percentile-delta 10] [--interest-threshold 0.5]
  [--model churn [--model-delta 0.05] [--model-bands 0.3,0.7] | --model churn --model-clear]
  [--interest-rules private/size/=never,private/brand/=0.3 | --interest-rules none]
  [--score-deltas churn=0.05,ltv=0.1] [--kinds-disabled interest_dropped,... | --kinds-disabled none]
  what makes the change feed record a change: score_moved fires for a first score, then when the
  score moved by --score-delta (delta), its percentile band changed (band) or its percentile moved
  by --percentile-delta points (percentile); a flag you leave out keeps its value.
  --model sets one model's own rule in place of the org's: its score delta and/or 1 to 4 ascending band
  cuts (a change is then also recorded when the score crosses a cut, naming fromBand and toBand);
  the other models' rules are kept; --model-clear removes the model's rule.
  --interest-rules sets the threshold of the nodes under each prefix (the longest prefix wins; "never"
  records nothing for them) and replaces the stored rules; --score-deltas sets those models' score
  delta and keeps their bands; --kinds-disabled lists the change kinds the org does not record at all`;

const num = (a: Env["args"], flag: string, lo: number, hi: number): number | undefined => {
  const v = str(a, flag);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= lo || n > hi)
    throw usage(`${flag} must be above ${lo} and at most ${hi}`);
  return n;
};

const map = <T>(v: string | undefined, f: (v: string) => T): T | undefined =>
  v === undefined ? undefined : f(v);

/** `private/size/=never,private/brand/=0.3` -> [{prefix, threshold}]; `none` -> []. */
function interestRules(v: string): { prefix: string; threshold: number | null }[] {
  if (v === "none") return [];
  return v.split(",").map((part) => {
    const i = part.lastIndexOf("=");
    const prefix = part.slice(0, i).trim();
    const t = part.slice(i + 1).trim();
    const threshold = t === "never" || t === "null" ? null : Number(t);
    if (i < 1 || !prefix || (threshold !== null && !(threshold > 0 && threshold <= 1)))
      throw usage("--interest-rules <prefix>=<0..1 | never>,... (or none)");
    return { prefix, threshold };
  });
}

/** `churn=0.05,ltv=0.1` -> {churn: 0.05, ltv: 0.1}. */
function scoreDeltas(v: string): Record<string, number> {
  return Object.fromEntries(
    v.split(",").map((part) => {
      const [m, x, ...more] = part.split("=");
      const n = Number(x);
      if (!m?.trim() || x === undefined || more.length || !(n > 0 && n <= 1))
        throw usage("--score-deltas <model>=<delta above 0, at most 1>,...");
      return [m.trim(), n];
    }),
  );
}

/** PUT /profiles/changes/settings body from flags. */
export function settingsBody(a: Env["args"]): Record<string, unknown> {
  const mode = str(a, "--mode");
  if (mode !== undefined && !["delta", "band", "percentile"].includes(mode))
    throw usage("--mode delta|band|percentile");
  const b = {
    ...(mode ? { scoreMoveMode: mode } : {}),
    scoreDelta: num(a, "--score-delta", 0, 1),
    scorePercentileDelta: num(a, "--percentile-delta", 0, 100),
    interestThreshold: num(a, "--interest-threshold", 0, 1),
    interestRules: map(str(a, "--interest-rules"), interestRules),
    scoreDeltas: map(str(a, "--score-deltas"), scoreDeltas),
    kindsDisabled: map(str(a, "--kinds-disabled"), (v) =>
      v === "none" ? [] : v.split(",").map((k) => k.trim()),
    ),
  };
  return Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined));
}

/** One model's rule from `--model name --model-delta x --model-bands a,b`; rule null = remove it. */
export function modelRuleOf(
  a: Env["args"],
): { name: string; rule: { scoreDelta?: number; bands?: number[] } | null } | undefined {
  const name = str(a, "--model");
  const delta = str(a, "--model-delta");
  const bands = str(a, "--model-bands");
  if (name === undefined) {
    if (delta !== undefined || bands !== undefined || has(a, "--model-clear"))
      throw usage("--model-delta, --model-bands and --model-clear need --model <name>");
    return undefined;
  }
  if (has(a, "--model-clear")) {
    if (delta !== undefined || bands !== undefined)
      throw usage("--model-clear takes no other model flag");
    return { name, rule: null };
  }
  const rule: { scoreDelta?: number; bands?: number[] } = {};
  if (delta !== undefined) {
    const n = Number(delta);
    if (!Number.isFinite(n) || n <= 0 || n > 1)
      throw usage("--model-delta must be above 0 and at most 1");
    rule.scoreDelta = n;
  }
  if (bands !== undefined) {
    const cuts = bands.split(",").map((x) => Number(x.trim()));
    if (
      cuts.length < 1 ||
      cuts.length > 4 ||
      cuts.some(
        (x, i) => !Number.isFinite(x) || x < 0 || x > 1 || (i > 0 && x <= (cuts[i - 1] as number)),
      )
    )
      throw usage("--model-bands is 1 to 4 ascending values from 0 to 1, e.g. 0.3,0.7");
    rule.bands = cuts;
  }
  if (rule.scoreDelta === undefined && rule.bands === undefined)
    throw usage("--model needs --model-delta, --model-bands or --model-clear");
  return { name, rule };
}

/** `bivrotha profiles changes settings get|set` (PF-94); the `profile` command hands it over. */
export async function changeSettings(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  if (a.pos[3] === "get" || (a.pos[3] === undefined && !has(a, "--mode") && !has(a, "--model")))
    return c.mgmt("GET", "profiles/changes/settings");
  if (a.pos[3] === "set") {
    const body = settingsBody(a);
    const m = modelRuleOf(a);
    if (m) {
      // PUT replaces the whole `models` map: start from the stored one so other models keep theirs
      const cur = (await c.mgmt("GET", "profiles/changes/settings")) as {
        models?: Record<string, unknown>;
      };
      const models = { ...(cur?.models ?? {}) };
      if (m.rule) models[m.name] = m.rule;
      else delete models[m.name];
      body.models = models;
    }
    if (!Object.keys(body).length) throw usage(CHANGE_SETTINGS_HELP);
    return c.mgmt("PUT", "profiles/changes/settings", { body });
  }
  throw usage(CHANGE_SETTINGS_HELP);
}
