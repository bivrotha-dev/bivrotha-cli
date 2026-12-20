import { has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { listAll } from "../resources.ts";
import type { Env } from "./env.ts";

export const HISTORY_HELP = `bivrotha predictions history <name> --subject <id> [--limit 1..400] [--cursor c] [--all]
  one subject's score history for a model, newest first: score, band, percentile, model version and
  when it was scored; --all follows the pages`;

/** `bivrotha predictions history <name> --subject <id>` (AJ-65). */
export async function history(e: Env): Promise<unknown> {
  const a = e.args;
  const name = need(a, 2, "bivrotha predictions history <name> --subject <id>");
  const subject = str(a, "--subject");
  if (!subject) throw usage(HISTORY_HELP);
  const limit = str(a, "--limit");
  if (limit !== undefined && !(/^\d+$/.test(limit) && +limit >= 1 && +limit <= 400))
    throw usage("--limit 1..400");
  const c = client(e.ctx(), e.fetch);
  const path = `predictions/${encodeURIComponent(name)}/scores/history`;
  const q = {
    subject,
    limit: limit ?? (has(a, "--all") ? "400" : undefined),
    cursor: str(a, "--cursor"),
  };
  return has(a, "--all")
    ? listAll(c, path, q, a, e.io.out)
    : c.mgmt("GET", path, { query: q, list: true });
}

export const command: Command = {
  names: ["predictions", "prediction"],
  when: (a) => a.pos[1] === "history",
  run: history,
  help: { "predictions-history": HISTORY_HELP },
  complete: { predictions: ["history"] },
};
