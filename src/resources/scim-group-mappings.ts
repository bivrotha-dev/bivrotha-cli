import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1247;

export const resource: Resource = {
  name: "scim-group-mappings",
  aliases: ["scim-groups"],
  path: "scim/group-mappings",
  verbs: ["list", "get", "create", "update"],
  key: "path",
  update: "PUT-collection",
  orgBody: true,
  singleton: true,
  why: { delete: "update with an empty groupMappings list to remove every mapping" },
  note:
    "get shows the org's IdP group to role mappings and the group names the IdP has pushed; " +
    'update --data \'{"groupMappings":[{"group":"Data Team EU","role":"custom:release",' +
    '"propertyId":"<id>","environment":"prod"}]}\' replaces them all and re-applies them to ' +
    "the SCIM users",
};
