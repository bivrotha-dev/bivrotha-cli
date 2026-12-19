import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 360;

export const resource: Resource = {
  name: "preference-centre",
  aliases: ["preference-center"],
  path: "consent/preference-centre",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  update: "PUT-collection",
  orgBody: true,
  singleton: true,
  deleteAs: (_id, org) => ({
    body: {
      orgId: org,
      title: null,
      logoUrl: null,
      accent: null,
      background: null,
      text: null,
      theme: "auto",
      frameAncestors: [],
    },
  }),
  note:
    "branding of the hosted preference centre; " +
    'update --data \'{"accent":"#4f46e5","frameAncestors":["https://shop.example"]}\'',
};
