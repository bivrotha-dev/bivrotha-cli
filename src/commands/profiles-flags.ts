import { has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";

const USE = `bivrotha profiles flags list <subject>
bivrotha profiles flags set <subject> <key> [--reason <text>]
bivrotha profiles flags corroborate <subject> <key> [--event-id <id>] [--all] [--reason <text>]
bivrotha profiles flags clear <subject> <key> [--reason <text>]
  Risk flags of one person (MK-102). set records an observed entry, corroborate confirms the newest
  observed entry (every one with --all; --event-id names the event that confirmed it), clear clears every
  entry of the key. Each sends PUT /v1/profiles/{subject}/flags/{key}, which queues the matching event
  (risk_flag_set, risk_flag_corroborated, risk_flag_cleared) under the purpose security, so it needs a
  property secret (BIVROTHA_API_KEY). list reads the risk_flags section with purpose=security. A key is
  inert until corroborated unless \`profiles flag-keys set <key> --inert false\`. The subject is
  account:<id> (or a bare account id) or anon:<id>.`;

const STATE: Record<string, string> = {
  set: "observed",
  corroborate: "corroborated",
  clear: "cleared",
};

const enc = encodeURIComponent;

/** `profiles flags list|set|corroborate|clear` on the edge (/v1/profiles/{subject}/flags/{key}). */
export const command: Command = {
  names: ["profiles"],
  when: (a) => a.pos[1] === "flags",
  summary: "`profiles flags list|set|corroborate|clear`: the risk flags of one person",
  complete: { profiles: ["flags"] },
  help: { "profiles flags": USE },
  async run(e) {
    const a = e.args;
    const sub = a.pos[2] ?? "list";
    const c = client(e.ctx(), e.fetch);
    const subject = need(a, 3, USE);
    if (sub === "list")
      return c.edge("GET", `v1/profiles/${enc(subject)}`, {
        query: { include: "risk_flags", purpose: "security" },
      });
    const state = STATE[sub];
    if (!state) throw usage(USE);
    const key = need(a, 4, USE);
    const eventId = str(a, "--event-id");
    const all = has(a, "--all");
    if (sub !== "corroborate" && (eventId !== undefined || all))
      throw usage(`--event-id and --all go with corroborate\n${USE}`);
    const reason = str(a, "--reason");
    return c.edge("PUT", `v1/profiles/${enc(subject)}/flags/${enc(key)}`, {
      body: {
        state,
        ...(eventId === undefined ? {} : { corroboratedByEventId: eventId }),
        ...(all ? { all: true } : {}),
        ...(reason === undefined ? {} : { reason }),
      },
    });
  },
};
