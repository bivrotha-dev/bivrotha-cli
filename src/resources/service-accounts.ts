import { type Args, str, usage } from "../args.ts";
import type { Client } from "../http.ts";
import { allowedIpsFlag } from "./_allowed-ips.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 430;

const TOKEN_USE =
  "bivrotha service-accounts token <id> --name <name> [--expires-days 90] " +
  "[--scopes keys:read,properties:read] [--read-only] [--allowed-ips cidr,...]";
const REVOKE_USE = "bivrotha service-accounts revoke-token <id> <tokenId>";

/** Mints a token; the body carries numbers, a list and a flag, which the generic action flags cannot send. */
const token = (c: Client, a: Args) => {
  const id = a.pos[2];
  const name = str(a, "--name");
  if (!id || !name) throw usage(TOKEN_USE);
  const days = str(a, "--expires-days");
  const n = days === undefined ? undefined : Number(days);
  if (n !== undefined && !Number.isInteger(n)) throw usage(TOKEN_USE);
  const scopes = str(a, "--scopes")
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return c.mgmt("POST", `service-accounts/${encodeURIComponent(id)}/tokens`, {
    body: {
      name,
      ...(n === undefined ? {} : { expiresInDays: n }),
      ...(scopes?.length ? { scopes } : {}),
      ...(a.flags.has("--read-only") ? { readOnly: true } : {}),
      ...allowedIpsFlag(a),
    },
  });
};

export const resource: Resource = {
  name: "service-accounts",
  aliases: ["service-account", "sa"],
  path: "service-accounts",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  orgBody: true,
  actions: { tokens: ["GET", "tokens"] },
  custom: {
    token,
    "mint-token": token,
    "revoke-token": (c, a) => {
      const id = a.pos[2];
      const tokenId = a.pos[3];
      if (!id || !tokenId) throw usage(REVOKE_USE);
      return c.mgmt(
        "DELETE",
        `service-accounts/${encodeURIComponent(id)}/tokens/${encodeURIComponent(tokenId)}`,
      );
    },
  },
  note:
    'create --data \'{"name":"ci","role":"developer","tokenDays":90,"tokenScopes":["keys:read"]}\' ' +
    "(any role but owner, built-in or custom:<name>; tokenDays also mints a first token); " +
    'update <id> --data \'{"role":"viewer"}\' narrows the role without recreating the account; ' +
    "token <id> --name ci [--expires-days 90] [--scopes keys:read | catalogs/shop:write] [--read-only] (alias mint-token; catalogs/<name>:write limits the token to one catalog) " +
    "mints an access token, printed once; tokens <id> lists them; revoke-token <id> <tokenId> " +
    "revokes one; rotate-token <id> <tokenId> [--overlap-hours n] replaces one with a new token of the same scopes " +
    "(the old one works for the overlap, default 24 hours); delete <id> removes the account. Purpose and collaboration limits: " +
    '--data \'{"purposes":["analytics"],"collaborationId":"<id>"}\'',
};
