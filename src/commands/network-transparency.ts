import { CliError, EXIT, str } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const NETWORK_LEDGER_HELP = `bivrotha network ledger [--from <date>] [--to <date>] [--property <id>]
  What crossed from your properties to the network, per UTC day and property (GET /network/ledger):
  the people who contributed, the interests written per taxonomy node (people are null under 10) and
  the events held back, by the gate that held them. --from and --to are UTC dates (YYYY-MM-DD, today,
  yesterday; default the last 7 days, at most 92).`;

export const NETWORK_CONTRIBUTIONS_HELP = `bivrotha network contributions <subject>
  What your org has put in the network view of one person (GET /network/contributions): each
  interest with its weight, when, the event that wrote it and the purposes it was processed under,
  and whether the lookalike pool holds a row. Every call is written to the data log.`;

const DAY = /^(\d{4}-\d{2}-\d{2}|today|yesterday)$/;

/** `bivrotha network ledger`: GET /network/ledger. */
export async function networkLedger(e: Env): Promise<unknown> {
  const from = str(e.args, "--from");
  const to = str(e.args, "--to");
  for (const [flag, v] of [
    ["--from", from],
    ["--to", to],
  ] as const)
    if (v !== undefined && !DAY.test(v))
      throw new CliError(`${flag} must be a UTC date, YYYY-MM-DD`, EXIT.USAGE);
  const property = str(e.args, "--property");
  return client(e.ctx(), e.fetch).mgmt("GET", "network/ledger", {
    query: {
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(property ? { propertyId: property } : {}),
    },
  });
}

/** `bivrotha network contributions <subject>`: GET /network/contributions. */
export async function networkContributions(e: Env): Promise<unknown> {
  const subject = e.args.pos[2];
  if (!subject) throw new CliError("usage: bivrotha network contributions <subject>", EXIT.USAGE);
  return client(e.ctx(), e.fetch).mgmt("GET", "network/contributions", { query: { subject } });
}

export const command: Command = {
  names: ["network"],
  // `network status|coverage` stay with the network command, `received` with its own
  when: (a) => a.pos[1] === "ledger" || a.pos[1] === "contributions",
  run: (e) => (e.args.pos[1] === "ledger" ? networkLedger(e) : networkContributions(e)),
  summary:
    "network ledger | contributions <subject>: what crossed to the network, and what was held back",
  complete: { network: ["ledger", "contributions"] },
};
