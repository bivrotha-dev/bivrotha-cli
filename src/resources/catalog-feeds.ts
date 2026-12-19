import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 220;

export const resource: Resource = {
  name: "catalog-feeds",
  aliases: ["feeds", "feed"],
  path: "catalogs/feeds",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "id",
  update: "PUT",
  actions: { run: ["POST", "run"] },
  note:
    'create --data \'{"catalog":..,"url":"https://..","format":"csv"}\'; run <id> pulls now; ' +
    "update <id> replaces the feed (new id and hookToken)",
};
