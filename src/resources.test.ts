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
