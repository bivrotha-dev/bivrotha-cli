import { str, usage } from "../args.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const DEMAND_DIMENSIONS = ["taxonomy", "brand", "size"];

const USE = `bivrotha recommend demand [--catalog shop] [--dimension taxonomy|brand|size] [--min-interested n] [--limit n] [--cursor c] [--all]
  What consented people are interested in against what the catalog has for sale, per taxonomy node,
  brand and size: interested (consented subjects, never under 50), views30d, liveItems,
  interestedPerItem and a level (unmet, scarce, served), highest interest per live item first. A
  daily aggregate: before the first run "rows" is empty.
  --catalog         the catalog whose supply is counted (default: default)
  --dimension       only this dimension (default: all three)
  --min-interested  leave out rows under this many subjects (50 or more)
  --limit           rows per page, 1 to 200 (default 50)
  --all             follow nextCursor and list every row`;

/**
 * `recommend demand` on the management API (GET /recommend/demand, RC-112). Not a command of its
 * own: `recommend` (lookup.ts) passes `demand` here.
 */
export async function recommendDemand(e: Env): Promise<unknown> {
  const a = e.args;
  const val = (flag: string) => {
    if (a.flags.get(flag) === true) throw usage(`${flag} needs a value\n${USE}`);
    return str(a, flag);
  };
  const dimension = val("--dimension");
  if (dimension !== undefined && !DEMAND_DIMENSIONS.includes(dimension))
    throw usage(`--dimension is taxonomy, brand or size\n${USE}`);
  const min = val("--min-interested");
  if (min !== undefined && !(/^\d+$/.test(min) && +min >= 50))
    throw usage(`--min-interested is a whole number, 50 or more\n${USE}`);
  const limit = val("--limit");
  if (limit !== undefined && !(/^\d+$/.test(limit) && +limit >= 1 && +limit <= 200))
    throw usage(`--limit is a whole number from 1 to 200\n${USE}`);
  const query: Record<string, string> = { catalog: val("--catalog") ?? "default" };
  for (const [flag, key] of [
    ["--dimension", "dimension"],
    ["--min-interested", "minInterested"],
    ["--limit", "limit"],
    ["--cursor", "cursor"],
  ] as const) {
    const v = val(flag);
    if (v !== undefined) query[key] = v;
  }
  const c = client(e.ctx(), e.fetch);
  type Page = { rows: unknown[]; nextCursor: string | null } & Record<string, unknown>;
  const first = (await c.mgmt("GET", "recommend/demand", { query })) as Page;
  if (!a.flags.has("--all")) return first;
  const rows = [...first.rows];
  let next = first.nextCursor;
  while (next) {
    const page = (await c.mgmt("GET", "recommend/demand", {
      query: { ...query, cursor: next },
    })) as Page;
    rows.push(...page.rows);
    next = page.nextCursor;
  }
  return { ...first, rows, nextCursor: null };
}
