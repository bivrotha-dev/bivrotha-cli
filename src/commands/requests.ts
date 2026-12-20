import { has, str, usage } from "../args.ts";
import { client } from "../http.ts";
import { explicitMode } from "../output.ts";
import type { Env } from "./env.ts";
import { instant } from "./lookup.ts";

export const REQUESTS_QUERY_USE = `bivrotha requests get <requestId>
bivrotha requests list --deprecated [--since 30d]
bivrotha requests list [--status error|ok] [--source api|edge] [--since 1h] [--until iso] [--route /v1/x/{id}] [--path-prefix /v1/] [--key id] [--property id] [--status-code 503|5xx] [--method GET] [--min-duration ms] [--limit 50..1000] [--cursor c] [--all]
bivrotha requests stats [--since 24h] [--until iso] [--bucket hour|5m] [--group-by route,status,key,property,source] [--source api|edge]`;

export const REQUESTS_QUERY_HELP = `${REQUESTS_QUERY_USE}
  The org's request log (management API and edge), newest first, kept 30 days. get takes the x-request-id of a
  response or the request id in an error message; it exits 4 when no such request is found.
  list --deprecated (or requests --deprecated) is the report of deprecated calls: the calls of the last 30 days
  that used a deprecated route, parameter or field, by route and token, most calls first, with what replaces
  each and when it goes. The technical contact gets the same list by email on the 1st of each month.
  list filters by route (the matched pattern), key, property, status (exact or a class), method and duration;
  --limit up to 1000. When more rows match the answer has nextCursor: pass it as --cursor, or add --all to
  follow every page.
  stats counts requests, errors and p50/p95 latency per bucket from 5-minute aggregates kept 400 days; --since
  defaults to 24h (at most 31 days with --bucket hour, 3 with 5m).`;

const oneOf = (a: Env["args"], flag: string, values: string[]): string | undefined => {
  const v = str(a, flag);
  if (v !== undefined && !values.includes(v)) throw usage(`${flag} ${values.join("|")}`);
  return v;
};

const when = (v: string | undefined) => v && instant(v, 0);

/** `requests list` and `requests stats` (the `requests` command in ops.ts hands them over). */
export async function requestsQuery(e: Env, sub: "list" | "stats"): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  if (sub === "stats") {
    const body = (await c.mgmt("GET", "requests/stats", {
      query: {
        since: when(str(a, "--since")),
        until: when(str(a, "--until")),
        bucket: oneOf(a, "--bucket", ["hour", "5m"]),
        groupBy: str(a, "--group-by"),
        source: oneOf(a, "--source", ["api", "edge"]),
      },
    })) as { buckets?: unknown[] } | null;
    const mode = explicitMode(a);
    return mode && mode !== "table" && mode !== "csv" ? body : (body?.buckets ?? []);
  }
  if (has(a, "--deprecated")) {
    const body = (await c.mgmt("GET", "requests", {
      query: { deprecated: "1", since: when(str(a, "--since")) },
    })) as { deprecated?: unknown[] } | null;
    const mode = explicitMode(a);
    return mode && mode !== "table" && mode !== "csv" ? body : (body?.deprecated ?? []);
  }
  const query = {
    status: oneOf(a, "--status", ["error", "ok"]),
    source: oneOf(a, "--source", ["api", "edge"]),
    since: when(str(a, "--since")),
    until: when(str(a, "--until")),
    route: str(a, "--route"),
    pathPrefix: str(a, "--path-prefix"),
    keyId: str(a, "--key"),
    propertyId: str(a, "--property"),
    statusCode: str(a, "--status-code"),
    method: str(a, "--method"),
    minDurationMs: str(a, "--min-duration"),
    limit: str(a, "--limit"),
    cursor: str(a, "--cursor"),
  };
  let body = (await c.mgmt("GET", "requests", { query })) as {
    requests?: unknown[];
    nextCursor?: string | null;
  } | null;
  if (has(a, "--all")) {
    const all: unknown[] = [...(body?.requests ?? [])];
    while (body?.nextCursor) {
      body = (await c.mgmt("GET", "requests", {
        query: { ...query, cursor: body.nextCursor },
      })) as typeof body;
      all.push(...(body?.requests ?? []));
    }
    body = { requests: all, nextCursor: null };
  }
  const mode = explicitMode(a);
  return mode && mode !== "table" && mode !== "csv" ? body : (body?.requests ?? []);
}

