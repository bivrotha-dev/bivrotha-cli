import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 180;

export const resource: Resource = {
  name: "audience-catalog",
  aliases: ["audiences-catalog"],
  path: "audiences/catalog",
  verbs: ["list", "get", "create", "update"],
  key: "id",
  create: "PUT",
  update: "PUT-collection",
  bulk: "items",
  why: {
    delete: "catalog items are upserted only: update the item with an empty taxonomy to clear it",
  },
  note: "catalog items used for interest matching (was `catalog`, which now means recommendation catalogs)",
};
