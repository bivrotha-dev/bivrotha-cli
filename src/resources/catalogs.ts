import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 190;

export const resource: Resource = {
  name: "catalogs",
  aliases: ["catalog", "recommendation-catalogs"],
  path: "catalogs",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "name",
  create: "PUT",
  update: "PUT-collection",
  note: "recommendation catalogs (config kind `catalog`); create/update upsert by name",
};
