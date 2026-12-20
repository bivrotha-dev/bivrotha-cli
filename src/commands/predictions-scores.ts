import { readFileSync } from "node:fs";
import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { listAll } from "../resources.ts";
import type { Env } from "./env.ts";

export const SCORES_HELP = `bivrotha predictions scores get <name> <subject> [--history] [--limit n]
  one subject's score: status (scored, or not_scored with a reason), band and percentile;
  --history adds the score history newest first (--limit 1..400, default 30) and the 30-day trend
bivrotha predictions scores lookup <name> --subjects-file ids.txt   (or --subjects a,b,c)
  one model's score for 1 to 1,000 subjects, answered in the order given; ids.txt has one id per line
bivrotha predictions scores <name> [--limit 1..1000] [--sort -score|score|subject] [--min-score 0.5]
  [--min-percentile 70] [--cursor c] [--all]
  every score of a model with its model version, highest first; --all follows the pages`;

/** Most subjects one bulk read takes. */
export const MAX_SUBJECTS = 1000;

/** The ids of `--subjects-file` (one per line, blank lines and # comments skipped) or `--subjects a,b`. */
export function subjectIds(e: Env): string[] {
  const f = str(e.args, "--subjects-file");
  const inline = str(e.args, "--subjects");
  if (!f && !inline) throw usage(SCORES_HELP);
  let ids: string[];
  try {
    ids = f
      ? readFileSync(f, "utf8")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith("#"))
      : (inline ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
  } catch (err) {
    throw new CliError(`cannot read ${f}: ${err instanceof Error ? err.message : err}`, EXIT.USAGE);
  }
  if (ids.length < 1 || ids.length > MAX_SUBJECTS)
    throw usage(`1 to ${MAX_SUBJECTS} subjects per call (got ${ids.length}); split the file`);
  return ids;
}

/** GET /predictions/{name}/scores query from flags; the API checks the ranges. */
export function bulkQuery(a: Env["args"]): Record<string, string | undefined> {
  const sort = str(a, "--sort");
  if (sort !== undefined && !["-score", "score", "subject"].includes(sort))
    throw usage("--sort -score|score|subject");
  return {
    limit: str(a, "--limit") ?? (has(a, "--all") ? "1000" : undefined),
    sort,
    minScore: str(a, "--min-score"),
    minPercentile: str(a, "--min-percentile"),
    cursor: str(a, "--cursor"),
  };
}

export async function scores(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  if (a.pos[2] === "get") {
    const name = need(a, 3, "bivrotha predictions scores get <name> <subject> [--history]");
    const subject = need(a, 4, "bivrotha predictions scores get <name> <subject> [--history]");
    const limit = str(a, "--limit");
    if (limit !== undefined && !(/^\d+$/.test(limit) && +limit >= 1 && +limit <= 400))
      throw usage("--limit 1..400");
    return c.mgmt("GET", "predictions/scores", {
      query: { name, subject, ...(has(a, "--history") ? { history: "1" } : {}), limit },
    });
  }
  if (a.pos[2] === "lookup") {
    const name = need(a, 3, "bivrotha predictions scores lookup <name> --subjects-file ids.txt");
    return c.mgmt("POST", "predictions/scores/lookup", { body: { name, subjects: subjectIds(e) } });
  }
  // `predictions scores <name>` (or `scores list <name>`): every score of the model
  const name = a.pos[2] === "list" ? a.pos[3] : a.pos[2];
  if (name) {
    const path = `predictions/${encodeURIComponent(name)}/scores`;
    const q = bulkQuery(a);
    return has(a, "--all")
      ? listAll(c, path, q, a, e.io.out)
      : c.mgmt("GET", path, { query: q, list: true });
  }
  throw usage(SCORES_HELP);
}

export const command: Command = {
  names: ["predictions", "prediction"],
  // everything but `predictions scores ...` is the predictions resource (list, get, create, ...)
  when: (a) => a.pos[1] === "scores",
  run: scores,
  help: { "predictions-scores": SCORES_HELP },
  complete: { predictions: ["scores"] },
};
