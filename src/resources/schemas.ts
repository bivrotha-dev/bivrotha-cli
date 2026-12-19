import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 60;

export const resource: Resource = {
  name: "schemas",
  aliases: ["schema"],
  path: "schemas",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "event",
  update: "PUT-collection",
  // EV-57: --property lists that property's own schemas beside the org's, registers a schema for
  // it and deletes only its own
  property: true,
  note:
    "--property <id> scopes to one property: list adds its own schemas to the org-wide ones, " +
    "create/update --data registers for it only, delete removes only its schema",
};
