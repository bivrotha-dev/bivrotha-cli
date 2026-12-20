import { need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";

const USE = `bivrotha billing entitlements
  Every plan feature: whether the org's plan has it, the routes it gates, whether it was used in
  the last 30 days and how many stored resources depend on it (GET /api/v1/billing/entitlements).

bivrotha billing change --plan <free|growth|network|business|enterprise> [--dry-run]
  Change the plan (POST /api/v1/billing; needs org.manage). With --dry-run nothing changes: it
  answers the features the move would take away and what is stored under them, the meters that
  would block, the caps it would be over, and the price.`;

/** `billing entitlements` and `billing change`; every other `billing ...` word is the billing resource. */
export const command: Command = {
  names: ["billing"],
  when: (a) => a.pos[1] === "entitlements" || a.pos[1] === "change",
  run: (e) => {
    const a = e.args;
    const sub = need(a, 1, USE);
    const api = client(e.ctx(), e.fetch);
    if (sub === "entitlements") return api.mgmt("GET", "billing/entitlements");
    const plan = str(a, "--plan");
    if (!plan) throw usage(USE);
    // --dry-run is the global flag: the client adds ?dryRun=1 to the write.
    return api.mgmt("POST", "billing", { body: { plan } });
  },
  summary:
    "billing entitlements | change --plan <id> [--dry-run]  what the plan includes, and a plan change preview",
  help: { billing: USE },
  complete: { billing: ["entitlements", "change"] },
};
