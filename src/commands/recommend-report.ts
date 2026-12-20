import { str, usage } from "../args.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const REPORT_DIMENSIONS = [
  "day",
  "catalog",
  "owner",
  "category",
  "fallback",
  "personalized",
  "device",
  "position",
  "surface",
];

const USE = `bivrotha recommend report [--slot s] [--from iso] [--to iso] [--surface name] [--group-by day,fallback] [--csv]
  Shown, viewed, clicked, converted, revenue, click-through, conversion rate and revenue per shown
  item per slot, strategy and variant, with the lift of each experiment arm (ctr, conversionRate,
  revenuePerShown) and how each slot's answers were served ("answers"). Purchases are attributed
  from an earlier click (convertedClickThrough) or view (convertedViewThrough) without a
  recommendation_converted event; "goals" holds the rate of each goal event of the slot and the lift
  is computed on its primaryGoal.
  --surface   only the feedback of this surface (embed, web, app, ...); --group-by surface cuts by it
  --group-by  up to 3 of ${REPORT_DIMENSIONS.join(", ")} (owner and category: at most 31 days)
  --csv       the lines as CSV on stdout (one header row)`;

/**
 * `recommend report` on the management API (GET /recommend/report, RC-84). Not a command of its
 * own: `recommend` (lookup.ts) passes `report` here.
 */
export function recommendReport(e: Env): Promise<unknown> {
  const a = e.args;
  const val = (flag: string) => {
    if (a.flags.get(flag) === true) throw usage(`${flag} needs a value`);
    return str(a, flag);
  };
  const groupBy = val("--group-by");
  if (groupBy !== undefined) {
    const parts = groupBy.split(",").map((s) => s.trim());
    const bad = parts.find((p) => !REPORT_DIMENSIONS.includes(p));
    if (bad) throw usage(`--group-by: unknown dimension ${bad}\n${USE}`);
    if (parts.length > 3) throw usage("--group-by takes at most 3 dimensions");
  }
  const query: Record<string, string> = {};
  for (const [flag, key] of [
    ["--slot", "slot"],
    ["--from", "from"],
    ["--to", "to"],
    ["--surface", "surface"],
  ] as const) {
    const v = val(flag);
    if (v !== undefined) query[key] = v;
  }
  if (groupBy) query.groupBy = groupBy;
  if (a.flags.has("--csv")) query.format = "csv";
  return client(e.ctx(), e.fetch).mgmt("GET", "recommend/report", { query });
}
