import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 260;

export const resource: Resource = {
  name: "event-policy",
  path: "events/policy",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "propertyId",
  update: "PUT-collection",
  property: true,
  singleton: true,
  deleteAs: (id) => ({ query: { propertyId: id }, body: {} }),
  note:
    "list/get show the property's event policy; create/update --data '{...}' replace it " +
    "(schemaMode, piiMode, unknownEvents, unregisteredFields, rules: event -> sampleRate, " +
    "dailyBudget, schemaMode, piiMode); " +
    "delete <propertyId> restores the defaults (warn, flag, no rules)",
};
