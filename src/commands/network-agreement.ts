import { CliError, EXIT, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";

const USE = `bivrotha legal sign network-agreement [--version <v>] [--name <signer>] [--signer-title=<t>] [--company=<c>]
  Signs the Network Participation Agreement for the org (owners; POST /legal/network-agreement). The
  text is at /docs/legal/network-participation-agreement. Without --version the current version is
  signed. Needed before a property can be set to network or collab sharing.
bivrotha legal network-agreement
  Shows the signatures, the current version and, while unsigned, the end of the grace period.`;

/** `legal sign network-agreement` and `legal network-agreement` (IN-93). */
export const command: Command = {
  names: ["legal"],
  // every other `legal ...` is the legal resource
  when: (a) =>
    (a.pos[1] === "sign" && a.pos[2] === "network-agreement") || a.pos[1] === "network-agreement",
  summary: "legal sign network-agreement: sign the Network Participation Agreement",
  help: { legal: USE },
  complete: { legal: ["sign", "network-agreement"] },
  run: async (e) => {
    const c = client(e.ctx(), e.fetch);
    if (e.args.pos[1] === "network-agreement") return c.mgmt("GET", "legal/network-agreement");
    const orgId = e.ctx().org;
    if (!orgId) throw new CliError("pass --org <id> or set BIVROTHA_ORG_ID", EXIT.USAGE);
    const version =
      str(e.args, "--version") ??
      ((await c.mgmt("GET", "legal/network-agreement")) as { currentVersion?: string })
        .currentVersion;
    if (!version) throw usage(USE);
    return c.mgmt("POST", "legal/network-agreement", {
      body: {
        orgId,
        version,
        signerName: str(e.args, "--name") ?? "",
        signerTitle: str(e.args, "--signer-title") ?? "",
        company: str(e.args, "--company") ?? "",
      },
    });
  },
};
