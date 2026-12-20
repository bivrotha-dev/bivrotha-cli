import { str } from "../args.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 207;

/** MK-44: the changes the catalog log detected, which journeys with a `catalog` entry read. */
export const resource: Resource = {
  name: "catalog-changes",
  aliases: ["changes"],
  path: "catalogs/changes",
  verbs: [],
  key: "path",
  note:
    "list [--catalog name] [--kind created|price_dropped|price_changed|back_in_stock|sold|ended|removed|restored] " +
    "[--after changeId] [--limit n]: the changes the catalog log detected, oldest first, each with the item, its price " +
    "and previous price and `quiet` (true for a load made with effects other than all, which starts no journey). " +
    "Page with --after set to the last changeId read; `nextAfter` is set while more follow.",
  why: {
    get: "a change is read in the list",
    create: "changes are detected when items are written, see catalog-items",
    update: "changes are detected when items are written, see catalog-items",
    delete: "the change log is forgotten after 30 days",
  },
  custom: {
    list: (c, a) => {
      const query: Record<string, string> = {};
      for (const [flag, param] of [
        ["--catalog", "catalog"],
        ["--kind", "kind"],
        ["--after", "after"],
        ["--limit", "limit"],
      ] as const) {
        const v = str(a, flag);
        if (v) query[param] = v;
      }
      return c.mgmt("GET", "catalogs/changes", { query, list: true });
    },
  },
};
