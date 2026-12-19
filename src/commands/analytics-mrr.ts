import { str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const MRR_HELP = `bivrotha analytics mrr [--by product|plan_id|kind] [--at=<RFC 3339 or YYYY-MM-DD>] [--unit=person|group] [--property <id>]
  Monthly recurring revenue of the live subscriptions, one row per product (or plan, or kind) and
  currency; nothing is converted. --at (written --at=<time>) shows the subscriptions live at that time (default now);
  --unit=person or --unit=group only counts subscriptions held by people or by groups (default both).`;

const BY = ["product", "plan_id", "kind"];
const UNITS = ["person", "group"];

/** `bivrotha analytics mrr`: GET /analytics/mrr. */
export async function mrr(e: Env): Promise<unknown> {
  const a = e.args;
  const by = str(a, "--by");
  const unit = str(a, "--unit");
  if (by !== undefined && !BY.includes(by)) throw usage("--by is product, plan_id or kind");
  if (unit !== undefined && !UNITS.includes(unit)) throw usage("--unit is person or group");
  const ctx = e.ctx();
  return client(ctx, e.fetch).mgmt("GET", "analytics/mrr", {
    query: { by, at: str(a, "--at"), unit, propertyId: ctx.property },
  });
}

export const command: Command = {
  names: ["analytics"],
  // other `analytics` words go to the management resource of that name
  when: (a) => a.pos[1] === "mrr",
  run: mrr,
  summary: "analytics mrr: monthly recurring revenue per product, plan or kind",
  help: { analytics: MRR_HELP },
  complete: { analytics: ["mrr"] },
};
