import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 80;

export const resource: Resource = {
  name: "flags",
  aliases: ["flag"],
  path: "flags",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "key",
  update: "PUT-collection",
  property: true,
};
