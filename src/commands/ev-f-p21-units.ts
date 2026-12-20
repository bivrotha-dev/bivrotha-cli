import { has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";

// Sorts before events.ts on purpose: the first command whose `when` accepts the arguments wins.
const USE = `bivrotha events units list
bivrotha events units set <code> --decimals <0-18> [--kind crypto|points|credits|other] [--label <text>]
bivrotha events units delete <code>
  Units that are not ISO 4217 currencies (points, credits, tokens, stablecoins; EV-54). A schema field
  of type units ({amount, unit}) is rounded half to even to the decimals of its unit and reported on
  its own line by events revenue, never converted. An ISO 4217 code is refused (409 unit_is_currency),
  the decimals of a unit in use cannot change (409 unit_in_use), 50 units per org.`;

const KINDS = ["crypto", "points", "credits", "other"];

/** `events units list|set|delete` (GET/PUT /events/units, DELETE /events/units/{code}). */
export const command: Command = {
  names: ["events"],
  when: (a) => a.pos[1] === "units",
  summary: "events units: register units that are not currencies (points, credits, tokens)",
  help: { events: USE },
  complete: { events: ["units"] },
  run: async (e) => {
    const c = client(e.ctx(), e.fetch);
    const verb = e.args.pos[2] ?? "list";
    if (verb === "list") return (await c.mgmt("GET", "events/units")) as { items?: unknown[] };
    const code = e.args.pos[3];
    if (!code) throw usage(USE);
    if (verb === "delete") {
      await c.mgmt("DELETE", `events/units/${encodeURIComponent(code.toUpperCase())}`);
      return { deleted: code.toUpperCase() };
    }
    if (verb !== "set") throw usage(USE);
    const decimals = str(e.args, "--decimals");
    if (decimals === undefined || !/^\d{1,2}$/.test(decimals)) throw usage(USE);
    const kind = str(e.args, "--kind") ?? "other";
    if (!KINDS.includes(kind)) throw usage(USE);
    const label = str(e.args, "--label");
    if (has(e.args, "--label") && label === undefined) throw usage(USE);
    return c.mgmt("PUT", "events/units", {
      body: { code, decimals: Number(decimals), kind, ...(label === undefined ? {} : { label }) },
    });
  },
};
