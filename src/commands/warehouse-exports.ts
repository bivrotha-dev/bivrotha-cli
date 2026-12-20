import { need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const HELP = `bivrotha warehouse-exports backfill <id> --from <time> --to <time>
bivrotha warehouse-exports backfills <id>
bivrotha warehouse-exports reset <id> [--to <time>]
  backfill   exports the rows with a timestamp from --from to --to (RFC 3339, at most 400 days) again, next to
             the live export: files go to <prefix>/backfill=<backfillId>/ with a cursor of their own. One
             backfill per export and three per organization at a time; a run writes at most 20 files of
             10000 rows and continues on the next. A table sink adds the rows: delete the range first.
  backfills  lists the export's backfills with their status and progress.
  reset      moves the live cursor back (to --to, default the beginning) and runs the export on the next
             poll. A bucket gets the same file names again. A BigQuery table loads with new job ids after
             a reset: truncate it first. 409 export_running while a run is in progress.`;

/** `warehouse-exports backfill|backfills|reset <id>`; the other verbs go to the resource. */
export async function exportsCommand(e: Env): Promise<unknown> {
  const a = e.args;
  const verb = a.pos[1];
  const id = encodeURIComponent(need(a, 2, HELP));
  const c = client(e.ctx(), e.fetch);
  if (verb === "backfills") return c.mgmt("GET", `warehouse/exports/${id}/backfills`);
  if (verb === "reset") {
    const to = str(a, "--to");
    return c.mgmt("POST", `warehouse/exports/${id}/reset`, { body: to ? { to } : {} });
  }
  const from = str(a, "--from");
  const to = str(a, "--to");
  if (!from || !to) throw usage(HELP);
  return c.mgmt("POST", `warehouse/exports/${id}/backfill`, { body: { from, to } });
}

export const command: Command = {
  names: ["warehouse-exports", "warehouse-export", "exports"],
  when: (a) => ["backfill", "backfills", "reset"].includes(a.pos[1] ?? ""),
  run: exportsCommand,
  summary:
    "warehouse-exports backfill|backfills|reset <id>: export a range again, or move the cursor back",
  help: { "warehouse-exports": HELP },
  complete: { "warehouse-exports": ["backfill", "backfills", "reset"] },
};
