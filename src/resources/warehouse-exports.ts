import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 240;

export const resource: Resource = {
  name: "warehouse-exports",
  aliases: ["warehouse-export", "exports"],
  path: "warehouse/exports",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  note: "update only changes `active`; any design change needs delete + create",
};
