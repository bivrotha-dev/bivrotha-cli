import { str, usage } from "../args.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const USE = `bivrotha events retract <eventId> [--replaced-by <eventId>] [--reason text]
bivrotha events retract --ids a,b,c [--reason text]
  Takes events your property sent out of every report (DELETE /v1/events/{id} on the edge, or
  POST /v1/events/retract for up to 100 ids): the money leaves revenue, lifetime value and
  attribution, counters and audiences are rebuilt, and the id stays dead. Needs the server secret
  (BIVROTHA_API_KEY). --replaced-by names the event that takes its place; --reason (200
  characters) is kept on the deletion record. Retracting the same id again answers retracted again.`;

/** Ids of a --ids list: comma separated, trimmed, at most 100. */
export function retractIds(list: string): string[] {
  const ids = list
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!ids.length) throw usage(USE);
  if (ids.length > 100) throw usage(`--ids takes up to 100 ids, got ${ids.length}\n${USE}`);
  return ids;
}

/** `events retract`: one id with --replaced-by, or --ids for a list. */
export function retractEvents(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const reason = str(a, "--reason");
  if (reason !== undefined && reason.length > 200)
    throw usage("--reason is at most 200 characters");
  const list = str(a, "--ids");
  const id = a.pos[2];
  if (list !== undefined) {
    if (id || str(a, "--replaced-by"))
      throw usage(`--ids replaces <eventId> and --replaced-by\n${USE}`);
    return c.edge("POST", "v1/events/retract", {
      body: { ids: retractIds(list), ...(reason ? { reason } : {}) },
    });
  }
  if (!id) throw usage(USE);
  const replacedBy = str(a, "--replaced-by");
  return c.edge("DELETE", `v1/events/${encodeURIComponent(id)}`, {
    query: { ...(replacedBy ? { replacedBy } : {}), ...(reason ? { reason } : {}) },
  });
}
