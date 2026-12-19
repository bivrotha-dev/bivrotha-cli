import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import type { Ctx } from "../ctx.ts";
import type { Env } from "./env.ts";
import { command, reportBody } from "./support.ts";

const ctx = (o: Partial<Ctx> = {}): Ctx =>
  ({
    profileName: "default",
    profile: {},
    apiUrl: "http://api.test",
    edgeUrl: "http://edge.test",
    warnings: [],
    ...o,
  }) as Ctx;

/** An Env whose fetch records `METHOD url body` and answers per path. */
function env(argv: string[], c: Ctx, answers: Record<string, unknown> = {}) {
  const seen: string[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    const path = new URL(url).pathname;
    seen.push(`${init?.method ?? "GET"} ${url}${init?.body ? ` ${init.body}` : ""}`);
    const body = JSON.stringify(answers[path] ?? {});
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => body };
  };
  const e = { args: parseArgs(argv), ctx: () => c, fetch: f as unknown as typeof fetch } as Env;
  return { e, seen };
}

describe("bivrotha support", () => {
  it("reads the public table without a login", async () => {
    const { e, seen } = env(["support"], ctx());
    await command.run(e, []);
    expect(seen).toEqual(["GET http://api.test/api/v1/support"]);
  });

  it("asks for the org's own terms when logged in with an org", async () => {
    const { e, seen } = env(["support"], ctx({ token: "t", org: "o1" }));
    await command.run(e, []);
    expect(seen).toEqual(["GET http://api.test/api/v1/support?orgId=o1"]);
  });

  it("reads --severity in the spaced and the = form", () => {
    for (const argv of [
      ["support", "report", "--severity", "S2", "--subject", "x"],
      ["support", "report", "--severity=S2", "--subject", "x"],
    ]) {
      expect(reportBody(parseArgs(argv))).toMatchObject({ severity: "S2", subject: "x" });
    }
  });

  it("refuses a missing subject and an unknown severity", () => {
    expect(() => reportBody(parseArgs(["support", "report", "--severity=S2"]))).toThrow(/usage/);
    expect(() =>
      reportBody(parseArgs(["support", "report", "--severity=S9", "--subject", "x"])),
    ).toThrow(/S1, S2, S3, S4/);
  });

  it("reports with the given request ids, a description and a contact", async () => {
    const argv = [
      "support",
      "report",
      "--severity=S3",
      "--subject",
      "Slow lookups",
      "--description=p95 is 400 ms",
      "--request-id=r1,r2",
      "--contact=ops@example.com",
    ];
    const { e, seen } = env(argv, ctx({ token: "t", org: "o1" }));
    await command.run(e, []);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("POST http://api.test/api/v1/support/tickets?org=o1&orgId=o1 ");
    expect(JSON.parse(seen[0]?.split("orgId=o1 ")[1] ?? "")).toEqual({
      subject: "Slow lookups",
      description: "p95 is 400 ms",
      severity: "S3",
      requestIds: ["r1", "r2"],
      contactEmail: "ops@example.com",
    });
  });

  it("sends the newest failing request when no --request-id is given", async () => {
    const argv = ["support", "report", "--severity=S2", "--subject", "Boom"];
    const { e, seen } = env(argv, ctx({ token: "t", org: "o1" }), {
      "/api/v1/requests": { requests: [{ requestId: "req_last" }] },
    });
    await command.run(e, []);
    expect(seen[0]).toContain(
      "GET http://api.test/api/v1/requests?org=o1&orgId=o1&status=error&limit=1",
    );
    expect(seen[1]).toContain('"requestIds":["req_last"]');
  });

  it("lists and gets tickets", async () => {
    const list = env(["support", "list", "--limit", "5"], ctx({ token: "t", org: "o1" }));
    await command.run(list.e, []);
    expect(list.seen).toEqual([
      "GET http://api.test/api/v1/support/tickets?org=o1&orgId=o1&limit=5",
    ]);
    const get = env(["support", "get", "SUP-12"], ctx({ token: "t", org: "o1" }));
    await command.run(get.e, []);
    expect(get.seen).toEqual([
      "GET http://api.test/api/v1/support/tickets/SUP-12?org=o1&orgId=o1",
    ]);
  });
});
