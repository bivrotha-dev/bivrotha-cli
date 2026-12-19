import { need, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const IDENTITY_HELP = `bivrotha identity contacts <subject>
bivrotha identity contacts remove <subject> <id>
  The emails and phone numbers your events sent for a subject, masked (o***@example.com):
  no call returns the raw value. remove takes one off the subject by the id list printed (it
  stops resolving to that subject and the audit log records identity.contact_remove).
  To swap one for another, send the new one with "replaces" in an identify event.`;

/** `identity contacts [remove] <subject> [<id>]` on the management API (GET/DELETE /identity/contacts). */
export function identity(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  if (a.pos[1] !== "contacts") throw usage(IDENTITY_HELP);
  if (a.pos[2] === "remove") {
    const subject = need(a, 3, IDENTITY_HELP);
    const id = need(a, 4, IDENTITY_HELP);
    return c.mgmt("DELETE", `identity/contacts/${encodeURIComponent(id)}`, { query: { subject } });
  }
  return c.mgmt("GET", "identity/contacts", {
    query: { subject: need(a, 2, IDENTITY_HELP) },
  });
}

export const command: Command = {
  names: ["identity"],
  // `identity rules ...` and the other sub-commands stay with the identity-rules resource
  when: (a) => a.pos[1] === "contacts",
  run: identity,
  summary: "contacts [remove]: a subject's emails and phone numbers, masked",
  help: { identity: IDENTITY_HELP },
  complete: { identity: ["contacts"] },
};
