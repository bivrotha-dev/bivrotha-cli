import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 220;

export const resource: Resource = {
  name: "catalog-feeds",
  aliases: ["feeds", "feed"],
  path: "catalogs/feeds",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "id",
  update: "PATCH",
  actions: { run: ["POST", "run"], "rotate-token": ["POST", "rotate-token"] },
  actionFlags: { run: { "--full": "full" } },
  note:
    'create --data \'{"catalog":..,"url":"https://..","format":"csv"}\'; run <id> [--full true] pulls now ' +
    "(--full leaves {lastRunAt} empty in a delta url); update <id> changes the feed in place " +
    "(id and hookToken stay; catalog cannot change); rotate-token <id> issues a new hookToken",
};
