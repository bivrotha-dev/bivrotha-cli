import { need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const USE = `bivrotha test-data clear [--property <id>]
  Deletes the property's test lane: the profiles, events, audience memberships and journey
  instances that test-mode events created (events sent with ?test=1, a test key or the sandbox
  host run through the real pipeline under the reserved ids bvtest:<propertyId>:<id>). Live data is
  never touched. The lane also empties itself after 7 days. Prints how many of each were removed.`;

/** `test-data clear` on DELETE /properties/{id}/test-data (management API). */
function testData(e: Env): Promise<unknown> {
  const a = e.args;
  const ctx = e.ctx();
  if (need(a, 1, USE) !== "clear") throw usage(USE);
  const id = str(a, "--property") ?? ctx.property;
  if (!id) throw usage(`${USE}\n  (no property: pass --property, or set BIVROTHA_PROPERTY_ID)`);
  return client(ctx, e.fetch).mgmt("DELETE", `properties/${encodeURIComponent(id)}/test-data`);
}

export const command: Command = {
  names: ["test-data"],
  run: testData,
  summary: "test-data clear  delete the property's test lane (test events' profiles, events, ...)",
  help: { "test-data": USE },
  complete: { "test-data": ["clear"] },
};
