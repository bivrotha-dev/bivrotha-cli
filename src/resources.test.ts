import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseArgs } from "./args.ts";
import { run } from "./cli.ts";
import type { Client } from "./http.ts";
import { RESOURCES, runResource } from "./resources.ts";

const defined = <T>(v: T | null | undefined): T => v as T;

const keys = RESOURCES.find((r) => r.name === "keys");

describe("keys rotate", () => {
  it("sends --overlap-hours as overlapHours", async () => {
    const calls: unknown[] = [];
    const c = {
      ctx: {},
      mgmt: async (...a: unknown[]) => calls.push(a),
    } as unknown as Client;
    await runResource(
      c,
      defined(keys),
      parseArgs(["keys", "rotate", "k1", "--overlap-hours", "0"]),
    );
    expect(calls[0]).toEqual(["POST", "keys/k1/rotate", { query: { overlapHours: "0" } }]);
  });
});

describe("sources stats (EV-73)", () => {
  it("sends --days, --grain and --group-by as query parameters", async () => {
    const calls: unknown[] = [];
    const c = { ctx: {}, mgmt: async (...a: unknown[]) => calls.push(a) } as unknown as Client;
    const sources = RESOURCES.find((r) => r.name === "sources");
    await runResource(
      c,
      defined(sources),
      parseArgs([
        "sources",
        "stats",
        "s1",
        "--days",
        "2",
        "--grain",
        "hour",
        "--group-by",
        "eventName",
      ]),
    );
    expect(calls[0]).toEqual([
      "GET",
      "sources/s1/stats",
      { query: { days: "2", grain: "hour", groupBy: "eventName" } },
    ]);
  });
});

describe("resource verbs (CLI-4)", () => {
  const run = async (argv: string[]) => {
    const calls: unknown[][] = [];
    const c = { ctx: { org: "o1" }, mgmt: async (...a: unknown[]) => calls.push(a) };
    const r = RESOURCES.find((x) => x.name === argv[0] || x.aliases?.includes(argv[0] ?? ""));
    await runResource(c as unknown as Client, defined(r), parseArgs(argv));
    return calls[0];
  };
  it("routes item verbs and actions to their API routes", async () => {
    expect(await run(["orgs", "get", "o1"])).toEqual(["GET", "orgs/o1", { query: {} }]);
    expect((await run(["orgs", "update", "o1", "--name", "Acme"]))?.slice(0, 2)).toEqual([
      "PATCH",
      "orgs/o1",
    ]);
    expect((await run(["keys", "update", "k1", "--data", "{}"]))?.[0]).toBe("PATCH");
    expect(await run(["tokens", "get", "t1"])).toEqual(["GET", "tokens/t1", { query: {} }]);
    expect(await run(["models", "run", "m1"])).toEqual([
      "POST",
      "warehouse/models/m1/run",
      { query: {} },
    ]);
    expect((await run(["models", "update", "m1", "--data", "{}"]))?.[1]).toBe(
      "warehouse/models/m1",
    );
    expect((await run(["predictions", "update", "churn", "--data", "{}"]))?.[1]).toBe(
      "predictions/churn",
    );
    expect((await run(["connectors", "delete", "stripe/main"]))?.[1]).toBe(
      "connectors/stripe/main",
    );
    expect(await run(["journeys", "status", "j1", "--status", "live"])).toEqual([
      "POST",
      "journeys/j1/status",
      { query: {}, body: { orgId: "o1", status: "live" } },
    ]);
    // a list verb reads through the one list envelope (DX-87)
    expect(await run(["billing"])).toEqual(["GET", "billing", { query: {}, list: true }]);
    expect(await run(["users", "update", "u1", "--data", '{"role":"admin"}'])).toEqual([
      "PATCH",
      "users/u1",
      { query: {}, body: { orgId: "o1", role: "admin" } },
    ]);
    // CS-70: a member's sessions and their MFA
    expect(await run(["users", "sessions", "u1"])).toEqual([
      "GET",
      "users/u1/sessions",
      { query: {} },
    ]);
    expect(await run(["users", "revoke-sessions", "u1"])).toEqual([
      "DELETE",
      "users/u1/sessions",
      { query: {} },
    ]);
    expect(await run(["users", "reset-mfa", "u1"])).toEqual([
      "DELETE",
      "users/u1/mfa",
      { query: {} },
    ]);
  });
});

