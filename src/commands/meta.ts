import { CliError, EXIT } from "../args.ts";
import type { Command } from "../command.ts";
import { errorText, exitFor } from "../http.ts";

const USAGE = `bivrotha meta outbound
  The addresses every outbound request of the platform (webhooks, alerts, destinations, feeds) comes
  from, the user agent of each and an announced change (published at least 30 days ahead; both lists
  are valid until it applies). GET /api/v1/meta/outbound-addresses; needs no login.
  -o json prints the whole answer; the table has one row per address.`;

interface Outbound {
  addresses: string[];
  userAgents: Record<string, string>;
  updatedAt: string | null;
  nextChange: { at: string; addresses: string[] } | null;
}

/** `meta outbound`: the public outbound-address list, so it works before `login`. */
export const command: Command = {
  names: ["meta"],
  summary: "where Bivrotha's outbound requests come from (`meta outbound`)",
  help: { meta: USAGE },
  async run(e) {
    if (e.args.pos[1] !== "outbound") throw new CliError(USAGE, EXIT.USAGE);
    const url = `${e.ctx().apiUrl}/api/v1/meta/outbound-addresses`;
    let res: Awaited<ReturnType<typeof e.fetch>>;
    try {
      res = await e.fetch(url, { headers: { "user-agent": "bivrotha-cli" } });
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      throw new CliError(`GET ${url}: ${why}`, EXIT.UNAVAILABLE);
    }
    const text = await res.text();
    if (!res.ok) {
      throw new CliError(`GET ${url}: ${errorText(res.status, text)}`, exitFor(res.status));
    }
    const o = JSON.parse(text) as Outbound;
    return {
      items: [
        ...o.addresses.map((address) => ({ address, applies: "now" })),
        ...(o.nextChange?.addresses ?? []).map((address) => ({
          address,
          applies: `from ${o.nextChange?.at}`,
        })),
      ],
      userAgents: o.userAgents,
      updatedAt: o.updatedAt,
      nextChange: o.nextChange,
    };
  },
};
