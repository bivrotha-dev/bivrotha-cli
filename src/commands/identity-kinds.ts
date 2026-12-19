import { CliError, EXIT, has, need, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { readBody } from "../resources.ts";

const USE = `bivrotha identity kinds list
bivrotha identity kinds get <name>
bivrotha identity kinds set <name> [--data '{"mayMerge":true,"verifiedOnly":true,"limitPerProfile":1,"normalize":"exact"}']
bivrotha identity kinds delete <name> [--force]
  Your own identifier kinds (member_id, chat_id...). They apply to later events only.
  delete is refused while ids of the kind are stored; --force removes the kind anyway (the ids stay).`;

/** `identity kinds list|get|set|delete` on the management API (/identity/kinds); other `identity ...` is the rules resource. */
export const command: Command = {
  names: ["identity"],
  when: (a) => a.pos[1] === "kinds",
  complete: { identity: ["kinds"] },
  help: { "identity kinds": USE },
  async run(e) {
    const a = e.args;
    const sub = a.pos[2] ?? "list";
    const c = client(e.ctx(), e.fetch);
    if (sub === "list") return c.mgmt("GET", "identity/kinds");
    const name = need(a, 3, USE);
    if (sub === "get") {
      const j = (await c.mgmt("GET", "identity/kinds")) as { kinds?: { name: string }[] } | null;
      const hit = (j?.kinds ?? []).find((k) => k.name === name);
      if (!hit) throw new CliError(`identity kind "${name}" not found`, EXIT.NOT_FOUND);
      return hit;
    }
    if (sub === "set") return c.mgmt("PUT", "identity/kinds", { body: { ...readBody(a), name } });
    if (sub === "delete")
      return c.mgmt("DELETE", "identity/kinds", {
        query: { name, ...(has(a, "--force") ? { force: "1" } : {}) },
      });
    throw usage(USE);
  },
};
