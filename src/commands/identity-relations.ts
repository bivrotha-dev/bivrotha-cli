import { need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";

const USE = `bivrotha identity relations list [--subject <id>] [--kind <kind>] [--limit <n>] [--cursor <c>]
bivrotha identity relations put <a> <b> --kind <kind> [--source <flow>] [--expires-at <time>]
bivrotha identity relations delete <a> <b> [--kind <kind>]
  Relate two people so their profiles never merge (MK-110). The kinds in the identity rules'
  neverMergeKinds (by default same_household, same_payment, same_device and same_address) stop every
  merge that would join them (an alias or login becomes a conflict, a manual merge or rekey is 409
  related_never_merge); any other kind is recorded and counted only. --source names the flow that
  recorded the relation; --expires-at (an RFC 3339 time in the future) ends it. The ids are account
  ids, anonymous ids or ext:<namespace>:<id>, never an email address. list is security data, sends
  purpose=security and pages with --limit (1 to 1000) and --cursor (the nextCursor of the page before).
  delete without --kind removes every kind of the pair.`;

/** `identity relations list|put|delete` on the management API (/identity/relations). */
export const command: Command = {
  names: ["identity"],
  when: (a) => a.pos[1] === "relations",
  summary: "`identity relations list|put|delete`: people whose profiles must never merge",
  complete: { identity: ["relations"] },
  help: { "identity relations": USE },
  async run(e) {
    const a = e.args;
    const sub = a.pos[2] ?? "list";
    const c = client(e.ctx(), e.fetch);
    const kind = str(a, "--kind");
    if (sub === "list")
      return c.mgmt("GET", "identity/relations", {
        query: {
          purpose: "security",
          subject: str(a, "--subject"),
          kind,
          limit: str(a, "--limit"),
          cursor: str(a, "--cursor"),
        },
      });
    const first = need(a, 3, USE);
    const second = need(a, 4, USE);
    if (sub === "put") {
      if (!kind) throw usage(`put needs --kind\n${USE}`);
      const source = str(a, "--source");
      const expiresAt = str(a, "--expires-at");
      return c.mgmt("PUT", "identity/relations", {
        body: {
          a: first,
          b: second,
          kind,
          ...(source === undefined ? {} : { source }),
          ...(expiresAt === undefined ? {} : { expiresAt }),
        },
      });
    }
    if (sub === "delete")
      return c.mgmt("DELETE", "identity/relations", { query: { a: first, b: second, kind } });
    throw usage(USE);
  },
};
