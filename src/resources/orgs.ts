import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 10;

export const resource: Resource = {
  name: "orgs",
  aliases: ["org"],
  path: "orgs",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  note: "delete only removes an org with no properties left (409 org_not_empty otherwise)",
};
