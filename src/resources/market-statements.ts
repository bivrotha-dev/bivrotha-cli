import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1423;

export const resource: Resource = {
  name: "market-statements",
  path: "market/statements",
  verbs: ["list"],
  key: "path",
  why: {
    get: "list shows every month",
    create: "statements are computed from the ledger",
    update: "statements are computed from the ledger",
    delete: "statements are computed from the ledger",
  },
  note: "preview: your payout statement, totals per month (sales, usage, charge, fee, payout)",
};
