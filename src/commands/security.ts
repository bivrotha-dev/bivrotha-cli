import { has, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { readBody } from "../resources.ts";
import type { Env } from "./env.ts";

export const SECURITY_HELP = `bivrotha security vault-key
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

/** `security vault-key [set|revoke]` on the management API (GET/PUT/DELETE /security/vault-key). */
export function security(e: Env): Promise<unknown> {
  const a = e.args;
  if (a.pos[1] !== "vault-key") throw usage(SECURITY_HELP);
  const c = client(e.ctx(), e.fetch);
  const sub = a.pos[2];
  if (!sub) return c.mgmt("GET", "security/vault-key");
  if (sub === "set") {
    const body = readBody(a);
    if (!Object.keys(body).length) throw usage(SECURITY_HELP);
    return c.mgmt("PUT", "security/vault-key", { body: { ...body, orgId: c.ctx.org } });
  }
  if (sub === "revoke") {
    return c.mgmt("DELETE", "security/vault-key", {
      query: has(a, "--release") ? { release: "true" } : {},
    });
  }
  throw usage(SECURITY_HELP);
}

export const command: Command = {
  names: ["security"],
  run: security,
  summary: "vault-key [set|revoke]: the Enterprise customer-managed key for emails and phone numbers",
  help: { security: SECURITY_HELP },
  complete: { security: ["vault-key"] },
};
