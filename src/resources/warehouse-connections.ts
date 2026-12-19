import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 150;

export const resource: Resource = {
  name: "warehouse-connections",
  aliases: ["warehouse-connection", "wh-connections"],
  path: "warehouse/connections",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PUT",
  note: "update replaces the secrets only; secret values are never listed back",
};
