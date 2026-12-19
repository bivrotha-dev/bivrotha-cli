import { CliError, EXIT, has, str, usage } from "../args.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

/** What `limits` prints for an org: rate limits in force and every resource-count limit with use. */
export const ORG_LIMITS_HELP = `bivrotha limits org [--org <id>]      (also: bivrotha limits --org <id>)
  The limits this org is held to, and what it uses (GET /api/v1/limits?orgId=; needs login and data.read):
  one row per resource-count limit (kind, used, limit; "unlimited" is fair use), and in \`-o json\` the
  effective rate limits: edge requests per second per property and per organisation, management API
  requests per minute, and the operator's override of them, if any.
bivrotha limits request --scope property|org|mgmt --to <n> --reason <text> [--org <id>]
  Ask for a higher rate limit: property or org are edge requests per second, mgmt is management API
  requests per minute per credential. An operator decides it (needs org.manage). Prints the request.
bivrotha limits requests [--org <id>]
  Your requests for a higher limit, newest first, each open, approved or declined.`;

interface ResourceRow {
  kind: string;
  limit: number | null;
  used: number;
  perProperty?: { propertyId: string; used: number }[];
}
interface OrgLimits {
  plan?: unknown;
  effective?: unknown;
  resources?: ResourceRow[];
  rateLimit?: unknown;
}

const SCOPES = ["property", "org", "mgmt"];

/** True when `limits` is asked about an org or a request rather than the public table. */
export const isOrgLimits = (e: Env): boolean =>
  has(e.args, "--org") || ["org", "request", "requests"].includes(e.args.pos[1] ?? "");

/** `limits org`, `limits request`, `limits requests`. */
export async function orgLimits(e: Env): Promise<unknown> {
  const c = client(e.ctx(), e.fetch);
  const sub = e.args.pos[1];
  if (sub === "request") {
    const scope = str(e.args, "--scope");
    const to = Number(str(e.args, "--to"));
    const reason = str(e.args, "--reason");
    if (!scope || !SCOPES.includes(scope)) throw usage("limits request --scope property|org|mgmt");
    if (!Number.isInteger(to) || to < 1) throw usage("limits request --to <whole number above 0>");
    if (!reason) throw usage('limits request --reason "why you need it"');
    const orgId = e.ctx().org;
    if (!orgId)
      throw new CliError("limits request needs --org <id> or `bivrotha use org <id>`", EXIT.USAGE);
    return c.mgmt("POST", "limits/increase-requests", {
      body: { orgId, scope, requested: to, reason },
    });
  }
  if (sub === "requests") return { items: await c.mgmt("GET", "limits/increase-requests") };
  const doc = (await c.mgmt("GET", "limits")) as OrgLimits;
  if (!doc.resources) {
    throw new CliError(
      "GET limits: no resources in the answer; pass --org <id> or `bivrotha use org <id>`",
      EXIT.USAGE,
    );
  }
  return {
    items: doc.resources.map((r) => ({
      kind: r.kind,
      used: r.used,
      limit: r.limit === null ? "unlimited" : r.limit,
      ...(r.perProperty ? { perProperty: r.perProperty } : {}),
    })),
    plan: doc.plan,
    effective: doc.effective,
    rateLimit: doc.rateLimit,
  };
}
