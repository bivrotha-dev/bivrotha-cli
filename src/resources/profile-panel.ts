import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 420;

export const resource: Resource = {
  name: "profile-panel",
  path: "profiles/panel/layout",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  update: "PUT-collection",
  orgBody: true,
  singleton: true,
  deleteAs: (_id, org) => ({ body: { orgId: org, include: [], traits: [], top: 5 } }),
  note:
    "the support panel layout; " +
    'update --data \'{"include":["computed","groups"],"traits":["plan","store_count"],"top":5}\'',
};
