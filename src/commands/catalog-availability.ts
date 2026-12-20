import { readFileSync } from "node:fs";
import { CliError, EXIT, has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";

const USE = `bivrotha catalogs availability --id <item> (--sold | --available) [--stock <n>] [--channel <slug> [--external-id <id>]] [--catalog <name>]
bivrotha catalogs availability -f <items.json> [--catalog <name>]
bivrotha catalogs signals put -f <signals.json> [--catalog <name>]
bivrotha catalogs signals get --id <item> [--catalog <name>]
  availability (MK-73) marks catalog items sold or back on sale; recommend leaves a sold item out from
  the next call. It is an edge call: it needs BIVROTHA_PROPERTY_ID and a bvk_ server secret whose key
  scope includes write:catalog. -f takes a JSON array of {id, available, stock?, channel?, externalId?}.
  signals (MK-76) reports views and saves another system counted; -f takes a JSON array of
  {id, channel?, views?, saves?, asOf, semantics: lifetime|rolling_7d|rolling_30d|daily, clicks?}.
  They are blended into popular and trending at the catalog's externalSignalWeight. Needs catalog.manage.`;

const readArray = (file: string): unknown[] => {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as unknown;
    const o = (v ?? {}) as { items?: unknown; signals?: unknown };
    const list = Array.isArray(v) ? v : (o.items ?? o.signals);
    if (Array.isArray(list)) return list;
  } catch {
    // reported below
  }
  throw new CliError(`${file}: a JSON array`, EXIT.USAGE);
};

/** `catalogs availability` and `catalogs signals put|get`: any other `catalogs` word is another command or the resource. */
export const command: Command = {
  names: ["catalog", "catalogs"],
  when: (a) => a.pos[1] === "availability" || a.pos[1] === "signals",
  summary: "`catalogs availability` and `catalogs signals put|get`: sold items and reported counts",
  help: { "catalogs availability": USE, "catalogs signals": USE },
  complete: { catalog: ["availability", "signals"], catalogs: ["availability", "signals"] },
  async run(e) {
    const a = e.args;
    const catalog = str(a, "--catalog") ?? "default";
    const c = client(e.ctx(), e.fetch);
    const file = str(a, "-f") ?? str(a, "--file");
    if (a.pos[1] === "signals") {
      if (a.pos[2] === "get") {
        const id = str(a, "--id");
        if (!id) throw usage(USE);
        return c.mgmt("GET", "catalogs/items/signals", { query: { catalog, id } });
      }
      if (a.pos[2] !== "put" || !file) throw usage(USE);
      return c.mgmt("PUT", "catalogs/items/signals", {
        body: { catalog, signals: readArray(file) },
      });
    }
    if (file)
      return c.edge("POST", "v1/catalogs/availability", {
        body: { catalog, items: readArray(file) },
      });
    const id = str(a, "--id");
    if (!id || has(a, "--sold") === has(a, "--available")) throw usage(USE);
    const stock = str(a, "--stock");
    if (stock !== undefined && !/^\d+$/.test(stock)) throw usage(USE);
    const channel = str(a, "--channel");
    const externalId = str(a, "--external-id");
    return c.edge("POST", "v1/catalogs/availability", {
      body: {
        catalog,
        items: [
          {
            id,
            available: has(a, "--available"),
            ...(stock === undefined ? {} : { stock: Number(stock) }),
            ...(channel ? { channel } : {}),
            ...(externalId ? { externalId } : {}),
          },
        ],
      },
    });
  },
};
