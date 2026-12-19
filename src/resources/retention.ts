import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 325;

export const resource: Resource = {
  name: "retention",
  aliases: ["retention-policies"],
  path: "retention",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "id",
  create: "PUT",
  update: "PUT-collection",
  orgBody: true,
  note:
    "event retention policies; list also shows maxDays (the longest an event is kept). " +
    'create/update --data \'{"policy":{"eventName":"page_view","days":30}}\' upserts by scope ' +
    "(eventName, purpose, propertyId, region); delete <id> removes one",
};
