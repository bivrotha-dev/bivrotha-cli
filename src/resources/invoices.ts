import { READ_ONLY_BILLING } from "./_shared.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 410;

export const resource: Resource = {
  name: "invoices",
  aliases: ["invoice"],
  path: "billing/invoices",
  verbs: ["list", "get"],
  key: "id",
  why: READ_ONLY_BILLING,
  note:
    "issued by the hourly month close, never by this read; each carries number, currency, tax, " +
    "billTo, poNumber, the plans the month was priced on (segments), documentUrl (print-ready HTML), " +
    "pdfUrl and chargeStatus (computed: a statement, charged: a bill)",
};
