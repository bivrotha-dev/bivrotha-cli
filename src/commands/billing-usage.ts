import { has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";

const USAGE = `bivrotha billing                       plan, usage against quota, profiles and the non-production allowance
bivrotha billing usage --meter <meter> [--group-by <dimensions>] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--csv]
  Where a meter's usage came from (GET /api/v1/billing/usage). --meter is accepted_events,
  monthly_active_profiles, activation_calls, dev_activation_calls, dev_accepted_events or cleanroom_runs.
  --group-by takes up to two comma-separated dimensions: property, key, route, environment, day or
  label:<key>, e.g. \`--meter activation_calls --group-by key\` answers one row per key with its lookups.
  --from and --to are UTC days (default: this month so far; at most 13 months). Events by property or
  day are the billed number; by key, route or environment they are what the edge received. Profiles
  can be grouped by property or day. --csv prints the answer as CSV; -o json prints the whole answer.
  Counting by key, route and environment starts when the edge that writes it is deployed.`;

/** `billing usage`: any other `billing` word is the management resource (plan, usage, forecast). */
export const command: Command = {
  names: ["billing"],
  when: (a) => a.pos[1] === "usage",
  summary: "`billing usage --meter <m> --group-by key|route|property|environment|day [--csv]`",
  help: { billing: USAGE },
  complete: { billing: ["usage"] },
  async run(e) {
    const a = e.args;
    const meter = str(a, "--meter");
    if (!meter) throw usage(USAGE);
    const csv = has(a, "--csv");
    const out = await client(e.ctx(), e.fetch).mgmt("GET", "billing/usage", {
      query: {
        meter,
        groupBy: str(a, "--group-by"),
        from: str(a, "--from"),
        to: str(a, "--to"),
        ...(csv ? { format: "csv" } : {}),
      },
    });
    if (!csv) return out;
    e.io.out(typeof out === "string" ? out : "");
    return 0;
  },
};
