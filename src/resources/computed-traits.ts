import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 230;

export const resource: Resource = {
  name: "computed-traits",
  aliases: ["computed-trait", "traits"],
  path: "computed-traits",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "name",
  create: "PUT",
  update: "PUT-collection",
  note: "create/update upsert by name: " + '--data \'{"event":..,"agg":"count","windowDays":30}\'',
};
