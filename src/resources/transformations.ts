import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 130;

export const resource: Resource = {
  name: "transformations",
  aliases: ["transformation", "tx"],
  path: "transformations",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  update: "PUT",
};
