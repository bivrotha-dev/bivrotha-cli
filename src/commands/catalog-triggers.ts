import { CliError, EXIT, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { findResource, runResource } from "../resources.ts";

const USE = `bivrotha catalogs triggers get
bivrotha catalogs triggers set --data '{"triggers":{"item_price_dropped":{"enabled":true,"minDropPct":10}}}'
  The catalog triggers of the org (RC-93): the same as \`bivrotha catalog-triggers get|update\`. set
  replaces the triggers it names and leaves the others.`;

/** `catalogs triggers get|set` (RC-45's names) on the catalog-triggers resource; any other `catalogs` word is the resource of that name. */
export const command: Command = {
  names: ["catalog", "catalogs"],
  when: (a) => a.pos[1] === "triggers",
  summary: "`catalogs triggers get|set`: the catalog triggers (price drop, back in stock, ...)",
  help: { "catalogs triggers": USE },
  complete: { catalog: ["triggers"] },
  async run(e, _all) {
    const a = e.args;
    const verb = a.pos[2];
    if (verb !== "get" && verb !== "set") throw usage(USE);
    const r = findResource("catalog-triggers");
    if (!r) throw new CliError("catalog-triggers resource missing", EXIT.ERROR);
    const pos = ["catalog-triggers", verb === "set" ? "update" : "get", ...a.pos.slice(3)];
    return runResource(client(e.ctx(), e.fetch), r, { ...a, pos }, e.io.out);
  },
};
