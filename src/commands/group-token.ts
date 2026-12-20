import { has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { readBody } from "../resources.ts";
import type { Env } from "./env.ts";

export const GROUP_TOKEN_HELP = `bivrotha group token <group> --scopes group:relationship,group:analytics [--ttl 900]
  Mint a short-lived read token bound to one group (POST /v1/group-tokens; needs the property secret
  and an org policy that is switched on). Scopes: group:read, group:relationship,
  group:relationship:write, group:analytics, group:audiences, group:recommend. --ttl is seconds
  (60..86400, default 900). Prints {token, group, scopes, expiresAt, requestId}.
bivrotha group policy get
bivrotha group policy set --data '{"enabled":true,"minCount":10,"maxTtlSeconds":3600}'
  What any group-bound token may see (GET|PUT /api/v1/group-tokens/policy). set replaces the policy;
  \`revokedBefore\` set to now revokes every outstanding token of the org.`;

/** `bivrotha group token <group>` and `bivrotha group policy get|set`. */
export async function groupToken(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  if (a.pos[1] === "policy") {
    const verb = a.pos[2] ?? "get";
    if (verb === "get") return c.mgmt("GET", "group-tokens/policy");
    if (verb === "set") return c.mgmt("PUT", "group-tokens/policy", { body: readBody(a) });
    throw usage(GROUP_TOKEN_HELP);
  }
  const group = need(a, 2, GROUP_TOKEN_HELP);
  const scopes = (str(a, "--scopes") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!scopes.length)
    throw usage("group token <group> --scopes group:relationship,group:analytics");
  const body: Record<string, unknown> = { group, scopes };
  if (has(a, "--ttl")) {
    const ttl = Number(str(a, "--ttl"));
    if (!Number.isInteger(ttl) || ttl < 60 || ttl > 86400)
      throw usage("--ttl is seconds, 60..86400");
    body.ttlSeconds = ttl;
  }
  return c.edge("POST", "v1/group-tokens", { body });
}

export const command: Command = {
  names: ["group", "groups"],
  when: (a) => a.pos[1] === "token" || a.pos[1] === "policy",
  run: groupToken,
};
