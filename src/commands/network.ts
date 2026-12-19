import { str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { explicitMode } from "../output.ts";
import type { Env } from "./env.ts";

export const NETWORK_HELP = `bivrotha network status
bivrotha network coverage [--property <id>]
  status: the org's sharing mode and, for each property, why nothing is shared (its blockers,
    each with a fix). A property with no blockers shares. Codes: docs/network.md#network-blockers.
    With --json, --output json or yaml the whole answer of GET /network is printed.
  coverage: the consent scopes your enabled features need, the ones your banner offered in the
    last 30 days and the ones it never offered (GET /consent/coverage).`;

type Blocker = { code: string; message: string; fix: string };
type Status = {
  orgMode: string;
  blockers?: Blocker[];
  properties: {
    propertyId: string;
    domains: string[];
    sharingMode: string;
    blockers?: Blocker[];
  }[];
};

/** One row per blocker (a property with none gets one row saying so), so the table reads top down. */
export function blockerRows(s: Status) {
  const row = (scope: string, mode: string, b?: Blocker) => ({
    property: scope,
    mode,
    blocker: b?.code ?? "none",
    message: b?.message ?? "shares",
    fix: b?.fix ?? "",
  });
  return [
    ...(s.blockers ?? []).map((b) => row("(org)", s.orgMode, b)),
    ...s.properties.flatMap((p) => {
      const name = p.domains[0] ?? p.propertyId;
      return p.blockers?.length
        ? p.blockers.map((b) => row(name, p.sharingMode, b))
        : [row(name, p.sharingMode)];
    }),
  ];
}

/** `network status|coverage` on the management API (GET /network, GET /consent/coverage). */
export async function network(e: Env): Promise<unknown> {
  const a = e.args;
  const sub = a.pos[1] ?? "status";
  const c = client(e.ctx(), e.fetch);
  if (sub === "status") {
    const s = (await c.mgmt("GET", "network")) as Status;
    return explicitMode(a) && explicitMode(a) !== "table" ? s : blockerRows(s);
  }
  if (sub === "coverage") {
    const property = str(a, "--property");
    return c.mgmt("GET", "consent/coverage", { query: property ? { propertyId: property } : {} });
  }
  throw usage(NETWORK_HELP);
}

export const command: Command = {
  names: ["network"],
  run: network,
  summary:
    "status|coverage: why nothing is shared with the network, and which consent scopes your banner lacks",
  help: { network: NETWORK_HELP },
  complete: { network: ["status", "coverage"] },
};
