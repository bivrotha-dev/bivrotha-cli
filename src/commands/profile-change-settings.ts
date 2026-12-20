import { has, str, usage } from "../args.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const CHANGE_SETTINGS_HELP = `bivrotha profiles changes settings get
bivrotha profiles changes settings set [--mode delta|band|percentile] [--score-delta 0.1]
  [--percentile-delta 10] [--interest-threshold 0.5]
  what makes the change feed record a change: score_moved fires for a first score, then when the
  score moved by --score-delta (delta), its percentile band changed (band) or its percentile moved
  by --percentile-delta points (percentile); a flag you leave out keeps its value`;

const num = (a: Env["args"], flag: string, lo: number, hi: number): number | undefined => {
  const v = str(a, flag);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= lo || n > hi)
    throw usage(`${flag} must be above ${lo} and at most ${hi}`);
  return n;
};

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
  };
  return Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined));
}

/** `bivrotha profiles changes settings get|set` (PF-94); the `profile` command hands it over. */
export async function changeSettings(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  if (a.pos[3] === "get" || (a.pos[3] === undefined && !has(a, "--mode")))
    return c.mgmt("GET", "profiles/changes/settings");
  if (a.pos[3] === "set") {
    const body = settingsBody(a);
    if (!Object.keys(body).length) throw usage(CHANGE_SETTINGS_HELP);
    return c.mgmt("PUT", "profiles/changes/settings", { body });
  }
  throw usage(CHANGE_SETTINGS_HELP);
}
