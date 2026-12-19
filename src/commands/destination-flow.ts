import { str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { readBody } from "../resources.ts";
import type { Env } from "./env.ts";

export const DEST_FLOW_HELP = `bivrotha destinations data-flow [<id>] [--from <date>] [--to <date>] [--group <id>] [--format json|csv|md]
bivrotha destinations create --group <id> [--group-match event|member|either] [--data '{...}' | --file f]
bivrotha destinations connect --group <id> --url <returnUrl> [--catalog a,b]
  data-flow: what a destination received (IN-95): events sent per consent purpose (with receipts),
    per country and per field name, with the vendor and its role. Field names only, never a value.
    --from and --to (exclusive) are dates, default the last 30 days; --format csv prints one row per
    field, md an appendix for a record of processing. Without <id> it covers every destination of
    the organization, or of one group with --group. The record starts at recordingSince.
  create --group: the generic create, with the new destination put in a group (IN-94); --group-match is
    how an event belongs to the group (default event). The group is fixed at creation.
  connect: prints a single-use link, valid 15 minutes, where the tenant of a group enters their own
    keys and creates the destination under that group; they land on --url afterwards.`;

const MATCHES = new Set(["event", "member", "either"]);
const FORMATS = new Set(["json", "csv", "md"]);

/** `destinations data-flow|connect`: the data-flow record and hosted connect sessions (IN-95, IN-94). */
export function destinationFlow(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  if (a.pos[1] === "connect") {
    const groupId = str(a, "--group");
    const returnUrl = str(a, "--url");
    if (!groupId || !returnUrl)
      throw usage("bivrotha destinations connect --group <id> --url <returnUrl>");
    const catalog = str(a, "--catalog");
    return c.mgmt("POST", "destinations/connect-sessions", {
      body: {
        groupId,
        returnUrl,
        ...(catalog ? { catalogIds: catalog.split(",").filter(Boolean) } : {}),
      },
    });
  }
  if (a.pos[1] === "create") {
    const groupId = str(a, "--group");
    const match = str(a, "--group-match");
    if (match && !MATCHES.has(match)) throw usage("--group-match event|member|either");
    if (match && !groupId) throw usage("--group-match needs --group <id>");
    return c.mgmt("POST", "destinations", {
      body: {
        ...readBody(a),
        ...(groupId ? { groupId } : {}),
        ...(match ? { groupMatch: match } : {}),
      },
    });
  }
  const format = str(a, "--format") ?? "json";
  if (!FORMATS.has(format)) throw usage("--format json|csv|md");
  const query = {
    from: str(a, "--from"),
    to: str(a, "--to"),
    format: format === "json" ? undefined : format,
  };
  const id = a.pos[2];
  if (id) return c.mgmt("GET", `destinations/${encodeURIComponent(id)}/data-flow`, { query });
  const group = str(a, "--group");
  return c.mgmt("GET", "destinations/data-flow", {
    query: { ...query, ...(group ? { "filter[groupId]": group } : {}) },
  });
}

export const command: Command = {
  names: ["destinations", "destination", "dest"],
  when: (a) =>
    a.pos[1] === "data-flow" ||
    a.pos[1] === "connect" ||
    (a.pos[1] === "create" && str(a, "--group") !== undefined),
  run: destinationFlow,
  summary: "data-flow|connect: what a destination received, and a hosted link to connect one",
  help: { destinations: DEST_FLOW_HELP },
  complete: { destinations: ["data-flow", "connect"] },
};
