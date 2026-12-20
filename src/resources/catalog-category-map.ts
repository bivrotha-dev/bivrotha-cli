import { has, str, usage } from "../args.ts";
import type { Resource } from "./_types.ts";

const USE =
  "bivrotha catalog-category-map list [--all] | put --file map.json|yaml | delete <category>";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 221;

export const resource: Resource = {
  name: "catalog-category-map",
  aliases: ["category-map"],
  path: "catalogs/category-map",
  verbs: ["list"],
  key: "category",
  custom: {
    // put --file: {"Trading Cards > Pokemon": {"commerce.collectibles.trading_cards.collectible_card_games": 1}, "Old": null}, up to 1000 entries a call
    put: async (c, a) => {
      const { readBody } = await import("../resources.ts");
      const map = readBody(a);
      if (Object.keys(map).length === 0) throw usage(USE);
      return c.mgmt("PUT", "catalogs/category-map", { body: map });
    },
    delete: async (c, a) => {
      const category = a.pos[2];
      if (!category) throw usage(USE);
      return c.mgmt("PUT", "catalogs/category-map", { body: { [category]: null } });
    },
    list: async (c, a) => {
      const { listAll, listQuery } = await import("../resources.ts");
      const query = {
        ...listQuery(a),
        ...(str(a, "--search") ? { search: str(a, "--search") } : {}),
      };
      return has(a, "--all")
        ? listAll(c, "catalogs/category-map", query, a)
        : c.mgmt("GET", "catalogs/category-map", { query, list: true });
    },
  },
  why: {
    get: "list shows every entry; --search narrows it",
    create: "use put --file",
    update: "use put --file",
  },
  note:
    "maps a category path as items spell it (`Trading Cards > Pokemon`) to up to 5 taxonomy nodes with weights; " +
    "an item at or below the path takes them (taxonomySource mapped) when written or re-mapped (`bivrotha catalogs remap <name>`); " +
    "put --file map.json|yaml sets up to 1000 entries a call, null deletes one; `bivrotha catalogs unmapped <name>` lists the categories to map next",
};
