import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 50;

export const resource: Resource = {
  name: "sources",
  aliases: ["source"],
  path: "sources",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  update: "PUT",
};
