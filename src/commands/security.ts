import { CliError, EXIT, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const SECURITY_HELP = `bivrotha security report-leak <value> --found-at <url> [--org <id>]
  Report a leaked credential of your org (a key, access token, SCIM token, webhook or source
  signing secret, relay URL token, feed hook token, share link or invitation) and act on it now.
  The kind comes from the prefix. Prints {kind, action, foundAt}; action is one of
    revoked    the credential no longer works
    rotated    a signing secret or hook token was replaced (read a new secret with
               \`bivrotha webhooks rotate-secret <id>\`)
    unshared   the report or dashboard is no longer shared
    reported   a visitor token or public key: noted only
    none       not a credential of this org, or not live: nothing changed
  Exit code 4 (not found) when the action is none.`;

/** `security report-leak`: POST /security/leak-reports. */
export async function security(e: Env): Promise<unknown> {
  const a = e.args;
  if (need(a, 1, SECURITY_HELP) !== "report-leak") throw usage(SECURITY_HELP);
  const token = need(a, 2, SECURITY_HELP);
  const foundAt = str(a, "--found-at");
  const ctx = e.ctx();
  if (!foundAt || !ctx.org) throw usage(SECURITY_HELP);
  const r = (await client(ctx, e.fetch).mgmt("POST", "security/leak-reports", {
    body: { orgId: ctx.org, token, foundAt },
  })) as { action?: string };
  if (r.action === "none")
    throw new CliError("not a live credential of this org: nothing changed", EXIT.NOT_FOUND);
  return r;
}

export const command: Command = {
  names: ["security"],
  run: security,
  summary:
    "security report-leak          report a leaked credential and revoke, rotate or unshare it",
  help: { security: SECURITY_HELP },
  complete: { security: ["report-leak"] },
};
