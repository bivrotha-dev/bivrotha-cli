import { CliError, EXIT, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { errorText, exitFor } from "../http.ts";

const USAGE = `bivrotha conformance verify --property <id> [--since 10m] [--limit 200]
  Checks what a client of your own sent against the invariants of the shared conformance suite
  (GET /api/v1/sdk/conformance, section mobile.invariants): the events of the last --since
  (default 10m; s, m, h or d) are read from the edge (GET /v1/events) with your edge key (bivrotha use
  key <secret>, or BIVROTHA_API_KEY) and each invariant is printed as pass or fail. Exit 0 when all
  pass, 1 when one fails. It checks the events the edge holds, not the client's local behaviour:
  run the suite itself (npm i -D @bivrotha/conformance) for that.
  Checks: eventId is a UUIDv7; the purposes the client claimed include analytics; the client named
  itself (sdk); the client sent no schemaVersion unless it pins one; no event of the window was held
  as anonymous (consentFirst: a proxy for nothing sent before consent; it passes on a property that
  does not hold events without consent). An empty window exits 2, not 0.`;

/** mobile.invariants of sdk/conformance.json: the CLI test fails when these drift from the file. */
export const INVARIANTS = {
  eventId: "^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
  purpose: "PURPOSE_ANALYTICS",
  schemaVersion: null,
} as const;

interface Fate {
  id: string;
  status?: string;
  reason?: string;
  sdk?: string;
  schemaVersion?: number;
  purposes?: { claimed?: string[] };
}

const UNIT: Record<string, number> = { s: 1e3, m: 6e4, h: 36e5, d: 864e5 };

/** `10m`, `90s`, `2h`, `1d` as milliseconds. */
export function windowMs(v: string): number {
  const m = /^(\d+)([smhd])$/.exec(v);
  if (!m?.[1] || !m[2] || Number(m[1]) === 0)
    throw usage(`--since is a number and s, m, h or d: ${v}`);
  return Number(m[1]) * (UNIT[m[2]] ?? 0);
}

const analytics = (p: string) => p === "analytics" || p === INVARIANTS.purpose;

/** One result per invariant over the fates of the window. */
export function verify(events: Fate[]) {
  const idRe = new RegExp(INVARIANTS.eventId);
  const bad = (f: (e: Fate) => boolean) => events.filter(f).map((e) => e.id);
  const check = (name: string, why: string, failing: string[]) => ({
    name,
    ok: failing.length === 0,
    ...(failing.length ? { why, events: failing.slice(0, 5), count: failing.length } : {}),
  });
  return [
    check(
      "eventId",
      "not a UUIDv7",
      bad((e) => !idRe.test(e.id)),
    ),
    check(
      "purpose",
      `claimed purposes do not include ${INVARIANTS.purpose}`,
      bad((e) => !(e.purposes?.claimed ?? []).some(analytics)),
    ),
    check(
      "sdk",
      "the client did not name itself (provenance.sdk)",
      bad((e) => !e.sdk),
    ),
    check(
      "schemaVersion",
      "the client sent a schemaVersion; the suite expects none unless the client pins one",
      INVARIANTS.schemaVersion === null ? bad((e) => e.schemaVersion !== undefined) : [],
    ),
    check(
      "consentFirst",
      "held as anonymous: sent before consent was granted",
      bad((e) => e.status === "anonymous"),
    ),
  ];
}

/** `conformance verify --property <id> [--since 10m]`: the invariants of the suite over live events. */
export const command: Command = {
  names: ["conformance"],
  summary: "check a client of your own against the conformance suite: verify [--since 10m]",
  help: { conformance: USAGE },
  complete: { conformance: ["verify"] },
  async run(e) {
    if (e.args.pos[1] !== "verify")
      throw usage("bivrotha conformance verify --property <id> [--since 10m]");
    const ctx = e.ctx();
    const property = str(e.args, "--property") ?? ctx.property;
    if (!property || !ctx.apiKey) {
      throw new CliError(
        "conformance verify needs an edge key and a property: --property <id> and bivrotha use key <secret> (or BIVROTHA_API_KEY)",
        EXIT.USAGE,
      );
    }
    const from = new Date(Date.now() - windowMs(str(e.args, "--since") ?? "10m")).toISOString();
    const headers = {
      "user-agent": "bivrotha-cli",
      "x-bivrotha-property": property,
      "x-bivrotha-secret": ctx.apiKey,
    };
    const events: Fate[] = [];
    let cursor = "";
    for (let page = 0; page < 20; page++) {
      const q = new URLSearchParams({ from, limit: str(e.args, "--limit") ?? "200" });
      if (cursor) q.set("cursor", cursor);
      const url = `${ctx.edgeUrl}/v1/events?${q}`;
      let res: Awaited<ReturnType<typeof e.fetch>>;
      try {
        res = await e.fetch(url, { headers });
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        throw new CliError(`GET ${url}: ${why}`, EXIT.UNAVAILABLE);
      }
      const text = await res.text();
      if (!res.ok)
        throw new CliError(`GET ${url}: ${errorText(res.status, text)}`, exitFor(res.status));
      const j = JSON.parse(text) as { events?: Fate[]; nextCursor?: string };
      events.push(...(j.events ?? []));
      cursor = j.nextCursor ?? "";
      if (!cursor) break;
    }
    if (events.length === 0) {
      throw new CliError(
        `no events of ${property} since ${from}: send some from your client and run it again`,
        EXIT.USAGE,
      );
    }
    const results = verify(events);
    const failed = results.filter((r) => !r.ok);
    for (const r of results) {
      const detail = r.ok ? "" : `: ${r.why} (${r.count} of ${events.length})`;
      e.io.out(`${r.ok ? "pass" : "FAIL"}  ${r.name}${detail}\n`);
    }
    return failed.length ? EXIT.ERROR : EXIT.OK;
  },
};
