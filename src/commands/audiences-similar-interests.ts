import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const SIMILAR_INTERESTS_HELP = `bivrotha audiences similar-interests <audienceId> [--min-cosine 0.8] [--top 20] [--network]
  An interest-similarity rule for people with the same interests as an audience of 50 or more
  members (POST /audiences/{id}/similar-interests; it was \`audiences lookalike\`). It answers the rule and
  creates nothing. For similarity over the whole profile use \`bivrotha lookalike seeds add\`.`;

function num(e: Env, flag: string, lo: number, hi: number, whole: boolean): number | undefined {
  const v = str(e.args, flag);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (v.trim() === "" || !Number.isFinite(n) || n < lo || n > hi || (whole && !Number.isInteger(n)))
    throw new CliError(
      `${flag} must be ${whole ? "an integer" : "a number"} in [${lo}, ${hi}]`,
      EXIT.USAGE,
    );
  return n;
}

/** `bivrotha audiences similar-interests <id>`: POST /audiences/{id}/similar-interests. */
export async function similarInterests(e: Env): Promise<unknown> {
  const id = need(e.args, 2, "bivrotha audiences similar-interests <audienceId>");
  if (id.startsWith("--")) throw usage("bivrotha audiences similar-interests <audienceId>");
  const body = {
    minCosine: num(e, "--min-cosine", 0, 1, false),
    top: num(e, "--top", 1, 100, true),
    ...(has(e.args, "--network") && { network: true }),
  };
  return client(e.ctx(), e.fetch).mgmt(
    "POST",
    `audiences/${encodeURIComponent(id)}/similar-interests`,
    {
      body: Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)),
    },
  );
}

export const command: Command = {
  names: ["audiences", "audience"],
  // other `audiences` words go to the management resource of that name
  when: (a) => a.pos[1] === "similar-interests",
  run: similarInterests,
  summary: "audiences similar-interests: an interest-similarity rule from an audience",
  help: { audiences: SIMILAR_INTERESTS_HELP },
  complete: { audiences: ["similar-interests"] },
};
