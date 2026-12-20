import { has, str, usage } from "../args.ts";
import type { Resource } from "./_types.ts";

const USE =
  "bivrotha catalog-synonyms list [--all] | put --file synonyms.json|yaml | delete <term>";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 222;

export const resource: Resource = {
  name: "catalog-synonyms",
  aliases: ["synonyms"],
  path: "catalogs/synonyms",
  verbs: ["list"],
  key: "term",
  custom: {
    // put --file: {"tcg": ["trading card game"], "old": null}, up to 2000 terms a call
    put: async (c, a) => {
      const { readBody } = await import("../resources.ts");
      const map = readBody(a);
      if (Object.keys(map).length === 0) throw usage(USE);
      return c.mgmt("PUT", "catalogs/synonyms", { body: map });
    },
    delete: async (c, a) => {
      const term = a.pos[2];
      if (!term) throw usage(USE);
      return c.mgmt("PUT", "catalogs/synonyms", { body: { [term]: null } });
    },
    list: async (c, a) => {
      const { listAll, listQuery } = await import("../resources.ts");
      const query = {
        ...listQuery(a),
        ...(str(a, "--search") ? { search: str(a, "--search") } : {}),
      };
      return has(a, "--all")
        ? listAll(c, "catalogs/synonyms", query, a)
        : c.mgmt("GET", "catalogs/synonyms", { query, list: true });
    },
  },
  why: {
    get: "list shows every synonym; --search narrows it",
    create: "use put --file",
    update: "use put --file",
  },
  note:
    "a term and up to 10 terms it expands to: when an item's title, category, brand or attribute holds every word of the term, " +
    "the expansions count too when the item is mapped; put --file synonyms.json|yaml sets up to 2000 a call, null deletes one; " +
    "items take it up when written or re-mapped (`bivrotha catalogs remap <name>`)",
};
