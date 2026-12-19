import { EXIT, has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import type { Ctx } from "../ctx.ts";
import { type Client, client, envelope, type Fetch } from "../http.ts";
import { CHECK_AREA, detectSdks, relevantIssues } from "../known-issues.ts";
import { VERSION } from "../meta.ts";
import { type Annotation, annotate, githubFormat, outputMode, render } from "../output.ts";
import { deprecationCheck } from "./deprecations.ts";
import { checkPage } from "./doctor-page.ts";
import { projectChecks } from "./doctor-project.ts";
import { sdkVersionCheck } from "./doctor-sdk-versions.ts";
import type { Env } from "./env.ts";
import { fetchReadiness, isOpen } from "./readiness.ts";

export type Status = "pass" | "warn" | "fail" | "skip";
export interface Check {
  check: string;
  status: Status;
  detail: string;
}

/** What to install so `bivrotha login` can keep the token encrypted. */
const KEYCHAIN_HINT: Record<string, string> = {
  darwin: "the macOS `security` tool is missing",
  linux: "install secret-tool (package libsecret-tools) for an encrypted store",
  win32: "powershell.exe was not found, which the encrypted Windows store needs",
};

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Max tolerated clock difference; the edge rejects events too far from its clock. */
export const MAX_SKEW_MS = 60_000;

export function skewFrom(dateHeader: string | null, localMs: number): number | undefined {
  if (!dateHeader) return undefined;
  const t = Date.parse(dateHeader);
  return Number.isNaN(t) ? undefined : localMs - t;
}

/** The self-check of the edge's GET /v1/whoami (OP-71) as one `edge key` row. */
interface Whoami {
  keyId?: string | null;
  keyType?: string;
  scopes?: string[];
  environment?: string;
  testMode?: boolean;
  plan?: string;
  quota?: Record<string, { blocked?: boolean; since?: string | null }>;
  serverTime?: string;
}

/** Key id, scopes, environment, test mode, blocked meters and clock skew from the edge's own answer. */
export function whoamiRow(w: Whoami, localMs: number): { status: Status; detail: string } {
  const blocked = Object.entries(w.quota ?? {}).filter(([, q]) => q.blocked);
  const server = w.serverTime ? Date.parse(w.serverTime) : Number.NaN;
  const skew = Number.isNaN(server)
    ? ""
    : `, clock ${Math.round((localMs - server) / 1000)}s from the edge`;
  const who = w.keyId
    ? `key ${w.keyId} (${w.keyType})`
    : `${w.keyType ?? "key"} without a key id`;
  const detail = [
    `${who}, scopes ${w.scopes?.length ? w.scopes.join(" ") : "none listed"}`,
    `${w.environment ?? "env ?"}${w.testMode ? " (test mode)" : ""}`,
    w.plan ? `plan ${w.plan}` : "",
  ]
    .filter(Boolean)
    .join(", ");
  if (blocked.length)
    return {
      status: "warn",
      detail: `${detail}; blocked: ${blocked
        .map(([m, q]) => `${m}${q.since ? ` since ${q.since}` : ""}`)
        .join(", ")} (429 quota_exceeded; see \`bivrotha billing\`)${skew}`,
    };
  return { status: "pass", detail: `${detail}; no meter blocked${skew}` };
}

/**
 * EV-24: the consent answer of a dry-run receipt as a check. A drop is a failure with the engine's
 * reason, except no_consent_signal: the probe subject is new and has no stored consent, so that
 * reason only says what happens to a subject whose consent was never recorded (a warning).
 */
export function consentCheck(receipts: unknown): Check | undefined {
  type Consent = { decision?: string; reason?: string };
  const first = (receipts as { events?: { engineConsent?: Consent }[] } | null)?.events?.[0];
  const c = first?.engineConsent;
  if (!c?.decision) return undefined;
  if (c.decision !== "drop") return { check: "consent", status: "pass", detail: c.decision };
  if (c.reason === "no_consent_signal")
    return {
      check: "consent",
      status: "warn",
      detail:
        "a subject with no stored consent has its events dropped (no_consent_signal); " +
        "record consent for the subject (PUT /v1/consent/{subject}) before relying on its events",
    };
  return {
    check: "consent",
    status: "fail",
    detail: `events would be accepted, then dropped: ${c.reason}; see https://bivrotha.com/docs/consent`,
  };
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
 * OP-32: the property's readiness checklist as the last section of the report, one check per
 * step (`readiness:<id>`). An open step is a `warn`, and a `fail` with `strict`, so only
 * `doctor --strict` turns an unfinished setup into exit 1. `skip` when it cannot be read.
 */
export async function readinessChecks(ctx: Ctx, f: Fetch, strict: boolean): Promise<Check[]> {
  if (!ctx.token || !ctx.property)
    return [{ check: "readiness", status: "skip", detail: "needs a token and a property" }];
  try {
    const r = await fetchReadiness(ctx, f);
    return r.steps.map((s) => ({
      check: `readiness:${s.id}`,
      status: s.ok === true ? "pass" : !isOpen(s) ? "skip" : strict ? "fail" : "warn",
      detail: s.ok === true ? s.detail : `${s.detail} Fix: ${s.fixUrl}`,
    }));
  } catch (e) {
    return [{ check: "readiness", status: "skip", detail: `not readable: ${msg(e)}` }];
  }
}

/**
 * CLI-8: token, org, property, domain verification, edge key, clock skew, a test event round trip,
 * then the profile read back, the deprecated things still in use (DX-54), then the known issues
 * that affect this setup. Every failure says what to do next.
 */
export async function runDoctor(
  ctx: Ctx,
  f: Fetch,
  o: {
    roundTripMs?: number;
    now?: () => number;
    /** Package name -> version in use (default: the CLI alone); see detectSdks. */
    packages?: Record<string, string>;
    /** Where the saved token lives (Secrets.kind); only given when the token came from the store. */
    storage?: string;
    /** Open readiness steps fail the run (`doctor --strict`) instead of warning. */
    strict?: boolean;
  } = {},
): Promise<Check[]> {
  const out: Check[] = [];
  const add = (check: string, status: Status, detail: string) =>
    out.push({ check, status, detail });
  const finish = async (): Promise<Check[]> => {
    const packages = o.packages ?? { "@bivrotha/cli": VERSION };
    out.push(await deprecationCheck(ctx, f));
    out.push(await sdkVersionCheck(ctx, f));
    // the status route is public; an edge without the field, or none reachable, adds no row
    try {
      const r = await f(`${ctx.edgeUrl}/v1/status`, { method: "GET" });
      const row = r.ok ? ingestCheck((await r.json()) as IngestStatus) : undefined;
      if (row) out.push(row);
    } catch {}
    out.push(...(await knownIssueChecks(ctx, f, out, packages)));
    out.push(...(await readinessChecks(ctx, f, o.strict === true)));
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

  // DX-57: a token in a plain file on a machine that has an encrypted store
  if (o.storage !== undefined)
    add(
      "storage",
      o.storage.startsWith("file") ? "warn" : "pass",
      o.storage.startsWith("file")
        ? `token kept in ${o.storage.slice(5)}; ${KEYCHAIN_HINT[process.platform] ?? "use BIVROTHA_TOKEN in CI instead"}, then run \`bivrotha login\` again`
        : `token kept in ${o.storage}`,
    );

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
    // OP-71: the edge says what it knows about the key (GET /v1/whoami); a revoked key is a 401 here.
    // An edge from before whoami answers 404: the dry run below then is the key check.
    let whoamiRoute = true;
    try {
      const w = (await c.edge("GET", "v1/whoami")) as Whoami;
      const row = whoamiRow(w, now());
      add("edge key", row.status, row.detail);
    } catch (e) {
      if (/\bHTTP 404\b/.test(msg(e))) whoamiRoute = false;
      else add("edge key", "fail", msg(e));
    }
    const keyOk = !out.some((x) => x.check === "edge key" && x.status === "fail");
    // A dry run proves the key can write without storing anything; edges without dry run store one test event.
    if (keyOk)
      try {
        const r = await c.edge("POST", "v1/events", {
          query: { dryRun: 1 },
          body: envelope("bivrotha_doctor", { check: "key" }, { test: true }),
        });
        add(whoamiRoute ? "edge write" : "edge key", "pass", `property ${ctx.property} accepted`);
        edgeOk = true;
        const consent = consentCheck(r);
        if (consent) out.push(consent);
      } catch (e) {
        add(whoamiRoute ? "edge write" : "edge key", "fail", msg(e));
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

/** `--format github`: a failed check is an error and a warning a warning; passes and skips are not shown. */
export const doctorAnnotations = (checks: readonly Check[]): Annotation[] =>
  checks.flatMap((c) =>
    c.status === "fail" || c.status === "warn"
      ? [
          {
            level: c.status === "fail" ? ("error" as const) : ("warning" as const),
            message: c.detail,
            title: `doctor ${c.check}`,
          },
        ]
      : [],
  );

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
        ...(ctx.tokenSource === "store" ? { storage: e.secrets.kind } : {}),
        strict: has(e.args, "--strict"),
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
  if (githubFormat(str(e.args, "--format"))) {
    e.io.out(annotate(doctorAnnotations(checks)));
    return failed ? EXIT.ERROR : EXIT.OK;
  }
  if (mode !== "table") {
    e.io.out(render(mode === "csv" ? checks : { schemaVersion: 1, ok: !failed, checks }, mode));
    return failed ? EXIT.ERROR : EXIT.OK;
  }
  const mark = { pass: "ok  ", warn: "warn", fail: "FAIL", skip: "skip" };
  for (const c of checks) e.io.out(`${mark[c.status]}  ${c.check.padEnd(13)} ${c.detail}\n`);
  e.io.out(failed ? `\n${failed} check(s) failed.\n` : "\nAll checks passed.\n");
  return failed ? EXIT.ERROR : EXIT.OK;
}

export const command: Command = { names: ["doctor"], run: doctor };
