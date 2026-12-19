import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 321;

export const resource: Resource = {
  name: "consent-keys",
  aliases: ["cmp-keys"],
  path: "consent/cmp-keys",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "propertyId",
  update: "PUT-collection",
  property: true,
  orgBody: true,
  singleton: true,
  deleteAs: (id, org) => ({ body: { orgId: org, propertyId: id, keys: [] } }),
  note:
    "list/get --property <id> show the public keys that verify the property's consent webhooks, " +
    "receipts and signed writes; update --data '{\"propertyId\":\"...\",\"keys\":[{\"kid\":\"k1\",\"kty\":\"OKP\",\"crv\":\"Ed25519\",\"x\":\"<base64url>\"}]}' " +
    "replaces the set; delete <propertyId> removes them (the deployment key applies again)",
};
