import { has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const USE = `bivrotha next-questions <subject> [--domain apparel[,footwear]] [--set sizing] [--exclude k1,k2] [--limit 1..20] [--purposes p1,p2]
  The aspects worth asking this person next, ranked by what the answer would add to the profile.
  Known aspects, ones the person marked unknown and ones their consent does not allow are left out.
  --set      only aspects of this completeness set (a computed trait with agg completeness)
  --exclude  aspect keys to leave out (the ones just asked), at most 100
  --purposes consent purposes to assume instead of the stored receipt (server credentials only)`;

/** A flag's value; a flag with no value is a usage error. */
function val(a: Env["args"], flag: string): string | undefined {
  if (a.flags.get(flag) === true) throw usage(`${flag} needs a value`);
  return str(a, flag);
}

/** The query of GET /v1/profiles/{subject}/next-questions from the flags (PF-119). */
export function nextQuestionsQuery(a: Env["args"]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [flag, name, max] of [
    ["--domain", "domain", 50],
    ["--exclude", "exclude", 100],
    ["--purposes", "purposes", 20],
  ] as const) {
    const v = val(a, flag);
    if (v === undefined) continue;
    const items = v.split(",");
    if (items.length > max || items.some((x) => !x)) throw usage(`${flag} takes 1..${max} names`);
    out[name] = v;
  }
  const set = val(a, "--set");
  if (set !== undefined) out.set = set;
  const limit = val(a, "--limit");
  if (limit !== undefined) {
    if (!/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > 20)
      throw usage("--limit is an integer 1..20");
    out.limit = limit;
  }
  return out;
}

/** `next-questions <subject>` on the edge (GET /v1/profiles/{subject}/next-questions). */
export async function nextQuestions(e: Env): Promise<unknown> {
  if (has(e.args, "--help")) throw usage(USE);
  const subject = need(e.args, 1, USE);
  return client(e.ctx(), e.fetch).edge(
    "GET",
    `v1/profiles/${encodeURIComponent(subject)}/next-questions`,
    {
      query: nextQuestionsQuery(e.args),
    },
  );
}

export const command: Command = {
  names: ["next-questions"],
  run: nextQuestions,
  summary:
    "next-questions <subject> [--domain d] [--limit n]  the aspects worth asking a person next",
  help: { "next-questions": USE },
};
