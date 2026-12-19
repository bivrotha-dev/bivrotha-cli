import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 40;

export const resource: Resource = {
  name: "tokens",
  aliases: ["token"],
  path: "tokens",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  note: 'update <id> --data \'{"name":"ci"}\' renames; scopes and read-only are fixed (create a new token)',
  actions: { revoke: ["DELETE", ""] },
};
