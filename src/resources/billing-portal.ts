import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 412;

export const resource: Resource = {
  name: "billing-portal",
  path: "billing/portal",
  verbs: ["list", "get"],
  key: "path",
  singleton: true,
  why: {
    create: "the portal is the payment provider's page; there is nothing to write",
    update: "the portal is the payment provider's page; there is nothing to write",
    delete: "the portal is the payment provider's page; there is nothing to delete",
  },
  note:
    "prints a one-visit link to the payment provider's portal, where an owner manages payment " +
    "methods and tax ids and downloads the provider's invoices (409 no_billing_account before the " +
    "first paid plan)",
};
