import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 280;

export const resource: Resource = {
  name: "handoff",
  path: "handoff",
  verbs: ["list", "get", "create", "update", "delete"],
  create: "PUT",
  deleteAs: (id, org) => ({ body: { orgId: org, propertyId: id, enabled: false } }),
  key: "propertyId",
  update: "PUT-collection",
  orgBody: true,
  note:
    "update <propertyId> --data '{\"enabled\":true}' turns the Network-ID handoff on or off; " +
    "add \"scope\":\"network\" to let tokens reach another org's member (default \"org\": your own " +
    "properties only); delete <propertyId> turns it off",
};
