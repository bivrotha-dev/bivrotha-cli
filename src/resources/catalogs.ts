import { str, usage } from "../args.ts";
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
  custom: {
    // unmapped <name> [--limit n]: the categories no taxonomy node was found for, most items first (RC-41)
    unmapped: async (c, a) => {
      const catalog = a.pos[2];
      if (!catalog) throw usage("bivrotha catalogs unmapped <name> [--limit n]");
      return c.mgmt("GET", "catalogs/category-map/unmapped", {
        query: { catalog, ...(str(a, "--limit") ? { limit: str(a, "--limit") } : {}) },
      });
    },
    // remap <name>: maps the items again with the current category map and synonyms, a page at a time (RC-41)
    remap: async (c, a) => {
      const catalog = a.pos[2];
      if (!catalog) throw usage("bivrotha catalogs remap <name> [--limit n]");
      const limit = str(a, "--limit");
      let remapped = 0;
      let changed = 0;
      let cursor: string | null = null;
      do {
        const r = (await c.mgmt("POST", "catalogs/remap", {
          body: { catalog, ...(limit ? { limit: Number(limit) } : {}), ...(cursor ? { cursor } : {}) },
        })) as { remapped: number; changed: number; nextCursor: string | null };
        remapped += r.remapped;
        changed += r.changed;
        cursor = r.nextCursor;
      } while (cursor);
      return { catalog, remapped, changed };
    },
  },
  note: "unmapped <name> lists the categories no taxonomy node was found for, remap <name> maps the items again with the current category map and synonyms (`catalog-category-map`, `catalog-synonyms`); stats <name> prints the catalog's health numbers (missing taxonomy, image, price, last write, feeds); replaceMaxDeleteShare (0-1, default 0.5) is the share of the catalog a replace may delete without --force; recommendation catalogs (config kind `catalog`); create/update upsert by name; soldRetentionDays (1-365, default 90) is how long sold and ended items are kept, stockFromEvents (default false) lowers stock from server purchase events",
};
