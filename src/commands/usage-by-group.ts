import { str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";

const USAGE = `bivrotha usage --by group [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--limit <n>]
  What each group of the data (a store, a team) caused: events, lookups and audience evaluations
  (segmentEvals, shown and never billed) per group, the busiest first, with each group's share of
  the organisation's events (GET /api/v1/usage?groupBy=group). --from and --to are UTC days (default:
  this month so far); --limit is 1 to 1000 groups (default 100). Rows are kept 400 days.`;

/** `usage --by group`: any other `usage` call is the management resource. */
export const command: Command = {
  names: ["usage"],
  when: (a) => str(a, "--by") === "group",
  summary: "`usage --by group [--from D] [--to D] [--limit N]`",
  help: { usage: USAGE },
  async run(e) {
    const a = e.args;
    const limit = str(a, "--limit");
    if (limit !== undefined && !/^\d+$/.test(limit)) throw usage(USAGE);
    return client(e.ctx(), e.fetch).mgmt("GET", "usage", {
      query: { groupBy: "group", from: str(a, "--from"), to: str(a, "--to"), limit },
    });
  },
};
