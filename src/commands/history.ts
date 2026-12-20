import { type Args, CliError, EXIT, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { listAll, listQuery } from "../resources.ts";
import type { Env } from "./env.ts";

export const HISTORY_HELP = `bivrotha history <kind> <id> [--limit n] [--sort f] [--all]
bivrotha history <kind> <id> <n> [--diff=<m>]
bivrotha revert <kind> <id> <n> [--approval=<approval id>] [--confirm-env prod]
  Version history of a configurable resource (OP-28): who changed it, when, which fields.
  <id> is the resource's config-as-code key: a flag is <propertyId>/<key> (a bare <key> uses
  --property), a property's consent / eventPolicy / sdkConfig / handoff its property id, identity
  rules "default", the others their name.
  history <kind> <id>        the versions, newest first (version 1 is the state before the first edit)
  history <kind> <id> <n>    one version with its value; --diff=<m> adds the changed fields since m
  revert <kind> <id> <n>     puts version n back through the resource's own write route with your
                             credentials (permissions, approvals and config locks apply); it is a
                             new version. --approval sends x-config-approval for a sensitive kind.
  kinds: flags, audiences, destinations (by id), consent, eventPolicy, sdkConfig, memberPolicy,
  recommendationSlots, computedTraits, connectors, handoff, journeys, schemas, identityRules,
  transformations`;

/** The resource's key as the API wants it: a bare flag key is prefixed with the property. */
function nameOf(e: Env, kind: string, id: string): string {
  if (kind === "flags" && !id.includes("/")) {
    const property = e.ctx().property;
    if (!property)
      throw new CliError(
        `flags are named <propertyId>/<key>: pass the full name or --property <id>`,
        EXIT.USAGE,
      );
    return `${property}/${id}`;
  }
  return id;
}

const path = (kind: string, name: string) =>
  `versions/${encodeURIComponent(kind)}/${encodeURIComponent(name)}`;

export function history(e: Env): Promise<unknown> | unknown {
  const a: Args = e.args;
  const kind = need(a, 1, "bivrotha history <kind> <id> [<n>]");
  const name = nameOf(e, kind, need(a, 2, "bivrotha history <kind> <id> [<n>]"));
  const c = client(e.ctx(), e.fetch);
  const n = a.pos[3];
  if (n !== undefined) {
    if (!/^[1-9]\d*$/.test(n))
      throw usage("bivrotha history <kind> <id> <n>: n is a version number");
    return c.mgmt("GET", `${path(kind, name)}/${n}`, { query: { diff: str(a, "--diff") } });
  }
  const q = listQuery(a);
  return a.flags.has("--all")
    ? listAll(c, path(kind, name), q, a, e.io.out)
    : c.mgmt("GET", path(kind, name), { query: q });
}

export function revert(e: Env): Promise<unknown> {
  const a: Args = e.args;
  const what = "bivrotha revert <kind> <id> <n>";
  const kind = need(a, 1, what);
  const name = nameOf(e, kind, need(a, 2, what));
  const n = need(a, 3, what);
  if (!/^[1-9]\d*$/.test(n)) throw usage(`${what}: n is a version number`);
  const approval = str(a, "--approval");
  const confirm = str(a, "--confirm-env");
  return client(e.ctx(), e.fetch).mgmt("POST", `${path(kind, name)}/${n}/revert`, {
    headers: {
      ...(approval ? { "x-config-approval": approval } : {}),
      ...(confirm ? { "x-confirm-environment": confirm } : {}),
    },
  });
}

export const command: Command[] = [
  {
    names: ["history"],
    run: history,
    summary: "history <kind> <id>: who changed a resource, when and which fields (OP-28)",
    help: { history: HISTORY_HELP },
  },
  {
    names: ["revert"],
    run: revert,
    summary: "revert <kind> <id> <n>: put an earlier version of a resource back (OP-28)",
    help: { revert: HISTORY_HELP },
  },
];
