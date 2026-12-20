import { CliError, EXIT, need, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { readBody } from "../resources.ts";

const USE = `bivrotha billing limits get
  The monthly spend cap on overage (USD), what it does at the cap, the lookup budgets per property or
  key with this month's use, and this month's overage so far (GET /api/v1/billing/limits).

bivrotha billing limits set --data '{"monthlySpendCapUsd":50,"onCap":"block_reads","lookupBudgets":[{"scope":"key","id":"<key id>","monthlyLookupBudget":100000}]}'
bivrotha billing limits set --file limits.json [--dry-run]
  Sets the cap (PUT /api/v1/billing/limits; needs org.manage; audited as billing.limits_change).
  monthlySpendCapUsd  the most overage a month may bill, in USD; null for no cap; 0 never bills past the plan
  onCap               at 100% of the cap: alert (notices only), block_reads (lookups answer 429
                      quota_exceeded, scope spend_cap) or non_personal (lookups answer without a profile,
                      personalized false, and are not counted)
  lookupBudgets       replaces every budget when given ([] clears them, leave it out to keep them): scope
                      property or key, the property or key id, and monthlyLookupBudget; a key or property
                      over its budget answers 429 with scope key_budget or property_budget, the others
                      still answer
  Events are never blocked by the cap. The edge enforces a change within about 90 seconds.`;

/** `billing limits get|set`: any other `billing` word is the billing resource or another billing command. */
export const command: Command = {
  names: ["billing"],
  when: (a) => a.pos[1] === "limits",
  run: (e) => {
    const a = e.args;
    const sub = need(a, 2, USE);
    const api = client(e.ctx(), e.fetch);
    if (sub === "get") return api.mgmt("GET", "billing/limits");
    if (sub !== "set") throw usage(USE);
    const body = readBody(a);
    if (!("onCap" in body) || !("monthlySpendCapUsd" in body))
      throw new CliError(
        `the body needs monthlySpendCapUsd (a number, or null for no cap) and onCap\n${USE}`,
        EXIT.USAGE,
      );
    // --dry-run is the global flag: the client adds ?dryRun=1 to the write.
    return api.mgmt("PUT", "billing/limits", { body });
  },
  summary:
    "billing limits get | set --data '<json>'  the spend cap, what it does at the cap, and lookup budgets per property or key",
  help: { billing: USE },
  complete: { billing: ["limits"] },
};
