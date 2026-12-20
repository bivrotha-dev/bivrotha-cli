import { str, usage } from "../args.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const EXPOSURE_FIELDS = ["owner", "brand"];

const USE = `bivrotha recommend exposure [--slot s] [--field owner|brand] [--from iso] [--to iso] [--limit n] [--cursor c] [--all]
  How the impressions of a slot are spread over owners (or brands): shown, explored, clicked,
  converted, revenue, share of shown and click-through per value, by shown descending, and the
  period's concentration (gini, hhi, top 1 % and 10 % shares, Lorenz curve) over every value.
  Impressions come from recommendation_shown events.
  --slot    only this slot (default: every slot)
  --field   owner (default) or brand
  --limit   values per page, 1 to 200 (default 50)
  --all     follow nextCursor and list every value`;

/**
 * `recommend exposure` on the management API (GET /recommend/report/exposure, RC-55). Not a command
 * of its own: `recommend` (lookup.ts) passes `exposure` here.
 */
export async function recommendExposure(e: Env): Promise<unknown> {
  const a = e.args;
  const val = (flag: string) => {
    if (a.flags.get(flag) === true) throw usage(`${flag} needs a value\n${USE}`);
    return str(a, flag);
  };
  const field = val("--field");
  if (field !== undefined && !EXPOSURE_FIELDS.includes(field))
    throw usage(`--field is owner or brand\n${USE}`);
  const limit = val("--limit");
  if (limit !== undefined && !(/^\d+$/.test(limit) && +limit >= 1 && +limit <= 200))
    throw usage(`--limit is a whole number from 1 to 200\n${USE}`);
  const query: Record<string, string> = {};
  for (const [flag, key] of [
    ["--slot", "slot"],
    ["--field", "field"],
    ["--from", "from"],
    ["--to", "to"],
    ["--limit", "limit"],
    ["--cursor", "cursor"],
  ] as const) {
    const v = val(flag);
    if (v !== undefined) query[key] = v;
  }
  const c = client(e.ctx(), e.fetch);
  type Page = { values: unknown[]; nextCursor: string | null } & Record<string, unknown>;
  const first = (await c.mgmt("GET", "recommend/report/exposure", { query })) as Page;
  if (!a.flags.has("--all")) return first;
  // --all: the totals and the concentration are those of the whole period on every page
  const values = [...first.values];
  let next = first.nextCursor;
  while (next) {
    const page = (await c.mgmt("GET", "recommend/report/exposure", {
      query: { ...query, cursor: next },
    })) as Page;
    values.push(...page.values);
    next = page.nextCursor;
  }
  return { ...first, values, nextCursor: null };
}
