import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 205;

export const resource: Resource = {
  name: "catalog-vectors",
  aliases: ["vectors"],
  path: "catalogs/vectors",
  verbs: ["delete"],
  key: "name",
  why: {
    list: "vectors belong to catalog items; read them with catalog-items",
    get: "vectors belong to catalog items; read them with catalog-items",
    create: "send vectors as `vector` on catalog-items",
    update: "send vectors as `vector` on catalog-items",
  },
  note:
    "delete <catalog> removes every item vector of a catalog (the items stay) so its vector " +
    "declaration can change; send vectors as `vector` on catalog-items, declare the space on `catalogs`",
};
