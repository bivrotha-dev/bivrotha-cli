import { CliError, EXIT, has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { readBody } from "../resources.ts";

const USE = `bivrotha identity rules preview -f <rules.json> [--days <1..90>]
bivrotha identity rules reapply [--days <1..3650>] [--limit <1..10000>] [--execute]
  preview shows what the rules in the file ({"priority": [...], "limits": {...}}) would have done to
  the merges and refused links of the last --days days (default 30): how many merges they would not
  have made and how many refused links they would have made, with up to 20 samples of each. Nothing
  is saved. Limits are checked against each profile as it is now.
  reapply works on the ACTIVE rules (save them first with \`bivrotha rules update\`). Without --execute
  it only counts the existing merges those rules forbid. With --execute it starts a job that splits
  them, newest first (at most --limit, default 1000), and prints the job id; follow it with
  \`bivrotha jobs get <id>\`. It only splits and never merges, and a bulk split cannot be undone:
  the same people join again on their next event, if the rules allow it.`;

const whole = (a: Parameters<typeof str>[0], flag: string, min: number, max: number) => {
  const raw = str(a, flag);
  if (raw === undefined) {
    if (has(a, flag)) throw usage(`${flag} needs a value\n${USE}`);
    return undefined;
  }
  const n = Number(raw);
  if (!(raw.trim() && Number.isInteger(n) && n >= min && n <= max))
    throw usage(`${flag} is a whole number from ${min} to ${max}\n${USE}`);
  return n;
};

/** `identity rules preview|reapply` on the management API; `identity rules` alone is the rules resource. */
export const command: Command = {
  names: ["identity"],
  when: (a) => a.pos[1] === "rules" && (a.pos[2] === "preview" || a.pos[2] === "reapply"),
  complete: { identity: ["rules"] },
  help: { "identity rules": USE },
  summary:
    "identity rules preview, identity rules reapply: see what rules would change, split merges",
  async run(e) {
    const a = e.args;
    const c = client(e.ctx(), e.fetch);
    const days = whole(a, "--days", 1, a.pos[2] === "preview" ? 90 : 3650);
    if (a.pos[2] === "preview") {
      // -f is --file's short form (the usage line says -f)
      const short = str(a, "-f");
      const withFile = short ? { ...a, flags: new Map(a.flags).set("--file", short) } : a;
      if (!str(withFile, "--file") && !str(a, "--data"))
        throw new CliError("identity rules preview needs -f <rules.json>", EXIT.USAGE);
      const { priority, limits } = readBody(withFile);
      if (!Array.isArray(priority))
        throw new CliError("the rules file needs a priority array", EXIT.USAGE);
      return c.mgmt("POST", "identity/rules/preview", {
        body: { priority, limits: limits ?? {}, ...(days ? { days } : {}) },
      });
    }
    const limit = whole(a, "--limit", 1, 10_000);
    return c.mgmt("POST", "identity/rules/reapply", {
      body: {
        dryRun: !has(a, "--execute"),
        ...(days ? { days } : {}),
        ...(limit ? { limit } : {}),
      },
    });
  },
};
