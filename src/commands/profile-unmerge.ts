import { CliError, EXIT, has, need, usage } from "../args.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const USE = `bivrotha profile unmerge <subject> <mergeId> [--dry-run] [--yes]
  Reverse one merge (the id is in the identity debugger): the ids the merge brought together go
  back to their own profile, with their events, interests, stated preferences and computed traits.
  Prediction scores of both profiles are cleared and recomputed on the next run.
  --dry-run prints the counts the split would move and changes nothing.
  Without --yes it shows those counts first and asks to confirm.`;

interface Split {
  eventsMoved?: number;
  traitsMoved?: number;
  signalsMoved?: number;
  scoresCleared?: number;
  preferences?: { kept?: number; restored?: number };
}

const line = (r: Split) =>
  `${r.eventsMoved ?? 0} events, ${r.traitsMoved ?? 0} computed traits, ${r.signalsMoved ?? 0} interest signals, ` +
  `${r.preferences?.restored ?? 0} preferences move; ${r.scoresCleared ?? 0} prediction scores are cleared`;

/**
 * `profile unmerge <subject> <mergeId>` on the management API (POST /identity/unmerge). Not a
 * command of its own: `profile` (lookup.ts) passes the sub-command here. The global --dry-run is
 * the engine's own `dryRun` here, so the call is not sent as a rolled-back management write.
 */
export async function profileUnmerge(e: Env): Promise<unknown> {
  const a = e.args;
  const subject = need(a, 2, USE);
  const mergeId = Number(need(a, 3, USE));
  if (!Number.isInteger(mergeId) || mergeId < 0) throw usage(USE);
  const c = client({ ...e.ctx(), dryRun: false }, e.fetch);
  const post = (dryRun: boolean) =>
    c.mgmt("POST", "identity/unmerge", { body: { subject, mergeId, dryRun } });
  if (has(a, "--dry-run")) return post(true);
  if (!has(a, "--yes", "-y")) {
    if (!e.io.confirm) throw new CliError("not a terminal: pass --yes", EXIT.ERROR);
    const preview = (await post(true)) as Split;
    if (!(await e.io.confirm(`Unmerge ${mergeId}: ${line(preview)}. Continue?`))) return EXIT.ERROR;
  }
  return post(false);
}
