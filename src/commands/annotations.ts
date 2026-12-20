import { CliError, EXIT, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";

const KINDS = ["deploy", "incident", "campaign", "note"];

const USE = `bivrotha annotations create --kind deploy|incident|campaign|note --label <text> [--at <RFC 3339 time>] [--url <link>] [--ref <id>] [--property <id>]
bivrotha annotations list [--from <time>] [--to <time>] [--kind <kind>] [--property <id>]
bivrotha annotations delete <id>
  Marks on the analytics time axis (IN-80): a release, an incident, a campaign launch, a note. The
  series and time-grouped queries return the marks of their range as \`annotations\`, and the
  dashboards draw them as vertical lines. --at defaults to now; --ref is your own id of the mark (a
  deploy id): a second create with the same --ref returns the first mark, so a CI job can retry.
  A mark holds no personal data; the label is at most 200 characters.`;

/** `annotations create|list|delete` on the management API (/analytics/annotations). */
export const command: Command = {
  names: ["annotations"],
  summary:
    "`annotations create|list|delete`: marks (deploys, incidents) on the analytics time axis",
  complete: { annotations: ["create", "list", "delete"] },
  help: { annotations: USE },
  async run(e) {
    const a = e.args;
    const sub = a.pos[1] ?? "list";
    const c = client(e.ctx(), e.fetch);
    const property = str(a, "--property");
    if (sub === "list")
      return c.mgmt("GET", "analytics/annotations", {
        query: {
          from: str(a, "--from"),
          to: str(a, "--to"),
          kind: str(a, "--kind"),
          propertyId: property,
        },
      });
    if (sub === "delete")
      return c.mgmt("DELETE", `analytics/annotations/${encodeURIComponent(need(a, 2, USE))}`);
    if (sub !== "create") throw usage(USE);
    const kind = str(a, "--kind");
    const label = str(a, "--label");
    if (!kind || !KINDS.includes(kind)) throw usage(`--kind is one of ${KINDS.join(", ")}\n${USE}`);
    if (!label) throw usage(`--label is required\n${USE}`);
    const org = e.ctx().org;
    if (!org) throw new CliError("no org: pass --org or set one in the profile", EXIT.USAGE);
    const url = str(a, "--url");
    const ref = str(a, "--ref");
    return c.mgmt("POST", "analytics/annotations", {
      body: {
        orgId: org,
        kind,
        label,
        at: str(a, "--at") ?? new Date().toISOString(),
        ...(url === undefined ? {} : { url }),
        ...(ref === undefined ? {} : { ref }),
        ...(property === undefined ? {} : { propertyId: property }),
      },
    });
  },
};
