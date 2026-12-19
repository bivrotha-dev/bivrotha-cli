import { need, usage } from "../args.ts";
import { client } from "../http.ts";
import { readBody } from "../resources.ts";
import type { Env } from "./env.ts";

const USE = `bivrotha recommend settings get
bivrotha recommend settings set --data '{"signalWeights":{"popularity":{"offer_made":10}}}'
  get: the weights in effect for taste, popularity and the learned model, the published defaults,
  the default size system and the popularity half-life.
  set: merges per consumer and event (a weight is 0 to 20; null puts an entry, or a whole
  consumer, back to its default). {"sizeSystem":"US"} and {"halfLifeDays":14} set the others.`;

/**
 * `recommend settings get|set` on the management API (GET/PUT /recommend/settings, MK-45). Not a
 * command of its own: `recommend` (lookup.ts) passes `settings` here.
 */
export function recommendSettings(e: Env): Promise<unknown> {
  const a = e.args;
  const sub = need(a, 2, USE);
  const c = client(e.ctx(), e.fetch);
  if (sub === "get") return c.mgmt("GET", "recommend/settings");
  if (sub !== "set") throw usage(USE);
  const body = readBody(a);
  if (!Object.keys(body).length) throw usage(USE);
  return c.mgmt("PUT", "recommend/settings", { body: { ...body, orgId: c.ctx.org } });
}
