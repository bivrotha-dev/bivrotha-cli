import { writeFileSync } from "node:fs";
import { CliError, EXIT, str } from "../args.ts";
import { readBody } from "../resources.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 370;

const VOLUMES = [
  ["--events", "events"],
  ["--profiles", "profiles"],
  ["--lookups", "lookups"],
  ["--cleanroom-runs", "cleanroomRuns"],
] as const;

export const resource: Resource = {
  name: "billing",
  path: "billing",
  verbs: ["list", "get"],
  key: "path",
  singleton: true,
  custom: {
    // POST /billing: the plan, interval, add-on packs or a trial (OP-51); --dry-run previews it
    update: (c, a) => c.mgmt("POST", "billing", { body: readBody(a) }),
    // POST /billing/estimate: public; prices a month of the given volumes on every plan (OP-49)
    estimate: (c, a) => {
      const body: Record<string, number> = {};
      for (const [flag, field] of VOLUMES) {
        const v = str(a, flag);
        if (v === undefined) continue;
        if (!/^\d{1,13}$/.test(v.replaceAll(/[,_]/g, "")))
          throw new CliError(`${flag} must be a whole number`, EXIT.USAGE);
        body[field] = Number(v.replaceAll(/[,_]/g, ""));
      }
      return c.mgmt("POST", "billing/estimate", { body });
    },
    // OP-104: `usage-export --period 2026-11 --group-by label:brand [--out usage.csv]`; a .csv name
    // (or --format csv) fetches the CSV, anything else the JSON rows
    "usage-export": async (c, a) => {
      const out = str(a, "--out");
      const format = str(a, "--format") ?? (out?.endsWith(".csv") ? "csv" : "json");
      const res = await c.mgmt("GET", "billing/usage-export", {
        query: { period: str(a, "--period"), groupBy: str(a, "--group-by"), format },
      });
      if (!out) return res;
      writeFileSync(out, typeof res === "string" ? res : `${JSON.stringify(res, null, 2)}\n`);
      return { written: out };
    },
  },
  why: {
    create: "billing data is computed from metered usage, not written by hand",
    delete: "billing records are kept for accounting",
  },
  note:
    "plan, usage against quota and the month-end forecast (`forecast.method`, `low` and `high` give the range); " +
    "`charged` says whether the org's invoices are bills (a payment account exists) or statements, `planChanges` lists this month's plan changes, `paymentStatus` and `graceUntil` a failed payment, " +
    "`addons`, `interval` and `trial` how the plan is billed. " +
    'update --data \'{"plan":"growth","interval":"year","addons":{"events_5m":1}}\' changes the plan ' +
    '(`{"plan":"growth","trial":true}` starts the 30-day trial; add --dry-run to preview); ' +
    "estimate --events 8000000 --profiles 200000 --lookups 500000 prices a month on every plan (no credential needed); " +
    "usage-export --period YYYY-MM --group-by property|propertyGroup|org|label:<key> [--out file.csv] splits an invoice for rebilling",
};
