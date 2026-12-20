import { has, str, usage } from "../args.ts";
import { readBody } from "../resources.ts";
import type { Resource } from "./_types.ts";

const USE =
  "bivrotha catalog-complements get --catalog <name> [--category <path>] | put --catalog <name> --file complements.json|yaml [--merge] | delete --catalog <name> [--category <path>]";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1460;

const catalog = (a: Parameters<typeof str>[0]) => str(a, "--catalog") ?? "default";

/** RC-63: the categories that complete a look, and the pairs learned from purchases. */
export const resource: Resource = {
  name: "catalog-complements",
  aliases: ["complements"],
  path: "catalogs/complements",
  verbs: [],
  key: "path",
  why: {
    list: "the map is one document: get shows it",
    create: "put writes the map",
    update: "put writes the map (--merge changes only the categories in the file)",
  },
  custom: {
    // the file is the map: {"Tops": ["Bottoms", "Shoes"]}; --merge changes only the keys it names, null deletes one
    get: (c, a) => {
      const category = str(a, "--category");
      return c.mgmt("GET", "catalogs/complements", {
        query: { catalog: catalog(a), ...(category ? { category } : {}) },
      });
    },
    put: (c, a) => {
      const map = readBody(a);
      if (Object.keys(map).length === 0) throw usage(USE);
      return c.mgmt("PUT", "catalogs/complements", {
        body: { catalog: catalog(a), map, mode: has(a, "--merge") ? "merge" : "replace" },
      });
    },
    delete: (c, a) => {
      const category = str(a, "--category");
      return c.mgmt("DELETE", "catalogs/complements", {
        query: { catalog: catalog(a), ...(category ? { category } : {}) },
      });
    },
  },
  note:
    'get shows the manual map and the learned category pairs; put --file map.json|yaml writes the map ({"Tops": ["Bottoms", "Shoes"]}, ' +
    "best first; replace by default, --merge changes only the categories in the file and null deletes one); delete removes the manual map or one category (learned pairs stay)",
};
