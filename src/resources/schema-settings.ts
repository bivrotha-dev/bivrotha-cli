import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 270;

export const resource: Resource = {
  name: "schema-settings",
  path: "schemas/settings",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "eventName",
  // EV-57: --property reads and writes the settings of that property (its row over the org's)
  property: true,
  create: "PUT",
  deleteAs: (id) => ({ body: { eventName: id, compatibility: "major", sensitive: {} } }),
  update: "PUT-collection",
  note:
    'update <event> --data \'{"compatibility":"minor"}\' sets an event\'s schema settings; ' +
    "delete <event> restores the defaults; list also shows the fields the vocabulary restricts " +
    "by default (source vocabulary, such as a seller's cost) and what is restricted now (effective); " +
    "--property <id> scopes to one property",
};
