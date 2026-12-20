import { str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";

const REASONS = ["poisoning", "scraping", "consent", "content", "other"];
const USE = `bivrotha network report (--domain <site> | --subject-org=<org id>) --reason poisoning|scraping|consent|content|other [--description <text>]
  Reports another network member (POST /network/reports); the details are at most 2000 characters.
bivrotha network reports
  Lists the reports your org made, with status and outcome (GET /network/reports).`;

/** `network report` and `network reports` (IN-93). */
export const command: Command = {
  names: ["network"],
  // every other `network ...` is the network resource
  when: (a) => a.pos[1] === "report" || a.pos[1] === "reports",
  summary: "network report: report another network member",
  help: { network: USE },
  complete: { network: ["report", "reports"] },
  run: (e) => {
    const c = client(e.ctx(), e.fetch);
    if (e.args.pos[1] === "reports") return c.mgmt("GET", "network/reports");
    const domain = str(e.args, "--domain");
    const org = str(e.args, "--subject-org");
    const reason = str(e.args, "--reason");
    if ((domain === undefined) === (org === undefined) || !reason || !REASONS.includes(reason))
      throw usage(USE);
    return c.mgmt("POST", "network/reports", {
      body: {
        subject: domain !== undefined ? { domain } : { orgId: org },
        reason,
        details: str(e.args, "--description") ?? "",
      },
    });
  },
};
