import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 70;

export const resource: Resource = {
  name: "audiences",
  aliases: ["audience"],
  path: "audiences",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PUT",
};
