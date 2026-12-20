import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";

const secrets: Secrets = {
  kind: "memory",
  get: () => undefined,
  set: () => undefined,
  delete: () => undefined,
};

function cli(answers: unknown[]) {
  const calls: string[] = [];
  const f = async (url: string) => {
    calls.push(url);
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () =>
        typeof answers[0] === "string" ? String(answers.shift()) : JSON.stringify(answers.shift()),
    };
  };
  const out: string[] = [];
  const io = { out: (s: string) => void out.push(s), err: () => undefined };
  const bv = (argv: string[]) =>
    run(argv, io, {
      env: {
        BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
        CI: "1",
        BIVROTHA_TOKEN: "t",
        BIVROTHA_ORG: "o1",
      },
      secrets,
      tty: false,
      fetch: f as unknown as typeof fetch,
    });
  return { bv, calls, out };
}

const row = (id: string) => ({ requestId: id, method: "GET", route: "/v1/x", status: 200 });

describe("requests list and stats (OP-84)", () => {
  it("sends the filters as query parameters", async () => {
    const c = cli([{ requests: [row("a")], nextCursor: null }]);
    const code = await c.bv([
      "requests",
      "list",
      "--route=/v1/x/{id}",
      "--status-code=5xx",
      "--key=k1",
      "--property=p1",
      "--method=GET",
      "--min-duration=500",
      "--limit=200",
      "-o",
      "json",
    ]);
    expect(code).toBe(EXIT.OK);
    const url = new URL(c.calls[0] ?? "");
    expect(url.pathname).toBe("/api/v1/requests");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      orgId: "o1",
      route: "/v1/x/{id}",
      statusCode: "5xx",
      keyId: "k1",
      propertyId: "p1",
      method: "GET",
      minDurationMs: "500",
      limit: "200",
    });
  });

  it("--all follows nextCursor to the end", async () => {
    const c = cli([
      { requests: [row("a")], nextCursor: "c1" },
      { requests: [row("b")], nextCursor: null },
    ]);
    expect(await c.bv(["requests", "list", "--all", "-o", "json"])).toBe(EXIT.OK);
    expect(c.calls).toHaveLength(2);
    expect(new URL(c.calls[1] ?? "").searchParams.get("cursor")).toBe("c1");
    expect(
      JSON.parse(c.out.join("")).requests.map((r: { requestId: string }) => r.requestId),
    ).toEqual(["a", "b"]);
  });

  it("stats asks /requests/stats with the grouping", async () => {
    const c = cli([{ buckets: [] }]);
    expect(
      await c.bv(["requests", "stats", "--bucket=5m", "--group-by=route,status", "-o", "json"]),
    ).toBe(EXIT.OK);
    const url = new URL(c.calls[0] ?? "");
    expect(url.pathname).toBe("/api/v1/requests/stats");
    expect(url.searchParams.get("groupBy")).toBe("route,status");
    expect(url.searchParams.get("bucket")).toBe("5m");
  });

  it("refuses a bad --bucket", async () => {
    const c = cli([]);
    expect(await c.bv(["requests", "stats", "--bucket=day"])).toBe(EXIT.USAGE);
    expect(c.calls).toHaveLength(0);
  });

  it("metrics --format json asks for JSON", async () => {
    const c = cli([{ orgId: "o1" }]);
    expect(await c.bv(["metrics", "--format=json", "-o", "json"])).toBe(EXIT.OK);
    const url = new URL(c.calls[0] ?? "");
    expect(url.pathname).toBe("/api/v1/observability/metrics");
    expect(url.searchParams.get("format")).toBe("json");
  });
});

describe("requests --deprecated (OP-92)", () => {
  const group = {
    method: "GET",
    route: "/api/v1/segments",
    successor: "/api/v1/audiences/{id}/members/{subject}",
    sunset: "2027-12-31",
    tokenId: "t1",
    tokenName: "ci",
    count: 2,
  };

  it("asks for the report, with or without the list word, and shows its rows", async () => {
    for (const argv of [
      ["requests", "list", "--deprecated"],
      ["requests", "--deprecated"],
    ]) {
      const c = cli([{ deprecated: [group], since: "2026-11-19T00:00:00Z", retentionDays: 30 }]);
      expect(await c.bv([...argv, "-o", "csv"])).toBe(EXIT.OK);
      const url = new URL(c.calls[0] ?? "");
      expect(url.pathname).toBe("/api/v1/requests");
      expect(url.searchParams.get("deprecated")).toBe("1");
      expect(c.out.join("")).toContain("/api/v1/segments");
    }
  });

  it("-o json prints the whole answer", async () => {
    const c = cli([{ deprecated: [group], since: "2026-11-19T00:00:00Z", retentionDays: 30 }]);
    expect(await c.bv(["requests", "list", "--deprecated", "-o", "json"])).toBe(EXIT.OK);
    expect(JSON.parse(c.out.join("")).retentionDays).toBe(30);
  });
});