describe("verb coverage (CLI-4)", () => {
  const ALL = ["list", "get", "create", "update", "delete"] as const;
  it("every resource has all five verbs or says why one is missing", () => {
    for (const r of RESOURCES)
      for (const v of ALL)
        if (!r.verbs.includes(v) && !r.custom?.[v])
          expect(r.why?.[v], `${r.name} ${v}`).toBeTruthy();
  });
  const run = async (argv: string[]) => {
    const calls: unknown[][] = [];
    const c = { ctx: { org: "o1" }, mgmt: async (...a: unknown[]) => calls.push(a) };
    const r = RESOURCES.find((x) => x.name === argv[0]);
    await runResource(c as unknown as Client, defined(r), parseArgs(argv));
    return calls[0];
  };
  it("maps the new verbs to their routes", async () => {
    expect((await run(["journeys", "delete", "j1"]))?.slice(0, 2)).toEqual([
      "DELETE",
      "journeys/j1",
    ]);
    expect((await run(["tokens", "update", "t1", "--data", '{"name":"x"}']))?.slice(0, 2)).toEqual([
      "PATCH",
      "tokens/t1",
    ]);
    expect((await run(["catalog-feeds", "update", "f1", "--data", "{}"]))?.slice(0, 3)).toEqual([
      "PATCH",
      "catalogs/feeds",
      { query: { id: "f1" }, body: {} },
    ]);
    expect((await run(["catalog-feeds", "rotate-token", "f1"]))?.slice(0, 3)).toEqual([
      "POST",
      "catalogs/feeds/rotate-token",
      { query: { id: "f1" } },
    ]);
    expect((await run(["catalog-feeds", "run", "f1", "--full", "true"]))?.slice(0, 3)).toEqual([
      "POST",
      "catalogs/feeds/run",
      { query: { full: "true", id: "f1" } },
    ]);
    expect((await run(["catalog-feeds", "run", "f1", "--force"]))?.slice(0, 3)).toEqual([
      "POST",
      "catalogs/feeds/run",
      { query: { force: "1", id: "f1" } },
    ]);
    expect((await run(["catalog-feeds", "runs", "f1"]))?.slice(0, 3)).toEqual([
      "GET",
      "catalogs/feeds/runs",
      { query: { id: "f1" } },
    ]);
    expect((await run(["catalog-feeds", "rejects", "r1", "--format", "csv"]))?.slice(0, 3)).toEqual(
      ["GET", "catalogs/feeds/runs/rejects", { query: { runId: "r1", format: "csv" } }],
    );
    expect((await run(["rules", "delete"]))?.slice(0, 2)).toEqual(["DELETE", "identity/rules"]);
    expect((await run(["member-policy", "get"]))?.slice(0, 2)).toEqual([
      "GET",
      "consent/member-policy",
    ]);
    expect((await run(["handoff", "delete", "p1"]))?.[2]).toEqual({
      query: {},
      body: { orgId: "o1", propertyId: "p1", enabled: false },
    });
  });
});

