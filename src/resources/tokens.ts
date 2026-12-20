import { allowedIpsFlag } from "./_allowed-ips.ts";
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
    "are TokenScope in `bivrotha api GET /openapi.json` (<resource>:read|write, *:read, *:write); " +
    'catalogs also takes one catalog: --data \'{"name":"sync","scopes":["catalogs/shop:write"]}\' reaches only the catalog shop. ' +
    'update <id> --data \'{"name":"ci"}\' renames; scopes and read-only are fixed (create a new token). ' +
    'allowedIps pins a token to source addresses: create --data \'{"allowedIps":["203.0.113.7"]}\' ' +
    "or update <id> --data '{\"allowedIps\":[]}' (empty = anywhere); an org with " +
    "maxTokenLifetimeDays refuses a longer expiresInDays; --allowed-ips 203.0.113.0/24,198.51.100.7 does the same " +
    "without --data (a token created by a pinned token inherits its list, and may only narrow it). " +
    "rotate [<id>] [--overlap-hours n] [--write-env] replaces a token with a new one of the same scopes " +
    "(the token in use when no id is given); the old one works for the overlap (default 24 hours)",
  flagBody: allowedIpsFlag,
  actions: { revoke: ["DELETE", ""] },
};
