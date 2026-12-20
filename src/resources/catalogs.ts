import { type Args, str, usage } from "../args.ts";
import type { Resource } from "./_types.ts";

/**
 * RC-113: `--derived-from <catalog> --group-by <field>` make the catalog one item per group of the
 * source's items; `none` for both turns it back into an ordinary catalog. Both or neither.
 */
const derivation = (a: Args): Record<string, unknown> => {
  const from = str(a, "--derived-from");
  const by = str(a, "--group-by");
  if ((from === undefined) !== (by === undefined))
    throw usage(
      "--derived-from <catalog> and --group-by owner|brand|category|attributes.<key> go together",
    );
  if (from === undefined) return {};
  return { derivedFrom: from === "none" ? null : from, groupBy: by === "none" ? null : by };
};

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
  flagBody: derivation,
  custom: {
    // put <name> [--description d] [--derived-from shop --group-by owner]: creates or updates by name (RC-113)
    put: (c, a) => {
      const name = a.pos[2];
      if (!name)
        throw usage(
          "bivrotha catalogs put <name> [--description d] [--derived-from <catalog> --group-by <field>]",
        );
      const description = str(a, "--description");
      return c.mgmt("PUT", "catalogs", {
        body: { name, ...(description === undefined ? {} : { description }), ...derivation(a) },
      });
    },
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
          body: {
            catalog,
            ...(limit ? { limit: Number(limit) } : {}),
            ...(cursor ? { cursor } : {}),
          },
        })) as { remapped: number; changed: number; nextCursor: string | null };
        remapped += r.remapped;
        changed += r.changed;
        cursor = r.nextCursor;
      } while (cursor);
      return { catalog, remapped, changed };
    },
  },
  note: "put <name> --derived-from shop --group-by owner makes a catalog of the sellers (or brands, categories, attributes.<key>) of another catalog, rebuilt within 15 minutes of a change (--derived-from none --group-by none makes it ordinary again); unmapped <name> lists the categories no taxonomy node was found for, remap <name> maps the items again with the current category map and synonyms (`catalog-category-map`, `catalog-synonyms`); stats <name> prints the catalog's health numbers (missing taxonomy, image, price, last write, feeds); replaceMaxDeleteShare (0-1, default 0.5) is the share of the catalog a replace may delete without --force; recommendation catalogs (config kind `catalog`); create/update upsert by name; soldRetentionDays (1-365, default 90) is how long sold and ended items are kept, stockFromEvents (default false) lowers stock from server purchase events; soldOnPurchase (default false) with soldEvents does the same at accept time and marks the item sold at stock 0; retainUnavailableDays (0-365, default 90) keeps rows a replace would delete as unavailable items; externalSignalWeight (0-5, default 0.25) and externalSaveWeight (default 3) weigh reported views and saves (`catalogs signals put`) in popular and trending; `catalogs availability --id <item> --sold` marks an item sold from the edge",
};
