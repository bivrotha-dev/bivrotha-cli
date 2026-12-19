import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 140;

export const resource: Resource = {
  name: "models",
  aliases: ["warehouse", "warehouse-models", "model"],
  path: "warehouse/models",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PUT",
  actions: { run: ["POST", "run"] },
};
