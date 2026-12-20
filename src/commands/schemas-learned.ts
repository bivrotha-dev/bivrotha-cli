import { has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";

const USAGE = `bivrotha schemas learned [--property id] [--event name]
bivrotha schemas approve <event> [--version n] [--property id] [--keep-on-property] [--reject]
  Learn mode (EV-61). \`learned\` lists the schemas the platform inferred from the events it saw
  (GET /learn): per draft the number of events behind it and, per field, its type, whether every
  event carried it and in how many. Only names, types and counts are kept, never a value.
  \`approve\` makes a draft the event's schema (POST /learn; the Growth plan, and a name outside the
  standard vocabulary counts toward the plan's custom-schema limit). A draft learned on a property
  becomes an org-wide schema unless --keep-on-property. --reject discards the draft instead, so the
  name can be learned again. --version is the draft's major (default 1).`;

/** `schemas learned` and `schemas approve <event>`: learn mode drafts. Every other `schemas ...` is the schemas resource. */
export const command: Command = {
  names: ["schemas"],
  when: (a) => a.pos[1] === "learned" || a.pos[1] === "approve",
  help: { "schemas learned": USAGE, "schemas approve": USAGE },
  complete: { schemas: ["learned", "approve"] },
  run(e) {
    const a = e.args;
    const c = client(e.ctx(), e.fetch);
    if (a.pos[1] === "learned")
      return c.mgmt("GET", "learn", { query: { propertyId: e.ctx().property, event: str(a, "--event") } });
    const eventName = a.pos[2];
    if (!eventName) throw usage(USAGE);
    const version = Number(str(a, "--version") ?? 1);
    if (!Number.isInteger(version) || version < 1) throw usage("--version is the draft's major, 1 or more");
    return c.mgmt("POST", "learn", {
      body: {
        eventName,
        version,
        ...(e.ctx().property ? { propertyId: e.ctx().property } : {}),
        ...(has(a, "--keep-on-property") ? { promoteTo: "property" } : {}),
        ...(has(a, "--reject") ? { reject: true } : {}),
      },
    });
  },
};
