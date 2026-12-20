import { has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const PUSH_TOKENS_USE = `bivrotha profiles push-tokens <profileId>
bivrotha profiles push-tokens <profileId> --delete <deviceId>
  the push devices of a person: provider (apns, fcm, relay), deviceId, platform, state (subscribed,
  unsubscribed, invalid) and when the app last registered the token; the token itself is masked.
  A person with no subscribed device is skipped by a journey's push step (reason no_push_token).
  --delete removes one device; it is sent to again only after the app registers a token again.`;

const enc = encodeURIComponent;

/** `bivrotha profiles push-tokens <profileId> [--delete <deviceId>]` (IN-31). */
export async function pushTokens(e: Env): Promise<unknown> {
  const a = e.args;
  const id = need(a, 2, PUSH_TOKENS_USE);
  const c = client(e.ctx(), e.fetch);
  const path = `profiles/${enc(id)}/push-tokens`;
  if (has(a, "--delete")) {
    const device = str(a, "--delete");
    if (!device) throw usage(PUSH_TOKENS_USE);
    return c.mgmt("DELETE", `${path}/${enc(device)}`);
  }
  return c.mgmt("GET", path);
}

/**
 * Listed before `profile` (commands are tried in file-name order), so it takes only its own
 * sub-command and hands every other `profile` word on.
 */
export const command: Command = {
  names: ["profile", "profiles"],
  when: (a) => a.pos[1] === "push-tokens",
  run: pushTokens,
  help: { profile: PUSH_TOKENS_USE },
  complete: { profiles: ["push-tokens"] },
};
