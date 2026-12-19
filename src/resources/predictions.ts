import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 100;

export const resource: Resource = {
  name: "predictions",
  aliases: ["prediction"],
  path: "predictions",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "name",
  getById: true,
  update: "PUT",
};
