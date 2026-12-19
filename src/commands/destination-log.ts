import { need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const DEST_LOG_HELP = `bivrotha destinations stats <id> [--days 7]
bivrotha destinations delivery <id> <deliveryId>
  stats: per UTC day (1..90 days, default 7) the events sent, failed, retried, skipped by consent,
    filtered and disabled, the reason codes behind them, p50 and p95 duration of the sent ones, and
    the destination's queue lag.
  delivery: one delivery-log row with every attempt for its event. With the data.export permission
    it also prints the captured request and reply (redacted, kept 7 days, only when the destination
    keeps bodies: captureBodies failed or all); each such read is written to the audit log.`;

/** `destinations stats|delivery <id>`: the delivery-log views of the destinations API (IN-27, IN-15). */
export function destinationLog(e: Env): Promise<unknown> {
  const a = e.args;
  const sub = a.pos[1];
  const id = encodeURIComponent(need(a, 2, DEST_LOG_HELP));
  const c = client(e.ctx(), e.fetch);
  if (sub === "stats") {
    const days = str(a, "--days");
    if (days !== undefined && !/^(?:[1-9]|[1-8]\d|90)$/.test(days)) throw usage("--days 1..90");
    return c.mgmt("GET", `destinations/${id}/stats`, { query: { days } });
  }
  const deliveryId = need(a, 3, "bivrotha destinations delivery <id> <deliveryId>");
  return c.mgmt("GET", `destinations/${id}/deliveries/${encodeURIComponent(deliveryId)}`);
}

export const command: Command = {
  names: ["destinations", "destination", "dest"],
  when: (a) => a.pos[1] === "stats" || a.pos[1] === "delivery",
  run: destinationLog,
  summary: "stats|delivery: a destination's delivery counts and one delivery with its bodies",
  help: { destinations: DEST_LOG_HELP },
  complete: { destinations: ["stats", "delivery"] },
};
