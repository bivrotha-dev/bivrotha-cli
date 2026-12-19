import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 320;

export const resource: Resource = {
  name: "consent-settings",
  aliases: ["consent-config"],
  path: "consent/settings",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "propertyId",
  update: "PUT-collection",
  orgBody: true,
  singleton: true,
  deleteAs: (id, org) => ({ body: { orgId: org, propertyId: id, regions: [] } }),
  note:
    "list/get show the consent settings; create/update --data '{...}' replace them " +
    '(\'{"cmp":"<catalog id>"}\' picks the org\'s consent platform, null = default); ' +
    "delete <propertyId> clears the property's overrides so the org-wide rows apply",
};