describe("resources for webhooks, service accounts, roles, hostnames, monitors and reports (DX-63)", () => {
  const call = async (argv: string[]) => {
    const calls: unknown[][] = [];
    const c = { ctx: { org: "o1" }, mgmt: async (...a: unknown[]) => calls.push(a) };
    const r = RESOURCES.find((x) => x.name === argv[0] || x.aliases?.includes(argv[0] ?? ""));
    await runResource(c as unknown as Client, defined(r), parseArgs(argv));
    return calls[0];
  };

  it("webhook-endpoints: crud, test, deliveries and the event-name switch", async () => {
    const url = '{"url":"https://x.io/h"}';
    expect(await call(["webhook-endpoints", "create", "--data", url])).toEqual([
      "POST",
      "webhooks",
      { query: {}, body: { orgId: "o1", url: "https://x.io/h" } },
    ]);
    const upd = await call(["webhooks", "update", "w1", "--data", '{"enabled":false}']);
    expect(upd?.slice(0, 2)).toEqual(["PATCH", "webhooks/w1"]);
    expect(await call(["webhook-endpoints", "test", "w1"])).toEqual([
      "POST",
      "webhooks/w1/test",
      { query: {} },
    ]);
    expect(await call(["webhook-endpoints", "deliveries", "w1"])).toEqual([
      "GET",
      "webhooks/w1/deliveries",
      { query: {} },
    ]);
    // PUT /webhooks/event-names, not a list of types
    expect(await call(["webhook-endpoints", "event-names", "--names", "legacy"])).toEqual([
      "PUT",
      "webhooks/event-names",
      { body: { orgId: "o1", names: "legacy" } },
    ]);
    const bad = call(["webhook-endpoints", "event-names", "--names", "old"]);
    await expect(bad).rejects.toThrow(/usage/);
  });

  it("service-accounts token sends name and a numeric lifetime", async () => {
    expect(
      await call(["service-accounts", "token", "s1", "--name", "ci", "--expires-days", "30"]),
    ).toEqual(["POST", "service-accounts/s1/tokens", { body: { name: "ci", expiresInDays: 30 } }]);
    expect((await call(["service-accounts", "token", "s1", "--name", "ci"]))?.[2]).toEqual({
      body: { name: "ci" },
    });
    await expect(call(["service-accounts", "token", "s1"])).rejects.toThrow(/usage/);
    await expect(
      call(["service-accounts", "token", "s1", "--name", "ci", "--expires-days", "x"]),
    ).rejects.toThrow(/usage/);
  });

  it("service-accounts narrows tokens, lists and revokes them, and patches the role (CS-68)", async () => {
    expect(
      (
        await call([
          "service-accounts",
          "mint-token",
          "s1",
          "--name",
          "ro",
          "--scopes",
          "keys:read, properties:read",
          "--read-only",
        ])
      )?.slice(0, 3),
    ).toEqual([
      "POST",
      "service-accounts/s1/tokens",
      { body: { name: "ro", scopes: ["keys:read", "properties:read"], readOnly: true } },
    ]);
    expect((await call(["sa", "tokens", "s1"]))?.slice(0, 2)).toEqual([
      "GET",
      "service-accounts/s1/tokens",
    ]);
    expect((await call(["sa", "revoke-token", "s1", "t1"]))?.slice(0, 2)).toEqual([
      "DELETE",
      "service-accounts/s1/tokens/t1",
    ]);
    await expect(call(["sa", "revoke-token", "s1"])).rejects.toThrow(/usage/);
    const upd = await call(["sa", "update", "s1", "--data", '{"role":"viewer"}']);
    expect(upd?.slice(0, 2)).toEqual(["PATCH", "service-accounts/s1"]);
  });

  it("scim tokens and group mappings are resources (CS-71)", async () => {
    expect((await call(["scim-tokens", "list"]))?.slice(0, 2)).toEqual(["GET", "scim/tokens"]);
    expect((await call(["scim-tokens", "delete", "t1"]))?.slice(0, 2)).toEqual([
      "DELETE",
      "scim/tokens/t1",
    ]);
    expect((await call(["scim-group-mappings", "get"]))?.slice(0, 2)).toEqual([
      "GET",
      "scim/group-mappings",
    ]);
    const put = await call([
      "scim-group-mappings",
      "update",
      "--data",
      '{"groupMappings":[{"group":"Data Team EU","role":"viewer"}]}',
    ]);
    expect(put?.slice(0, 2)).toEqual(["PUT", "scim/group-mappings"]);
  });

  it("routes roles, hostnames, alert channels, monitors, reports, dashboards, usage and data-health", async () => {
    expect((await call(["roles", "delete", "custom:analyst"]))?.slice(0, 2)).toEqual([
      "DELETE",
      "roles/custom%3Aanalyst",
    ]);
    expect((await call(["hostnames", "verify", "data.example.com"]))?.slice(0, 2)).toEqual([
      "GET",
      "hostnames/data.example.com",
    ]);
    expect((await call(["alert-channels", "delete", "c1"]))?.slice(0, 3)).toEqual([
      "DELETE",
      "observability/channels",
      { query: { id: "c1" } },
    ]);
    expect(await call(["alert-channels", "deliveries", "c1", "--outcome", "failed"])).toEqual([
      "GET",
      "observability/deliveries",
      { query: { endpointId: "c1", outcome: "failed", limit: undefined } },
    ]);
    expect((await call(["monitors", "alerts", "m1"]))?.slice(0, 2)).toEqual([
      "GET",
      "analytics/monitors/m1/alerts",
    ]);
    expect(await call(["reports", "run", "r1", "--format", "csv"])).toEqual([
      "GET",
      "analytics/reports/r1/run",
      { query: { format: "csv" } },
    ]);
    expect((await call(["reports", "share", "r1"]))?.slice(0, 2)).toEqual([
      "POST",
      "analytics/reports/r1/share",
    ]);
    expect((await call(["dashboards", "unshare", "d1"]))?.slice(0, 2)).toEqual([
      "DELETE",
      "analytics/dashboards/d1/share",
    ]);
    expect(await call(["usage", "--days", "7"])).toEqual([
      "GET",
      "usage",
      { query: { days: "7" }, list: true },
    ]);
    expect((await call(["data-health", "get"]))?.slice(0, 2)).toEqual(["GET", "data-health"]);
  });

  // The CLI only calls routes the app serves: each resource path has a route file next to the CLI.
  const ROUTES = "../../app/src/app/api/v1";
  it.skipIf(!existsSync(ROUTES))(
    "every new resource path and action has a route in the app",
    () => {
      for (const name of [
        "webhook-endpoints",
        "service-accounts",
        "roles",
        "hostnames",
        "alert-channels",
        "monitors",
        "reports",
        "dashboards",
        "usage",
        "data-health",
      ]) {
        const r = RESOURCES.find((x) => x.name === name);
        expect(r, name).toBeDefined();
        const dir = `${ROUTES}/${r?.path}`;
        expect(existsSync(`${dir}/route.ts`), `${name}: ${dir}`).toBe(true);
        const item = ["[id]", "[name]", "[hostname]"].some((p) =>
          existsSync(`${dir}/${p}/route.ts`),
        );
        if (r?.getById) expect(item, `${name} item route`).toBe(true);
        for (const [verb, [, sub]] of Object.entries(r?.actions ?? {}))
          if (sub) expect(existsSync(`${dir}/[id]/${sub}/route.ts`), `${name} ${verb}`).toBe(true);
      }
      expect(existsSync(`${ROUTES}/webhooks/event-names/route.ts`)).toBe(true);
      expect(existsSync(`${ROUTES}/webhooks/[id]/deliveries/route.ts`)).toBe(true);
      expect(existsSync(`${ROUTES}/service-accounts/[id]/tokens/route.ts`)).toBe(true);
      expect(existsSync(`${ROUTES}/observability/deliveries/route.ts`)).toBe(true);
    },
  );
});

