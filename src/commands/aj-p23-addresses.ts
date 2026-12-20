import { need, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const ADDRESSES_USE = `bivrotha profiles addresses <profileId>
bivrotha profiles addresses <profileId> set <network> <id>
bivrotha profiles addresses <profileId> remove <network>
  the addresses of a person: where a destination that messages them directly (chat.telegram,
  the other chat destinations, webhook.notify) reaches them. List shows each handle's network and the last 4
  characters of its id, never the id. set stores the person's chat handle on a network (one per
  network; the id is a user id, chat id or @username) and replaces the one they had; remove deletes it.
  A destination gets an address only when its driver declares it needs the kind; a person with no
  handle is skipped with the reason no_chat_handle.`;

const enc = encodeURIComponent;

/** `bivrotha profiles addresses <profileId> [set <network> <id> | remove <network>]` (AJ-48). */
export async function addresses(e: Env): Promise<unknown> {
  const a = e.args;
  const id = need(a, 2, ADDRESSES_USE);
  const c = client(e.ctx(), e.fetch);
  const path = `profiles/${enc(id)}/addresses`;
  switch (a.pos[3]) {
    case undefined:
      return c.mgmt("GET", path);
    case "set": {
      const network = need(a, 4, ADDRESSES_USE);
      const value = need(a, 5, ADDRESSES_USE);
      return c.mgmt("PUT", path, { body: { kind: "chat_handle", network, id: value } });
    }
    case "remove":
      return c.mgmt("DELETE", `${path}/chat_handle/${enc(need(a, 4, ADDRESSES_USE))}`);
    default:
      throw usage(ADDRESSES_USE);
  }
}

/** Listed before `profile` (commands are tried in file-name order); it takes only its own sub-command. */
export const command: Command = {
  names: ["profile", "profiles"],
  when: (a) => a.pos[1] === "addresses",
  run: addresses,
  help: { profile: ADDRESSES_USE },
  complete: { profiles: ["addresses"] },
};
