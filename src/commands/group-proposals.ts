import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { resource } from "../resources/group-proposals.ts";
import { runResource } from "../resources.ts";
import type { Env } from "./env.ts";

export const GROUP_PROPOSALS_HELP = `bivrotha group proposals list [--kind household] [--status proposed|accepted|dismissed|all] [--limit n] [--cursor c]
bivrotha group proposals accept <id> [--group-id g]
bivrotha group proposals dismiss <id>
  People who share a postal address or a payment fingerprint, proposed as a group (a household).
  Off until the org turns groupProposals.household.enabled on. accept makes an ordinary group of the
  proposal's kind (--group-id, else <kind>:<12 characters of the id>) with the members that still allow
  personalization; dismiss keeps the proposal so the same people at the same value are not proposed again.
  The shared value is never shown.`;

/** `bivrotha group proposals <verb>`: the group-proposals resource under a second name. */
export function proposals(e: Env): Promise<unknown> {
  const a = e.args;
  return runResource(client(e.ctx(), e.fetch), resource, {
    ...a,
    pos: ["group-proposals", ...a.pos.slice(2)],
  });
}

export const command: Command = {
  names: ["group"],
  when: (a) => a.pos[1] === "proposals",
  run: proposals,
  summary:
    "group proposals list|accept|dismiss: households proposed from a shared address or payment method",
  help: { group: GROUP_PROPOSALS_HELP },
  complete: { group: ["proposals"] },
};
