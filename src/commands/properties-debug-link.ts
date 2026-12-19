import { CliError, EXIT, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const USE = `bivrotha properties debug-link <property-id> [--ttl-seconds 600]
  Mints a signed link that opens the browser SDK's debug overlay on the property's site
  (POST /properties/{id}/debug-links). The overlay is off by default and \`?bv_debug=1\` alone does not
  open it. The link expires after --ttl-seconds (60 to 3600, default 600). Prints {url, token, expiresAt}.`;

/** `properties debug-link <id>`: POST /properties/{id}/debug-links; other `properties` words stay the resource. */
function debugLink(e: Env): Promise<unknown> {
  const a = e.args;
  const id = need(a, 2, USE);
  const ctx = e.ctx();
  if (!ctx.org)
    throw new CliError("an organization is needed: --org or `bivrotha login`", EXIT.USAGE);
  const raw = str(a, "--ttl-seconds");
  const ttl = raw === undefined ? undefined : Number(raw);
  if (ttl !== undefined && !(Number.isInteger(ttl) && ttl >= 60 && ttl <= 3600))
    throw usage(`${USE}\n  (--ttl-seconds must be a whole number from 60 to 3600)`);
  return client(ctx, e.fetch).mgmt("POST", `properties/${encodeURIComponent(id)}/debug-links`, {
    body: { orgId: ctx.org, ...(ttl === undefined ? {} : { ttlSeconds: ttl }) },
  });
}

export const command: Command = {
  names: ["properties", "property"],
  when: (a) => a.pos[1] === "debug-link",
  run: debugLink,
  summary: "properties debug-link <id>  a signed link that opens the SDK's debug overlay",
  help: { "debug-link": USE },
};
