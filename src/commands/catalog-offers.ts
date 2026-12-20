import { CliError, EXIT, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";

const USE = `bivrotha catalog offers list <item-id> [--catalog <name>]
bivrotha catalog offers channels [--catalog <name>]
bivrotha catalog offers put <item-id> --data '<json array of offers>' [--catalog <name>]
bivrotha catalog offers delete <item-id> <channel> [<external-id>] [--catalog <name>]
  The listing offers of one catalog item (MK-72): where it is on sale, each with a channel (a slug you
  choose), url, price, currency, available, listedAt and externalId. list shows an item's offers and its
  availability (true while any offer is); channels shows the channels the catalog's offers are on. put
  replaces the item's whole set (an empty array removes them), for example
    --data '[{"channel":"own-shop","url":"https://a.example/i1","price":40,"currency":"USD"}]'
  delete removes the offers on one channel (or the one with that external id). recommend
  filters.channels then keeps the items listed on those channels. Needs catalog.manage to change.`;

const offers = (a: Parameters<typeof str>[0]): unknown[] => {
  const v = str(a, "--data");
  try {
    const o: unknown = v === undefined ? undefined : JSON.parse(v);
    if (Array.isArray(o)) return o;
  } catch {
    // reported below
  }
  throw new CliError("--data must be a JSON array of offers", EXIT.USAGE);
};

/** `catalog offers list|channels|put|delete`: any other `catalog` word is another command or the management resource. */
export const command: Command = {
  names: ["catalog", "catalogs"],
  when: (a) => a.pos[1] === "offers",
  summary: "`catalog offers list|channels|put|delete`: one item on several channels",
  help: { "catalog offers": USE },
  complete: { catalog: ["offers"] },
  async run(e) {
    const a = e.args;
    const op = a.pos[2];
    const catalog = str(a, "--catalog") ?? "default";
    const c = client(e.ctx(), e.fetch);
    if (op === "channels") return c.mgmt("GET", "catalogs/offers", { query: { catalog } });
    const id = a.pos[3];
    if (!id) throw usage(USE);
    if (op === "list") return c.mgmt("GET", "catalogs/offers", { query: { catalog, id } });
    if (op === "put")
      return c.mgmt("PUT", "catalogs/offers", { body: { catalog, id, offers: offers(a) } });
    if (op === "delete") {
      const channel = a.pos[4];
      if (!channel) throw usage(USE);
      return c.mgmt("DELETE", "catalogs/offers", {
        query: { catalog, id, channel, ...(a.pos[5] ? { externalId: a.pos[5] } : {}) },
      });
    }
    throw usage(USE);
  },
};
