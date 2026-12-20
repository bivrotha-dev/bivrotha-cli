import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 411;

export const resource: Resource = {
  name: "billing-profile",
  path: "billing/profile",
  verbs: ["list", "get", "update"],
  key: "path",
  update: "PUT-collection",
  singleton: true,
  why: {
    create: "an org has one set of billing details: use update",
    delete: "billing details are replaced, not deleted: update with the fields you want kept",
  },
  note:
    "the details invoices are made out to; update --data " +
    '\'{"name":"Acme GmbH","email":"billing@acme.test","address":{"line1":"1 Main St","city":"Berlin",' +
    '"postalCode":"10115","country":"DE"},"taxId":"DE123456789","poNumber":"PO-1"}\' replaces them ' +
    "(a field left out is cleared) and copies them to the payment provider, which computes tax; " +
    "invoices issued afterwards carry them",
};
