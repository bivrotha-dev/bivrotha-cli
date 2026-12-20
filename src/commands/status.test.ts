import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import type { Ctx } from "../ctx.ts";
import type { Env } from "./env.ts";
import { command } from "./status.ts";

const ctx = (o: Partial<Ctx> = {}): Ctx =>
  ({
    profileName: "default",
    profile: {},
    apiUrl: "http://api.test",
    edgeUrl: "http://edge.test",
    warnings: [],
    ...o,
  }) as Ctx;

function env(argv: string[], c: Ctx, vars: Record<string, string> = {}) {
  const seen: string[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    seen.push(`${init?.method ?? "GET"} ${url}${init?.body ? ` ${init.body}` : ""}`);
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => "{}" };
  };
  return {
    e: {
      args: parseArgs(argv),
      env: vars,
      ctx: () => c,
      fetch: f as unknown as typeof fetch,
    } as Env,
    seen,
  };
}

describe("bivrotha status", () => {
  it("lists maintenance without a login, with the range", async () => {
    const { e, seen } = env(["status", "maintenance", "--from", "2027-01-01T00:00:00Z"], ctx());
    await command.run(e, []);
    expect(seen).toEqual([
      "GET http://api.test/api/v1/status/maintenance?from=2027-01-01T00%3A00%3A00Z",
    ]);
  });

  it("reads the status host when BIVROTHA_STATUS_URL or --status-url names it, else the API host", async () => {
    const a = env(["status", "show"], ctx(), { BIVROTHA_STATUS_URL: "https://status.example/" });
    await command.run(a.e, []);
    expect(a.seen).toEqual(["GET https://status.example/api/v1/status"]);
    const b = env(
      ["status", "incidents", "--days", "7", "--status-url", "https://other.example"],
      ctx(),
      {
        BIVROTHA_STATUS_URL: "https://status.example",
      },
    );
    await command.run(b.e, []);
    expect(b.seen).toEqual(["GET https://other.example/api/v1/status/incidents?days=7"]);
    const c = env(["status", "incidents", "--kind", "maintenance"], ctx());
    await command.run(c.e, []);
    expect(c.seen).toEqual(["GET http://api.test/api/v1/status/incidents?kind=maintenance"]);
  });

  it("asks whether an incident touched the org, sending the org", async () => {
    const { e, seen } = env(["status", "impact", "i1"], ctx({ token: "t", org: "o1" }));
    await command.run(e, []);
    expect(seen[0]).toMatch(/^GET http:\/\/api\.test\/api\/v1\/status\/incidents\/i1\/impact\?/);
    expect(seen[0]).toContain("orgId=o1");
  });

  it("tests a subscription with a POST", async () => {
    const { e, seen } = env(["status", "subscriptions", "test", "s1"], ctx({ token: "t" }));
    await command.run(e, []);
    expect(seen[0]).toMatch(/^POST http:\/\/api\.test\/api\/v1\/status\/subscriptions\/s1\/test/);
  });

  it("needs an id and a known subcommand", async () => {
    await expect(command.run(env(["status", "impact"], ctx({ token: "t" })).e, [])).rejects.toThrow(
      /impact/,
    );
    await expect(command.run(env(["status", "nope"], ctx()).e, [])).rejects.toThrow(
      /unknown status/,
    );
  });
});
