import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { readBody } from "../resources.ts";
import type { Env } from "./env.ts";

export const LEAK_HELP = `bivrotha security report-leak <value> --found-at <url> [--org <id>]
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

export const VAULT_HELP = `bivrotha security vault-key
bivrotha security vault-key set --data '{"wrapUrl":"https://...","unwrapUrl":"https://...","credential":"..."}'
bivrotha security vault-key revoke [--release]
  Enterprise: the key your emails and phone numbers are sealed under, held by your own key service.
  The vault posts {keyRef, key} to wrapUrl and {keyRef, wrapped} to unwrapUrl (https, public hosts);
  credential is a bearer token, or a PEM bundle (certificate and private key) for mutual TLS.
  set wraps and unwraps a test key first and saves nothing when that fails. The credential is
  stored sealed and never printed.
  revoke: the vault stops using the key and what it seals for the org answers 503 vault_key_unavailable.
  --release also returns the org to the platform keyring; refused while identifiers are still
  sealed under your key.`;

export const SECURITY_HELP = `${LEAK_HELP}\n\n${VAULT_HELP}`;

/** `security report-leak`: POST /security/leak-reports. */
async function reportLeak(e: Env): Promise<unknown> {
  const a = e.args;
  const token = need(a, 2, LEAK_HELP);
  const foundAt = str(a, "--found-at");
  const ctx = e.ctx();
  if (!foundAt || !ctx.org) throw usage(LEAK_HELP);
  const r = (await client(ctx, e.fetch).mgmt("POST", "security/leak-reports", {
    body: { orgId: ctx.org, token, foundAt },
  })) as { action?: string };
  if (r.action === "none")
    throw new CliError("not a live credential of this org: nothing changed", EXIT.NOT_FOUND);
  return r;
}

/** `security vault-key [set|revoke]` on the management API (GET/PUT/DELETE /security/vault-key). */
function vaultKey(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const sub = a.pos[2];
  if (!sub) return c.mgmt("GET", "security/vault-key");
  if (sub === "set") {
    const body = readBody(a);
    if (!Object.keys(body).length) throw usage(VAULT_HELP);
    return c.mgmt("PUT", "security/vault-key", { body: { ...body, orgId: c.ctx.org } });
  }
  if (sub === "revoke") {
    return c.mgmt("DELETE", "security/vault-key", {
      query: has(a, "--release") ? { release: "true" } : {},
    });
  }
  throw usage(VAULT_HELP);
}

export async function security(e: Env): Promise<unknown> {
  const sub = e.args.pos[1];
  if (sub === "report-leak") return reportLeak(e);
  if (sub === "vault-key") return vaultKey(e);
  throw usage(SECURITY_HELP);
}

export const command: Command = {
  names: ["security"],
  run: security,
  summary:
    "security report-leak|vault-key: report a leaked credential and revoke it, or manage the Enterprise customer-managed key",
  help: { security: SECURITY_HELP },
  complete: { security: ["report-leak", "vault-key"] },
};