describe("requests get (DX-63)", () => {
  const fake = (body: unknown) => {
    const urls: string[] = [];
    const f = async (url: string) => {
      urls.push(url);
      const text = JSON.stringify(body);
      return {
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        text: async () => text,
      };
    };
    return { f: f as unknown as typeof fetch, urls };
  };
  const go = async (argv: string[], body: unknown) => {
    const { f, urls } = fake(body);
    const out: string[] = [];
    const err: string[] = [];
    const code = await run(
      argv,
      { out: (s) => void out.push(s), err: (s) => void err.push(s) },
      { env: { BIVROTHA_TOKEN: "t", BIVROTHA_ORG: "o1" }, dir: "/nonexistent", fetch: f },
    );
    return { code, out: out.join(""), err: err.join(""), urls };
  };

  it("asks for the request id and prints the request", async () => {
    const row = { requestId: "req_1", status: "error", code: "invalid_request" };
    const r = await go(["requests", "get", "req_1", "--json"], { requests: [row] });
    expect(r.code).toBe(0);
    expect(r.urls[0]).toContain("/api/v1/requests?");
    expect(r.urls[0]).toContain("requestId=req_1");
    expect(r.urls[0]).toContain("orgId=o1");
    expect(JSON.parse(r.out)).toEqual({ requests: [row] });
  });

  it("exits 4 when no request has that id", async () => {
    const r = await go(["requests", "get", "req_none"], { requests: [] });
    expect(r.code).toBe(4);
    expect(r.err).toContain("req_none");
  });

  it("lists with status, source, a relative since and a limit", async () => {
    const argv = ["requests", "list", "--status", "error", "--source", "edge"];
    const r = await go([...argv, "--since", "1h", "--limit", "5"], { requests: [] });
    expect(r.code).toBe(0);
    expect(r.urls[0]).toMatch(/status=error&source=edge&since=[^&]+&limit=5/);
    expect((await go(["requests", "list", "--status", "bad"], {})).code).toBe(2);
  });
});

