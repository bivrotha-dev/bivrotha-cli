import { type Args, CliError, EXIT, has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const AGENTS_HELP = `bivrotha agents sandboxes list [--org <id>]
bivrotha agents sandboxes delete <orgId>
bivrotha agents token <name> [--sandbox] [--ttl-hours 1..720] [--org <id>] [--read-only] [--expires <days>]
  Agent sandbox orgs. A sandbox is a throwaway org with a dev property and a server key, bound to the
  token that made it. At most 25 are live per parent org (--org; per user without one): the 26th is
  409 sandbox_limit. A sandbox is deleted, with its data, within a minute after its token expires or
  is revoked.
  sandboxes list    every sandbox under the org (keys.manage there) and your own: expiry, token, and
                    its own non-production lookups (they do not count toward the parent)
  sandboxes delete  removes one now (its token stops working); a CI job does this as its last step
  token             mints the agent token; --sandbox adds the sandbox, --ttl-hours sets a short life
                    for CI (1 to 720; default is --expires days, 30)`;

/** The POST /agents/tokens body of `agents token`. */
export function agentsTokenBody(a: Args, org: string | undefined): Record<string, unknown> {
  const name = a.pos[2] ?? str(a, "--name");
  if (!name) throw usage(AGENTS_HELP);
  const body: Record<string, unknown> = { name };
  if (has(a, "--sandbox")) body.sandbox = true;
  if (has(a, "--read-only")) body.readOnly = true;
  const days = str(a, "--expires");
  if (days) body.expiresInDays = Number(days);
  const hours = str(a, "--ttl-hours");
  if (hours !== undefined) {
    const n = Number(hours);
    if (!Number.isInteger(n) || n < 1 || n > 720)
      throw new CliError("--ttl-hours must be a whole number from 1 to 720", EXIT.USAGE);
    body.ttlHours = n;
  }
  if (org && body.sandbox) body.orgId = org;
  return body;
}

export async function agents(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const [, sub, verb] = a.pos;
  if (sub === "sandboxes" && (verb === "list" || verb === undefined))
    return c.mgmt("GET", "agents/sandboxes", { list: true });
  if (sub === "sandboxes" && verb === "delete") {
    const id = a.pos[3];
    if (!id) throw usage(AGENTS_HELP);
    return c.mgmt("DELETE", `agents/sandboxes/${encodeURIComponent(id)}`);
  }
  if (sub === "token")
    return c.mgmt("POST", "agents/tokens", { body: agentsTokenBody(a, e.ctx().org) });
  throw usage(AGENTS_HELP);
}

export const command: Command = {
  names: ["agents"],
  run: agents,
  summary: "sandboxes list|delete, token: agent sandboxes and their short-lived tokens",
  help: { agents: AGENTS_HELP },
  complete: { agents: ["sandboxes", "token"] },
};
