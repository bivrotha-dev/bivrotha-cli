import { CliError, EXIT, has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";

const USE = `bivrotha identity merges [--from <time>] [--to <time>] [--method <m>] [--source <s>] [--property <id>] [--reverted] [--limit <n>] [--cursor <c>]
bivrotha identity unmerge --from <time> --to <time> [--method <m>] [--source <s>] [--property <id>] [--limit <n>] [--apply]
  merges lists the merges of your identity graph, newest first. A time is RFC 3339 or a date (2026-12-19).
  --reverted lists the merges that were reversed instead of the active ones.
  --method is property_id, account_id, contact_token, tenant_contact, network_handoff, external_id or manual.
  --source is a property id, alias, api or network.
  unmerge reverses every active merge in the window, newest first. Without --apply it is a dry run: it
  counts the merges and the events that would move, and changes nothing. --from and --to are required
  and at most 31 days apart. A later event that carries both ids joins the profiles again.`;

/** The filters both commands take: the flag and the name the API knows it by. */
const FILTERS: [flag: string, key: string][] = [
  ["--method", "method"],
  ["--source", "source"],
  ["--property", "propertyId"],
];
/** The flags of `identity merges` that are sent as they are. */
const LIST: [flag: string, key: string][] = [
  ["--from", "from"],
  ["--to", "to"],
  ["--since", "since"],
  ["--limit", "limit"],
  ["--cursor", "cursor"],
  ...FILTERS,
];

/** `identity merges` and `identity unmerge` on the management API (/identity/merges, /identity/unmerge); other `identity ...` is the rules resource. */
export const command: Command = {
  names: ["identity"],
  when: (a) => a.pos[1] === "merges" || a.pos[1] === "unmerge",
  complete: { identity: ["merges", "unmerge"] },
  help: { "identity merges": USE, "identity unmerge": USE },
  summary: "identity merges, identity unmerge: find merges and reverse many at once",
  async run(e) {
    const a = e.args;
    const c = client(e.ctx(), e.fetch);
    const only = (flag: string) => str(a, flag);
    if (a.pos[1] === "merges") {
      const query: Record<string, string> = {};
      for (const [flag, key] of LIST) {
        const v = only(flag);
        if (v) query[key] = v;
      }
      if (has(a, "--reverted")) query.reverted = "true";
      return c.mgmt("GET", "identity/merges", { query });
    }
    const [from, to] = [only("--from"), only("--to")];
    if (!from || !to)
      throw new CliError(
        "identity unmerge needs --from and --to (at most 31 days apart)",
        EXIT.USAGE,
      );
    const filter: Record<string, string> = { from, to };
    for (const [flag, key] of FILTERS) {
      const v = only(flag);
      if (v) filter[key] = v;
    }
    const limit = only("--limit");
    const n = Number(limit);
    if (limit !== undefined && !(Number.isInteger(n) && n >= 1 && n <= 5000))
      throw usage(`--limit is a whole number from 1 to 5000\n${USE}`);
    return c.mgmt("POST", "identity/unmerge", {
      body: { filter, dryRun: !has(a, "--apply"), ...(limit ? { limit: n } : {}) },
    });
  },
};
