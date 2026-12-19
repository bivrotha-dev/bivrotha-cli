import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 250;

export const resource: Resource = {
  name: "sdk-config",
  aliases: ["sdkconfig"],
  path: "sdk-config",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "propertyId",
  update: "PUT-collection",
  property: true,
  singleton: true,
  deleteAs: (id) => ({ query: { propertyId: id }, body: {} }),
  note:
    "list/get show the property's SDK remote config; create/update --data '{...}' replace it; " +
    "delete <propertyId> restores the defaults",
};
