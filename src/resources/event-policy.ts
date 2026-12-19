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
    "(schemaMode, piiMode, unknownEvents, unregisteredFields, oversize (reject or truncate), sensitiveItems (keep or quarantine: a sensitive word only in an item's title, name, category or description) and sensitiveAllow (words accepted there), sessionTimeoutSeconds, clockSkew: {correct, maxSeconds}, " +
    "lateEvents: {lateAfterSeconds, action, journeysMaxAgeSeconds, destinationsMaxAgeSeconds}, rules: event -> sampleRate, " +
    "dailyBudget, schemaMode, piiMode; a new property's piiMode is redact, one made before keeps flag); " +
    "delete <propertyId> restores the defaults (warn, redact, 1800 s session timeout, clock-skew correction on up to 24 h, no rules)",
};
