import { CliError, EXIT } from "../args.ts";
import type { Command } from "../command.ts";
import { errorText, exitFor } from "../http.ts";

const USAGE = `bivrotha limits
  What each meter counts: one row per meter with the routes that count on it, how many units a
  call is (a number, per_subject or per_event) and whether a hard cap refuses it
  (GET /api/v1/limits; needs no login). Routes that count on no meter are in \`-o json\` as freeRoutes.`;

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
}

/** `routes` as one cell: `POST /v1/profiles/lookup (per_subject)`, `*` after a route a hard cap refuses. */
export const routesCell = (routes: Route[] = []): string =>
  routes
    .map((r) => `${r.method.toUpperCase()} ${r.path} (${r.units})${r.blockedAtCap ? "*" : ""}`)
    .join("; ") || "none";

/** `limits`: the public limits document, so it works before `login`. */
export const command: Command = {
  names: ["limits"],
  summary: "what each meter counts, with the routes and units",
  help: { limits: USAGE },
  async run(e) {
    const url = `${e.ctx().apiUrl}/api/v1/limits`;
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
    const doc = JSON.parse(text) as Limits;
    return doc.meters.map((m) => ({
      meter: m.meter,
      name: m.label,
      billed: m.billed ?? false,
      deprecated: m.deprecated ?? false,
      routes: routesCell(m.routes),
    }));
  },
};
