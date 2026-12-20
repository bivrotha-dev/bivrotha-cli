import { writeFileSync } from "node:fs";
import { str } from "../args.ts";
import { READ_ONLY_BILLING } from "./_shared.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 370;

export const resource: Resource = {
  name: "billing",
  path: "billing",
  verbs: ["list", "get"],
  key: "path",
  singleton: true,
  custom: {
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
  why: READ_ONLY_BILLING,
  note:
    "usage-export --period YYYY-MM --group-by property|propertyGroup|org|label:<key> [--out file.csv] splits an invoice for rebilling; plan, usage against quota and the month-end forecast; `charged` says whether the org's invoices are bills (a payment account exists) or statements, and `planChanges` lists this month's plan changes",
};
