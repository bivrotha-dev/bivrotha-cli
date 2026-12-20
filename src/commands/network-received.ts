import { CliError, EXIT, str } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const NETWORK_RECEIVED_HELP = `bivrotha network received [--days 30] [--property <id>]
  What the org received from the network (GET /network/received): profiles and first sessions that
  carry an interest only the network backs, profiles per branch (under 50 is null), and the values
  your own lists, or other members' lists, left out. --days is 1 to 90 (default 30); --property
  narrows the first-session and dropped counts to one property.`;

/** `bivrotha network received`: GET /network/received. */
export async function networkReceived(e: Env): Promise<unknown> {
  const days = str(e.args, "--days");
  const n = Number(days);
  if (days !== undefined && (days.trim() === "" || !Number.isInteger(n) || n < 1 || n > 90))
    throw new CliError("--days must be an integer from 1 to 90", EXIT.USAGE);
  const property = str(e.args, "--property");
  return client(e.ctx(), e.fetch).mgmt("GET", "network/received", {
    query: { ...(days ? { days } : {}), ...(property ? { propertyId: property } : {}) },
  });
}

export const command: Command = {
  names: ["network"],
  // `network status|coverage` stay with the network command
  when: (a) => a.pos[1] === "received",
  run: networkReceived,
  summary: "network received: what the org received from the network",
  help: { network: NETWORK_RECEIVED_HELP },
  complete: { network: ["received"] },
};
