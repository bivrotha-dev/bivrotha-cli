import { readFileSync } from "node:fs";
import { has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const USE = `bivrotha search <subject> --query <text> [--catalog <name> | --slot <slot>] [--search-id id]
  [--offset n] [--limit n] [--weight 0..1] [--purpose p] [--body file.json]
  The CLI form of recommend --query; the catalog defaults to "default". --limit is 1..100 (up to
  1000 with candidateIds or candidates in --body). Recommends for a search (POST /v1/recommend with query): the catalog rows whose title, brand or
  category match the text, ordered by text relevance blended with the person's taste. --weight is
  personalWeight (default 0.5). With candidateIds in --body it re-ranks your own hits instead and
  damps taste that does not fit the query. --offset pages (0..900). Token matching only: no typo
  tolerance, no synonyms. The text is used for the read only and is not stored.`;

/** A flag's integer value within [lo, hi]; absent is undefined, anything else a usage error. */
function intFlag(e: Env, flag: string, lo: number, hi: number): number | undefined {
  const v = str(e.args, flag);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!/^\d+$/.test(v) || n < lo || n > hi) throw usage(`${flag} is an integer ${lo}..${hi}`);
  return n;
}

/** The recommend body of `search`: --body first, the flags on top. Exported for the tests. */
export function searchBody(e: Env): Record<string, unknown> {
  const a = e.args;
  const query = str(a, "--query")?.trim();
  if (!query) throw usage(USE);
  const file = str(a, "--body") ?? str(a, "--file");
  const extra = file ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>) : {};
  const w = str(a, "--weight");
  if (w !== undefined && !(Number(w) >= 0 && Number(w) <= 1)) throw usage("--weight is 0..1");
  const opt = (k: string, v: unknown) => (v === undefined ? {} : { [k]: v });
  const offset = intFlag(e, "--offset", 0, 900);
  const hasCandidates = Boolean(extra.candidateIds || extra.candidates);
  const limit = intFlag(e, "--limit", 1, hasCandidates ? 1000 : 100);
  return {
    ...extra,
    subject: need(a, 1, USE),
    query,
    ...opt("slot", str(a, "--slot")),
    ...opt("catalog", str(a, "--catalog")),
    ...opt("searchId", str(a, "--search-id")),
    ...opt("personalWeight", w === undefined ? undefined : Number(w)),
    ...opt("offset", offset),
    ...opt("limit", limit),
    purpose: str(a, "--purpose") ?? "personalization",
  };
}

/** `search <subject> --query text ...`: the recommend call of a search (RC-72, RC-Q10). */
export const command: Command = {
  names: ["search"],
  summary:
    "recommend for a search: bivrotha search <subject> --query text [--catalog c] [--offset n]",
  help: { search: USE },
  run(e) {
    if (has(e.args, "--help")) return USE;
    const body = searchBody(e);
    return client(e.ctx(), e.fetch).edge("POST", "v1/recommend", { body });
  },
};
