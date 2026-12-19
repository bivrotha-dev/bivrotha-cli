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
  note:
    'create --data \'{"name":"ci","scopes":["keys:write","properties:read"]}\'; the valid scopes ' +
    "are TokenScope in `bivrotha api GET /openapi.json` (<resource>:read|write, *:read, *:write). " +
    'update <id> --data \'{"name":"ci"}\' renames; scopes and read-only are fixed (create a new token)',
  actions: { revoke: ["DELETE", ""] },
};
