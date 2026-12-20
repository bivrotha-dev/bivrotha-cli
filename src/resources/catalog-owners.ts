import { has, need, str } from "../args.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 206;

const USE_ERASE = "bivrotha catalog-owners erase <owner> [--catalog a,b] [--dry-run]";
const USE_EXPORT = "bivrotha catalog-owners export <owner> [--limit n] [--cursor c] [--all]";

/** RC-39: erase or export everything stored under a catalog owner id. */
export const resource: Resource = {
  name: "catalog-owners",
  aliases: ["owners"],
  path: "catalogs/owners",
  verbs: [],
  key: "path",
  why: {
    list: USE_EXPORT,
    get: USE_EXPORT,
    create: "an owner exists once an item names it: write items with catalog-items",
    update: "an owner exists once an item names it: write items with catalog-items",
    delete: USE_ERASE,
  },
  note:
    "erase <owner> [--catalog a,b] [--dry-run]: deletes the owner's items, the co-visit, co-buy and popularity rows that name them, " +
    "inbox rows and the item id on feedback lines; --dry-run prints the counts and deletes nothing (run it first: erasing cannot be undone). " +
    "export <owner> [--limit n] [--cursor c] [--all]: the owner's stored items with their signals, paged. " +
    "When an owner identifies a person, `dsr create --include-owned` does this together with the data-subject request.",
  custom: {
    erase: (c, a) => {
      const owner = need(a, 2, USE_ERASE);
      const catalogs = str(a, "--catalog")
        ?.split(",")
        .map((x) => x.trim())
        .filter(Boolean);
      return c.mgmt("POST", "catalogs/owners/erase", {
        body: {
          owner,
          ...(catalogs?.length ? { catalogs } : {}),
          ...(has(a, "--dry-run") ? { dryRun: true } : {}),
        },
      });
    },
    export: async (c, a) => {
      const owner = need(a, 2, USE_EXPORT);
      const query: Record<string, string> = { owner };
      const limit = str(a, "--limit");
      const cursor = str(a, "--cursor");
      if (limit) query.limit = limit;
      if (cursor) query.cursor = cursor;
      if (!has(a, "--all")) return c.mgmt("GET", "catalogs/owners/export", { query, list: true });
      const { listAll } = await import("../resources.ts");
      return listAll(c, "catalogs/owners/export", query, a);
    },
  },
};
