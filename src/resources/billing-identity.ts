import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 400;

export const resource: Resource = {
  name: "billing-identity",
  path: "billing/identity",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  update: "PUT-collection",
  singleton: true,
  note:
    "list shows the org this one pays through and its billing group; " +
    'update --data \'{"billingOrgId":"…","platform":null,"externalRef":null}\' links it; ' +
    "delete unlinks it (the org pays for itself); a platform with an inbound connector gets its " +
    'source created and its signing secret returned once in "connected" (autoConnect:false skips)',
};
