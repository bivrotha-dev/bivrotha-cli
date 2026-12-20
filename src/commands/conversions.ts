import { need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";

const USE = `bivrotha conversions get --property <id>
bivrotha conversions set --property <id> <event>[=<valueAttr>] [<event>[=<valueAttr>] ...] [--primary <event>]
bivrotha conversions reset --property <id>
  The events that count as a conversion for a property (MK-54), in order; the first (or --primary) is
  what reports use when they are not told one. Attribution, time-to-convert, content, experiments,
  journeys, lookalike outcomes and the benchmark read it. A change rewrites the stored conversions of
  the last 90 days in a background job (its id is in the answer). reset returns to purchase,
  order_completed, checkout_completed and conversion. Needs property.manage to change.`;

/** `conversions get|set|reset --property <id>`. */
export const command: Command = {
  names: ["conversions"],
  summary: "`conversions get|set|reset --property <id>`: the events that count as a conversion",
  help: { conversions: USE },
  complete: { conversions: ["get", "set", "reset"] },
  async run(e) {
    const a = e.args;
    const op = a.pos[1];
    if (op !== "get" && op !== "set" && op !== "reset") throw usage(USE);
    const c = client(e.ctx(), e.fetch);
    const propertyId = str(a, "--property") ?? c.ctx.property;
    if (!propertyId) throw usage(USE);
    if (op === "get") return c.mgmt("GET", "analytics/conversions", { query: { propertyId } });
    if (op === "reset") return c.mgmt("DELETE", "analytics/conversions", { query: { propertyId } });
    need(a, 2, USE);
    const primary = str(a, "--primary");
    const conversions = a.pos.slice(2).map((word) => {
      const [event, ...rest] = word.split("=");
      const valueAttr = rest.join("=");
      return {
        event: event as string,
        ...(valueAttr ? { valueAttr } : {}),
        ...(primary !== undefined && event === primary ? { primary: true } : {}),
      };
    });
    if (primary !== undefined && !conversions.some((x) => x.event === primary))
      throw usage("--primary names an event of the list");
    return c.mgmt("PUT", "analytics/conversions", { body: { propertyId, conversions } });
  },
};
