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
  actions: { test: ["POST", "test"] },
  flagQuery: { "--test": "test", "--uses": "uses" },
  note:
    "update replaces the secrets only; secret values are never listed back; " +
    "test <id> has the warehouse worker connect and reports each step (resolve, bastion, tls, auth, " +
    "pull_select, export_write, export_delete) and the grant a failing step lacks; " +
    "create --test true (?test=true in the API) refuses the save unless every use passes (--uses pull|export tests one)",
};