describe("destinations test (CS-65)", () => {
  const dest = RESOURCES.find((r) => r.name === "destinations");
  const send = async (argv: string[]) => {
    const calls: unknown[] = [];
    const mgmt = async (...a: unknown[]) => calls.push(a);
    await runResource(
      { ctx: { org: "o1" }, mgmt } as unknown as Client,
      defined(dest),
      parseArgs(argv),
    );
    return calls[0];
  };
  it("is synthetic without --subject", async () => {
    expect(await send(["destinations", "test", "d1"])).toEqual([
      "POST",
      "destinations/d1/test",
      { query: {}, body: { orgId: "o1" } },
    ]);
  });
  it("sends --subject and the sample in the body", async () => {
    expect(
      await send([
        "destinations",
        "test",
        "d1",
        "--subject",
        "account:u1",
        "--data",
        '{"event":{"name":"purchase"}}',
      ]),
    ).toEqual([
      "POST",
      "destinations/d1/test",
      { query: {}, body: { orgId: "o1", event: { name: "purchase" }, subject: "account:u1" } },
    ]);
  });
});

describe("transformations failures, stats, shadow and test (IN-60)", () => {
  const call = async (argv: string[]) => {
    const calls: unknown[][] = [];
    const c = { ctx: { org: "o1" }, mgmt: async (...a: unknown[]) => calls.push(a) };
    await runResource(
      c as unknown as Client,
      defined(RESOURCES.find((x) => x.name === "transformations")),
      parseArgs(argv),
    );
    return calls[0];
  };
  it("reads failures and stats with their filters", async () => {
    expect(
      await call(["transformations", "failures", "t1", "--revision", "2", "--limit", "5"]),
    ).toEqual(["GET", "transformations/t1/failures", { query: { version: "2", limit: "5" } }]);
    expect(await call(["transformations", "stats", "t1", "--hours", "1"])).toEqual([
      "GET",
      "transformations/t1/stats",
      { query: { hours: "1" } },
    ]);
  });
  it("replays the ids it is given", async () => {
    expect(await call(["transformations", "replay", "t1", "--data", '{"ids":["4"]}'])).toEqual([
      "POST",
      "transformations/t1/failures/replay",
      { query: {}, body: { orgId: "o1", ids: ["4"] } },
    ]);
  });
  it("starts, reads and stops a shadow run", async () => {
    expect(
      await call(["transformations", "shadow", "t1", "2", "start", "--minutes", "10"]),
    ).toEqual(["POST", "transformations/t1/versions/2/shadow", { body: { minutes: 10 } }]);
    expect(await call(["transformations", "shadow", "t1", "2"])).toEqual([
      "GET",
      "transformations/t1/versions/2/shadow",
    ]);
    expect((await call(["transformations", "shadow", "t1", "2", "stop"]))?.[0]).toBe("DELETE");
    await expect(call(["transformations", "shadow", "t1", "2", "start"])).rejects.toThrow(
      /--minutes/,
    );
  });
  it("tests on the newest events with --recent", async () => {
    expect(
      await call(["transformations", "test", "t1", "--recent", "100", "--event-name", "signup"]),
    ).toEqual([
      "POST",
      "transformations/t1/test",
      { body: { recent: { limit: 100, eventName: "signup" } } },
    ]);
    await expect(call(["transformations", "test", "t1", "--recent", "101"])).rejects.toThrow(
      /1 to 100/,
    );
    await expect(call(["transformations", "test", "t1"])).rejects.toThrow(/usage/);
  });
});

