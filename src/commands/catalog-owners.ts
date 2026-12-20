import { str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";

const STATUS = ["active", "paused", "suspended"];
const USE = `bivrotha catalog owners list [--status active|paused|suspended] [--catalog <name>] [--limit <n>] [--cursor <c>]
bivrotha catalog owners put <id> [active|paused|suspended] [<rating 0-5>] [--catalog <name>]
bivrotha catalog owners suspend|pause|resume <id> [--catalog <name>]
bivrotha catalog owners delete <id> [--catalog <name>]
  Owner (seller) records of a catalog (MK-106). A paused or suspended owner's items stay in the
  catalog and are left out of every recommend answer from the next call; resume (active) serves them
  again. delete removes the record (the owner is then active). Needs catalog.manage to change.`;

const SHORT: Record<string, string> = { suspend: "suspended", pause: "paused", resume: "active" };

/** `catalog owners list|put|suspend|pause|resume|delete`: any other `catalog` word is the management resource. */
export const command: Command = {
  names: ["catalog", "catalogs"],
  when: (a) => a.pos[1] === "owners",
  summary: "`catalog owners list|put|suspend|pause|resume|delete`: seller records and holds",
  help: { "catalog owners": USE },
  complete: { catalog: ["owners"] },
  async run(e) {
    const a = e.args;
    const op = a.pos[2];
    const catalog = str(a, "--catalog") ?? "default";
    const c = client(e.ctx(), e.fetch);
    if (op === "list") {
      const status = str(a, "--status");
      if (status && !STATUS.includes(status)) throw usage(USE);
      return c.mgmt("GET", "catalogs/owners", {
        query: { catalog, status, limit: str(a, "--limit"), cursor: str(a, "--cursor") },
      });
    }
    const id = a.pos[3];
    if (!id) throw usage(USE);
    if (op === "delete")
      return c.mgmt("DELETE", "catalogs/owners", { query: { catalog, id } });
    let owner: Record<string, unknown>;
    if (op && op in SHORT) owner = { id, status: SHORT[op] };
    else if (op === "put") {
      const rest = a.pos.slice(4);
      const status = rest.find((x) => STATUS.includes(x));
      const rating = rest.find((x) => x !== status);
      const badRating = rating !== undefined && !(Number(rating) >= 0 && Number(rating) <= 5);
      if (rest.length > 2 || badRating) throw usage(USE);
      if (!status && rating === undefined) throw usage(USE);
      owner = {
        id,
        ...(status ? { status } : {}),
        ...(rating !== undefined ? { rating: Number(rating) } : {}),
      };
    } else throw usage(USE);
    return c.mgmt("PUT", "catalogs/owners", { body: { catalog, owners: [owner] } });
  },
};
