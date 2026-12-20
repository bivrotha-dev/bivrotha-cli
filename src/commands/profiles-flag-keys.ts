import { need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";

const USE = `bivrotha profiles flag-keys list
bivrotha profiles flag-keys set <key> [--inert true|false] [--description "..."]
bivrotha profiles flag-keys delete <key>
  The organization's risk flag keys (MK-102). Flags move with the events risk_flag_set,
  risk_flag_corroborated and risk_flag_cleared (purpose security). A key is inert until corroborated
  (the default): its observed entries stay on the profile but audiences, journeys and predictions
  read only corroborated and cleared ones; --inert false counts the first signal. delete makes the
  key inert again. Needs property.manage to change.`;

const bool = (v: string | undefined, flag: string): boolean | undefined => {
  if (v === undefined) return undefined;
  if (v !== "true" && v !== "false") throw usage(`${flag} is true or false`);
  return v === "true";
};

/** `profiles flag-keys list|set|delete` on the management API (/profiles/flag-keys). */
export const command: Command = {
  names: ["profiles"],
  when: (a) => a.pos[1] === "flag-keys",
  summary:
    "`profiles flag-keys list|set|delete`: which risk flag keys are inert until corroborated",
  complete: { profiles: ["flag-keys"] },
  help: { "profiles flag-keys": USE },
  async run(e) {
    const a = e.args;
    const sub = a.pos[2] ?? "list";
    const c = client(e.ctx(), e.fetch);
    if (sub === "list") return c.mgmt("GET", "profiles/flag-keys");
    const key = need(a, 3, USE);
    if (sub === "delete") return c.mgmt("DELETE", "profiles/flag-keys", { query: { key } });
    if (sub !== "set") throw usage(USE);
    const inert = bool(str(a, "--inert"), "--inert");
    const description = str(a, "--description");
    return c.mgmt("PUT", "profiles/flag-keys", {
      body: {
        key,
        ...(inert === undefined ? {} : { inert }),
        ...(description === undefined ? {} : { description }),
      },
    });
  },
};