describe("journeys versions and goal stats (AJ-42, AJ-55)", () => {
  const run = async (argv: string[]) => {
    const calls: unknown[][] = [];
    const c = { ctx: { org: "o1" }, mgmt: async (...a: unknown[]) => calls.push(a) };
    const r = RESOURCES.find((x) => x.name === "journeys");
    await runResource(c as unknown as Client, defined(r), parseArgs(argv));
    return calls[0];
  };
  it("lists, reads, compares and rolls back versions", async () => {
    expect(await run(["journeys", "versions", "j1", "--limit", "5"])).toEqual([
      "GET",
      "journeys/j1/versions",
      { query: { limit: "5" } },
    ]);
    expect(await run(["journeys", "version", "j1", "2"])).toEqual([
      "GET",
      "journeys/j1/versions/2",
      {},
    ]);
    expect(await run(["journeys", "diff", "j1", "3", "--against", "1"])).toEqual([
      "GET",
      "journeys/j1/versions/3/diff",
      { query: { against: "1" } },
    ]);
    expect(await run(["journeys", "activate", "j1", "1", "--running", "move"])).toEqual([
      "POST",
      "journeys/j1/versions/1/activate",
      { body: { orgId: "o1", running: "move" } },
    ]);
    expect(await run(["journeys", "activate", "j1", "1"])).toEqual([
      "POST",
      "journeys/j1/versions/1/activate",
      { body: { orgId: "o1" } },
    ]);
  });
  it("refuses a version that is not a positive number and an unknown running mode", async () => {
    await expect(run(["journeys", "version", "j1", "x"])).rejects.toThrow(/usage/);
    await expect(run(["journeys", "diff", "j1"])).rejects.toThrow(/usage/);
    await expect(run(["journeys", "activate", "j1", "1", "--running", "later"])).rejects.toThrow(
      /usage/,
    );
  });
  it("publish takes --running and --note in the body", async () => {
    expect(
      await run([
        "journeys",
        "publish",
        "j1",
        "--data",
        '{"definition":{}}',
        "--running",
        "restart",
        "--note",
        "fix",
      ]),
    ).toEqual([
      "POST",
      "journeys/j1/publish",
      { query: {}, body: { orgId: "o1", definition: {}, running: "restart", note: "fix" } },
    ]);
  });
  it("stats takes the goal, the window, the range, the grain and the version", async () => {
    expect(
      await run([
        "journeys",
        "stats",
        "j1",
        "--goal",
        "purchase",
        "--window-secs",
        "86400",
        "--from",
        "2026-12-01",
        "--to",
        "2026-12-19",
        "--grain",
        "day",
        "--version",
        "2",
      ]),
    ).toEqual([
      "GET",
      "journeys/j1/stats",
      {
        query: {
          goal: "purchase",
          windowSecs: "86400",
          from: "2026-12-01",
          to: "2026-12-19",
          grain: "day",
          version: "2",
        },
      },
    ]);
  });
});
