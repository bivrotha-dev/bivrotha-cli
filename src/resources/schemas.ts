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
};
