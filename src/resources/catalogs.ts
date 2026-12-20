import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 190;

export const resource: Resource = {
  name: "catalogs",
  aliases: ["catalog", "recommendation-catalogs"],
  path: "catalogs",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "name",
  create: "PUT",
  update: "PUT-collection",
  actions: { stats: ["GET", "stats"] },
  note: "stats <name> prints the catalog's health numbers (missing taxonomy, image, price, last write, feeds); replaceMaxDeleteShare (0-1, default 0.5) is the share of the catalog a replace may delete without --force; recommendation catalogs (config kind `catalog`); create/update upsert by name; soldRetentionDays (1-365, default 90) is how long sold and ended items are kept, stockFromEvents (default false) lowers stock from server purchase events",
};
