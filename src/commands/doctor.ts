import { EXIT, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import type { Ctx } from "../ctx.ts";
import { type Client, client, envelope, type Fetch } from "../http.ts";
import { CHECK_AREA, detectSdks, relevantIssues } from "../known-issues.ts";
import { VERSION } from "../meta.ts";
import { outputMode, render } from "../output.ts";
import { checkPage } from "./doctor-page.ts";
import { projectChecks } from "./doctor-project.ts";
import type { Env } from "./env.ts";

export type Status = "pass" | "warn" | "fail" | "skip";
export interface Check {
  check: string;
  status: Status;
  detail: string;
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Max tolerated clock difference; the edge rejects events too far from its clock. */
export const MAX_SKEW_MS = 60_000;

export function skewFrom(dateHeader: string | null, localMs: number): number | undefined {
  if (!dateHeader) return undefined;
  const t = Date.parse(dateHeader);
  return Number.isNaN(t) ? undefined : localMs - t;
}

/**
 * DX-102: the last check. Open known issues (GET /api/v1/known-issues, public) of the CLI and SDK
 * versions in use and of the areas where a check failed, each as a `warn` with its workaround.
 * `skip` when the list cannot be read (offline, or a server without the route).
 */
export async function knownIssueChecks(
  ctx: Ctx,
  f: Fetch,
  checks: Check[],
  packages: Record<string, string>,
): Promise<Check[]> {
  const areas = checks
    .flatMap((c) => (c.status === "fail" ? [CHECK_AREA[c.check] ?? ""] : []))
    .filter(Boolean);
  try {
    const issues = await relevantIssues(ctx.apiUrl, f, packages, areas);
    if (!issues.length)
      return [
        {
          check: "known-issues",
          status: "pass",
          detail: "no open known issue affects this setup (https://bivrotha.com/docs/known-issues)",
        },
      ];
    return issues.map((i) => ({
      check: "known-issues",
      status: "warn" as const,
      detail: [
        `${i.id} ${i.title}${i.affects?.package ? ` (${i.affects.package})` : ""}.`,
        i.workaround ?? "",
        i.docs ?? "",
      ]
        .filter(Boolean)
        .join(" "),
    }));
  } catch (e) {
    return [{ check: "known-issues", status: "skip", detail: `list not reachable: ${msg(e)}` }];
  }
}

interface IngestStatus {
  components?: { ingest?: string };
  ingest?: {
    lagMsP50: number | null;
    lagMsP95: number | null;
    queued: number;
    oldestQueuedMs: number;
  };
}

const secs = (ms: number | null) => (ms === null ? "none" : `${(ms / 1000).toFixed(1)}s`);

/** EV-36: the ingest line from GET /v1/status: how long events wait for the engine, and what waits now. */
export function ingestCheck(st: IngestStatus): Check | undefined {
  const i = st.ingest;
  if (!i) return undefined;
  const delayed = st.components?.ingest === "delayed";
  return {
    check: "ingest",
    status: delayed ? "warn" : "pass",
    detail:
      `p50 ${secs(i.lagMsP50)}, p95 ${secs(i.lagMsP95)} over the last 5 minutes; ` +
      `${i.queued} waiting${i.queued ? `, the oldest for ${secs(i.oldestQueuedMs)}` : ""}` +
      (delayed
        ? ": events wait more than a minute for the engine, so profiles and audiences lag"
        : ""),
  };
}

/**
 * CLI-8: token, org, property, domain verification, edge key, clock skew, a test event round trip,
 * then the profile read back, then the known issues that affect this setup. Every failure says
 * what to do next.
 */
export async function runDoctor(
  ctx: Ctx,
  f: Fetch,
  o: {
    roundTripMs?: number;
    now?: () => number;
    /** Package name -> version in use (default: the CLI alone); see detectSdks. */
    packages?: Record<string, string>;
  } = {},
): Promise<Check[]> {
  const out: Check[] = [];
  const add = (check: string, status: Status, detail: string) =>
    out.push({ check, status, detail });
  const finish = async (): Promise<Check[]> => {
    const packages = o.packages ?? { "@bivrotha/cli": VERSION };
    // the status route is public; an edge without the field, or none reachable, adds no row
    try {
      const r = await f(`${ctx.edgeUrl}/v1/status`, { method: "GET" });
      const row = r.ok ? ingestCheck((await r.json()) as IngestStatus) : undefined;
      if (row) out.push(row);
    } catch {}
    out.push(...(await knownIssueChecks(ctx, f, out, packages)));
    return out;
  };
  const now = o.now ?? Date.now;
  const c: Client = client(ctx, f);
  for (const w of ctx.warnings) add("config", "warn", w);

  // 1. token
  let orgs: { id: string; name?: string }[] = [];
  if (!ctx.token) add("token", "fail", "no token: run `bivrotha login` or set BIVROTHA_TOKEN");
  else
    try {
      const j = await c.mgmt("GET", "orgs");
      orgs = Array.isArray(j) ? (j as typeof orgs) : [];
      add("token", "pass", `valid for ${ctx.apiUrl} (${orgs.length} org(s))`);
    } catch (e) {
      add("token", "fail", msg(e));
    }

  // 2. org
  if (!ctx.org)
    add(
      "org",
      orgs.length === 1 ? "warn" : "fail",
      orgs.length === 1
        ? `none selected; you have one: bivrotha use org ${orgs[0]?.id}`
        : "no org selected: bivrotha use org <id>",
    );
  else if (orgs.length && !orgs.some((x) => x.id === ctx.org))
    add("org", "fail", `token has no access to org ${ctx.org}`);
  else add("org", ctx.token ? "pass" : "skip", ctx.org);

  // 3+4. property and domain verification
  let property: Record<string, unknown> | undefined;
  if (!ctx.property)
    add("property", "fail", "no property: bivrotha use property <id> (or --property / --env)");
  else if (!ctx.token) add("property", "skip", "needs a token");
  else
    try {
      property = (await c.mgmt("GET", `properties/${encodeURIComponent(ctx.property)}`)) as Record<
        string,
        unknown
      >;
      add(
        "property",
        "pass",
        `${String(property.name ?? ctx.property)} (${String(property.environment ?? "env ?")})`,
      );
    } catch (e) {
      add("property", "fail", msg(e));
    }
  if (property) {
    const domains = (property.domains ?? []) as {
      domain?: string;
      verified?: boolean;
      verifiedAt?: string;
    }[];
    const verified =
      property.verified === true ||
      !!property.verifiedAt ||
      domains.some((d) => d.verified || d.verifiedAt);
    if (verified) add("domain", "pass", "verified");
    else if (!domains.length && property.verified === undefined)
      add("domain", "skip", "property reports no domain state");
    else add("domain", "warn", `not verified: bivrotha properties verify ${ctx.property}`);
  } else add("domain", "skip", "needs the property");

  // 5+6. edge key and clock skew (from the edge's Date header)
  let edgeOk = false;
  if (!ctx.apiKey || !ctx.property) {
    add(
      "edge key",
      "fail",
      "no edge secret: set BIVROTHA_API_KEY or run `bivrotha use key <bvk_...>`",
    );
    add("clock", "skip", "needs the edge");
  } else {
    const t0 = now();
    try {
      const r = await f(`${ctx.edgeUrl}/healthz`, { method: "GET" });
      const skew = skewFrom(r.headers.get("date"), Math.round((t0 + now()) / 2));
      if (skew === undefined) add("clock", "skip", "edge sent no Date header");
      else
        add(
          "clock",
          Math.abs(skew) > MAX_SKEW_MS ? "fail" : "pass",
          `local clock is ${Math.round(skew / 1000)}s ${skew >= 0 ? "ahead of" : "behind"} the edge`,
        );
    } catch (e) {
      add("clock", "fail", `edge unreachable at ${ctx.edgeUrl}: ${msg(e)}`);
    }
    // A dry run proves the key without storing anything; edges without dry run store one test event.
    try {
      await c.edge("POST", "v1/events", {
        query: { dryRun: 1 },
        body: envelope("bivrotha_doctor", { check: "key" }, { test: true }),
      });
      add("edge key", "pass", `property ${ctx.property} accepted`);
      edgeOk = true;
    } catch (e) {
      add("edge key", "fail", msg(e));
    }
  }

  // 7+8. round trip: send, wait for a receipt, read the profile back
  if (!edgeOk) {
    add("round trip", "skip", "needs a working edge key");
    add("profile", "skip", "needs a working edge key");
    return finish();
  }
  const subject = `doctor-${now()}`;
  const ev = envelope("bivrotha_doctor", { check: "round_trip" }, { subject, test: true });
  try {
    await c.edge("POST", "v1/events", { body: ev });
    const deadline = now() + (o.roundTripMs ?? 15_000);
    let fate: Record<string, unknown> | undefined;
    let lastErr = "";
    while (now() < deadline) {
      try {
        fate = (await c.edge("GET", `v1/events/${ev.eventId}`)) as Record<string, unknown>;
        if (fate && fate.status && fate.status !== "pending") break;
      } catch (e) {
        lastErr = msg(e);
      }
      await sleep(1000);
    }
    if (!fate)
      add(
        "round trip",
        "fail",
        `accepted, but no receipt for ${ev.eventId} within ${(o.roundTripMs ?? 15_000) / 1000}s (${lastErr})`,
      );
    else
      add(
        "round trip",
        fate.status === "accepted" || fate.status === "stored" ? "pass" : "fail",
        `event ${ev.eventId}: ${String(fate.status)}${fate.reason ? ` (${String(fate.reason)})` : ""}`,
      );
  } catch (e) {
    add("round trip", "fail", msg(e));
  }
  try {
    const p = await c.edge("GET", `v1/profiles/${encodeURIComponent(subject)}`, {
      query: { purpose: "analytics" },
    });
    add("profile", "pass", `read back (${JSON.stringify(p).length} bytes)`);
  } catch (e) {
    add("profile", "fail", msg(e));
  }
  return finish();
}

const GROUPS = ["account", "page", "project"];

/**
 * `doctor [--url <page>]... [--project <dir>] [--only account|page|project]`: the account checks,
 * plus a deployed page and a repository when asked (DX-58). All groups share the Check shape and
 * the exit rule: 1 when any check fails.
 */
export async function doctor(e: Env): Promise<unknown> {
  const urls = e.args.all.get("--url") ?? [];
  const only = (e.args.all.get("--only") ?? []).flatMap((s) => s.split(",")).filter(Boolean);
  const bad = only.filter((g) => !GROUPS.includes(g));
  if (bad.length) throw usage(`--only takes ${GROUPS.join(", ")} (got ${bad.join(", ")})`);
  if (only.includes("page") && !urls.length) throw usage("doctor --only page --url <pageUrl>");
  // `--only project` alone checks the current directory
  const project = str(e.args, "--project") ?? (only.includes("project") ? "." : undefined);
  const want = (g: string) => (only.length ? only.includes(g) : true);
  const ctx = e.ctx();
  const checks: Check[] = [];
  if (want("account"))
    checks.push(
      ...(await runDoctor(ctx, e.fetch, {
        ...(str(e.args, "--timeout")
          ? { roundTripMs: Number(str(e.args, "--timeout")) * 1000 }
          : {}),
        packages: detectSdks(process.cwd()),
      })),
    );
  if (want("page"))
    for (const url of urls) {
      const page = await checkPage(url, ctx, e.fetch);
      // with several pages, each row says which one it is about
      checks.push(
        ...(urls.length > 1 ? page.map((c) => ({ ...c, detail: `[${url}] ${c.detail}` })) : page),
      );
    }
  if (want("project") && project)
    checks.push(...(await projectChecks(project, ctx, e.fetch, e.env, str(e.args, "--env"))));
  const failed = checks.filter((c) => c.status === "fail").length;
  const mode = outputMode(e.args);
  if (mode !== "table") {
    e.io.out(render(mode === "csv" ? checks : { ok: !failed, checks }, mode));
    return failed ? EXIT.ERROR : EXIT.OK;
  }
  const mark = { pass: "ok  ", warn: "warn", fail: "FAIL", skip: "skip" };
  for (const c of checks) e.io.out(`${mark[c.status]}  ${c.check.padEnd(13)} ${c.detail}\n`);
  e.io.out(failed ? `\n${failed} check(s) failed.\n` : "\nAll checks passed.\n");
  return failed ? EXIT.ERROR : EXIT.OK;
}

export const command: Command = { names: ["doctor"], run: doctor };
