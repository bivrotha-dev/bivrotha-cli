import { CliError, EXIT, str } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const NETWORK_SIZE_HELP = `bivrotha network size
  Members, people with network consent in the last 30 days (whole network and per niche) and the
  share of first sessions that carried a network interest (GET /network/size).
bivrotha network statement --subject <id>
  One person's network consent, what left to the network and what came back (GET /network/statement).`;

/** `bivrotha network size|statement`. */
export async function networkSizeCommand(e: Env): Promise<unknown> {
  const api = client(e.ctx(), e.fetch);
  if (e.args.pos[1] === "size") return api.mgmt("GET", "network/size");
  const subject = str(e.args, "--subject");
  if (!subject) throw new CliError("--subject is required", EXIT.USAGE);
  return api.mgmt("GET", "network/statement", { query: { subject } });
}

export const command: Command = {
  names: ["network"],
  when: (a) => a.pos[1] === "size" || a.pos[1] === "statement",
  run: networkSizeCommand,
  summary: "network size and statement",
  help: { network: NETWORK_SIZE_HELP },
  complete: { network: ["size", "statement"] },
};
