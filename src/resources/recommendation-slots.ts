import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 210;

export const resource: Resource = {
  name: "recommendation-slots",
  aliases: ["slots", "catalog-slots", "slot"],
  path: "catalogs/slots",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "name",
  create: "PUT",
  update: "PUT-collection",
  note: 'create/update upsert by name: --data \'{"catalog":..,"strategy":"for_you"}\'',
};
