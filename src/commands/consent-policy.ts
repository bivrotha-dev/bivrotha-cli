import { CliError, EXIT, need, str, usage } from "../args.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const USE = `bivrotha consent resolve --country CA [--subdivision QC] [--property <id>] [--gpc] [--dnt] [--subject <id>]
bivrotha consent groups list
bivrotha consent settings history [--property <id>] [--limit n]
bivrotha consent settings show <n> [--property <id>] [--diff=<m>]
bivrotha consent settings activate <n> [--property <id>] [--note text] [--if-version v] [--dry-run]
  resolve: which region policy row applies to a place, the names tried in order, and what an event
    there keeps; --gpc / --dnt assume the signal, --subject reads that person's stored consent.
  groups list: the built-in region groups and your own, with the rows that use them.
  settings history|show|activate: the versions of the region policies (org-wide, or --property's);
    activate makes a version live as a new version; --dry-run only estimates how many of the last
    7 days' events would be handled differently.`;

const whole = /^[1-9]\d*$/;

/**
 * `consent resolve`, `consent groups list` and `consent settings history|show|activate` on the
 * management API (CS-7, CS-8, CS-9). Not a command of its own: `consent` (lookup.ts) passes the
 * sub-command here.
 */
export function consentPolicy(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const property = str(a, "--property") ?? e.ctx().property;
  const sub = a.pos[1];
  if (sub === "resolve") {
    const country = str(a, "--country");
    if (!country) throw usage(USE);
    return c.mgmt("GET", "consent/settings/resolve", {
      query: {
        country,
        subdivision: str(a, "--subdivision"),
        propertyId: property,
        subject: str(a, "--subject"),
        ...(a.flags.has("--gpc") ? { gpc: "1" } : {}),
        ...(a.flags.has("--dnt") ? { dnt: "1" } : {}),
      },
    });
  }
  if (sub === "groups") {
    if ((a.pos[2] ?? "list") !== "list") throw usage(USE);
    return c.mgmt("GET", "consent/region-groups");
  }
  if (sub !== "settings") throw usage(USE);
  const what = need(a, 2, USE);
  if (what === "history")
    return c.mgmt("GET", "consent/settings/versions", {
      query: { propertyId: property, limit: str(a, "--limit"), cursor: str(a, "--cursor") },
    });
  const n = need(a, 3, USE);
  if (!whole.test(n)) throw usage(`${USE}\n(n is a version number)`);
  if (what === "show")
    return c.mgmt("GET", `consent/settings/versions/${n}`, {
      query: { propertyId: property, diff: str(a, "--diff") },
    });
  if (what !== "activate") throw usage(USE);
  const ifVersion = str(a, "--if-version");
  if (ifVersion !== undefined && !/^\d+$/.test(ifVersion))
    throw new CliError("--if-version is the version number you read", EXIT.USAGE);
  const approval = str(a, "--approval");
  return c.mgmt("POST", `consent/settings/versions/${n}/activate`, {
    body: {
      propertyId: property ?? null,
      ...(str(a, "--note") ? { note: str(a, "--note") } : {}),
      ...(ifVersion === undefined ? {} : { ifVersion: Number(ifVersion) }),
    },
    ...(approval ? { headers: { "x-config-approval": approval } } : {}),
  });
}
