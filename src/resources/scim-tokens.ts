import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1246;

export const resource: Resource = {
  name: "scim-tokens",
  aliases: ["scim-token"],
  path: "scim/tokens",
  verbs: ["list", "create", "delete"],
  key: "path",
  orgBody: true,
  why: {
    get: "list shows every token with its last use and expiry",
    update: "a token is fixed once issued: create a new one and delete the old",
  },
  note:
    'create --data \'{"name":"idp","expiresInDays":90}\' prints the token once; list shows name, ' +
    "last use, expiry and revocation; delete <id> revokes one. Rotate by creating a new token, " +
    "switching the IdP over, then deleting the old one: a new token does not revoke the old",
};
