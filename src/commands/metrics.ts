import { str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const USE = "bivrotha metrics [--format openmetrics|json]";

const HELP = `${USE}
  The org's metrics (GET /observability/metrics): requests and durations by route and status, events by
  fate, event-to-profile delay, destination and webhook deliveries, the destination queue, quota used and
  limit, 429 rejections and open alerts. Prints OpenMetrics text (what an OpenMetrics scraper reads, ending in
  # EOF) or, with --format json, the same numbers as JSON. Reused for 15 s; 60 calls a minute per token.`;

export async function metrics(e: Env): Promise<unknown> {
  const f = str(e.args, "--format") ?? "openmetrics";
  if (f !== "openmetrics" && f !== "json") throw usage(USE);
  const out = await client(e.ctx(), e.fetch).mgmt("GET", "observability/metrics", {
    query: f === "json" ? { format: "json" } : {},
  });
  if (f === "json") return out;
  e.io.out(typeof out === "string" ? out : JSON.stringify(out));
  return 0;
}

export const command: Command = {
  names: ["metrics"],
  summary: "`metrics [--format json]` the org's metrics as OpenMetrics text",
  run: metrics,
  help: { metrics: HELP },
};
