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
  why: READ_ONLY_BILLING,
  note:
    "plan, usage against quota and the month-end forecast; `charged` says whether the org's invoices are bills (a payment account exists) or statements, and `planChanges` lists this month's plan changes",
};
