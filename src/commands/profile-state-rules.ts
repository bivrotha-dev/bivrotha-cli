import { has, str, usage } from "../args.ts";
import { client } from "../http.ts";
import { readBody } from "../resources.ts";
import type { Env } from "./env.ts";

export const STATE_RULES_USE = `bivrotha profile state-rules get [--property <id>]
bivrotha profile state-rules set --data '{"lifecycle":{...},"intent":{...}}' [--property <id>]
bivrotha profile state-rules clear [--property <id>]
  The rules behind the intent (browse, research, compare, purchase_ready) and lifecycle (new,
  returning, engaged, lapsing) of a profile (docs/concepts/profile-state.md). Without --property
  they are the org's; a property's rules replace the org's. set replaces what was stored for the
  scope; a field left out takes the default (--data '{}' restores them). clear drops the scope's own
  rules. get answers the rules in force and \`source\` (default, org or property).`;

/** `bivrotha profile state-rules get|set|clear` (PF-4): PUT/GET/DELETE /profiles/state-rules. */
export async function stateRules(e: Env): Promise<unknown> {
  const a = e.args;
  const verb = a.pos[2] ?? "get";
  if (has(a, "--property") && !str(a, "--property")) throw usage("--property <property id>");
  const property = str(a, "--property");
  const c = client(e.ctx(), e.fetch);
  if (verb === "get") {
    return c.mgmt("GET", "profiles/state-rules", { query: property ? { property } : {} });
  }
  if (verb === "set") {
    const body = readBody(a);
    return c.mgmt("PUT", "profiles/state-rules", {
      body: property ? { ...body, property } : body,
    });
  }
  if (verb === "clear" || verb === "rm" || verb === "delete") {
    return c.mgmt("DELETE", "profiles/state-rules", { query: property ? { property } : {} });
  }
  throw usage(STATE_RULES_USE);
}
