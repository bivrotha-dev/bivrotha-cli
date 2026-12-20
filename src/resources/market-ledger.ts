import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1422;

export const resource: Resource = {
  name: "market-ledger",
  path: "market/ledger",
  verbs: ["list"],
  key: "path",
  flagQuery: { "--period": "period" },
  why: {
    get: "list shows every row; --period YYYY-MM limits it to a month",
    create: "the ledger is written by sales and by metered delivery",
    update: "the ledger is not edited",
    delete: "the ledger is not edited",
  },
  note:
    "preview: the payout ledger of your listings, one row per sale and per settled usage, with " +
    "feeCents + payoutCents = chargeCents. Closed months are posted on invoices (settledAt, invoiceRef)",
};
