import { CliError, EXIT, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";

const USE = `bivrotha integrations verify <id> [--source <sourceKey>]
  verify: the conformance ping for an integration that posts signed envelopes: the envelope to sign with
  the source's signing secret and post to its ingest URL, and whether a ping has already passed.
  Every other \`integrations ...\` (list, get, ...) is the integrations resource.`;

/**
 * `integrations verify <id> [--source <sourceKey>]` (POST /integrations/{id}/verify, IN-Q6). The rest of
 * `integrations` is the management resource, so this only takes the `verify` sub-command.
 */
export const command: Command = {
  names: ["integrations", "integration"],
  when: (a) => a.pos[1] === "verify",
  summary: "integrations verify <id>: the conformance ping for a signed-envelope integration",
  run: (e) => {
    const ctx = e.ctx();
    const id = need(e.args, 2, USE);
    if (!ctx.org)
      throw new CliError(
        "integrations verify needs an org: pass --org or set BIVROTHA_ORG",
        EXIT.USAGE,
      );
    const source = str(e.args, "--source");
    if (e.args.pos.length > 3) throw usage(USE);
    return client(ctx, e.fetch).mgmt("POST", `integrations/${encodeURIComponent(id)}/verify`, {
      body: { orgId: ctx.org, ...(source ? { sourceKey: source } : {}) },
    });
  },
};
