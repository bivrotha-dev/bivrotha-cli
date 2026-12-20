import { CliError, EXIT } from "../args.ts";
import type { Command } from "../command.ts";
import { errorText, exitFor } from "../http.ts";
import { isOrgLimits, ORG_LIMITS_HELP, orgLimits } from "./limits-org.ts";

const USAGE = `bivrotha limits
  What each meter counts: one row per meter with the routes that count on it, how many units a
  call is (a number, per_subject or per_event) and whether a hard cap refuses it
  (GET /api/v1/limits; needs no login). Routes that count on no meter are in \`-o json\` as freeRoutes.

bivrotha limits rates
  The edge's rate-limit buckets as it enforces them now (GET /v1/limits on the edge; needs no login):
  scope, what a bucket is kept per, requests per second, burst and which calls it counts.
  A 429 names the bucket that refused in its \`scope\`. Counts are kept per edge replica.
  -o json prints the whole rateLimits object next to the buckets.

bivrotha limits profile
  The limits of one profile (GET /api/v1/limits, \`profile\`; needs no login): key, max ("none" when
  there is none), what one cap covers, what happens past it and how the sender is told. The same
  rows as the Profiles table in the limits docs and \`profile\` of the edge's GET /v1/limits.`;

interface Bucket {
  scope: string;
  keyedBy: string;
  ratePerSecond: number;
  burst: number;
  appliesTo: string;
}

interface ProfileLimit {
  key: string;
  max: number | null;
  per: string;
  past: string;
  told: string;
}

interface Route {
  method: string;
  path: string;
  units: number | string;
  blockedAtCap: boolean;
}
interface Limits {
  meters: {
    meter: string;
    label: string;
    billed?: boolean;
    deprecated?: boolean;
    routes?: Route[];
  }[];
  freeRoutes?: unknown[];
  profile?: ProfileLimit[];
}

/** `routes` as one cell: `POST /v1/profiles/lookup (per_subject)`, `*` after a route a hard cap refuses. */
export const routesCell = (routes: Route[] = []): string =>
  routes
    .map((r) => `${r.method.toUpperCase()} ${r.path} (${r.units})${r.blockedAtCap ? "*" : ""}`)
    .join("; ") || "none";

/** `limits`: the public limits document, so it works before `login`. */
export const command: Command = {
  names: ["limits"],
  summary:
    "what each meter counts, with the routes and units (`limits rates`: the edge's rate-limit buckets)",
  help: { limits: `${USAGE}\n\n${ORG_LIMITS_HELP}` },
  async run(e) {
    if (isOrgLimits(e)) return orgLimits(e);
    const rates = e.args.pos[1] === "rates";
    const profile = e.args.pos[1] === "profile";
    const url = rates ? `${e.ctx().edgeUrl}/v1/limits` : `${e.ctx().apiUrl}/api/v1/limits`;
    let res: Awaited<ReturnType<typeof e.fetch>>;
    try {
      res = await e.fetch(url, { headers: { "user-agent": "bivrotha-cli" } });
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      throw new CliError(`GET ${url}: ${why}`, EXIT.UNAVAILABLE);
    }
    const text = await res.text();
    if (!res.ok) {
      throw new CliError(`GET ${url}: ${errorText(res.status, text)}`, exitFor(res.status));
    }
    if (rates) {
      const body = JSON.parse(text) as { rateLimits?: { buckets?: Bucket[] } };
      const buckets = body.rateLimits?.buckets;
      if (!buckets) {
        throw new CliError(`GET ${url}: the edge lists no rate-limit buckets`, EXIT.UNAVAILABLE);
      }
      return { items: buckets, rateLimits: body.rateLimits };
    }
    const doc = JSON.parse(text) as Limits;
    if (profile) {
      if (!doc.profile) {
        throw new CliError(`GET ${url}: the API lists no profile limits`, EXIT.UNAVAILABLE);
      }
      return doc.profile.map((l) => ({ ...l, max: l.max ?? "none" }));
    }
    return doc.meters.map((m) => ({
      meter: m.meter,
      name: m.label,
      billed: m.billed ?? false,
      deprecated: m.deprecated ?? false,
      routes: routesCell(m.routes),
    }));
  },
};
