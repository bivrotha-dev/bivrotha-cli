import { CliError, EXIT, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";

const USE = `bivrotha identity conflicts [--since <time>] [--reason <r>] [--limit <n>] [--cursor <c>]
bivrotha identity frozen [--reviewed true|false] [--limit <n>] [--cursor <c>]
bivrotha identity review <subject> --action unfreeze|split|keep [--cap <2..1000>] [--merge <id>] [--note <text>]
  conflicts lists the merges the identity rules refused, newest first (default: the last 90 days).
  --reason is second_account, different_accounts, limit_reached, shared_device or conflict.
  frozen lists the profiles that hold more keys than their cap; a frozen profile takes no new keys and no merges.
  review decides one: unfreeze lifts the freeze and gives the profile its own --cap (default twice its keys, at
  least 100), split reverses --merge (default the newest merge the profile survived), keep leaves it frozen.`;

const FLAGS = {
  conflicts: ["--since", "--reason", "--limit", "--cursor"],
  frozen: ["--reviewed", "--limit", "--cursor"],
} as const;
const ACTIONS = ["unfreeze", "split", "keep"];

/** `identity conflicts|frozen|review` on the management API (/identity/conflicts, /identity/frozen, /identity/review). */
export const command: Command = {
  names: ["identity"],
  when: (a) => ["conflicts", "frozen", "review"].includes(a.pos[1] ?? ""),
  complete: { identity: ["conflicts", "frozen", "review"] },
  help: { "identity conflicts": USE, "identity frozen": USE, "identity review": USE },
  summary:
    "identity conflicts, identity frozen, identity review: refused merges and frozen profiles",
  async run(e) {
    const a = e.args;
    const c = client(e.ctx(), e.fetch);
    const verb = a.pos[1] as "conflicts" | "frozen" | "review";
    if (verb !== "review") {
      const query: Record<string, string> = {};
      for (const flag of FLAGS[verb]) {
        const v = str(a, flag);
        if (v) query[flag.slice(2)] = v;
      }
      return c.mgmt("GET", `identity/${verb}`, { query });
    }
    const subject = a.pos[2];
    const action = str(a, "--action");
    if (!subject || !action || !ACTIONS.includes(action))
      throw new CliError(
        `identity review needs a subject and --action unfreeze|split|keep\n${USE}`,
        EXIT.USAGE,
      );
    const num = (flag: string, min: number, max: number): number | undefined => {
      const v = str(a, flag);
      if (v === undefined) return undefined;
      const n = Number(v);
      if (!(v.trim() && Number.isInteger(n) && n >= min && n <= max))
        throw usage(`${flag} is a whole number from ${min} to ${max}\n${USE}`);
      return n;
    };
    const cap = num("--cap", 2, 1000);
    const mergeId = num("--merge", 0, Number.MAX_SAFE_INTEGER);
    if (cap !== undefined && action !== "unfreeze")
      throw usage(`--cap goes with --action unfreeze\n${USE}`);
    if (mergeId !== undefined && action !== "split")
      throw usage(`--merge goes with --action split\n${USE}`);
    const note = str(a, "--note");
    return c.mgmt("POST", "identity/review", {
      body: {
        subject,
        action,
        ...(cap !== undefined ? { cap } : {}),
        ...(mergeId !== undefined ? { mergeId } : {}),
        ...(note ? { note } : {}),
      },
    });
  },
};
