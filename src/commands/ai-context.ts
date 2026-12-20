import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const PROFILE_CONTEXT_HELP = `bivrotha profile context <subject> [--purpose personalization|recommendations|security] [--max-tokens 64..4000] [--topics a,b] [--locale en] [--format both|text|json]
  The person's profile shaped for a model prompt (GET /profiles/context): a few plain sentences and
  facts marked stated, inferred or observed, bounded by --max-tokens (default 400), never an
  identifier. The person must have granted the purpose and ai_assist; without them it prints
  access.allowed false and access.missing. --purpose security needs no grant and prints the risk
  block alone (level, banded facts, cautions for whoever drafts the reply). --topics keeps only
  sizes, brands, categories, budget, condition, interests, recent, lifecycle, computed, risk.
  version is stable while the context is equal.`;

const TOPICS = [
  "sizes",
  "brands",
  "categories",
  "budget",
  "condition",
  "interests",
  "recent",
  "lifecycle",
  "computed",
  "risk",
];

/** `profile context <subject>` on the management API (MK-90, MK-96). */
export function profileContext(e: Env): Promise<unknown> {
  const a = e.args;
  if (has(a, "--help", "-h")) return Promise.resolve(PROFILE_CONTEXT_HELP);
  const subject = need(a, 2, PROFILE_CONTEXT_HELP);
  // args.ts reads a word after a flag as the flag's value only for the flags in its VALUED list;
  // until --max-tokens and --topics are there, `--max-tokens=200` is the form that works
  for (const f of ["--max-tokens", "--topics"])
    if (a.flags.get(f) === true) throw usage(`${PROFILE_CONTEXT_HELP}\n\nwrite ${f}=<value>`);
  const maxTokens = str(a, "--max-tokens");
  if (
    maxTokens !== undefined &&
    !(/^\d+$/.test(maxTokens) && +maxTokens >= 64 && +maxTokens <= 4000)
  )
    throw usage(`${PROFILE_CONTEXT_HELP}\n\n--max-tokens is an integer 64..4000`);
  const topics = str(a, "--topics");
  const unknown = topics?.split(",").filter((t) => !TOPICS.includes(t.trim()));
  if (unknown?.length)
    throw usage(
      `${PROFILE_CONTEXT_HELP}\n\nunknown topic ${unknown.join(", ")}; one of ${TOPICS.join(", ")}`,
    );
  const format = str(a, "--format");
  if (format !== undefined && !["both", "text", "json"].includes(format))
    throw usage(`${PROFILE_CONTEXT_HELP}\n\n--format is both, text or json`);
  const ctx = e.ctx();
  if (!ctx.org) throw new CliError("no org: pass --org or set one in the profile", EXIT.USAGE);
  const c = client(ctx, e.fetch);
  return c.mgmt("GET", "profiles/context", {
    query: {
      subject,
      purpose: str(a, "--purpose") ?? "personalization",
      ...(maxTokens ? { maxTokens } : {}),
      ...(topics ? { topics } : {}),
      ...(str(a, "--locale") ? { locale: str(a, "--locale") as string } : {}),
      ...(format ? { format } : {}),
      ...(c.ctx.property ? { property: c.ctx.property } : {}),
    },
  });
}

// listed before lookup.ts's `profile` (the files are read in name order, the first whose `when`
// accepts the arguments runs), which would otherwise take every `profile <word>`
export const command: Command = {
  names: ["profile", "profiles"],
  when: (a) => a.pos[1] === "context",
  run: profileContext,
  summary: "profile context <subject>   the profile shaped for a model prompt (MK-90)",
  help: { "profile context": PROFILE_CONTEXT_HELP },
};
