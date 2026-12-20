import { str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { explicitMode } from "../output.ts";

const USE = `bivrotha catalogs unknown-items [--catalog <name>] [--limit n] [--cursor c] [--sort -events]
  Item ids that events named (an item_ref field, or the item_id of the standard item events) and no
  catalog holds, most recently named first: events, firstSeen, lastSeen, lastEventName (EV-55).
  --output json|yaml carries nextCursor.`;

interface Row {
  catalog: string;
  itemId: string;
  events: number;
  firstSeen: string;
  lastSeen: string;
  lastEventName: string;
}

/** `catalogs unknown-items` (GET /catalogs/unknown-items). */
export const command: Command = {
  names: ["catalogs", "catalog"],
  when: (a) => a.pos[1] === "unknown-items",
  summary: "catalogs unknown-items: item ids events named that no catalog holds",
  help: { catalogs: USE },
  complete: { catalogs: ["unknown-items"] },
  run: async (e) => {
    if (e.args.pos.length > 2) throw usage(USE);
    const query: Record<string, string> = {};
    for (const [flag, key] of [
      ["--catalog", "catalog"],
      ["--limit", "limit"],
      ["--cursor", "cursor"],
      ["--sort", "sort"],
    ] as const) {
      const v = str(e.args, flag);
      if (v) query[key] = v;
    }
    const res = (await client(e.ctx(), e.fetch).mgmt("GET", "catalogs/unknown-items", {
      query,
    })) as { items?: Row[] };
    const mode = explicitMode(e.args);
    if (mode && mode !== "table") return res;
    return (res.items ?? []).map((i) => ({
      catalog: i.catalog,
      itemId: i.itemId,
      events: i.events,
      lastSeen: i.lastSeen,
      lastEventName: i.lastEventName,
    }));
  },
};
