import { describe, expect, it } from "vitest";
import { parseArgs } from "./args.ts";
import type { Client } from "./http.ts";
import { RESOURCES, runResource } from "./resources.ts";

const keys = RESOURCES.find((r) => r.name === "keys");

describe("keys rotate", () => {
  it("sends --overlap-hours as overlapHours", async () => {
    const calls: unknown[] = [];
    const c = {
      ctx: {},
      mgmt: async (...a: unknown[]) => calls.push(a),
    } as unknown as Client;
    await runResource(c, keys!, parseArgs(["keys", "rotate", "k1", "--overlap-hours", "0"]));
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
      sources!,
      parseArgs(
        ["sources", "stats", "s1", "--days", "2", "--grain", "hour", "--group-by", "eventName"],
      ),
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
    await runResource(c as unknown as Client, r!, parseArgs(argv));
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
    expect(await run(["billing"])).toEqual(["GET", "billing", { query: {} }]);
    expect(await run(["users", "update", "u1", "--data", '{"role":"admin"}'])).toEqual([
      "PATCH",
      "users/u1",
      { query: {}, body: { orgId: "o1", role: "admin" } },
    ]);
  });
});

describe("verb coverage (CLI-4)", () => {
  const ALL = ["list", "get", "create", "update", "delete"] as const;
  it("every resource has all five verbs or says why one is missing", () => {
    for (const r of RESOURCES)
      for (const v of ALL)
        if (!r.verbs.includes(v)) expect(r.why?.[v], `${r.name} ${v}`).toBeTruthy();
  });
  const run = async (argv: string[]) => {
    const calls: unknown[][] = [];
    const c = { ctx: { org: "o1" }, mgmt: async (...a: unknown[]) => calls.push(a) };
    const r = RESOURCES.find((x) => x.name === argv[0]);
    await runResource(c as unknown as Client, r!, parseArgs(argv));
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
