import { CliError, EXIT, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client, errorText, exitFor } from "../http.ts";
import type { Env } from "./env.ts";

const USAGE = `bivrotha status show
  The status page as JSON: overall status, components, SLOs, open incidents (GET /api/v1/status;
  public, no login).
bivrotha status incidents [--days <1-365>] [--kind incident|maintenance] [--component <id>] [--region <id>]
  Incident and maintenance history, newest first (GET /api/v1/status/incidents; public, no login).
bivrotha status maintenance [--from <iso>] [--to <iso>]
  Scheduled maintenance windows that overlap the range, default now to 30 days
  (GET /api/v1/status/maintenance; public, no login). Exit code 0 even when there are windows.
bivrotha status impact <incident-id>
  Did this status incident touch your org: failed requests, delayed or dead-lettered events and
  failed or delayed deliveries against a baseline (GET /api/v1/status/incidents/{id}/impact).
bivrotha status subscriptions test <subscription-id>
  Sends one signed test delivery to a status subscription and prints how it went.

The public commands (show, incidents, maintenance) read the status host, which runs apart from
the service and answers while the service is down: set BIVROTHA_STATUS_URL (or --status-url) to
its origin. Without either they ask the API host, which answers the same documents.`;

/**
 * Where the public status documents are read: `--status-url`, else BIVROTHA_STATUS_URL (the status
 * host, which stays up when the service does not), else the API host, which serves the same documents.
 */
export const statusBase = (e: Env): string =>
  (str(e.args, "--status-url") || e.env?.BIVROTHA_STATUS_URL || e.ctx().apiUrl).replace(/\/+$/, "");

/** One public GET of the status documents; no login. */
async function publicGet(e: Env, path: string, q: URLSearchParams): Promise<unknown> {
  const url = `${statusBase(e)}/api/v1/status${path}${q.size ? `?${q}` : ""}`;
  let res: Awaited<ReturnType<typeof e.fetch>>;
  try {
    res = await e.fetch(url, { headers: { "user-agent": "bivrotha-cli" } });
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new CliError(`GET ${url}: ${why}`, EXIT.UNAVAILABLE);
  }
  const text = await res.text();
  if (!res.ok)
    throw new CliError(`GET ${url}: ${errorText(res.status, text)}`, exitFor(res.status));
  return JSON.parse(text) as unknown;
}

const query = (e: Env, names: string[]) => {
  const q = new URLSearchParams();
  for (const k of names) {
    const v = str(e.args, `--${k}`);
    if (v) q.set(k, v);
  }
  return q;
};

/** The edge's liveness route, read with the plain fetch: it needs no login. */
async function edgeHealth(e: Env, edgeUrl: string) {
  const t = Date.now();
  try {
    const r = await e.fetch(`${edgeUrl.replace(/\/+$/, "")}/healthz`, { method: "GET" });
    return { ok: r.ok, ms: Date.now() - t, ...(r.ok ? {} : { status: r.status }) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** `status` alone: is the service up, who and where you are, and how much of the plan you have used. */
async function overview(e: Env): Promise<unknown> {
  const ctx = e.ctx();
  const api = await publicGet(e, "", new URLSearchParams()).then(
    (j) => ({ ok: true, status: (j as { status?: string }).status ?? "unknown" }),
    (err: unknown) => ({ ok: false, error: err instanceof Error ? err.message : String(err) }),
  );
  const edge = await edgeHealth(e, ctx.edgeUrl);
  const usage = ctx.token
    ? await client(ctx, e.fetch)
        .mgmt("GET", "billing/usage")
        .catch(() => null)
    : null;
  const out = {
    context: {
      profile: ctx.profileName,
      org: ctx.org ?? null,
      property: ctx.property ?? null,
      api: ctx.apiUrl,
      edge: ctx.edgeUrl,
      loggedIn: !!ctx.token,
    },
    api,
    edge,
    usage,
    next: ctx.token
      ? api.ok && edge.ok
        ? "bivrotha doctor checks your integration"
        : "bivrotha status incidents shows what is going on"
      : "bivrotha login",
  };
  return out;
}

/** `status [show|incidents|maintenance|impact|subscriptions test]`: the status page from the terminal. */
export const command: Command = {
  names: ["status"],
  summary:
    "the status page, scheduled maintenance, whether an incident touched your org, test a status subscription",
  help: { status: USAGE },
  complete: { status: ["show", "incidents", "maintenance", "impact", "subscriptions"] },
  async run(e) {
    const sub = e.args.pos[1];
    if (sub === undefined) return overview(e);
    if (sub === "show") return publicGet(e, "", new URLSearchParams());
    if (sub === "incidents")
      return publicGet(e, "/incidents", query(e, ["days", "kind", "component", "region"]));
    if (sub === "maintenance") return publicGet(e, "/maintenance", query(e, ["from", "to"]));
    if (sub === "impact") {
      const id = e.args.pos[2];
      if (!id) throw usage("bivrotha status impact <incident-id>");
      return client(e.ctx(), e.fetch).mgmt(
        "GET",
        `status/incidents/${encodeURIComponent(id)}/impact`,
      );
    }
    if (sub === "subscriptions" && e.args.pos[2] === "test") {
      const id = e.args.pos[3];
      if (!id) throw usage("bivrotha status subscriptions test <subscription-id>");
      return client(e.ctx(), e.fetch).mgmt(
        "POST",
        `status/subscriptions/${encodeURIComponent(id)}/test`,
        { body: {} },
      );
    }
    throw usage(sub === undefined ? USAGE : `unknown status command "${sub}"\n${USAGE}`);
  },
};
