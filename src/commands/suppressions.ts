import { CliError, EXIT, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";

const enc = encodeURIComponent;
const CHANNELS = ["email", "sms", "push", "chat", "in_app", "ads", "all"];

const USAGE = `bivrotha suppressions list <channel> [--reason <reason>] [--query <address|number|key>] [--limit <n>]
bivrotha suppressions check <channel> <subject>
bivrotha suppressions add <channel> <subject>... [--reason <reason>] [--note <text>] [--expires-at <time>]
bivrotha suppressions remove <channel> <subject>...
  A suppression list holds the people no message on a channel may reach (${CHANNELS.join(", ")}; all
  blocks every channel). Subjects are e-mail addresses, phone numbers (E.164), hashed_email:<sha256>,
  hashed_phone:<sha256> or subject keys; an address or number is hashed and never stored, and the list
  shows hashes only. Reasons: manual (default), hard_bounce, spam_complaint, unsubscribed,
  invalid_address, legal. add and remove take up to 1,000 subjects. Reading needs data.read, changing
  needs property.manage.`;

/** `suppressions list|check|add|remove <channel>`; any other word goes to the management resource. */
export const command: Command = {
  names: ["suppressions", "suppression"],
  when: (a) => ["list", "check", "add", "remove"].includes(a.pos[1] ?? ""),
  summary: "`suppressions list|check|add|remove <channel> ...`",
  help: { suppressions: USAGE },
  complete: { suppressions: ["list", "check", "add", "remove"] },
  async run(e) {
    const a = e.args;
    const op = a.pos[1];
    const channel = need(a, 2, USAGE);
    if (!CHANNELS.includes(channel)) throw new CliError(`unknown channel ${channel}`, EXIT.USAGE);
    const c = client(e.ctx(), e.fetch);
    const base = `suppressions/${enc(channel)}`;
    const subjects = a.pos.slice(3);
    if (op === "list")
      return c.mgmt("GET", base, {
        query: {
          ...(str(a, "--reason") ? { reason: str(a, "--reason") as string } : {}),
          ...(str(a, "--query") ? { q: str(a, "--query") as string } : {}),
          ...(str(a, "--limit") ? { limit: str(a, "--limit") as string } : {}),
        },
      });
    if (op === "check") {
      if (subjects.length !== 1) throw usage(USAGE);
      return c.mgmt("GET", `${base}/${enc(subjects[0] as string)}`);
    }
    if (!subjects.length) throw usage(USAGE);
    if (op === "remove") return c.mgmt("PUT", base, { body: { remove: subjects } });
    const reason = str(a, "--reason");
    const note = str(a, "--note");
    const expiresAt = str(a, "--expires-at");
    return c.mgmt("PUT", base, {
      body: {
        add: subjects.map((subject) => ({
          subject,
          ...(reason ? { reason } : {}),
          ...(note ? { note } : {}),
          ...(expiresAt ? { expiresAt } : {}),
        })),
      },
    });
  },
};
